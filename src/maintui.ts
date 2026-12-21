// The one prober of data-mt*: fleetui's and the dashboard's listeners call `maintClick` first,
// and a card never sits inside an fl*/dash* row, or one click fires both.
// A verb prefills an agent and never sends it: Episko presses Enter in two places only.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { $, actToast, toast } from "./dom";
import { dlog } from "./debug";
import { sshPrefill } from "./deploy";
import { verifyCommands } from "./deps";
import {
  ADV_FOLDS, BOARD_IDS, boardTab, clampMaint, coverFirst, coverSetups, covText, doorAt, errorPicks, FACET_TAB, facetCell, findingTarget, narrowTrace, offers, prodChecks, prodNone, readsHost, SEV_BUCKETS, sweepReport,
  sourceResult, sweepRows, tabFindings, traceAsk, type Finding, type Level,
  fixBranch, parseSessionKey, sessionGate, sessionKey, sessionKind, sessionLeft, sessionPlan, sweepGate, sweepLine,
  type AdvFold, type BoardId, type Door, type MaintInput, type MaintTab, type ProjectPick, type SessionLaunch, type SessionLine, type SessionPlan, type SessionsStarted, type SessionWhere, type SevBucket,
} from "./maint";
import { guideHtml, isGuideId } from "./maintguide";
import { briefFor, sessionBrief, sweepBrief, sweepPrompt, sweepSessionBrief, type MaintBriefCtx } from "./maintbrief";
import { askingFor, checkSweep, forgetClicked, maintInput, redetect, runSource, runSweep, scanProject, setMaintHost, showSweep, shownSweep } from "./maintscan";
import { FACETS, findSource, tokenRow, type Facet } from "./maintsources";
import { MAINT_CHIPS, MAINT_SUBS, tabName, type MaintChip, type MaintSub } from "./maintview";
import { checkoutBusy } from "./grouping";
import { openMenu } from "./menu";
import { applyPick, emptyPick, pickNone, rangeOutcome } from "./pick";
import { termEngine } from "./state";
import { discoverTasks, execCmd } from "./tasks";
import type { GitActionResult, WtHead } from "./types";

/** What a pane hosting Maintenance does on its behalf; one object, the DashHost precedent. */
export interface MaintHost {
  scan: (force: boolean) => void; // the fleet's every project, the dashboard's one
  nameOf: (root: string) => string;
  prefill: (project: string, path: string, text: string) => void;
  terminal: (project: string, path: string, cmd: string) => void; // a shell with `cmd` typed in and never sent
  // `door` opens the view a board number counts (./maint Door); on its own dashboard, that view in place.
  openDashboard: (name: string, path: string, tab?: "today" | "maint", door?: Door) => void;
  // `root` undefined keeps the project filter, null clears it; the host owns both, never `mirror`.
  // `board` set scrolls to that board once painted, null to the tab's top.
  openTab: (sub: MaintSub, root?: string | null, board?: BoardId | null) => void;
  picks?: (tab: MaintTab) => PickRow[]; // the fleet's project picker; the dashboard is one project
  render: () => void;
  openView?: (view: "deps" | "branches") => void; // a dashboard card's ⤢; the fleet draws none
  openAcross?: (sub: MaintSub) => void; // a dashboard card's way to the fleet's tab
  deploy?: (root: string, what: "propose" | "file" | "stop") => void; // the Runs on card's two doors
  setup?: (root: string, what: "propose" | "file" | "stop") => void; // a Coverage row a [maintenance] key answers
  openCover?: (facet: Facet) => void; // the dashboard's: the facet's tab at its Coverage, which says why
  roots: () => string[]; // the projects this pane shows: what the fleet head's Check prod asks
  lines?: () => { order: string[]; pickable: ReadonlySet<string> }; // the tickable lines on screen; only the fleet draws ticks
  session?: (label: string, rows: SessionLaunch[], notes?: readonly string[]) => Promise<SessionsStarted>; // one tiled agent per row, each prefilled and never sent; settles once the last has landed
  openSettings?: (section: string, row?: string) => void; // Settings › Maintenance, at a token kind or the public services' switches
  pickAccount?: (at: HTMLElement, root: string, then: () => void) => void; // the project's forge account picker; `then` after a pick
  findDeploys?: (roots: string[] | null) => void; // the fleet's: an agent asked where each runs, two at a time; null stops them
}

