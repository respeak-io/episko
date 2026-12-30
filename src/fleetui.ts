// The fleet screen: the pane, its reads and its delegated clicks. ./fleet owns the rules and
// ./fleetview the markup. It is the home stage, reached from the Episko logo. See docs/dashboard.md.

import { invoke } from "@tauri-apps/api/core";
import { $, clearStageBadges, holdMaintPlace, setHeadPath, tabRowKeys, takeStage } from "./dom";
import { fitHeadTabs } from "./headtabs";
import { dlog } from "./debug";
import { openExternal, refreshDirtyStates, rosterReady } from "./mirror";
import { basename, fmtDay, fmtDayLong, fmtMb, relTime } from "./format";
import { projectCost } from "./dash";
import {
  FLEET_RANGES, fleetCards, fleetSections, fleetSorted, fleetTally, needsSplit,
  type FleetCard, type FleetSection, type FleetSort, type NeedKind,
} from "./fleet";
import {
  fleetBodyHtml, fleetHeadHtml, fleetTopHtml,
  type FleetExtra, type FleetLayout, type FleetModel, type FleetResume, type FleetRow,
  type FleetSpendRow, type FleetUsage, type FleetView, type FleetViewKind,
} from "./fleetview";
import {
  addCoverCaps, cardsShown, clampMaint, comingUp, facetCells, findings, hostRead, hostRows, hostSummary, pastCells, prodChecks, projectBand, projectPicks, rankMaint, sweepRows, sweepTitle,
  sessionGate, sessionKey, sessionLines, sessionPlan, sessionText, sessionTip,
  tabExtras, tabFindings, tabModel, weekDigest,
  type BoardId, type Cell, type Door, type Finding, type MaintInput, type MaintTab, type SessionLaunch, type SessionsStarted, type TabProject, type WeekPairIn,
} from "./maint";
import { findSource, type Facet, type MaintCap } from "./maintsources";
import {
  askingFor, fleetCheckedAt, fleetProgress, fleetScanning, maintAny, maintInput, maintOf, maintOn, maintPrefs, maintStale, maintSnap, maintWeek,
  projectProgress, scanFleet, shownSweep, SWEEP_SOURCE, sweeps, thumbsFor, type SweepRun,
} from "./maintscan";
import { maintOfferHtml } from "./maintoffer";
import { progressText, readingNow, readingSub } from "./maintbadge";
import { maintClick, maintChip, maintEarlier, maintKey, maintAdv, maintPicked, quietOpen, type MaintHost, type PickRow } from "./maintui";
import type { Place } from "./nav";
import {
  MAINT_SUBS, maintBodyHtml, maintTilesHtml, maintWhenHtml, type MaintCard, type MaintSession, type MaintSub, type MaintSweepView, type MaintView, type ProdAsks,
} from "./maintview";
import {
  realProjects, attnPending, checkoutBusy, fleetSession, needsYouSessions, orderedSessions, reactorState, urgencyRank, type ProjGroup,
} from "./grouping";
import { iconFor } from "./icons";
import { ghReadsAs } from "./ghwork";
import type { HistEntry } from "./history";
import { forecast5h, forecast7d, hasH5Window } from "./rl";
import { extWorking, GCLASS, GLYPH } from "./sidebarview";
import {
  accentFor, activeId, dirtyByFolder, dormants, externals, fleetMirror, ghAccountFor, ghLogins, projGroups, proposals, sessions,
  procWatch, setActiveId, setMirror, termEngine, whereAnswering, whereQueued, worktreesByRepo,
} from "./state";
import type { TrailCommit } from "./trail";
import { isAgent, phaseText, ptyGone, statusKey, type ExtSession, type Sess, type WtHead } from "./types";
import {
  dayDetail, dayTotal, modelSeries, peerUsage, tokenDays, uDkey, uModels, usage, usageWindow, uSum, type UDay,
} from "./usage";
import { idsNamed, teamNow } from "./synclink";
import { tokenScanning } from "./usageview"; // the transcript scan's own flag, ./usagedlg drives it
import { killProc, leftProject, procSnapshot } from "./serversui";
import { cpuText, type LeftBehind } from "./servers";
import { loadCount, loadHeat, loadProjects, loadSlots, slotFigures, type LoadProject } from "./fleetload";

// What this pane does but does not own; one host object rather than six setters, so nothing
// here imports main.ts or ./panes (the DashHost precedent).
export interface FleetHost {
  openMaintSetup: () => void;
  setActive: (id: string) => void;
  closeSession: (id: string) => void;
  openDashboard: (project: string, path: string, tab?: "today" | "maint", door?: Door) => void;
  // Launch an agent and type `text` into it with no newline: a person reads it and presses Enter.
  prefill: (project: string, path: string, text: string) => void;
  session: (label: string, rows: SessionLaunch[], notes?: readonly string[]) => Promise<SessionsStarted>;
  // A shell with `cmd` typed in and never sent, as the dashboard's.
  terminal: (project: string, path: string, cmd: string) => void;
  openSettings: (section: string, row?: string) => void; // Maintenance's doors to Settings › Maintenance
  pickAccount: (at: HTMLElement, root: string, then: () => void) => void; // a Coverage row's account picker
  findDeploys: (roots: string[] | null) => void; // ./actions' proposeDeploys, or null to stop every one
  openUsage: () => void;
  openHistory: () => void;
  openFleetAgent: () => void;
  // The machine-wide token scan. It lives behind the Usage window, which is where it used to
  // be triggered from — so until one was opened, this screen's token half was blank.
  refreshUsage: () => void;
  renderAll: () => void;
}
let host: FleetHost = {
  setActive: () => {}, closeSession: () => {}, openDashboard: () => {}, openFleetAgent: () => {},
  prefill: () => {}, openMaintSetup: () => {}, session: async () => ({ started: [], failed: [] }), terminal: () => {}, openSettings: () => {}, pickAccount: () => {}, findDeploys: () => {},
  openUsage: () => {}, openHistory: () => {}, refreshUsage: () => {}, renderAll: () => {},
};
export function setFleetHost(h: FleetHost) { host = h; }

