// The Atlas tab: its captures, its controls in the project header and the host half of project-atlas's viewer,
// which runs in one static iframe that a repaint never touches (docs/atlas.md). ./atlas decides, ./atlasview
// draws, ./dashboard owns the tab. The only reader of data-atl* and the only caller of the atlas_* commands.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  addBrief, atlasPlace, atlasTask, captureAt, captureLabel, captureMenu, captureRun, checkoutAt, checkoutLabel, countText, frameUrl, isAtlasRun, isView, leafing,
  LOOK_COLORS, cannotCapture, newerElsewhere, newerText, otherCommand, pickOf, plainColor, settleBefore, settlePick, setupBrief, shownKey, updateBrief, viewerMsg,
  type AtlasBar, type AtlasList, type AtlasPick, type AtlasTask, type CaptureRun, type ViewerState, type ViewId,
} from "./atlas";
import { atlasDrawing } from "./atlasdraw";
import { capturedTips, historyMade, historyMenu, historyRuns, knownRuns, noHistory, rangeRun, type AtlasPast } from "./atlashistory";
import { captureFor, captureNamed, showArgs, showBefore, showPlace, shownText, showsMenu, withShow, type AtlasNames, type AtlasShow } from "./atlasshow";
import { atlasCapHtml, atlasNoteHtml, atlasViewsHtml, clockText, comparingTip, type AtlasNote } from "./atlasview";
import { ask, asking } from "./confirm";
import { dlog } from "./debug";
import { $, actToast, chord, slideMark, toast } from "./dom";
import { inFleet } from "./fleetagent";
import { esc } from "./format";
import type { GraphCommit, GraphRange } from "./graph";
import { closeMenu, menuOpen, openMenu } from "./menu";
import type { NavDir, Place } from "./nav";
import { atlasOffered } from "./projprefs";
import { dashMirror, fleetDir, projPrefs, sessions } from "./state";
import { readObj } from "./store";
import { icon } from "./svgicons";
import { discoverTasks, execCmd, isUnderway } from "./tasks";
import { runRunnable } from "./taskui";
import { isExited, type Runnable, type Sess } from "./types";

export interface AtlasHost {
  launch: (project: string, workdir: string, opts: { colorKey: string; worktree?: string | null; branch?: string }) => Promise<string | null>;
  prefill: (sid: string, text: string) => void;
  setActive: (id: string) => void;
  goNav: (dir: NavDir) => void;
  closeMenus: () => void;     // the app's own popovers, which a click into the frame cannot reach
  openTab: (project: string, root: string) => void;
  openGraph: (root: string, project: string) => void;
  offer: (root: string, on: boolean) => void;   // *Not for this project*, and back; stored per project
  tabChanged: () => void;     // whether the project has an atlas is known now, or changed
  render: () => void;
}
let host: AtlasHost = {
  launch: async () => null, prefill: () => {}, setActive: () => {}, goNav: () => {}, closeMenus: () => {}, openTab: () => {}, openGraph: () => {}, offer: () => {}, tabChanged: () => {}, render: () => {},
};
export function setAtlasHost(h: AtlasHost) { host = h; }

// ---------- state: one project's, and what it left behind ----------
let root = "", name = "";
let here: boolean | null = null;     // a checkout has a capture or a config; null: not looked up yet
let list: AtlasList | null = null;   // null: not read yet
let fault = "";                      // why the list or the server gave nothing
let pick: AtlasPick | null = null;
let before: string | null = null;
let told = 0;                        // when somebody chose a capture here, or heard of a newer one elsewhere
let hash = "";                       // where the viewer stands
let rested = "";                     // the place back/forward knows: `hash`, but not every screen leafed past
let resting: number | undefined;
const REST_MS = 1200;
let found: { checkout: string; task: Runnable | null } | null = null; // the `atlas` task of the checkout last asked
let looked = false;                  // the tab was opened here, so a finished capture is read at once
// An answer to an older question is dropped. Two counters: a choice made while the list is read must
// not cost us the new list.
let reads = 0, opens = 0;
// Another project replaces the frame; what was chosen there is kept, so coming back finds it.
const left = new Map<string, { here: boolean | null; pick: AtlasPick | null; before: string | null; told: number; hash: string }>();
const setups = new Map<string, string>();   // project → the session an agent sets its atlas up in

// Which checkout's capture each project showed last, so a start of Episko does not bring up another's.
const SHOWN_KEY = "cc-atlas-shown";
function lastShown(r: string): AtlasPick | null {
  const checkout: unknown = readObj<unknown>(SHOWN_KEY)[r];
  return typeof checkout === "string" && checkout ? { checkout, dir: null } : null;
}
function keepShown(r: string, checkout: string): void {
  const all = readObj<unknown>(SHOWN_KEY);
  if (all[r] !== checkout) localStorage.setItem(SHOWN_KEY, JSON.stringify({ ...all, [r]: checkout }));
}

