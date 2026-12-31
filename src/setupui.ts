// The first-run setup's driver: the full-window page over the app, its draft, its login checks
// and the one terminal it types a sign-in into. Rules in ./setup, words in ./setupview,
// drawings in ./setupscenes; nothing is stored before the end (docs/setup.md).

import { invoke } from "@tauri-apps/api/core";
import { open as openPath } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import {
  addProjectPath, checkLogin, maintSwitchOff, probeClaude, refreshGhAccounts, saveForgeHost,
  saveMaintSetup, saveProxy, setDefaultAgent, setPermMode, setSoundPrefs, setWtGroup,
} from "./actions";
import { previewEvent } from "./chime";
import { asking } from "./confirm";
import { setDashSummaries } from "./dashboard";
import { dlog } from "./debug";
import type { ProjectFacts } from "./dash";
import { $, IS_WIN, toast } from "./dom";
import { basename, nfcPath } from "./format";
import { hostSetup, tokenPage } from "./forge";
import { inLoose } from "./loose";
import { setupInitial } from "./maintsetup";
import { maintPrefs, maintProjectList } from "./maintscan";
import type { Cost } from "./maintsources";
import { factsOf } from "./projfacts";
import { providerAdapter } from "./providers";
import { AGENT_NAMES, installCommand, INSTALL_PAGE, MAIN_AGENTS, roadKind, SIGN_IN } from "./providers/signin";
import {
  changes, LAST, offeredModes, placeOf, PROJECT_STEP, proxyProblem, soundPick, toggleAsk,
  toggleTour, usable, withSound, writerOf,
  type Draft, type LoginWord, type SoundPick,
} from "./setup";
import { SCENES } from "./setupscenes";
import { askHint, GROUPS, page, skipText, way, type SetupView } from "./setupview";
import {
  availAgents, dashSummaries, defaultAgentDef, FAVORITES, installedAgents, type Login, logins, looseDir,
  permissionModeFor, projPrefs, proxyStatus, soundPrefs, termFontSize, wtGroup, type WtGroup,
} from "./state";
import { icon } from "./svgicons";
import { clipboardKeys, MONO } from "./terminal";
import { pickerChapters } from "./tour";

export interface SetupHost {
  refreshAgents: () => Promise<void>;
  openProject: (name: string, path: string) => void;
  tour: (ids: string[]) => void;  // starts it straight in its first chapter
  seen: () => void;               // writes `cc-tour`, which is what ends the first run
}
let host: SetupHost = { refreshAgents: async () => {}, openProject: () => {}, tour: () => {}, seen: () => {} };

const POLL_MS = 2500;
const ADAPTED: readonly string[] = MAIN_AGENTS;

interface State {
  step: number; again: boolean; ret: boolean;
  was: Draft; draft: Draft; seen: Set<number>;
  picked: boolean;                                   // the agent was chosen by hand
  gh: Login;
  project: { name: string; path: string } | null; facts: ProjectFacts | null;
  hint: Cost | null; proxyForm: boolean; proxyErr: string; proxyUrl: string;
  token: { open: boolean; busy: boolean; err: string };
}
let S: State | null = null;
export const setupOpen = (): boolean => S !== null;

function draftNow(again: boolean): Draft {
  const maint = setupInitial(maintPrefs, projPrefs, maintProjectList());
  return {
    agent: defaultAgentDef().id,
    modes: Object.fromEntries(ADAPTED.map((p) => [p, permissionModeFor(p, "")])),
    maint: maintPrefs.on === true, asks: maint.send, sums: dashSummaries,
    group: wtGroup, sound: soundPick(soundPrefs),
    tours: again ? [] : pickerChapters().filter((c) => c.required).map((c) => c.id),
  };
}

// ---------- what the pages and drawings are told ----------

const known = (id: string): LoginWord => logins[id]?.state ?? (id === "claude" || installedAgents().some((a) => a.id === id) ? "unknown" : "missing");
const writer = () => writerOf(known);
const labelOf = (id: string) => AGENT_NAMES[id] ?? availAgents.find((a) => a.id === id)?.label ?? id;