const HIST_LIMIT = 400;  // the machine-global transcript scan, as ./dashboard reads it
// This screen is the home stage, so it is arrived at on every session close and every step
// out of a mirror. A return home is not a refresh: inside this window the reads are skipped.
const FLEET_FRESH_MS = 15_000;
const COST_ROWS = 6;     // the view caps nothing; the costliest few are the whole point

// ---------- preferences ----------
const SORTS: FleetSort[] = ["attention", "recent", "name"];
const storedSort = localStorage.getItem("cc-fleet-sort");
export let fleetSort: FleetSort = SORTS.includes(storedSort as FleetSort) ? storedSort as FleetSort : "attention";
export function setFleetSort(s: FleetSort) {
  fleetSort = SORTS.includes(s) ? s : "attention";
  localStorage.setItem("cc-fleet-sort", fleetSort);
  renderFleet();
}
const storedLayout = localStorage.getItem("cc-fleet-layout");
export let fleetLayout: FleetLayout = storedLayout === "list" ? "list" : "cards";
export function setFleetLayout(l: FleetLayout) {
  fleetLayout = l === "list" ? "list" : "cards";
  localStorage.setItem("cc-fleet-layout", fleetLayout);
  renderFleet();
}
// Off by default: the switch is new, and a fleet that reshuffles itself on upgrade is a bug
// report. The sidebar's groups are the only source, so it is offered only once one exists.
export let fleetGroup: boolean = localStorage.getItem("cc-fleet-group") === "1";
export function setFleetGroup(on: boolean) {
  fleetGroup = on;
  localStorage.setItem("cc-fleet-group", on ? "1" : "0");
  renderFleet();
}
// One window for every figure on the screen, so "last 7 days" means one thing across it.
const storedRange = Number(localStorage.getItem("cc-fleet-range"));
export let fleetRange: number = FLEET_RANGES.includes(storedRange as 7 | 14 | 30) ? storedRange : 7;
export function setFleetRange(n: number) {
  if (!FLEET_RANGES.includes(n as 7 | 14 | 30) || n === fleetRange) return;
  fleetRange = n;
  localStorage.setItem("cc-fleet-range", String(n));
  void loadFleet();   // the commit scan is the range's, so it is re-read rather than re-sliced
}
// Activity by default: a home stage that reshuffles itself on upgrade is a bug report. Choosing the
// view is the ask, and so is a boot that lands on it (`maintOnBoot`, docs/maintenance.md).
export let fleetView: FleetViewKind = localStorage.getItem("cc-fleet-view") === "maint" && maintAny() ? "maint" : "activity";
// The view with nothing switched on is the offer, and asks nobody anything.
const onMaint = () => fleetView === "maint" && maintAny();
export function setFleetView(v: FleetViewKind) {
  fleetView = v === "maint" ? "maint" : "activity";
  acted();
  localStorage.setItem("cc-fleet-view", fleetView);
  if (onMaint()) checkStale();
  renderFleet();
  host.renderAll();   // the pass is what records the switch for back/forward
}
const maintRoots = () => [...new Set(realProjects().map((p) => p.repoRoot ?? p.path))].filter(maintOn);

/** main.ts, once, after the boot picked its stage: Maintenance on screen re-reads what is older than the window.
 *  Not from `openFleet`, which every exit from the stage runs too. */
export function maintOnBoot(): void {
  if (onMaint() && fleetMirror()) checkStale();
}
/** Maintenance was switched somewhere. With nothing left on, home is what there is to see and not the offer. */
export function fleetMaintSwitched(on: boolean): void {
  if (!maintAny()) fleetView = "activity";
  else if (on && onMaint() && fleetMirror()) checkStale();
}
/** A look at the view reads only the projects older than the window, so a project's tab just read is not read twice. */
function checkStale(): void {
  if (fleetScanning) return;
  const now = Date.now(), stale = maintRoots().filter((r) => maintStale(r, now));
  if (stale.length) void scanFleet(stale, false);
}
// Which part of Maintenance is up, and the project a cell narrowed it to. Module state, not a
// `mirror` field, so no mirror read site changes; back/forward reads it as `fleetPlace` (docs/maintenance.md).
let maintSub: MaintSub = "overview";
let maintFilter: string | null = null;
// A project removed since its cell was clicked narrows to nothing, so its filter lapses everywhere.
const liveFilter = () => maintFilter !== null && maintRoots().includes(maintFilter) ? maintFilter : null;
function setMaintTab(sub: MaintSub, root?: string | null, board?: BoardId | null): void {
  acted();
  maintSub = sub;
  if (root !== undefined) maintFilter = root;
  if (sub === "overview") maintFilter = null; // the cards are every project's or nothing
  renderFleet();
  host.renderAll();   // records the tab for back/forward; the paint above is what the scroll needs
  if (board === undefined) return;
  // Painted above, so the board is there to scroll to; a board this project has none of lands on the tab's top.
  // Focus follows, since the repaint took the focused line with it. Scoped: the dashboard draws the same ids.
  const body = $("fleetBody"), at = board && body.querySelector<HTMLElement>(`#mtb-${board}`);
  (at || body.querySelector(".mt-tabs"))?.scrollIntoView({ block: "start" });
  (at || body.querySelector<HTMLElement>(".mt-pick"))?.focus({ preventScroll: true });
}
function checkFleet(force: boolean): void { void scanFleet(maintRoots(), force); }
/** A dashboard's "all projects": Maintenance on that tab, narrowed to the project it came from, so
 *  the picker is one click from every project. Choosing it is the ask. */
export function showFleetMaint(sub: MaintSub, root: string | null = null): void {
  maintSub = sub;
  maintFilter = sub === "overview" ? null : root;
  setFleetView("maint");
}