// What the frame holds. `key` (shownKey) changes only with a new capture or comparison, so nothing else reloads.
// `heard`: its script runs. `silent`: it had its time and said nothing.
interface Shown { url: string; key: string; origin: string; heard: boolean; ready: boolean; silent: boolean; at: string }
let shown: Shown | null = null;
let views: ViewerState | null = null;   // what the header's switch is drawn from
let want: ViewId | null = null;         // chosen while the viewer was loading
let popOpen = false;
let going = false;                   // a load of ours is under way

const frame = () => $("atlasFrame") as HTMLIFrameElement;
// Never another checkout's while the answer for this one is out: a task carries its folder.
const task = (): Runnable | null => found && found.checkout === pick?.checkout ? found.task : null;
/** The tab is there for every project of its own, until somebody says *Not for this project*; an atlas brings it back. */
export const atlasTab = (r: string): boolean =>
  !!r && !inFleet(r, fleetDir) && (atlasOffered(projPrefs, r) || (r === root ? here : left.get(r)?.here) === true);
/** For back/forward: the tab, the viewer's step, and exactly where it stood. */
export const atlasAt = (): Place => atlasPlace(rested);
const tabUp = () => dashMirror()?.root === root && $("dashPane").dataset.tab === "atlas";

// ---------- which project ----------
/** The dashboard shows `r` now. */
export function enterAtlas(project: string, r: string): void {
  name = project;
  if (r !== root) {
    if (root) left.set(root, { here, pick, before, told, hash });
    reads++; opens++;
    clearTimeout(resting);
    drop();
    root = r; list = null; fault = ""; found = null; looked = false; painted.delete("atlasDraw");
    ({ here, pick, before, told, hash } = left.get(r) ?? { here: null, pick: lastShown(r), before: null, told: 0, hash: "" });
    rested = hash;
  }
  void seek();
}

// Files looked up and none read (atlas.rs), so opening a project stays cheap.
async function seek(): Promise<void> {
  const r = root;
  const now = await invoke<boolean>("atlas_here", { dir: r }).catch((e) => { dlog("warn", `atlas: ${e}`); return false; });
  if (r !== root || now === here) return;
  here = now;
  host.tabChanged();
  if (now && looked) void read();
}

// ---------- reading and showing ----------
/** Somebody looks at the tab. */
export function lookAtlas(): void {
  looked = true;
  look();                       // the accent may have changed while another tab was up
  if (here === false) void seek(); else void read();
}

async function read(again = false): Promise<void> {
  const mine = ++reads;
  let l: AtlasList;
  try { l = await invoke<AtlasList>("atlas_list", { dir: root, at: null }); }
  catch (e) {
    if (mine === reads) failed(`${e}`);
    return;
  }
  if (mine !== reads) return;
  list = l;
  pick = settlePick(l, pick);
  before = settleBefore(l, pick?.dir ?? null, before);
  tellNewer(l);
  await show(again);
}

/** The capture on screen stays; one made since in another checkout is offered, once. */
function tellNewer(l: AtlasList): void {
  const c = tabUp() ? newerElsewhere(l, pick, told) : null;
  if (!c) return;
  told = Date.now();
  const r = root, project = name, to: AtlasPick = { checkout: c.checkout, dir: c.dir };
  actToast(`${project}: ${newerText(l, c)}`, [{
    label: "Show it", run: () => {
      if (r === root && tabUp()) { void choose(to, before); return; }
      place(r, to, null, "");
      host.openTab(project, r);
    },
  }], 20_000);
}

function failed(why: string): void {
  fault = why;
  dlog("warn", `atlas: ${why}`);
  host.render();
}

async function choose(p: AtlasPick | null, b: string | null): Promise<void> {
  if (!list) return;
  pick = p;
  told = Date.now();
  before = settleBefore(list, p?.dir ?? null, b);
  await show();
}

async function show(again = false): Promise<void> {
  const mine = ++opens;
  fault = "";   // of the choice before this one
  host.render();
  const l = list, p = pick, r = root;
  if (!l || !p) { drop(); host.render(); return; }
  keepShown(r, p.checkout);
  void findTask(p.checkout, mine);
  const c = captureAt(l, p.dir);
  if (!c || c.error) { drop(); host.render(); return; }
  const key = shownKey(l, c.dir, before);
  if (shown?.key === key && !again) return;
  try {
    const url = await invoke<string>("atlas_open", { dir: r, atlas: c.dir, before, outside: false });
    if (mine !== opens) { close(url); return; }
    // The old one stays on screen until the new one is there; about:blank in between could win the race.
    if (shown) close(shown.url);
    shown = { url, key, origin: new URL(url).origin, heard: false, ready: false, silent: false, at: hash };
    navigate();
  } catch (e) {
    if (mine !== opens) return;
    drop();
    failed(`${e}`);
    return;
  }
  host.render();
}