const stored = localStorage.getItem("cc-maint-chip");
export let maintChip: MaintChip = MAINT_CHIPS.includes(stored as MaintChip) ? stored as MaintChip : "all";
function setMaintChip(c: MaintChip) {
  maintChip = MAINT_CHIPS.includes(c) ? c : "all";
  localStorage.setItem("cc-maint-chip", maintChip);
}
// Not persisted: a fold you opened is a glance, and the next visit starts with the loud cards.
export let quietOpen = false;
// The advisories' severity groups as folded or opened this session, a glance like the quiet fold.
export const maintAdv: Partial<Record<SevBucket, AdvFold>> = {};
// The ticked card lines (`sessionKey`), a glance too: never persisted, and cleared by the session they start.
export let maintPicked = emptyPick();

async function fetchHere(root: string, name: string): Promise<void> {
  try {
    const r = await invoke<GitActionResult>("git_action", { workdir: root, op: "fetch" });
    toast(r.ok ? `${name}: fetched` : `${name}: ${r.summary}`);
  } catch (e) { toast(`${name}: fetch failed: ${e}`); }
  void scanProject(root, true);
}

// The project's own check commands, which every brief ends on.
async function verifyFor(root: string): Promise<string[]> {
  const tasks = await discoverTasks(root).catch((e) => { dlog("warn", `maint: tasks for ${root}: ${e}`); return []; });
  return verifyCommands(tasks.map((x) => ({ cmd: execCmd(x), group: x.group, blocked: x.blocked })));
}

// Fix on an error tracker's line reads the worst issues' stack traces on that click; a failure is said in the brief.
const readsTrace = (f: Finding) => !!traceAsk(f);
const tracing = new Set<string>(); // root|key of a Fix whose traces are out: a second click would open a second pane
async function tracesFor(root: string, f: Finding, inp: MaintInput): Promise<MaintBriefCtx["traces"]> {
  const ids = readsTrace(f) ? errorPicks(inp, clampMaint(inp.det?.config.thresholds)) : [];
  if (!ids.length) return undefined;
  try {
    return narrowTrace(await invoke<unknown>("maint_trace", { root, source: f.source, ids }));
  } catch (e) {
    dlog("warn", `maint: traces for ${root}: ${e}`);
    return Object.fromEntries(ids.map((id) => [id, String(e)]));
  }
}

/** The live line a key names, as a card or a tab lists it; undefined once its facts have changed. */
export const lineOf = (root: string, key: string, inp: MaintInput) =>
  [...tabFindings(root, inp, clampMaint(inp.det?.config.thresholds)), ...offers(root, inp), ...coverSetups(root, inp)].find((x) => x.key === key);

// Facts first: a finding whose facts have since changed is gone, and says so rather than guessing.
// `only`: an advisory row's own verb, which briefs that advisory alone (its id and aliases).
// A Runs on or Coverage door: the proposal, the file, or the Stop that stands in while it reads.
const doorOf = (v: string | undefined): "propose" | "file" | "stop" => v === "file" || v === "stop" ? v : "propose";

async function runVerb(root: string, key: string, host: MaintHost, only?: string[]): Promise<void> {
  const inp = maintInput(root);
  const f = inp && lineOf(root, key, inp);
  if (!inp || !f) { toast("That has changed since the last check. Check again"); return; }
  const name = host.nameOf(root);
  if (f.verb === "fetch") { await fetchHere(root, name); return; }
  if (f.verb === "run") {
    if (askingFor(root, [f.source])) return; // already out: two audits would share one folder
    const label = findSource(f.source)?.label ?? f.source;
    toast(`${label} for ${name}…`);
    const r = await runSource(root, f.source);
    if (r.coverage.state !== "ok") toast(`${name}: ${label}: ${covText(r.coverage)}`);
    return;
  }
  // Open work lives in Today's queue; the rest of what Review means is the Maintenance tab's.
  if (f.verb === "review") { host.openDashboard(name, root, f.facet === "work" ? "today" : "maint"); return; }
  const out = `${root}|${key}`;
  if (readsTrace(f)) {
    if (tracing.has(out)) { toast("Still reading the stack traces"); return; }
    tracing.add(out);
    toast("Reading the stack traces…");
  }
  try {
    const [verify, traces] = await Promise.all([verifyFor(root), tracesFor(root, f, inp)]);
    const text = briefFor(f, inp, { project: name, verify, traces, only });
    if (!text) { toast("That has changed since the last check. Check again"); return; }
    host.prefill(name, root, text);
  } finally { tracing.delete(out); }
}