// ---------- back/forward's place (./nav) ----------
/** Where on this screen the stage is: what main.ts's `here()` records. */
export function fleetPlace(): Place {
  if (fleetView !== "maint") return { tab: "activity" };
  const only = liveFilter();
  return only ? { tab: "maint", sub: maintSub, only } : { tab: "maint", sub: maintSub };
}
/** A narrowed place is dead once its project is: Back skips it, as it skips a closed session. */
export const fleetPlaceLive = (at?: Place): boolean => !at?.only || maintRoots().includes(at.only);
/** Back/forward's way in. A step within this screen only moves the place, so ✕ keeps the
 *  session it leads back to; `openFleet` would take that from the null `activeId`. */
export function openFleetAt(at?: Place): void {
  if (at?.tab === "maint") {
    maintSub = MAINT_SUBS.includes(at.sub as MaintSub) ? at.sub as MaintSub : "overview";
    maintFilter = maintSub === "overview" ? null : at.only ?? null;
  }
  if (at) setFleetView(at.tab === "maint" ? "maint" : "activity");
  if (!fleetMirror()) openFleet();
}

// ---------- what the reads left behind ----------
let commits: TrailCommit[] = [];
let hist: HistEntry[] = [];
let heads = new Map<string, WtHead[]>();
let fetchedAt = 0;
let loading = false;
// Which load owns `loading`. A range change starts a second one over the first, and only the
// newest may clear the flag: an abandoned load that cleared it would take the spinner off a
// screen that is still reading (./dashboard guards the same way, on the root it asked about).
let loadSeq = 0;

async function loadFleet(): Promise<void> {
  const seq = ++loadSeq;
  const roots = [...new Set(realProjects().map((p) => p.repoRoot ?? p.path))];
  const days = fleetRange;
  loading = true;
  renderFleet();
  // `worktree_heads` spawns no git (it reads .git/), so a branch chip per project is a file
  // read each rather than a process each; a folder that is not a repo answers with nothing.
  const [c, h, hd] = await Promise.all([
    invoke<TrailCommit[]>("git_log_days", { roots, days }).catch((e) => {
      dlog("warn", `fleet: commit scan failed: ${e}`);
      return [] as TrailCommit[];
    }),
    invoke<HistEntry[]>("list_session_history", { limit: HIST_LIMIT }).catch((e) => {
      dlog("warn", `fleet: history scan failed: ${e}`);
      return [] as HistEntry[];
    }),
    Promise.all(roots.map(async (r) =>
      [r, await invoke<WtHead[]>("worktree_heads", { dir: r }).catch(() => [] as WtHead[])] as const)),
  ]);
  // A newer load has taken the flag (the range changed mid-flight): it will clear it and paint
  // its own answer, so this one drops its result and leaves `loading` alone.
  if (seq !== loadSeq) return;
  // Cleared BEFORE the stage guard below, or leaving the screen mid-load strands the flag and
  // the fleet says "reading every project…" for the whole of `FLEET_FRESH_MS` on the next open,
  // which short-circuits the reload that would have fixed it.
  loading = false;
  // The stage is the guard, as `root() !== r` is on the dashboard: an answer that outlived
  // the screen must not repaint it, and the next open reloads anyway — `fetchedAt` is left
  // unset here, which is what makes that reload happen rather than read as fresh.
  if (!fleetMirror()) return;
  commits = c;
  hist = h;
  heads = new Map(hd);
  fetchedAt = Date.now();
  renderFleet();
}

// ---------- building the view ----------
// One pass over every project's commits rather than one per card: this runs on renderAll's
// coalesced path. Bucketed by day KEY, so a DST boundary cannot shift a commit a bin over.
function sparks(now: number, days: number): Map<string, number[]> {
  const idx = new Map<string, number>();
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(midnight); d.setDate(d.getDate() - i);
    idx.set(uDkey(d), days - 1 - i);
  }
  const out = new Map<string, number[]>();
  for (const c of commits) {
    const i = idx.get(uDkey(new Date(c.when * 1000)));
    if (i === undefined) continue;
    let bins = out.get(c.root);
    if (!bins) { bins = new Array<number>(days).fill(0); out.set(c.root, bins); }
    bins[i]++;
  }
  return out;
}

// `note` is this module's wording: the view invents no sentence, so a provider with no phase
// says only what it has.
const rowOf = (s: Sess, note: string, since: number): FleetRow => ({
  id: s.id, project: s.project, accent: accentFor(s.colorKey),
  label: s.title || s.branch || "session",
  glyph: GLYPH[statusKey(s)] ?? "○", cls: GCLASS[statusKey(s)] ?? "g-idle",
  note, since,
});
const liveNote = (s: Sess) =>
  s.ctxPct != null ? `${phaseText(s)} · ${Math.round(s.ctxPct)}% ctx` : phaseText(s);

// A session running in somebody else's terminal. There is no phase behind it — the registry
// says working or not and nothing more — so the row invents none, exactly as the sidebar's does.
const extRowOf = (e: ExtSession, project: string): FleetRow => ({
  id: e.session_id, project, accent: accentFor(e.repo_root || e.cwd),
  label: e.name || basename(e.cwd),
  glyph: extWorking(e) ? "●" : "○", cls: extWorking(e) ? "g-work" : "g-idle",
  note: `outside Episko · claude v${e.version}`, since: e.status_updated_at ?? 0,
  ext: true,
});
const extGlyph = (e: ExtSession) => ({
  id: e.session_id, glyph: extWorking(e) ? "●" : "○", cls: extWorking(e) ? "g-work" : "g-idle",
  title: `${e.name || basename(e.cwd)} · running outside Episko`,
});