async function findTask(checkout: string, mine: number): Promise<void> {
  const t = atlasTask(await discoverTasks(checkout, root, true));
  if (mine !== opens) return;
  found = { checkout, task: t };
  host.render();
}

// `replace`, not `src`: a history entry of its own would let the browser's Back leave this capture.
const SILENT_MS = 10_000;
let silence: number | undefined;
function navigate(): void {
  const s = shown!;
  going = true;
  Object.assign(s, { at: hash, heard: false, ready: false, silent: false });
  clearTimeout(silence);
  silence = window.setTimeout(() => { if (s === shown && !s.heard) { s.silent = true; dlog("warn", "atlas: the viewer said nothing"); host.render(); } }, SILENT_MS);
  frame().contentWindow?.location.replace(frameUrl(s.url, theme(), hash));
}
const close = (url: string) => { void invoke("atlas_close", { url }).catch((e) => dlog("warn", `atlas: close: ${e}`)); };
function drop(): void {
  if (!shown) return;
  close(shown.url);
  shown = null; views = null; want = null;
  clearTimeout(silence);
  frame().classList.remove("in");
  frame().contentWindow?.location.replace("about:blank");
}

// The emptied frame is ours to read; the viewer's origin is not, and the browser says so by throwing.
function blank(): boolean {
  try { return frame().contentWindow?.location.href === "about:blank"; } catch { return false; }
}

const theme = (): "light" | "dark" => getComputedStyle(document.documentElement).colorScheme === "light" ? "light" : "dark";

// ---------- painting ----------
// A control that held the focus gets it back: the header's are drawn again while somebody uses them.
const KEEP = ["data-atlview", "data-atlpop", "data-atlact"];
const painted = new Map<string, string>();
function paint(id: string, html: string): boolean {
  if (painted.get(id) === html) return false;
  painted.set(id, html);
  const box = $(id), a = document.activeElement;
  const attr = a && box.contains(a) ? KEEP.find((k) => a.hasAttribute(k)) : undefined, val = attr && a!.getAttribute(attr);
  box.innerHTML = html;
  if (attr) box.querySelector<HTMLElement>(`[${attr}="${val}"]`)?.focus({ preventScroll: true });
  return true;
}

const taskNow = (): AtlasTask | null => { const t = task(); return t && { cmd: execCmd(t), blocked: t.blocked, other: otherCommand(t) }; };
/** For a brief: only a command that captures. */
const captureCmd = (): string | null => { const t = taskNow(); return t && !t.other ? t.cmd : null; };
function runNow(): CaptureRun | null {
  const t = task();
  if (t && otherCommand(t)) return null;   // its panes are something else's
  const made = list?.captures.find((c) => c.checkout === pick?.checkout && c.name === ".out" && !c.error)?.capturedAt;
  return pick && captureRun(sessions.values(), pick.checkout, !!t && isUnderway(t.id, pick.checkout), Date.parse(made ?? "") || 0);
}
const busy = (run: CaptureRun | null): boolean => !!run && run.state !== "failed";
const barNow = (): AtlasBar | null => list && pick && { list, pick, before, task: taskNow(), run: runNow() };

/** From the dashboard's own pass, while the tab is up. Reads nothing. */
export function paintAtlas(): void {
  const b = barNow(), n = noteNow(b);
  $("atlasNote").hidden = !n;
  frame().hidden = !shown;
  frame().inert = !!n;
  if (n) {
    $("atlasNote").dataset.kind = n.kind;
    paint("atlasSay", atlasNoteHtml(n));
    if (n.kind !== "reading") draw();
  }
  paintViews(n ? null : views);
  paintCap(b);
  fitHead();
  tick(b?.run ?? null);
}

function paintViews(s: ViewerState | null): void {
  $("atlasViews").hidden = !s;
  if (!s) return;
  const box = $("atlasViewList"), drawn = paint("atlasViewList", atlasViewsHtml(s)), tip = comparingTip(s);
  if (tip) box.querySelector<HTMLElement>("[data-atlview=changes]")?.setAttribute("data-tip", tip);
  if (!drawn) return;
  fitHead();
  slideMark($("atlasViewMark"), box.querySelector<HTMLElement>(".on"));
}