// An advisory row's verb: straight to its one project's agent, or a menu of the projects it hits.
function advVerb(at: HTMLElement, host: MaintHost): void {
  const only = (at.dataset.mtadv ?? "").split(" ").filter(Boolean), key = at.dataset.mtkey!;
  const roots = (at.dataset.mtroot ?? "").split("\n").filter(Boolean);
  if (roots.length === 1) { void runVerb(roots[0], key, host, only); return; }
  openMenu(at, {
    title: `${at.textContent?.trim() || "Brief"} ${only[0] ?? ""}`, sub: "an agent on this alone, in the project you pick",
    groups: [{ items: roots.map((r) => ({ id: r, label: host.nameOf(r) })) }],
    onPick: (r) => void runVerb(r, key, host, only),
  });
}

// A board number: a fetch runs here; anything else is a view of the project's dashboard (a page is data-mturl's).
function openDoor(at: string, root: string, host: MaintHost): void {
  const [board, col] = at.split(".");
  const d = BOARD_IDS.includes(board as BoardId) ? doorAt(board as BoardId, col ?? "") : null;
  if (!d || d.to === "url") return;
  if (d.to === "fetch") { void fetchHere(root, host.nameOf(root)); return; }
  host.openDashboard(host.nameOf(root), root, d.to === "landed" ? "today" : undefined, d);
}

// Coverage's Check all: a public source once per project still offering it. Never a tool: an audit
// runs in the project's folder, so those stay one chip, one project, at a time.
async function runAll(source: string, host: MaintHost): Promise<void> {
  const d = findSource(source);
  if (d?.cost !== "public") return;
  const roots = host.roots().filter((r) => { const inp = maintInput(r); return !!inp && !askingFor(r, [source]) && offers(r, inp).some((o) => o.source === source); });
  if (!roots.length) return;
  toast(`${d.label} for ${roots.length} project${roots.length === 1 ? "" : "s"}…`);
  const reps = await Promise.all(roots.map((r) => runSource(r, source)));
  const failed = reps.filter((x) => x.coverage.state !== "ok").length;
  const found = reps.filter((x, i) => { const inp = maintInput(roots[i]); return !!inp && FOUND.includes(sourceResult(x, inp, clampMaint(inp.det?.config.thresholds)).level); }).length;
  const said = [found ? `${found} found something` : failed < reps.length ? "nothing found" : "", failed ? `${failed} could not be read` : ""];
  toast(`${d.label}, ${reps.length} project${reps.length === 1 ? "" : "s"}: ${said.filter(Boolean).join(", ")}. Each chip in Coverage says what`);
}
const FOUND: readonly Level[] = ["bad", "warn", "info"];

// Every address of every project asked, each project's checks as one click-only read per source. Detection
// first, so a [deploy] written since the last scan is asked too; a project never read is named, never skipped quietly.
async function checkProd(roots: readonly string[]): Promise<void> {
  await redetect(roots);
  const unread = roots.filter((r) => !maintInput(r));
  const jobs = roots.flatMap((r) => { const inp = maintInput(r); return inp ? prodChecks(inp).map((id) => [r, id] as const) : []; });
  if (unread.length) toast(`${unread.length === 1 ? "1 project was" : `${unread.length} projects were`} never read, so Check prod cannot know what to ask of ${unread.length === 1 ? "it" : "them"}. Check at the top reads every project`);
  if (!jobs.length) { if (!unread.length) toast(prodNone()); return; }
  const reps = await Promise.all(jobs.map(([r, id]) => runSource(r, id)));
  const failed = reps.filter((x) => x.coverage.state !== "ok").length;
  if (failed) toast(`Prod: ${failed} of ${reps.length} checks could not run. The Prod cell says why`);
}

// One host's card asks every project naming it, and Rust's join makes that one round trip. prodChecks
// is the consent: a host disallowed since this button was drawn has nothing to ask.
async function checkHost(alias: string, host: MaintHost): Promise<void> {
  const jobs = host.roots().flatMap((r) => {
    const inp = maintInput(r);
    return inp?.det?.deploy?.host === alias ? prodChecks(inp).filter(readsHost).map((id) => [r, id] as const) : [];
  });
  if (!jobs.length) { toast(`${alias} is not allowed on this machine`); return; }
  const reps = await Promise.all(jobs.map(([r, id]) => runSource(r, id)));
  const failed = reps.find((x) => x.coverage.state !== "ok");
  // Rust's own check: [deploy] names another host now, and ./maintscan has just re-read it.
  if (failed?.coverage.state === "notRun") toast(`${alias}: nothing connected, since [deploy] no longer names it. The project's card shows the host it names now`);
  else if (failed) toast(`${alias}: ${covText(failed.coverage)}`);
}