// Spend is recorded by project NAME, so two roots of one basename sum into one figure that
// cannot be un-merged afterwards. Naming them is what lets the card's tooltip say so.
function sharedNames(projects: ProjGroup[]): string[] {
  const roots = new Map<string, Set<string>>();
  for (const p of projects) {
    let s = roots.get(p.name);
    if (!s) { s = new Set(); roots.set(p.name, s); }
    s.add(p.path);
  }
  return [...roots].filter(([, s]) => s.size > 1).map(([n]) => n);
}

// Tokens come from the token days and money from `cc-usage-detail`, both keyed by the same
// display name, so the mix and the bill on one row are the same model.
function fleetModels(win: UDay[]): FleetModel[] {
  const cost: Record<string, number> = {};
  for (const d of win) {
    for (const [k, v] of Object.entries(dayDetail(d.key)?.models ?? {})) cost[k] = (cost[k] || 0) + v;
  }
  return modelSeries(uModels(win)).map((r) => ({ ...r, cost: cost[r.name] ?? 0 }));
}

// The newest day the ledger holds anything for, whatever the window is. An empty column with
// two months of records behind it is a different answer from one with no records at all.
function lastSpendDay(): string {
  const days = [...new Set([...Object.keys(usage), ...Object.keys(peerUsage)])].filter((k) => dayTotal(k) > 0).sort();
  const last = days[days.length - 1];
  return last ? fmtDay(new Date(last + "T00:00:00").getTime()) : "";
}

function fleetUsage(cards: FleetCard[], win: UDay[], days: number): FleetUsage {
  // One row per NAME, and the figure is taken once rather than summed: `costFor` already
  // merged every card of that basename, so a second row would print the same money twice.
  const byName = new Map<string, FleetSpendRow>();
  for (const c of cards) {
    if (c.spend > 0 && !byName.has(c.name)) byName.set(c.name, { name: c.name, accent: c.accent, spend: c.spend });
  }
  const projects: FleetSpendRow[] = [...byName.values()]
    .sort((a, b) => b.spend - a.spend).slice(0, COST_ROWS);
  return {
    days, spend: uSum(win, (d) => d.cost), today: win[win.length - 1]?.cost ?? 0,
    tokens: uSum(win, (d) => d.tok), cached: uSum(win, (d) => d.u?.cache_read ?? 0),
    daily: win.map((d) => d.cost),
    first: win.length ? fmtDay(new Date(win[0].key + "T00:00:00").getTime()) : "",
    lastSpend: lastSpendDay(),
    models: fleetModels(win), projects,
  };
}

function buildView(now: number): FleetView {
  const load = buildLoad();
  // `realProjects`, not `projectList`: the fleet is one card per project, and the toplevel
  // grouping splits a repo per worktree while `git_log_days` dedupes it back to one root.
  const projects = realProjects();
  const days = fleetRange;
  const win = usageWindow(days);
  const cost = new Map<string, number>();
  const costFor = (name: string): number => {
    let v = cost.get(name);
    if (v === undefined) { v = uSum(win, (d) => projectCost({ [d.key]: dayDetail(d.key) }, d.key, [name, ...idsNamed(name)])); cost.set(name, v); }
    return v;
  };
  // `dirtyByFolder` itself, never `folderDirty`: an unswept folder must read as unread.
  const cards = fleetSorted(fleetCards({
    projects, commits, hist, heads, dirty: dirtyByFolder, costFor, groups: projGroups,
    attnPending, urgency: urgencyRank, days, now,
  }), fleetSort);
  // A store the user emptied leaves the switch with nothing to do, so it falls back to flat
  // rather than drawing one "Top level" heading over the whole fleet.
  const canGroup = projGroups.groups.length > 0;
  const sections: FleetSection[] = fleetGroup && canGroup
    ? fleetSections(cards, projGroups.groups) : [{ name: "", cards }];
  const spark = sparks(now, days);
  const projectOf = new Map(projects.map((p) => [p.path, p.name]));
  const extra: Record<string, FleetExtra> = {};
  for (const p of projects) {
    extra[p.path] = {
      glyphs: [
        ...p.sessions.map((s) => ({
          id: s.id, glyph: GLYPH[statusKey(s)] ?? "○", cls: GCLASS[statusKey(s)] ?? "g-idle",
          title: `${s.title || s.branch || "session"} · ${phaseText(s)}`,
        })),
        ...p.externals.map(extGlyph),
      ],
      spark: spark.get(p.repoRoot ?? p.path) ?? [],
      // The probe is somebody else's (./actions, ./panes, ./mirror); this only reads its store.
      icon: iconFor(p.path),
    };
  }
  const resume: FleetResume[] = [...dormants]
    .sort((a, b) => b.lastActivity - a.lastActivity)
    .map((d) => ({
      path: d.colorKey, name: d.project, accent: accentFor(d.colorKey),
      label: d.title || d.branch || "session", when: d.lastActivity,
    }));
  // `syncAttn` is main.ts's, once a paint: this only reads the set it stamped.
  const waiting = needsYouSessions();
  // Both are "no answer YET", never "an answer is on its way": a reload keeps what is drawn,
  // since `fetchedAt` survives it and `tokenDays` is merged rather than emptied. The head's
  // own line is what says a refresh is running over figures you can already read.
  const firstLoad = loading && !fetchedAt;
  return {
    sections, extra, shared: sharedNames(projects),
    sort: fleetSort, layout: fleetLayout, range: days,
    grouped: fleetGroup && canGroup, canGroup,
    firstLoad, tokenWait: tokenScanning && !tokenDays.length, resumeWait: !rosterReady,
    today: fmtDayLong(now),
    when: loading ? "reading every project…" : fetchedAt ? `refreshed ${relTime(fetchedAt)}` : "",
    tally: fleetTally(cards),
    needsNote: needsSplit(waiting.map((s) => reactorState(s) as NeedKind)),
    needs: waiting.map((s) => rowOf(s, s.attention || phaseText(s), s.attnAt)),
    live: [
      // The fleet session has no sidebar row, so orderedSessions leaves it out; its link heads this list.
      ...[...orderedSessions(), ...[fleetSession()].filter((f) => !!f)].map((s) => rowOf(s, liveNote(s), s.phaseSince)),
      // Ours first: a pane you can drive outranks a terminal you can only look into.
      ...externals.map((e) => extRowOf(e, projectOf.get(e.repo_root || e.cwd) ?? basename(e.cwd))),
    ],
    resume,
    usage: fleetUsage(cards, win, days),
    limits: { h5: hasH5Window() ? forecast5h() : null, d7: forecast7d() },
    team: teamNow(),
    // Settings › Watch what sessions run: with no CPU read, the section has nothing to say.
    load: procWatch === "full" ? { projects: load, count: loadCount(load), open: [...loadOpen] } : null,
  };
}