function paintCap(b: AtlasBar | null): void {
  $("atlasCap").hidden = !b;
  if (b && paint("atlasCap", atlasCapHtml(b, popOpen))) writeClock();
}

// What folds when the header has no room for both controls, in this order. Measured, because a branch, an age
// and a second tab decide it as much as the window does. The switch stands in the middle of the pane, or as
// near to it as its neighbours let it.
const FOLDS = ["session", "names", "age", "short", "branch"], GAP = 10;   // short: of the branch
let fitted = "";
function fitHead(): void {
  const head = $("stageHead"), cap = $("atlasCap"), sw = $("atlasViews");
  const now = [head.clientWidth, $("dashNav").offsetWidth, $("dashNav").offsetLeft, sw.hidden, painted.get("atlasViewList"), cap.hidden, painted.get("atlasCap")].join("|");
  if (now === fitted || !tabUp()) return;
  fitted = now;
  const tabs = $("dashNav"), from = tabs.offsetLeft + tabs.offsetWidth + GAP;
  const names = [...sw.querySelectorAll<HTMLElement>(".t")], wide = (e: Element) => (e as HTMLElement).offsetWidth;
  const right = parseFloat(getComputedStyle(head).paddingRight);
  let longest = 0, need = 0, room = 0;
  for (let n = 0; n <= FOLDS.length; n++) {
    head.dataset.fold = FOLDS.slice(0, n).join(" ");
    const seen = names.map(wide).filter((w) => w);
    longest ||= Math.max(0, ...seen);
    // Folded, one name is left. The longest one counts, or going to another view would move the rest.
    need = wide(sw) + (seen.length === 1 ? longest - seen[0] : 0);
    room = head.clientWidth - right - wide(head.querySelector(".st-actions")!) - (cap.hidden ? 0 : wide(cap) + GAP) - from;
    if (need <= room) break;
  }
  sw.style.marginLeft = `${GAP + Math.max(0, Math.min((head.clientWidth - need) / 2 - from, room - need))}px`;
}

// The journey traces itself the first time a project shows it; after that the finished drawing stands there.
const TRACE_MS = 6500;
const traced = new Set<string>();
function draw(): void {
  if (!paint("atlasDraw", atlasDrawing()) || traced.has(root)) return;
  traced.add(root);
  const box = $("atlasDraw");
  box.classList.add("trace");
  window.setTimeout(() => box.classList.remove("trace"), TRACE_MS);
}

// Written beside the markup, or a clock in it would repaint the button every second.
let clock: number | undefined, since = 0;
function tick(run: CaptureRun | null): void {
  const on = run?.state === "running";
  if (on) { since = run.since; writeClock(); }
  if (on && clock === undefined) clock = window.setInterval(() => { if (tabUp()) writeClock(); else tick(null); }, 1000);
  if (!on) { clearInterval(clock); clock = undefined; }
}
function writeClock(): void {
  for (const e of document.querySelectorAll(".atl-clock")) e.textContent = clockText(Date.now() - since);
}

function noteNow(b: AtlasBar | null): AtlasNote | null {
  if (fault) return { kind: "failed", what: fault };
  if (here === false || (list && !pick)) return { kind: "none", name, setup: setupSess() !== null };
  if (!b) return { kind: "reading" };
  const c = captureAt(b.list, b.pick.dir), at = checkoutLabel(checkoutAt(b.list, b.pick.checkout), b.pick.checkout);
  if (c?.error) return { kind: "broken", at, error: c.error };
  if (!c) {
    return b.run?.state === "failed" ? { kind: "stopped", at } : b.run ? { kind: "running", at, pane: b.run.id !== null }
      : { kind: "empty", at, task: b.task };
  }
  return !shown ? { kind: "reading" } : shown.silent ? { kind: "silent" } : null;
}

// ---------- the controls ----------
/** True when the click was the atlas's: one in the header or in the pane. `byKey`: Enter or Space made it. */
export function atlasClick(t: HTMLElement, byKey = false): boolean {
  const view = t.closest<HTMLElement>("[data-atlview]");
  if (view) { toView(view.dataset.atlview, byKey); return true; }
  if (t.closest<HTMLElement>("[data-atlpop]")) { if (popOpen) closeMenu(); else openPop(); return true; }
  const act = t.closest<HTMLElement>("[data-atlact]")?.dataset.atlact;
  if (!act) return false;
  verb(act);
  return true;
}

function verb(act: string): void {
  if (act === "capture") capture();
  else if (act === "pane") { const run = runNow(); if (run?.id) host.setActive(run.id); }
  else if (act === "history") host.openGraph(root, name);
  else if (act === "agent") void update();
  else if (act === "browser") void outside();
  else if (act === "reload") { void read(true); void seek(); }
  else if (act === "setup") void setup(name, root);
  else if (act === "setup-pane") { const s = setupSess(); if (s) host.setActive(s.id); }
  else if (act === "never") never();
}