// Allow and Disallow are a per-machine tick and connect nowhere; only Check connects, and SSH only types.
function hostAct(at: HTMLElement, host: MaintHost): void {
  const act = at.dataset.mthost, alias = at.dataset.mtkey ?? "", root = at.dataset.mtroot ?? "";
  if (act === "allow" || act === "deny") { setMaintHost(alias, act === "allow"); host.render(); }
  if (act === "check") void checkHost(alias, host);
  if (act === "ssh" && root) {
    const cmd = sshPrefill(alias);
    if (cmd) host.terminal(host.nameOf(root), root, cmd);
    else toast(`${alias} is not an ssh alias or host name`);
  }
}

// ---------- the advisory sweep: nothing runs until the person submits ----------

function startSweep(at: HTMLElement, host: MaintHost): void {
  const q = at.closest(".mt-sweep")?.querySelector<HTMLInputElement>(".mt-sweepq")?.value.trim() ?? "";
  if (!q) { toast("Paste an advisory id, or a package and its range"); return; }
  void runSweep(q, host.roots());
}

// ---------- a session: one click, one tiled agent per line ----------

type BriefOf = (l: SessionLine, ctx: MaintBriefCtx, where: SessionWhere) => string | null;
interface LineRun { gate?: typeof sessionGate; notes?: readonly string[]; begin?: () => void }
// Held until the last pane has landed: a pane joins `sessions` only once its worktree exists, so a
// second click any sooner would plan over the same checkouts.
let starting = false;

const branchExists = (root: string, branch: string) =>
  invoke<unknown>("git_commit_info", { dir: root, rev: `refs/heads/${branch}` }).then((c) => !!c, () => false);
// Asked as a line is ticked, so the bar can say "earlier" before the click. Start asks again.
const earlierSeen = new Set<string>();
export const maintEarlier = (root: string, branch: string) => earlierSeen.has(sessionKey({ root, key: branch }));
async function noteEarlier(tick: string, host: MaintHost): Promise<void> {
  const { root, key } = parseSessionKey(tick), branch = fixBranch({ key }), at = sessionKey({ root, key: branch });
  const has = await branchExists(root, branch);
  if (has === earlierSeen.has(at)) return;
  if (has) earlierSeen.add(at); else earlierSeen.delete(at);
  host.render();
}

/** The plan over fresh heads and branches. Reads only: the Fleet agent's proposal shows it before anybody said yes. */
export async function planLines(lines: readonly SessionLine[], nameOf: (root: string) => string): Promise<SessionPlan> {
  const roots = [...new Set(lines.map((l) => l.f.root))];
  const heads = new Map(await Promise.all(roots.map(async (r) =>
    [r, await invoke<WtHead[]>("worktree_heads", { dir: r }).catch(() => null)] as const)));
  const headsOf = (r: string) => heads.get(r) ?? [];
  const earlier = new Set<string>();
  await Promise.all(lines.filter((l) => sessionKind(l.f) === "branch").map(async ({ f }) => {
    const b = fixBranch(f);
    if (await branchExists(f.root, b)) earlier.add(sessionKey({ root: f.root, key: b }));
  }));
  return sessionPlan(lines, {
    heads: headsOf, plain: (r) => heads.get(r)?.length === 0, earlier: (r, b) => earlier.has(sessionKey({ root: r, key: b })),
    busy: (path, r) => checkoutBusy(path, headsOf(r)), name: nameOf, now: Date.now(),
  });
}

/** What a launch came to, for a caller with an agent to tell. `why`: nothing was started at all. */
export interface LaunchReport { started: { root: string; key: string; sid: string }[]; refused: { root: string; key: string; why: string }[]; why: string | null }
const nothing = (why: string): LaunchReport => ({ started: [], refused: [], why });