// ---------- Processes: the servers poll, by project ----------
// Which projects are unfolded; this screen's own, not persisted. `loadAt` is what the tick reads.
const loadOpen = new Set<string>();
let loadAt = new Map<string, number[]>();
function buildLoad(): LoadProject[] {
  const { panes, left } = procSnapshot();
  const paneOf = (sid: string) => {
    const s = sessions.get(sid);
    if (!s || ptyGone(s)) return null; // the poll that drops it is up to 4s away
    return {
      project: s.project, accent: accentFor(s.colorKey), label: s.title || s.branch || s.kind, agent: isAgent(s),
      glyph: GLYPH[statusKey(s)] ?? "○", cls: GCLASS[statusKey(s)] ?? "g-idle",
    };
  };
  const leftOf = (g: LeftBehind) => {
    const s = g.sessionId ? sessions.get(g.sessionId) : undefined;
    return { name: leftProject(g), accent: s ? accentFor(s.colorKey) : (g.root ? accentFor(g.root) : "var(--muted-2)") };
  };
  const out = loadProjects(panes, left, paneOf, leftOf);
  loadAt = loadSlots(out);
  return out;
}

/** The Processes section's figures, written into markup the paint guard keeps; main.ts's 1s tick. */
export function tickFleetLoad(): void {
  if (!fleetMirror() || onMaint()) return;
  const box = document.querySelector<HTMLElement>("#fleetBody .fl-load");
  if (!box) return;
  const { panes, left, cores } = procSnapshot();
  const by = new Map([...panes.flatMap((t) => t.root ? [t.root, ...t.procs] : t.procs), ...left.flatMap((g) => g.procs)]
    .map((p) => [p.pid, p]));
  for (const el of box.querySelectorAll<HTMLElement>("[data-lcpu]")) {
    const f = slotFigures(loadAt.get(el.dataset.lcpu!) ?? [], by, cores);
    el.textContent = f.gone ? "exited" : `${cpuText(f.cpu)} · ${fmtMb(f.mem / 1048576)}`;
    const heat = f.gone ? "" : loadHeat(f.core);
    el.classList.toggle("warm", heat === "warm");
    el.classList.toggle("hot", heat === "hot");
  }
}

// ---------- the Maintenance view: the cache only, never a read ----------
function whereSub(inp: MaintInput): string {
  const f = inp.det?.forge;
  if (!f) return "";
  if (f.kind === "none") return "no remote";
  return [f.host, f.path].filter(Boolean).join("/") || f.kind;
}

// The facets a scan is reading this moment, from the sources holding a slot.
const busyFacets = (live?: ReadonlySet<string>): Facet[] =>
  [...new Set([...live ?? []].flatMap((id) => { const f = findSource(id)?.facet; return f ? [f] : []; }))];

// One card per repo: worktrees collapse to their root, the first project of it naming the card.
function maintProjects(): Map<string, ProjGroup> {
  const byRoot = new Map<string, ProjGroup>();
  for (const p of realProjects()) if (!byRoot.has(p.repoRoot ?? p.path) && maintOn(p.repoRoot ?? p.path)) byRoot.set(p.repoRoot ?? p.path, p);
  return byRoot;
}

// The picker's list, on a click only: every project, with the rows buildMaint counts for the tab badges.
function maintPicks(tab: MaintTab): PickRow[] {
  const now = Date.now(), byRoot = maintProjects(), rows: Finding[] = [];
  for (const root of byRoot.keys()) {
    const inp = maintInput(root);
    if (inp) rows.push(...tabFindings(root, inp, clampMaint(inp.det?.config.thresholds), now));
  }
  return projectPicks(tab, rows, [...byRoot].map(([root, p]) => ({ root, name: p.name })))
    .map((k) => { const p = byRoot.get(k.root)!; return { ...k, accent: p.accent, icon: iconFor(p.path) }; });
}

// The session's sweeps as drawn, from what they left: drawing one asks nothing.
function sweepView(projects: number): MaintSweepView {
  const rowsOf = (s: SweepRun) => s.adv && s.state === "done" ? sweepRows(s.adv, s.facts, s.roots) : [];
  const cur = shownSweep();
  return {
    runs: sweeps.map((s) => ({
      n: s.n, at: s.at, query: s.query, state: s.state, title: s.adv ? sweepTitle(s.adv) : s.query,
      hit: rowsOf(s).filter((r) => r.verdict === "affected").length,
    })),
    cur: cur && { n: cur.n, query: cur.query, state: cur.state, err: cur.err, adv: cur.adv, rows: rowsOf(cur), agents: cur.agents },
    projects, service: findSource(SWEEP_SOURCE)?.label ?? "a public advisory database",
    tiled: termEngine === "embedded",
  };
}