/** The switch: the thumb moves at once, the viewer's own `state` confirms it, and its keys work from here on. */
function toView(id: string | undefined, byKey: boolean): void {
  if (!isView(id) || !views || !shown) return;
  views = { ...views, view: id };
  if (shown.ready) say({ type: "set", view: id }); else want = id;
  paintViews(views);
  if (!byKey) frame().focus();
}

function openPop(): void {
  const b = barNow();
  if (!b) return;
  openMenu($("atlasCap"), {
    groups: captureMenu(b), wide: true, owner: "#atlasCap .atl-main",
    onPick: picked, onClose: () => { popOpen = false; paintCap(barNow()); },
  });
  popOpen = true;
  paintCap(b);
}

function picked(id: string): void {
  const i = id.indexOf(":"), what = id.slice(0, i), value = id.slice(i + 1);
  if (what === "do") verb(value);
  else if (what === "with") void choose(pick, value || null);
  else if (list && (what === "show" || what === "new")) void choose(pickOf(list, what, value), before);
}

function never(): void {
  const r = root, project = name;
  host.offer(r, false);
  actToast(`No Atlas tab for ${project} any more. ${chord("K")} “Set up an atlas” brings it back`, [{
    label: "Undo", run: () => { host.offer(r, true); if (dashMirror()?.root === r) host.openTab(project, r); },
  }], 8000);
}

// In the checkout on screen, whatever Settings › Tasks says about the folder: its config, its output.
function capture(): void {
  const t = task(), now = taskNow();
  if (!t || !now || cannotCapture(now) || !pick || !list || busy(runNow())) return;   // two runs would write one folder
  const co = checkoutAt(list, pick.checkout), branch = co?.branch ?? "";
  runRunnable(t, name, { colorKey: root, worktree: co?.isMain === false ? branch : null, branch, discoveredIn: pick.checkout, ownCwd: true, focus: false });
}

// ---------- earlier commits ----------
/** For the commit graph's button. */
export const hasAtlas = (r: string): Promise<boolean> => invoke<boolean>("atlas_here", { dir: r }).catch(() => false);

const pastOf = (r: string): Promise<AtlasPast[]> => invoke<AtlasPast[]>("atlas_past", { dir: r }).catch((e) => { dlog("warn", `atlas: ${e}`); return []; });
export const capturedCommits = (r: string): Promise<Map<string, string>> => pastOf(r).then(capturedTips);

/** The graph's Atlas button: what of this commit can be captured, in the checkout whose config that needs. */
let asks = 0;
export async function openHistory(from: HTMLElement, r: string, project: string, c: GraphCommit, range: GraphRange | null = null): Promise<void> {
  if (menuOpen()) { closeMenu(); return; }
  const mine = ++asks;
  const l = await invoke<AtlasList>("atlas_list", { dir: r, at: null }).catch((e) => { toast(`The atlas could not be read: ${e}`); return null; });
  if (!l) return;
  const can = l.checkouts.filter((x) => x.config), on = r === root ? pick : left.get(r)?.pick;
  const co = can.find((x) => x.path === on?.checkout) ?? can.find((x) => x.isMain) ?? can[0];
  const main = l.checkouts.find((x) => x.isMain)?.branch, base = main && main !== "(detached)" ? main : null;
  const [t, against, past] = await Promise.all([
    co ? discoverTasks(co.path, r, true).then(atlasTask) : null,
    base && c.refs ? invoke<string | null>("git_base", { workdir: r, branch: base, sha: c.sha }).catch(() => base) : base,
    pastOf(r),
  ]);
  // The strip is drawn again with every page of commits, emptied when the graph closes, and may be about others by now.
  const at = from.isConnected ? from : document.querySelector<HTMLElement>(`#graphDetail [data-gatlas="${from.dataset.gatlas}"]`);
  if (mine !== asks || !at) return;
  const branch = co?.branch ?? "";
  const busyNow = co && busy(captureRun(sessions.values(), co.path, !!t && isUnderway(t.id, co.path)));
  const why = !co ? "No checkout has an atlas/atlas.config.mjs" : busyNow ? `A capture is running in ${checkoutLabel(co, co.path)}` : noHistory(t);
  const now = range ? [rangeRun(range)] : historyRuns(c, against, co ? checkoutLabel(co, co.path) : "the checkout");
  const known = knownRuns(now, c, range, past), runs = [...known, ...now];
  openMenu(at, {
    groups: historyMenu(now, why, known), wide: true, owner: ".gatl",
    onPick: (id) => {
      const run = runs.find((x) => x.id === id);
      if (!run || !co || !t) return;
      runRunnable(t, project, { colorKey: r, worktree: co.isMain ? null : branch, branch, discoveredIn: co.path, ownCwd: true, focus: false, args: run.args, shows: run.shows });
      toast(known.includes(run) ? `${run.label}: the atlas shows it in a moment` : `${run.label}: capturing in a pane. The atlas shows it when it is done`);
    },
  });
}