// Re-planned here: the bar's plan is a paint old and can under-state a busy checkout.
async function launchLines(label: string, lines: readonly SessionLine[], briefOf: BriefOf, host: Pick<MaintHost, "nameOf" | "session">, run: LineRun = {}): Promise<LaunchReport> {
  if (!host.session || !lines.length) return nothing("nothing to start");
  if (starting) { toast("Still starting the last ones"); return nothing("Episko is still starting the last ones"); }
  starting = true;
  try {
    const roots = [...new Set(lines.map((l) => l.f.root))];
    const plan = await planLines(lines, host.nameOf);
    const why = (run.gate ?? sessionGate)(plan, termEngine === "embedded");
    if (why) { actToast(why); return nothing(why); }
    const verify = new Map(await Promise.all(roots.map(async (r) => [r, await verifyFor(r)] as const)));
    const lineAt = (row: { root: string; key: string }) => lines.find((x) => x.f.root === row.root && x.f.key === row.key);
    // A ticked errors line takes the verb's own trace path, so its pane's brief is the one Fix would prefill.
    if (plan.rows.some((row) => { const l = lineAt(row); return !!l && readsTrace(l.f); })) toast("Reading the stack traces…");
    // One project at a time, so a tracker most of them share never has more than TRACE_CAP of these out at once.
    const traces: MaintBriefCtx["traces"][] = [];
    for (const row of plan.rows) { const l = lineAt(row); traces.push(l ? await tracesFor(row.root, l.f, l.inp) : undefined); }
    const briefs = plan.rows.map((row, n) => {
      const l = lineAt(row);
      return l && briefOf(l, { project: host.nameOf(row.root), verify: verify.get(row.root) ?? [], traces: traces[n] }, row.where);
    });
    const took = plan.rows.filter((_, n) => briefs[n]);
    const rows = plan.rows.flatMap((row, n) => {
      const text = briefs[n];
      return text ? [{ root: row.root, project: host.nameOf(row.root), where: row.where, branch: row.branch, text, what: row.text }] : [];
    });
    if (!rows.length) { toast(CHANGED); return nothing(CHANGED); }
    run.begin?.();
    const got = await host.session(label, rows, [...(run.notes ?? []), ...sessionLeft(plan)]);
    const at = (n: number) => ({ root: took[n].root, key: took[n].key });
    return {
      started: got.started.map(({ n, sid }) => ({ ...at(n), sid })), why: null,
      refused: [...got.failed.map(({ n, why: w }) => ({ ...at(n), why: w })), ...plan.skipped.map(({ root, key, why: w }) => ({ root, key, why: w })),
        ...plan.rows.filter((_, n) => !briefs[n]).map(({ root, key }) => ({ root, key, why: CHANGED }))],
    };
  } finally { starting = false; }
}

const CHANGED = "That has changed since the last check. Check again";
const cardBrief: BriefOf = ({ f, inp }, ctx, where) => sessionBrief(f, inp, ctx, where);
/** *Brief N agents* for lines the Fleet agent proposed and the person ticked: what cannot start is left out and named. */
export const briefLines = (lines: readonly SessionLine[], host: Pick<MaintHost, "nameOf" | "session">): Promise<LaunchReport> =>
  launchLines("Maintenance", lines, cardBrief, host, { gate: sweepGate });

async function startSession(host: MaintHost): Promise<void> {
  const ticks = [...maintPicked.picked].map(parseSessionKey);
  const lines = ticks.flatMap(({ root, key }) => {
    const inp = maintInput(root), f = inp && lineOf(root, key, inp);
    return f && inp ? [{ f, inp }] : [];
  });
  const gone = ticks.length - lines.length;
  const notes = gone ? [`${gone} line${gone === 1 ? "" : "s"} changed since the last check`] : [];
  const clear = () => { maintPicked = pickNone(); host.render(); };
  if (!lines.length) { if (gone) toast(notes[0]); clear(); return; }
  await launchLines("Maintenance", lines, cardBrief, host, { notes, begin: clear });
}

// A range over ten lines may tick two, and unsaid that reads as the range not having worked.
function tickLine(key: string, host: MaintHost, shift: boolean): void {
  const o = host.lines?.();
  if (!o) return;
  if (shift) window.getSelection()?.removeAllRanges(); // one anchored outside the cards still paints over them
  const before = maintPicked, ctx = { ...o, range: shift };
  maintPicked = applyPick(before, key, ctx);
  for (const k of maintPicked.picked) if (!before.picked.has(k)) void noteEarlier(k, host);
  host.render();
  if (!shift || !before.anchor || before.anchor === key) return;
  const { took, refused } = rangeOutcome(ctx, before.anchor, key);
  if (refused) toast(`${took} ticked · ${refused} not offered: no agent answers those lines`);
}