// What Start would make, from the roster this paint already has: Start itself re-plans from fresh
// heads (./maintui), so the bar can under-state a reuse but never launches into a busy checkout.
function sessionView(cards: readonly MaintCard[], nameOf: (root: string) => string, now: number): MaintSession {
  const lines = new Map(cards.flatMap((c) => c.findings.map((f) => [sessionKey(f), f] as const)));
  const picked = [...maintPicked.picked].flatMap((k) => {
    const f = lines.get(k), inp = f && maintInput(f.root);
    return f && inp ? [{ f, inp }] : [];
  });
  const headsOf = (root: string) => worktreesByRepo.get(root) ?? [];
  const plan = sessionPlan(picked, {
    heads: headsOf, plain: (root) => worktreesByRepo.get(root)?.length === 0, earlier: maintEarlier,
    busy: (path, root) => checkoutBusy(path, headsOf(root)), name: nameOf, now,
  });
  const shown = new Set(sessionLines(cardsShown(cards, maintChip)).order);
  const hidden = picked.filter(({ f }) => !shown.has(sessionKey(f))).length;
  return {
    picked: maintPicked.picked, n: picked.length, start: plan.rows.length, text: sessionText(plan, hidden),
    tip: sessionTip(plan, nameOf), why: sessionGate(plan, termEngine === "embedded"),
  };
}

let lastCards: readonly MaintCard[] = []; // the ranked cards as last drawn, which is what a shift-range means

function buildMaint(now: number): MaintView {
  const byRoot = maintProjects();
  const cards: MaintCard[] = [], read: { root: string; inp: MaintInput }[] = [];
  const seen: TabProject[] = [];
  const hosted: { path: string; hosts: string[]; prod?: Cell; read: boolean; allowed: boolean }[] = [];
  let prodProjects = 0, prodChecking = false;
  const prodEach: Record<string, ProdAsks> = {};
  const sees = new Set<MaintCap>(), blind = new Set<MaintCap>();
  // Once anything was checked, a root nobody read (added since, or forgotten on an account
  // switch) is an unread card: leaving it out would let the all-clear speak for it.
  const asked = fleetCheckedAt > 0 || [...byRoot.keys()].some((r) => maintOf(r));
  for (const [root, p] of byRoot) {
    // Not asked this session: the last finished scan's card, muted and as of then (docs/maintenance.md).
    const e = maintOf(root), snap = e ? undefined : maintSnap(root);
    const inp = maintInput(root) ?? (asked || snap ? { det: null, reports: {}, skip: [] } : null);
    if (!inp) continue;
    const th = clampMaint(inp.det?.config.thresholds);
    const cells = snap ? pastCells(snap, now) : facetCells(inp, th, now);
    addCoverCaps(inp, sees, blind);
    read.push({ root, inp });
    const ticked = hostSummary(inp, th, now);
    hosted.push({ path: root, hosts: inp.det?.deploy?.host ? [inp.det.deploy.host] : [], prod: cells.find((c) => c.facet === "prod"), read: hostRead(inp), allowed: (inp.hosts ?? []).includes(inp.det?.deploy?.host ?? "") });
    const prod = prodChecks(inp);
    if (prod.length) { prodProjects++; prodChecking ||= askingFor(root, prod); }
    if (prod.length) prodEach[root] = { sources: prod, hosts: ticked?.allowed ? [ticked.alias] : [] };
    const fs = findings(root, inp, th, now);
    const stale = !!e && (e.detecting || e.out > 0) && e.at > 0; // an earlier answer, drawn while its re-read is out
    const prog = projectProgress(root);
    seen.push({ path: root, inp, cells, rows: [...fs, ...tabExtras(root, inp, th, now)] });
    cards.push({
      path: root, name: p.name, accent: p.accent, icon: iconFor(p.path),
      sub: prog ? readingSub(prog, stale ? relTime(e!.at) : null) : e?.kept ? `as of ${relTime(e.at)}`
        : e ? whereSub(inp) : snap ? `as of ${relTime(snap.at)}` : "not checked yet",
      stale, prog: prog && prog.frac, busy: busyFacets(e?.live),
      cells, findings: fs, band: projectBand(cells), past: snap,
      reading: !!e && (e.detecting || e.out > 0), err: e?.err ?? null,
    });
  }
  // Since last week: each project's latest finished scan against one a week older, from marks alone.
  const pairs: WeekPairIn[] = [], unmarked: string[] = [], unread: string[] = [];
  for (const root of byRoot.keys()) {
    const w = maintWeek(root);
    if (w?.base) pairs.push({ root, base: w.base, now: w.now, th: clampMaint(maintInput(root)?.det?.config.thresholds) });
    else if (w) unmarked.push(root);
    else if (maintInput(root)?.det?.sources.length !== 0) unread.push(root); // a folder with nothing to read leaves no mark
  }
  const ranked = rankMaint(cards);
  lastCards = ranked;
  const n = (b: string) => ranked.filter((c) => c.band === b).length;
  const only = liveFilter();
  const nameOf = (r: string) => byRoot.get(r)?.name ?? basename(r);
  const sweep = fleetProgress();
  // The dashboard builds the same model for its one project (docs/maintenance.md).
  const model = tabModel(maintSub === "overview" ? null : maintSub, seen, only, now);
  return {
    ...model, thumbs: thumbsFor(model.boards?.probes.map((r) => r.thumb) ?? []),
    where: { reading: [...proposals].filter(([, p]) => p.kind === "deploy").map(([r]) => r), queued: [...whereQueued], answering: [...whereAnswering] },
    cards: ranked, chip: maintChip, quietOpen, checked: fleetCheckedAt, scanning: fleetScanning, scanOf: sweep?.projects ?? 0,
    progress: sweep && { frac: sweep.frac, text: progressText(sweep, false), now: readingNow(sweep, nameOf) },
    kept: Math.max(0, ...[...byRoot.keys()].map((r) => maintOf(r)).filter((e) => e?.kept).map((e) => e!.at)),
    tally: {
      needs: n("needs"), drifting: n("drifting"), quiet: n("quiet"), unread: n("unread"),
      cantCheck: ranked.reduce((k, c) => k + c.cells.filter((x) => x.state === "markers" || x.state === "cantCheck").length, 0),
    },
    sees: [...sees].sort(), blind: [...blind].filter((c) => !sees.has(c)).sort(),
    soon: comingUp(read, now).map((s) => ({ name: byRoot.get(s.root)?.name ?? basename(s.root), what: s.what, at: s.at })),
    sub: maintSub, filter: only ? { root: only, name: byRoot.get(only)!.name } : null,
    adv: { ...maintAdv }, names: Object.fromEntries([...byRoot.keys()].map((r) => [r, nameOf(r)])),
    faces: Object.fromEntries([...byRoot].map(([r, p]) => [r, { icon: iconFor(p.path), accent: p.accent }])),
    accounts: ghReadsAs([...byRoot.keys()], ghAccountFor, ghLogins),
    hosts: hostRows(hosted.filter((h) => only === null || h.path === only)).map((h) => ({
      ...h, projects: h.projects.map((r) => ({ root: r, name: byRoot.get(r)?.name ?? basename(r) })),
    })),
    prod: {
      projects: prodProjects, checking: prodChecking, each: prodEach,
      sources: [...new Set(Object.values(prodEach).flatMap((x) => x.sources))], hosts: [...new Set(Object.values(prodEach).flatMap((x) => x.hosts))].sort(),
    },
    sweep: maintSub === "security" ? sweepView(byRoot.size) : undefined,
    week: pairs.length ? { ...weekDigest(pairs, unmarked, unread, maintPrefs.public), stale: fleetScanning } : null,
    session: maintSub === "overview" ? sessionView(ranked, nameOf, now) : undefined,
  };
}