/** A run from the graph ended: its two captures are what the atlas shows from here on. */
async function historyEnded(s: Sess): Promise<void> {
  const run = s.run!, r = s.colorKey;
  const l = await invoke<AtlasList>("atlas_list", { dir: r, at: run.root }).catch(() => null);
  const got = l && historyMade(l, l.at ?? run.root, run.shows!, run.startedAt);
  if (!got) {
    actToast(`${s.project}: the capture ended without a comparison`, sessions.has(s.id) ? [{ label: "Show what went wrong", run: () => host.setActive(s.id) }] : []);
    if (r === root && looked) void read();
    return;
  }
  const what = `${captureLabel(l, got.c)} compared with ${captureLabel(l, got.before)}`;
  const go = () => { place(r, { checkout: got.c.checkout, dir: got.c.dir }, got.before.dir, "#changes"); host.openTab(s.project, r); };
  if (r === root && tabUp()) go(); else actToast(`${s.project}: ${what}`, [{ label: "Show in atlas", run: go }], 30_000);
}

async function update(): Promise<void> {
  if (pick && list) await startHere(updateBrief({ list, pick, cmd: captureCmd() }));
}

async function startHere(text: string): Promise<void> {
  const co = checkoutAt(list!, pick!.checkout), branch = co?.branch ?? "";
  await start(name, pick!.checkout, text, { colorKey: root, worktree: co?.isMain === false ? branch : null, branch });
}

// Asked first: the wish comes out of the frame, and a session is more than a click in there should start.
const NAMED = 12;
async function addPages(screen: string, pages: string[]): Promise<void> {
  if (!pick || !list || asking()) return;
  const at = pick, r = root, n = countText(pages.length, "page");
  const more = pages.length > NAMED ? `\nand ${pages.length - NAMED} more` : "";
  const ok = await ask(`${pages.slice(0, NAMED).join("\n")}${more}\n\nAn agent opens in ${checkoutLabel(checkoutAt(list, at.checkout), at.checkout)} with a brief typed in: put ${pages.length === 1 ? "it" : "them"} into the atlas's config and capture again. You read it and send it.`,
    { title: `Add ${n} to the atlas?`, okLabel: "Open the agent" });
  if (!ok) return;
  if (r !== root || at !== pick || !list) { toast("The atlas on screen changed meanwhile. Try again"); return; }
  await startHere(addBrief({ screen, pages, cmd: captureCmd() }));
}

// Typed, never sent: the two places Episko presses Enter stay two (CLAUDE.md).
async function start(project: string, dir: string, text: string, opts: Parameters<AtlasHost["launch"]>[2]): Promise<string | null> {
  const sid = await host.launch(project, dir, opts);
  if (typeof sid !== "string") return null;   // the launch already toasted
  host.prefill(sid, text);
  toast("Started and prefilled. Read it, then press Enter");
  return sid;
}

async function outside(): Promise<void> {
  if (!pick?.dir) return;
  try { await openUrl(await invoke<string>("atlas_open", { dir: root, atlas: pick.dir, before, outside: true }) + hash); }
  catch (e) { toast(`Could not open it: ${e}`); }
}

function setupSess(): Sess | null {
  const s = sessions.get(setups.get(root) ?? "");
  return s && !isExited(s) ? s : null;
}
async function setup(project: string, r: string): Promise<void> {
  const sid = await start(project, r, setupBrief(), { colorKey: r });
  if (sid) setups.set(r, sid);
}

/** ⌘K's way in: a project that has an atlas opens it, any other gets an agent with a brief. Either way the
 *  tab is back for a project that had said it wants none. */
export async function setupAtlas(project: string, r: string): Promise<void> {
  if (!atlasOffered(projPrefs, r)) host.offer(r, true);
  if (await invoke<boolean>("atlas_here", { dir: r }).catch(() => false)) {
    host.openTab(project, r);
    toast("This project has an atlas already");
    return;
  }
  await setup(project, r);
}

/** A task's pane ended: a capture, whoever started it, may have written a new atlas. */
export function atlasRunEnded(s: Sess): void {
  if (!isAtlasRun(s.run?.id)) return;
  if (s.run?.shows) { void historyEnded(s); if (s.colorKey === root) void seek(); return; }
  if (s.colorKey !== root) return;
  void seek();
  if (looked) void read();
}