function view(s: State): SetupView {
  const d = s.draft, all = providerAdapter(d.agent)?.permissionModes ?? [], here = installedAgents().map((a) => a.id);
  const mode = all.find((m) => m.id === d.modes[d.agent]) ?? all[0], writes = writer();
  return {
    step: s.step, draft: d, again: s.again, ret: s.ret,
    agent: d.agent, agentName: labelOf(d.agent), state: known(d.agent),
    rows: Object.fromEntries(MAIN_AGENTS.map((id) => [id, { state: known(id), typed: term?.who === id ? term.cmd : null }])),
    how: Object.fromEntries(MAIN_AGENTS.map((id) => [id, logins[id]?.how ?? ""])),
    others: installedAgents().filter((a) => !ADAPTED.includes(a.id)).map((a) => ({ id: a.id, label: a.label })),
    shelf: availAgents.filter((a) => !ADAPTED.includes(a.id)).map((a) => ({ id: a.id, label: a.label, here: here.includes(a.id) })),
    modes: offeredModes(all, mode?.id ?? ""), mode: mode?.id ?? "", modeName: mode?.label ?? "Its own settings",
    road: mode ? roadKind(d.agent, mode.id, mode.asks) : "cmd",
    maint: d.maint, asks: d.asks, sums: d.sums && !!writes, writes, writer: writes ?? "claude", hint: s.hint,
    group: d.group, groupName: GROUPS.find(([g]) => g === d.group)?.[1] ?? "", sound: d.sound,
    project: s.project, projects: FAVORITES.length,
    place: placeOf(s.facts, !!s.facts?.is_repo, s.gh.state, hostSetup(s.facts)),
    chapters: pickerChapters(), tours: pickerChapters().map((c) => c.id).filter((id) => d.tours.includes(id)),
    proxy: proxyStatus?.mode === "manual" && !!proxyStatus.url, proxyAt: proxyStatus?.mode === "manual" ? proxyStatus.url.replace(/^http:\/\//, "") : "",
    proxyForm: s.proxyForm, proxyErr: s.proxyErr, proxyUrl: s.proxyUrl,
    term: term?.who ?? null, token: s.token,
  };
}

// ---------- painting ----------

let svg: SVGSVGElement | null = null, shown = -1, sayHtml = "", drawnFor = "";

/** Repaints the words, and tells the drawing. `turn`: the page itself changed, so it is drawn anew. */
function paint(turn = false) {
  if (!S) return;
  const v = view(S), say = $("suSay"), html = page(v), fresh = turn || shown !== S.step;
  if (fresh || html !== sayHtml) {
    const at = document.activeElement, key = say.contains(at) ? (at as HTMLElement).dataset.su ?? at!.id : "";
    const typed = [...say.querySelectorAll("input")].map((i) => [i.id, i.value] as const);
    say.innerHTML = sayHtml = html;
    if (!fresh) for (const [id, value] of typed) { const i = document.getElementById(id) as HTMLInputElement | null; if (i) i.value = value; }
    say.classList.toggle("turn", fresh);
    if (fresh) { [...say.children].forEach((c, i) => (c as HTMLElement).style.setProperty("--n", String(i))); say.scrollTop = 0; }
    if (fresh) say.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    else if (key) (say.querySelector<HTMLElement>(`[data-su="${CSS.escape(key)}"]`) ?? document.getElementById(key))?.focus({ preventScroll: true });
  }
  if (fresh) {
    const draw = $("suDraw"), old = svg;
    draw.classList.toggle("back", S.step < shown);
    if (old) { old.classList.replace("in", "gone"); setTimeout(() => old.remove(), 260); }
    draw.insertAdjacentHTML("beforeend", SCENES[S.step].html(v));
    svg = draw.lastElementChild as SVGSVGElement;
    shown = S.step;
    $("suWay").innerHTML = way(S.step);
    $("suSkip").textContent = skipText(S.step, S.again);
    $("suSkip").hidden = !$("suSkip").textContent;
  }
  // The shelf is drawn from the agent list, which is answered after the page opens.
  const shelf = v.shelf.map((a) => a.id + a.here).join();
  if (!fresh && S.step === 0 && shelf !== drawnFor) {
    svg!.insertAdjacentHTML("afterend", SCENES[0].html(v));
    const next = svg!.nextElementSibling as SVGSVGElement;
    next.classList.remove("in"); svg!.remove(); svg = next;
  }
  const redrawn = shelf !== drawnFor;
  drawnFor = shelf;
  SCENES[S.step].tell(svg!, v, fresh || (S.step === 0 && redrawn));
}
function turnTo(step: number) {
  if (!S) return;
  closeTerm();
  S.step = Math.max(0, Math.min(LAST, step));
  S.seen.add(S.step);
  paint(true);
}
/** Something the pages show was answered in the background. Not mid-walk: a retold road starts over. */
let told = "";
function refresh() {
  if (!S) return;
  const now = JSON.stringify(view(S));
  if (now !== told) { told = now; paint(); }
}

// ---------- who is here, and who is signed in ----------

async function look() {
  if (!S) return;
  const before = MAIN_AGENTS.map(known);
  await Promise.all([...MAIN_AGENTS.map((id) => checkLogin(id)), readGh()]);
  if (!S) return;
  if (MAIN_AGENTS.some((id, i) => before[i] === "missing" && known(id) !== "missing")) { await host.refreshAgents(); void probeClaude(); }
  if (!S) return;
  if (!S.picked && !S.again && known(S.draft.agent) === "missing") {
    const best = MAIN_AGENTS.find((id) => usable(known(id))) ?? MAIN_AGENTS.find((id) => known(id) !== "missing") ?? installedAgents()[0]?.id;
    if (best) S.draft.agent = best;
  }
  // An installer finishes its own last lines; a sign-in is over the moment it holds.
  const now = term && (term.who === "gh" ? S.gh.state : known(term.who));
  if (term && now && (term.installs ? now !== "missing" && Date.now() - term.last > 3000 : usable(now))) closeTerm();
  refresh();
}
async function readGh() {
  const l = await invoke<Login>("login_state", { id: "gh" }).catch(() => null);
  if (!l || !S) return;
  const cameIn = S.gh.state === "out" && l.state === "in";
  S.gh = l;
  if (cameIn) void refreshGhAccounts();
}
/** The window came back: a browser sign-in or an installer may have finished meanwhile. */
export function setupFocus() {
  if (!S) return;
  void host.refreshAgents().then(look);
}

// ---------- the terminal: the command is typed, the Enter is the user's ----------

interface Term { id: string; who: string; cmd: string; installs: boolean; term: Terminal; fit: FitAddon; ro: ResizeObserver; poll: number; seen: boolean; last: number }
let term: Term | null = null;

function openTerm(who: string, cmd: string, installs: boolean) {
  closeTerm();
  const id = crypto.randomUUID(), box = $("suTermB");
  $("suTerm").hidden = false;
  $("suTermT").textContent = installs ? `Installing ${who === "gh" ? "gh" : labelOf(who)}` : `Signing in to ${who === "gh" ? "GitHub" : labelOf(who)}`;
  const t = new Terminal({
    fontFamily: MONO, fontSize: termFontSize, cursorBlink: true, scrollback: 1000,
    theme: { background: "#0c0b11", foreground: "#dcd8e6", cursor: "#c3b6f0", selectionBackground: "#3a3350" },
  });
  const fit = new FitAddon();
  t.loadAddon(fit); t.open(box); fit.fit();
  t.onData((data) => { void invoke("write_pty", { sessionId: id, data }).catch(() => {}); });
  t.attachCustomKeyEventHandler(clipboardKeys(t));
  const ro = new ResizeObserver(() => { fit.fit(); void invoke("resize_pty", { sessionId: id, rows: t.rows, cols: t.cols }).catch(() => {}); });
  term = { id, who, cmd, installs, term: t, fit, ro, poll: window.setInterval(() => { void look(); }, POLL_MS), seen: false, last: Date.now() };
  dlog("info", `setup: ${installs ? "install" : "sign in"} ${who}`);
  invoke("spawn_shell", { sessionId: id, workdir: looseDir || ".", rows: t.rows || 24, cols: t.cols || 80 })
    .then(() => { ro.observe(box); setTimeout(() => typeCommand(id), 3000); })
    .catch((e) => { t.writeln(`\r\n\x1b[31m${e}\x1b[0m`); dlog("error", `setup: shell failed: ${e}`); });
  t.focus();
  refresh();
}
let settle: number | undefined;
function typeCommand(id: string) {
  if (term?.id !== id || term.seen) return;
  term.seen = true;
  void invoke("write_pty", { sessionId: id, data: term.cmd }).catch(() => {});
}
/** Output of a pane nobody else knows. True when it was the setup's own. */
export function setupOutput(id: string, bytes: Uint8Array): boolean {
  if (term?.id !== id) return false;
  term.term.write(bytes);
  term.last = Date.now();
  // Typed once the prompt has gone quiet; a profile that prints for longer waits for the 3 s above.
  if (!term.seen) { clearTimeout(settle); settle = window.setTimeout(() => typeCommand(id), 700); }
  return true;
}
export function setupExit(id: string): boolean {
  if (term?.id !== id) return false;
  closeTerm(); refresh();
  return true;
}
function closeTerm() {
  if (!term) return;
  const t = term;
  term = null;
  clearInterval(t.poll); clearTimeout(settle); t.ro.disconnect(); t.term.dispose();
  $("suTerm").hidden = true; $("suTermB").textContent = "";
  void invoke("kill_session", { sessionId: t.id }).catch(() => {});
}
const link = (url: string) => { openUrl(url).catch((e) => toast("Couldn't open the link: " + e)); };
function signIn(who: string) {
  if (S && who !== "gh") { S.draft.agent = who; S.picked = true; }
  openTerm(who, SIGN_IN[who], false);
}
function install(who: string) {
  if (S && who !== "gh") { S.draft.agent = who; S.picked = true; }
  const cmd = installCommand(who, IS_WIN);
  if (cmd) openTerm(who, cmd, true); else { link(INSTALL_PAGE[who]); refresh(); }
}

// ---------- the project, its host, the proxy ----------

async function chooseFolder() {
  const dir = await openPath({ directory: true, multiple: false, title: "Add a project folder" });
  if (!S || !dir || typeof dir !== "string") return;
  const path = nfcPath(dir);
  if (inLoose(path, looseDir)) { toast("Your home folder is where sessions without a project run, so it can't be a project"); return; }
  S.project = { name: basename(path), path }; S.facts = null; S.token = { open: false, busy: false, err: "" };
  paint();
  await readFacts();
}
async function readFacts() {
  const at = S?.project?.path;
  if (!at) return;
  const f = await factsOf(at, true);
  if (S?.project?.path !== at) return;
  S.facts = f ?? { is_repo: false, root: null, origin: null, host: null, slug: null };
  refresh();
}
const field = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? "";
async function saveToken() {
  if (!S || S.token.busy) return;
  const url = field("suHost"), token = field("suToken"), ssh = hostSetup(S.facts)?.sshHost;
  if (!/^https?:\/\/\S+$/.test(url) || !token) { S.token.err = "It needs the host's web address and a token."; return refresh(); }
  S.token = { open: true, busy: true, err: "" }; refresh();
  let err = "";
  try { if (!await saveForgeHost(url, ssh ? [ssh] : [], token)) err = "Nothing was saved."; } catch (e) { err = String(e); }
  if (!S) return;
  S.token = { open: !!err, busy: false, err }; refresh();
  if (!err) await readFacts();
}
async function useProxy() {
  if (!S) return;
  const url = field("suProxy");
  S.proxyUrl = url; S.proxyErr = url ? proxyProblem(url) ?? "" : "";
  if (S.proxyErr) return refresh();
  try { await saveProxy({ mode: url ? "manual" : "env", url, bypass: proxyStatus?.bypass ?? "" }); } catch (e) { if (S) S.proxyErr = String(e); }
  if (!S) return;
  if (!S.proxyErr) { S.proxyForm = false; void look(); }
  refresh();
}

// ---------- the end ----------

function apply(s: State) {
  const c = changes(s.was, s.draft, s.seen, maintPrefs.on !== null);
  if (c.agent) setDefaultAgent(c.agent, true);
  for (const [p, m] of c.modes) setPermMode(p, m, true);
  if (c.maint?.on) saveMaintSetup({ scope: "all", projects: [], send: c.maint.asks }, true);
  else if (c.maint) maintSwitchOff(true);
  if (c.sums !== undefined) setDashSummaries(c.sums);
  if (c.group) setWtGroup(c.group);
  if (c.sound) setSoundPrefs(withSound(soundPrefs, c.sound));
  dlog("info", `setup: stored ${Object.keys(c).filter((k) => k !== "modes" || c.modes.length).join(", ") || "nothing"}`);
}
/** `keep`: the way out through the last page. Any other way leaves everything as it was. */
function finish(keep: boolean, tour = false) {
  if (!S) return;
  const s = S;
  if (keep) apply(s);
  closeSetup();
  host.seen();
  if (!keep) return;
  if (s.project && !FAVORITES.some((f) => f.path === s.project!.path)) addProjectPath(s.project.path);
  if (tour) host.tour(s.draft.tours); else if (s.project) host.openProject(s.project.name, s.project.path);
}
function closeSetup() {
  closeTerm();
  S = null; svg = null; shown = -1; sayHtml = told = "";
  $("setup").hidden = true;
  $("suDraw").textContent = ""; $("suSay").textContent = "";
  document.querySelector(".top-right")!.append($("winCtl"));
  ($("app") as HTMLElement).inert = false;
}

/** On a first run by itself, and from Settings › Guide whenever somebody wants it again. */
export function openSetup(again = true) {
  if (S) return;
  const was = draftNow(again);
  S = {
    step: 0, again, ret: false, was, draft: structuredClone(was), seen: new Set([0]), picked: false,
    gh: { state: "unknown", how: "" }, project: null, facts: null,
    hint: null, proxyForm: false, proxyErr: "", proxyUrl: proxyStatus?.url ?? "", token: { open: false, busy: false, err: "" },
  };
  // The page covers the title bar, so the window's own buttons come along.
  $("suTop").append($("winCtl"));
  ($("app") as HTMLElement).inert = true;
  $("setup").hidden = false;
  paint(true);
  void host.refreshAgents().then(look);
}

// ---------- clicks and keys ----------

const DO: Record<string, (s: State, arg: string) => void> = {
  next: (s) => { const back = s.ret; s.ret = false; turnTo(back ? LAST : s.step + 1); },
  back: (s) => { s.ret = false; turnTo(s.step - 1); },
  step: (s, a) => { s.ret = false; turnTo(+a); },
  skip: (s) => {
    if (s.again) return finish(false);
    if (!s.picked && !usable(known(s.draft.agent))) s.draft.agent = MAIN_AGENTS.find((id) => usable(known(id))) ?? s.draft.agent;
    turnTo(PROJECT_STEP);
  },
  agent: (s, a) => { s.draft.agent = a; s.picked = true; paint(); },
  sign: (_, a) => signIn(a),
  install: (_, a) => install(a),
  termclose: () => { closeTerm(); void look(); refresh(); },
  fix: (s) => { s.ret = true; const a = s.draft.agent, out = known(a) === "out"; turnTo(0); if (out) signIn(a); },
  mode: (s, a) => { s.draft.modes = { ...s.draft.modes, [s.draft.agent]: a }; paint(); },
  maint: (s) => { s.draft.maint = !s.draft.maint; paint(); },
  ask: (s, a) => { s.hint = a as Cost; s.draft = s.draft.maint ? toggleAsk(s.draft, a as Cost, ["local", "forge", "public", "tool", "remote"]) : { ...s.draft, maint: true }; paint(); },
  sums: (s) => { if (writer()) { s.draft.sums = !s.draft.sums; paint(); } },
  group: (s, a) => { s.draft.group = a as WtGroup; paint(); },
  sound: (s, a) => { s.draft.sound = a as SoundPick; if (a !== "off") previewEvent("permission"); paint(); },
  folder: () => { void chooseFolder(); },
  proxy: (s) => { s.proxyForm = true; s.proxyErr = ""; paint(); document.getElementById("suProxy")?.focus(); },
  proxyset: () => { void useProxy(); },
  token: (s) => { s.token.open = true; paint(); document.getElementById("suToken")?.focus(); },
  tokenset: () => { void saveToken(); },
  tokenpage: () => { const url = field("suHost"); if (/^https?:\/\//.test(url)) link(tokenPage(url)); else toast("Type the host's web address first"); },
  tour: (s, a) => { s.draft.tours = toggleTour(s.draft.tours, a, pickerChapters()); paint(); },
  tourgo: () => finish(true, true),
  done: () => finish(true),
};

/** Called once at boot. True when this is a first run and the setup took the window. */
export function initSetup(h: SetupHost, first: boolean): boolean {
  host = h;
  const root = $("setup");
  $("suTermX").innerHTML = icon("x", "solo");
  root.addEventListener("click", (e) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-su]");
    if (!el || !S) return;
    const [act, arg = ""] = el.dataset.su!.split("|");
    DO[act]?.(S, arg);
  });
  for (const ev of ["pointerover", "focusin"]) root.addEventListener(ev, (e) => {
    const c = (e.target as Element).closest<HTMLElement>("[data-suhint]")?.dataset.suhint, p = document.getElementById("suHint");
    if (c && p) p.textContent = askHint(c as Cost);
  });
  root.addEventListener("keydown", (e) => {
    const id = (e.target as HTMLElement).id;
    if (e.key === "Enter" && id === "suProxy") void useProxy();
    if (e.key === "Enter" && (id === "suToken" || id === "suHost")) void saveToken();
    e.stopPropagation(); // the app's own chords stay with the app underneath
  });
  // Focus on nothing sends keys to the body, past the listener above; a question on top keeps its own.
  window.addEventListener("keydown", (e) => { if (S && !asking() && !root.contains(e.target as Node)) e.stopImmediatePropagation(); }, true);
  if (first) { dlog("info", "setup: first run"); openSetup(false); }
  return first;
}