// ---------- render ----------
// Assign only when the markup changed: `renderFleet` is on `renderAll`'s path, and an
// `innerHTML` assignment destroys the node under the pointer (docs/architecture.md).
const painted = new Map<string, string>();
let paintedSub: MaintSub = maintSub;
function paint(id: string, html: string): void {
  if (painted.get(id) === html) return;
  painted.set(id, html);
  const el = $(id), q = el.querySelector<HTMLInputElement>(".mt-sweepq");
  // The sweep's box is typed into while answers land: its text, caret and focus survive a repaint.
  const kept = q && { v: q.value, on: document.activeElement === q, a: q.selectionStart, b: q.selectionEnd };
  // The scroller is rebuilt too: a tick or an answer landing keeps your place, and a new tab starts at its top.
  if (onMaint()) holdMaintPlace(el, html, paintedSub === maintSub); else el.innerHTML = html;
  if (id === "fleetBody") paintedSub = maintSub;
  const nq = kept && el.querySelector<HTMLInputElement>(".mt-sweepq");
  if (!kept || !nq) return;
  nq.value = kept.v;
  if (kept.on) { nq.focus({ preventScroll: true }); nq.setSelectionRange(kept.a, kept.b); }
}

// A sweep lands an answer most frames, and each rebuilt the whole board and its scroller: the
// thread stalled and the wheel lost its target. So a sweep paints at a cadence, and never mid-scroll.
const SWEEP_PAINT_MS = 750, SCROLL_QUIET_MS = 250, ACTED_MS = 500;
let sweepPaintAt = 0, scrolledAt = 0, actedAt = 0, pressed = false, laterTimer = 0;
const acted = () => { actedAt = Date.now(); };
function paintLater(ms: number): void {
  if (!laterTimer) laterTimer = window.setTimeout(() => { laterTimer = 0; renderFleet(); }, ms);
}

// Static in the stage header, beside the project dashboard's own: one look, one place.
function paintTabs(): void {
  for (const b of $("fleetTabs").querySelectorAll<HTMLElement>("[data-flview]")) {
    const on = b.dataset.flview === fleetView;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  }
  fitHeadTabs();
}

export function renderFleet(): void {
  if (!fleetMirror()) return;
  paintTabs();
  if (fleetView === "maint" && !maintAny()) {
    paint("fleetHead", "");
    paint("fleetBody", maintOfferHtml(null, false));
    $("fleetPane").setAttribute("aria-busy", "false");
    return;
  }
  if (onMaint()) {
    const now = Date.now(), asked = now - actedAt < ACTED_MS;
    if (fleetScanning && !asked && now - sweepPaintAt < SWEEP_PAINT_MS) return paintLater(sweepPaintAt + SWEEP_PAINT_MS - now);
    sweepPaintAt = now;
    const mv = buildMaint(now), n = maintRoots().length;
    const sub = `${fmtDayLong(now)} · ${n} project${n === 1 ? "" : "s"}`;
    paint("fleetHead", fleetTopHtml(sub, maintWhenHtml(mv)) + maintTilesHtml(mv));
    const scrolling = pressed || now - scrolledAt < SCROLL_QUIET_MS;
    if (scrolling && !asked && paintedSub === maintSub) paintLater(SCROLL_QUIET_MS);
    else paint("fleetBody", maintBodyHtml(mv));
    $("fleetPane").setAttribute("aria-busy", mv.scanning ? "true" : "false");
    return;
  }
  const view = buildView(Date.now());
  // One `forecast7d()` for the head tile and the limits meter, so the two cannot disagree.
  paint("fleetHead", fleetHeadHtml(view));
  paint("fleetBody", fleetBodyHtml(view));
  tickFleetLoad(); // a repaint leaves the figure slots empty until the tick
  const busy = loading || view.tokenWait || view.resumeWait;
  $("fleetPane").setAttribute("aria-busy", busy ? "true" : "false");
}

// Every stage taker owns the whole top bar, or the previous stage's survives under this one:
// ✕ closes the fleet (main.ts's btnClose arm), ⇩ is a session verb, and the fleet names no
// project, branch or folder of its own.
export function renderFleetHeader(): void {
  clearStageBadges();
  const xb = $("btnClose") as HTMLButtonElement;
  xb.hidden = !backTo();
  xb.title = "Back to the session you left";
  $("hProj").textContent = "All projects";
  const hb = $("hBranch");
  hb.classList.remove("ext-chip", "drifted"); hb.title = ""; hb.hidden = true;
  $("hTitle").textContent = "";
  setHeadPath("");
}