/** An agent's turn ended: it may have captured in a shell of its own, which is no task of ours. Only while
 *  somebody looks at the tab, since reading asks git; the next look reads anyway. */
export function atlasTurnEnded(s: Sess): void {
  if (s.colorKey === root && tabUp()) lookAtlas();
}

// ---------- what an agent offers (docs/mcp.md § Showing something in the atlas) ----------
/** `show_in_atlas`: puts the place on the session's button and opens nothing. */
export async function offerShow(s: Sess, dir: string, raw: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const no = (text: string) => ({ text, isError: true });
  const a = showArgs(raw);
  if (typeof a === "string") return no(a);
  const l = await invoke<AtlasList>("atlas_list", { dir: s.colorKey, at: dir });
  const mine = captureFor(l, dir);
  if (!mine) return no("This project has no capture that can be shown. Make one first: the project's `atlas` task, or `atlas capture`.");
  const named = a.capture ? captureNamed(l, a.capture, mine.c.checkout) : mine.c;
  if (typeof named === "string") return no(named);
  // One it asked for by name is no surprise to it.
  const got = { c: named, own: mine.own || !!a.capture };
  const at = showPlace(await invoke<AtlasNames>("atlas_index", { dir: s.colorKey, atlas: got.c.dir }), a);
  if (typeof at === "string") return no(at);
  const other = a.against ? captureNamed(l, a.against, got.c.checkout) : null;
  if (typeof other === "string") return no(other);
  if (other?.dir === got.c.dir) return no("That is the capture itself. Name an earlier one in `compare_with`.");
  const was = other?.dir ?? showBefore(l, got.c);
  if (a.view === "changes" && !was) return no("There is no earlier capture to compare with. Run `atlas capture --since <commit>`, which captures both, or show the screen itself.");
  const show: AtlasShow = { note: a.note, dir: got.c.dir, checkout: got.c.checkout, before: a.view === "changes" ? was : null, seen: false, ...at };
  if (!sessions.has(s.id)) return no("This session is not open in Episko any more.");
  s.atlasShows = withShow(s.atlasShows ?? [], show);
  actToast(`${s.project}: ${show.note}`, [{ label: "Show in atlas", run: () => openShow(s, show) }]);
  host.render();
  return { text: shownText(l, got, show), isError: false };
}

/** The button of a session that was offered something: straight there, or a choice of several. */
export function openShows(sid: string, from?: HTMLElement): void {
  const s = sessions.get(sid), all = s?.atlasShows ?? [];
  if (!s || !all.length) return;
  if (!from || all.length === 1) { openShow(s, all.find((x) => !x.seen) ?? all[0]); return; }
  if (menuOpen()) { closeMenu(); return; }   // its own: a press on the button has closed any other
  openMenu(from, { groups: showsMenu(all), wide: true, owner: "#btnShown", onPick: (id) => { const x = all[+id]; if (x) openShow(s, x); } });
}

/** What the atlas of `r` shows on the next look. */
function place(r: string, to: AtlasPick, was: string | null, at: string): void {
  if (r !== root) { left.set(r, { here: true, pick: to, before: was, told: Date.now(), hash: at }); return; }
  // Another capture loads the viewer anew, and the old one must not say where it stands meanwhile. No key:
  // loaded anew even if that capture is gone.
  if (shown && (pick?.dir !== to.dir || before !== was)) Object.assign(shown, { ready: false, key: "" });
  here = true; pick = to; before = was; told = Date.now();
  goAtlas(at);
}

function openShow(s: Sess, x: AtlasShow): void {
  const r = s.colorKey;
  x.seen = true;
  place(r, { checkout: x.checkout, dir: x.dir }, x.before ?? (r === root ? before : left.get(r)?.before ?? null), x.hash);
  host.openTab(s.project, r);
  actToast(x.note, sessions.has(s.id) ? [{ label: "Back to the session", run: () => host.setActive(s.id) }] : [], 12_000);
}

/** The stage header's button, on the session's own stage only. */
export function paintShown(s: Sess | null): void {
  const b = $("btnShown"), all = s?.atlasShows ?? [];
  b.hidden = !all.length;
  if (!all.length) return;
  const html = `${icon("map", "solo")}<span class="t">${esc(all[0].note)}</span>${all.length > 1 ? `<span class="n">${all.length}</span>` : ""}`;
  if (painted.get("btnShown") !== html) { painted.set("btnShown", html); b.innerHTML = html; }
  b.classList.toggle("new", all.some((x) => !x.seen));
  b.title = all.length > 1 ? `${all.length} places in the atlas this agent wants to show you` : `Show in the atlas: ${all[0].what}`;
}