// Each affected project's brief, prefilled and never sent; the facts are the run's, as drawn.
// With agents opening outside Episko there are no panes to tile: one each, in the project's own folder.
async function briefSweep(roots: readonly string[], host: MaintHost): Promise<void> {
  const s = shownSweep(), adv = s?.adv;
  if (!s || !adv) return;
  if (host.session && termEngine === "embedded") {
    const lines = roots.map((root) => ({ f: sweepLine(adv, root), inp: maintInput(root) ?? { det: null, reports: {} } }));
    const briefOf: BriefOf = ({ f, inp }, ctx, where) => {
      const facts = s.facts.find((x) => x.root === f.root);
      return facts ? sweepSessionBrief(adv, facts, f, inp, ctx, where) : null;
    };
    await launchLines("Advisory sweep", lines, briefOf, host, { gate: sweepGate });
    return;
  }
  for (const root of roots) {
    const f = s.facts.find((x) => x.root === root), name = host.nameOf(root);
    const text = f && sweepBrief(adv, f, { project: name, verify: await verifyFor(root) });
    if (text) host.prefill(name, root, text);
  }
}

function sweepAct(at: HTMLElement, host: MaintHost): void {
  const act = at.dataset.mtsweep, s = shownSweep(), root = at.dataset.mtroot ?? "";
  if (act === "run") { startSweep(at, host); return; }
  if (act === "open") { showSweep(Number(at.dataset.mtkey)); return; }
  if (!s?.adv) return;
  // A root on Brief or Copy is the tab's project filter: they act on exactly the rows drawn.
  const rows = sweepRows(s.adv, s.facts, s.roots), mine = root ? rows.filter((r) => r.root === root) : rows;
  if (act === "patch") void briefSweep([root], host);
  if (act === "brief") void briefSweep(mine.filter((r) => r.verdict === "affected").map((r) => r.root), host);
  const row = rows.find((r) => r.root === root);
  if (act === "check" && row) void checkSweep(s.n, root, sweepPrompt(s.adv, row, host.nameOf(root)));
  if (act === "copy") {
    const names = Object.fromEntries(mine.map((r) => [r.root, host.nameOf(r.root)]));
    const text = sweepReport(s.adv, mine, names, s.agents);
    void writeText(text).then(() => toast("Copied the sweep's report")).catch(() => toast("Could not copy the report"));
  }
}

// ---------- a card's (i): what it shows, from where, and how to read it ----------