// ---------- open / close ----------
// The pane this screen was opened from, so ✕ is a way back rather than a way out. It is
// `activeId` at the moment of opening, which is null whenever the fleet is the home stage.
let cameFrom: string | null = null;
function backTo(): string | null {
  if (cameFrom && sessions.has(cameFrom)) return cameFrom;
  return orderedSessions()[0]?.id ?? null;
}

export function openFleet(force = false): void {
  acted();
  cameFrom = activeId;
  setMirror({ kind: "fleet" });
  setActiveId(null);
  for (const x of sessions.values()) x.pane.classList.remove("active");
  takeStage("fleet");
  host.renderAll();   // paints the header too, as openDashboard's does
  if (!force && fetchedAt && Date.now() - fetchedAt < FLEET_FRESH_MS) return;
  void loadFleet();
  host.refreshUsage();   // throttled to ten minutes of its own; the column paints meanwhile
  // Forced: most of these folders are cached from an earlier sweep and would be skipped,
  // so the dirty column would sit at "not read" until the 15s gate opened.
  void refreshDirtyStates(true);
}

// Escape steps out of a project filter before it steps off the stage; ✕ always leaves.
export function fleetEscape(): void {
  if (onMaint() && liveFilter() !== null) { maintFilter = null; renderFleet(); host.renderAll(); return; }
  closeFleet();
}

// ✕ and Escape, and neither can empty the stage: with no session to go back to this screen
// IS the home stage, so it stays and `renderFleetHeader` offers no ✕ at all.
export function closeFleet(): void {
  if (!fleetMirror()) return;
  const back = backTo();
  if (!back) return;
  setMirror(null);
  host.setActive(back);
}

// ---------- events ----------
const maintHost: MaintHost = {
  scan: (force) => checkFleet(force),
  nameOf: (root) => realProjects().find((p) => (p.repoRoot ?? p.path) === root)?.name ?? basename(root),
  prefill: (project, path, text) => host.prefill(project, path, text),
  terminal: (project, path, cmd) => host.terminal(project, path, cmd),
  openDashboard: (name, path, tab, door) => host.openDashboard(name, path, tab, door),
  openTab: (sub, root, board) => setMaintTab(sub, root, board),
  picks: (tab) => maintPicks(tab),
  render: () => renderFleet(),
  roots: () => maintRoots(),
  lines: () => sessionLines(cardsShown(lastCards, maintChip)),
  session: (label, rows, notes) => host.session(label, rows, notes),
  openSettings: (section, row) => host.openSettings(section, row),
  pickAccount: (at, root, then) => host.pickAccount(at, root, then),
  findDeploys: (roots) => host.findDeploys(roots),
};

// One delegated listener, bound once: the markup is rebuilt wholesale on every change.
export function wireFleet(): void {
  const body = $("fleetBody"), held = () => { scrolledAt = Date.now(); };
  body.addEventListener("scroll", held, { capture: true, passive: true });
  body.addEventListener("wheel", held, { passive: true });
  body.addEventListener("pointerdown", () => { pressed = true; });
  window.addEventListener("pointerup", () => { pressed = false; });
  window.addEventListener("pointercancel", () => { pressed = false; });
  tabRowKeys($("fleetTabs"));
  $("fleetTabs").addEventListener("click", (e) => {
    const view = (e.target as HTMLElement).closest<HTMLElement>("[data-flview]");
    if (view) setFleetView(view.dataset.flview as FleetViewKind);
  });
  $("fleetPane").addEventListener("click", (e) => {
    acted();
    const t = e.target as HTMLElement;
    if (maintClick(t, maintHost, e.shiftKey)) return;
    if (t.closest("[data-mtoffer]")) { host.openMaintSetup(); return; }
    const sort = t.closest<HTMLElement>("[data-flsort]");
    if (sort) { setFleetSort(sort.dataset.flsort as FleetSort); return; }
    const range = t.closest<HTMLElement>("[data-flrange]");
    if (range) { setFleetRange(Number(range.dataset.flrange)); return; }
    const layout = t.closest<HTMLElement>("[data-fllayout]");
    if (layout) { setFleetLayout(layout.dataset.fllayout as FleetLayout); return; }
    const group = t.closest<HTMLElement>("[data-flgroup]");
    if (group) { setFleetGroup(!fleetGroup); return; }
    const open = t.closest<HTMLElement>("[data-flopen]");
    if (open) {
      const to = open.dataset.flopen;
      to === "usage" ? host.openUsage() : to === "agent" ? host.openFleetAgent() : host.openHistory();
      return;
    }

    // The ✕ is a child of the row carrying data-flsel, so it is probed first or the row
    // swallows it; the project card is its own whole background, so it is probed last.
    const close = t.closest<HTMLElement>("[data-flclose]");
    if (close) { host.closeSession(close.dataset.flclose!); return; }
    const kill = t.closest<HTMLElement>("[data-flkill]");
    if (kill) { void killProc(kill.dataset.flkill!); return; }
    const fold = t.closest<HTMLElement>("[data-flload]");
    if (fold) {
      const name = fold.dataset.flload!;
      if (!loadOpen.delete(name)) loadOpen.add(name);
      renderFleet();
      return;
    }
    const sel = t.closest<HTMLElement>("[data-flsel]");
    if (sel) { host.setActive(sel.dataset.flsel!); return; }
    const ext = t.closest<HTMLElement>("[data-flext]");
    if (ext) { openExternal(ext.dataset.flext!); host.renderAll(); return; }
    const proj = t.closest<HTMLElement>("[data-flproj]");
    if (proj) { host.openDashboard(proj.dataset.flname!, proj.dataset.flproj!); return; }
  });
  $("fleetPane").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") acted(); }, true);
  $("fleetPane").addEventListener("keydown", (e) => { maintKey(e, maintHost); });
}