// ---------- the frame ----------
/** Back/forward's way to a place in the viewer. */
export function goAtlas(to: string): void {
  clearTimeout(resting);
  hash = rested = to;   // at once: the pass that records the place must see the one we go to
  if (shown?.ready) say({ type: "go", hash: to || "#map" });
}
function say(m: object): void {
  if (shown) frame().contentWindow?.postMessage({ atlas: 1, ...m }, shown.origin);
}

// Leafing from screen to screen is a step where it rests; everything else is one at once.
function stoodAt(to: string): void {
  if (to === hash) return;
  hash = to;
  clearTimeout(resting);
  const settle = () => { rested = hash; host.render(); };   // the pass records the step
  if (leafing(rested, to)) resting = window.setTimeout(settle, REST_MS); else settle();
}

/** Episko's own colours and fonts, by the viewer's names for them. */
function lookNow(): object {
  const probe = $("atlasProbe"), css = getComputedStyle(probe);
  const tokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(LOOK_COLORS)) {
    probe.style.color = `var(${v})`;
    tokens[k] = plainColor(css.color);
  }
  for (const k of ["font", "mono"]) tokens[k] = css.getPropertyValue(k === "font" ? "--font-ui" : "--font-mono").trim();
  return { type: "look", theme: theme(), tokens };
}
let lookSent = "";
function look(): void {
  if (!shown?.heard || !tabUp()) return;   // over another project's session the accent is that one's
  const m = lookNow(), s = JSON.stringify(m);
  if (s === lookSent) return;
  lookSent = s;
  say(m);
}

function heard(m: NonNullable<ReturnType<typeof viewerMsg>>): void {
  const s = shown!;
  switch (m.type) {
    case "listening":
      s.heard = true; s.silent = false;
      clearTimeout(silence);
      lookSent = "";   // a new page has none yet; with another tab up it gets it on the next look here
      look();
      frame().classList.add("in");
      host.render();
      break;
    case "ready":
      s.ready = true;
      if (hash !== s.at) goAtlas(hash);   // Back was pressed while it loaded
      if (want) { say({ type: "set", view: want }); want = null; }
      break;
    case "state": views = want ? { ...m.state, view: want } : m.state; if (tabUp() && !noteNow(barNow())) paintViews(views); break;
    case "hash": if (s.ready) stoodAt(m.hash); break;
    case "ask":
      if (m.what === "add") { void addPages(m.screen, m.pages); break; }
      $("atlasCap").querySelector<HTMLElement>(".atl-main")?.focus(); openPop(); break;   // the menu's keys are ours
    case "press": pressed(); break;
    case "step": host.goNav(m.dir); break;
    // As if pressed here: every listener on the window sees it, the capture-phase ones too.
    case "key": frame().dispatchEvent(new KeyboardEvent("keydown", { ...m.init, bubbles: true, cancelable: true })); break;
  }
}
function pressed(): void { closeMenu(); host.closeMenus(); }

// `/` finds a screen from anywhere on the tab, as it does inside the viewer.
function findKey(e: KeyboardEvent): void {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || !shown?.ready || !tabUp() || menuOpen()) return;
  const a = document.activeElement;
  if (a && a !== document.body && !a.closest("#stageHead, #dashAtlas")) return;   // a dialog or a field has it
  e.preventDefault();
  frame().focus();
  say({ type: "do", act: "find" });
}

export function wireAtlas(): void {
  window.addEventListener("message", (e) => {
    if (!shown || e.source !== frame().contentWindow || e.origin !== shown.origin) return;
    const m = viewerMsg(e.data);
    if (m) heard(m);
  });
  // The browser's Back inside the frame can reach a document of an address that is closed by now.
  frame().addEventListener("load", () => {
    if (blank()) return;
    if (going) going = false;
    else if (shown) navigate();
  });
  // `press` says it too, but a captured page inside the viewer runs no script and can say nothing.
  window.addEventListener("blur", () => { if (document.activeElement === frame()) pressed(); });
  window.addEventListener("keydown", findKey);
  // The project's accent and the effects' classes are written on <html>, and nothing announces either.
  new MutationObserver(() => look()).observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
  new ResizeObserver(() => slideMark($("atlasViewMark"), $("atlasViewList").querySelector<HTMLElement>(".on"), false)).observe($("atlasViewList"));
  // Neither is changed by what folds, so this cannot chase itself.
  const room = new ResizeObserver(fitHead);
  room.observe($("stageHead"));
  room.observe($("dashNav"));
}