let guideAt: string | null = null; // the card whose guide is open: its (i) clicked again closes it
const offGuide = (e: Event) => { if (!$("mtGuide").contains(e.target as Node)) closeMaintGuide(); };
export const maintGuideOpen = (): boolean => guideAt !== null;
/** `only`: close it only while it explains that one, as the chip's popover does when it goes. */
export function closeMaintGuide(only?: string): void {
  if (guideAt === null || (only && guideAt !== only)) return;
  guideAt = null;
  $("mtGuide").classList.remove("show");
  document.removeEventListener("scroll", offGuide, true); // the card it explains has moved away
}
// Under the (i), right edges aligned, and above it where the window has no room below. ./maintpop's chip too.
export function toggleGuide(at: HTMLElement, id: string): void {
  if (guideAt === id || !isGuideId(id)) { closeMaintGuide(); return; }
  const pop = $("mtGuide");
  pop.innerHTML = guideHtml(id);
  pop.classList.add("show");
  guideAt = id;
  document.addEventListener("scroll", offGuide, true);
  const r = at.getBoundingClientRect(), p = pop.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - p.width - 8, r.right - p.width))}px`;
  pop.style.top = `${r.bottom + 6 + p.height <= window.innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - 6 - p.height)}px`;
}

const subOf = (v: string | undefined): MaintSub => MAINT_SUBS.includes(v as MaintSub) ? v as MaintSub : "overview";

export type PickRow = ProjectPick & { accent: string; icon: string | null };
const ALL = "*"; // the menu's "All projects": a root is an absolute path, never this
function pickProject(at: HTMLElement, sub: MaintSub, host: MaintHost): void {
  if (sub === "overview" || !host.picks) return;
  const cur = at.dataset.mtroot || null, picks = host.picks(sub);
  const needs = (n: number) => n ? `${n} need${n === 1 ? "s" : ""} you` : undefined;
  const tone = (p: ProjectPick) => p.level === "bad" || p.level === "warn" ? p.level : undefined;
  openMenu(at, {
    title: tabName(sub), sub: "show one project's rows",
    groups: [
      { items: [{ id: ALL, label: "All projects", mark: cur ? "" : "✓" }] },
      { label: "Projects", items: picks.map((p) => ({ id: p.root, label: p.name, mark: p.root === cur ? "✓" : "", sub: needs(p.n), tone: tone(p),
        avatar: { icon: p.icon, accent: p.accent, name: p.name } })) },
    ],
    onPick: (id) => host.openTab(sub, id === ALL ? null : id),
  });
}

/** True when the click was Maintenance's. Nested controls are probed before the row holding them. */
export function maintClick(t: HTMLElement, host: MaintHost, shift = false): boolean {
  const help = t.closest<HTMLElement>("[data-mthelp]");
  if (help) { toggleGuide(help, help.dataset.mthelp ?? ""); return true; }
  const tick = t.closest<HTMLElement>("[data-mttick]");
  if (tick) { tickLine(sessionKey({ root: tick.dataset.mtroot!, key: tick.dataset.mttick! }), host, shift); return true; }
  const none = t.closest<HTMLElement>("[data-mtpicknone]");
  if (none) { maintPicked = pickNone(); host.render(); return true; }
  const start = t.closest<HTMLElement>("[data-mtsession]");
  if (start) { void startSession(host); return true; }
  const scan = t.closest<HTMLElement>("[data-mtscan]");
  if (scan) { host.scan(scan.dataset.mtscan === "force"); return true; }
  const sweep = t.closest<HTMLElement>("[data-mtsweep]");
  if (sweep) { sweepAct(sweep, host); return true; }
  const prod = t.closest<HTMLElement>("[data-mtprod]");
  if (prod) { void checkProd(prod.dataset.mtprod ? [prod.dataset.mtprod] : host.roots()); return true; }
  const chip = t.closest<HTMLElement>("[data-mtchip]");
  if (chip) {
    if (chip.getAttribute("aria-disabled") !== "true") { setMaintChip(chip.dataset.mtchip as MaintChip); host.render(); }
    return true;
  }
  const fold = t.closest<HTMLElement>("[data-mtfold]");
  if (fold) { quietOpen = fold.dataset.mtfold === "1"; host.render(); return true; }
  // A severity group's head folds or opens it, and its foot shows every row or its first again.
  const sev = t.closest<HTMLElement>("[data-mtsev]");
  if (sev) {
    const b = sev.dataset.mtsev as SevBucket, f = sev.dataset.mtkey as AdvFold;
    if (SEV_BUCKETS.includes(b) && ADV_FOLDS.includes(f)) maintAdv[b] = f;
    host.render();
    return true;
  }
  const tab = t.closest<HTMLElement>("[data-mttab]");
  if (tab) { host.openTab(subOf(tab.dataset.mttab)); return true; }
  const pick = t.closest<HTMLElement>("[data-mtpick]");
  if (pick) { pickProject(pick, subOf(pick.dataset.mtpick), host); return true; }
  const view = t.closest<HTMLElement>("[data-mtview]");
  if (view) { host.openView?.(view.dataset.mtview === "branches" ? "branches" : "deps"); return true; }
  const across = t.closest<HTMLElement>("[data-mtacross]");
  if (across) { host.openAcross?.(subOf(across.dataset.mtacross)); return true; }
  // The Servers tab's projects with no [deploy]: the fleet queues them, a dashboard has its Runs on card's one read.
  const where = t.closest<HTMLElement>("[data-mtwhere]");
  if (where) {
    const roots = (where.dataset.mtroot ?? "").split("\n").filter(Boolean), stop = where.dataset.mtwhere === "stop";
    if (host.findDeploys) host.findDeploys(stop ? null : roots);
    else if (stop) for (const r of host.roots()) host.deploy?.(r, "stop");
    else if (roots[0]) host.deploy?.(roots[0], "propose");
    return true;
  }
  const dep = t.closest<HTMLElement>("[data-mtdeploy]");
  if (dep) { host.deploy?.(dep.dataset.mtroot!, doorOf(dep.dataset.mtdeploy)); return true; }
  const cfg = t.closest<HTMLElement>("[data-mtcfg]");
  if (cfg) { host.setup?.(cfg.dataset.mtroot!, doorOf(cfg.dataset.mtcfg)); return true; }
  const all = t.closest<HTMLElement>("[data-mtrunall]");
  if (all) { void runAll(all.dataset.mtrunall ?? "", host); return true; }
  // A click's answer on Coverage: its chip opens the board that shows it, and Clear takes the answers off the row.
  const brd = t.closest<HTMLElement>("[data-mtboard]");
  if (brd) { const b = brd.dataset.mtboard as BoardId; if (BOARD_IDS.includes(b)) host.openTab(boardTab(b), brd.dataset.mtroot!, b); return true; }
  const seen = t.closest<HTMLElement>("[data-mtseen]");
  if (seen) { forgetClicked(seen.dataset.mtseen!, (seen.dataset.mtroot ?? "").split("\n").filter(Boolean)); return true; }
  // Asking a public source in every scan is Settings › Maintenance's switch; this only opens it there.
  const pref = t.closest<HTMLElement>("[data-mtpref]");
  if (pref) { if (findSource(pref.dataset.mtpref ?? "")?.cost === "public") host.openSettings?.("maint", "maintpub"); return true; }
  // A token is pasted in Settings, never here: the door names the kind, and nothing it opens connects.
  const tok = t.closest<HTMLElement>("[data-mttoken]");
  if (tok) { const k = findSource(tok.dataset.mttoken ?? "")?.token; host.openSettings?.("maint", k ? tokenRow(k.id) : undefined); return true; }
  const set = t.closest<HTMLElement>("[data-mtsettings]");
  if (set) { host.openSettings?.("maint"); return true; }
  const url = t.closest<HTMLElement>("[data-mturl]");
  if (url) { void openUrl(url.dataset.mturl!).catch((e) => toast(`open failed: ${e}`)); return true; }
  // A fix is typed into a terminal and never sent; a pick of account re-reads the project it was for.
  const term = t.closest<HTMLElement>("[data-mtterm]");
  if (term) { const r = term.dataset.mtroot!; host.terminal(host.nameOf(r), r, term.dataset.mtterm!); return true; }
  const acct = t.closest<HTMLElement>("[data-mtacct]");
  if (acct) { const r = acct.dataset.mtacct!; host.pickAccount?.(acct, r, () => void scanProject(r, false)); return true; }
  const copy = t.closest<HTMLElement>("[data-mtcopy]");
  if (copy) {
    // Tauri's clipboard, never navigator.clipboard, which raises an OS permission prompt.
    const text = copy.dataset.mtcopy!;
    void writeText(text).then(() => toast("Copied")).catch(() => toast(text));
    return true;
  }
  const hostDoor = t.closest<HTMLElement>("[data-mthost]");
  if (hostDoor) { hostAct(hostDoor, host); return true; }
  const door = t.closest<HTMLElement>("[data-mtdoor]");
  if (door) { openDoor(door.dataset.mtdoor ?? "", door.dataset.mtroot!, host); return true; }
  const adv = t.closest<HTMLElement>("[data-mtadv]");
  if (adv) { advVerb(adv, host); return true; }
  const verb = t.closest<HTMLElement>("[data-mtverb]");
  if (verb) { void runVerb(verb.dataset.mtroot!, verb.dataset.mtverb!, host); return true; }
  // A card line, after its verb so Patch only prefills: the tab and board that line summarises.
  const find = t.closest<HTMLElement>("[data-mtfind]");
  if (find) {
    const facet = find.dataset.mtfind as Facet;
    if (!FACETS.includes(facet)) return true;
    const to = findingTarget({ facet, key: find.dataset.mtkey ?? "" });
    host.openTab(to.tab, find.dataset.mtroot!, to.board);
    return true;
  }
  const cell = t.closest<HTMLElement>("[data-mtcell]");
  if (cell) {
    const facet = cell.dataset.mtcell as Facet, root = cell.dataset.mtroot!, inp = maintInput(root);
    if (!FACETS.includes(facet)) return true;
    if (host.openCover && inp && coverFirst(facetCell(facet, inp, clampMaint(inp.det?.config.thresholds)))) host.openCover(facet);
    else host.openTab(FACET_TAB[facet], root);
    return true;
  }
  const proj = t.closest<HTMLElement>("[data-mtproj]");
  if (proj) { host.openDashboard(proj.dataset.mtname!, proj.dataset.mtproj!, "maint"); return true; }
  return false;
}

/** Enter or Space on a card line's text opens it as a click would; its verb is a button of its own.
 *  On a tick they toggle it. Enter in the sweep's box submits it, and nothing else typed there is Maintenance's. */
export function maintKey(e: KeyboardEvent, host: MaintHost): boolean {
  const t = e.target;
  if (t instanceof HTMLInputElement && t.matches(".mt-sweepq")) {
    if (e.key !== "Enter" || e.isComposing) return false;
    e.preventDefault();
    startSweep(t, host);
    return true;
  }
  if ((e.key !== "Enter" && e.key !== " ") || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (t instanceof HTMLElement && t.matches("[data-mttick]")) {
    e.preventDefault();
    maintClick(t, host);
    return true;
  }
  if (!(t instanceof HTMLElement) || !t.matches("[data-mtfind] > .t")) return false;
  e.preventDefault();
  return maintClick(t, host);
}
