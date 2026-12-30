// The project dashboard: the pane, its IPC, the summary queue and the delegated events.
// ./dash owns the rules, ./dashview the markup. Nothing here runs until a project is
// clicked: no probe at startup, nothing on renderAll's path. See docs/dashboard.md.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { $, holdMaintPlace, setHeadPath, tabRowKeys, takeStage, toast } from "./dom";
import { fitHeadTabs } from "./headtabs";
import { readList } from "./store";
import { basename, esc, escAttr, fmtDayLong } from "./format";
import { iconFor } from "./icons";
import { overrideCount } from "./projsettings";
import { extWorking } from "./sidebarview";
import { ask } from "./confirm";
import { dlog } from "./debug";
import {
  bandFacts, canShare, DASH_RANGE_DEFAULT, dashDays, dayCard, densePerDay, mainCheckout, projectCost,
  projectTier, readSeen, saveSeen, seenAt, SINCE_LINES, stampSeen,
  type ProjectFacts, type ProjectTier, type SyncOp,
} from "./dash";
import {
  bandSkeleton, boardNote, branchesOverlay, cardSkeleton, checkoutCard, closeSheet, dispatchSheet,
  ghUnavailable, liveHereCard, type LiveRow, missingCard, notesOverlay, projectFoot, queueCard, sinceBand,
  triageOverlay, verbTiles, worksetCard, workOverlay,
  type BandLine, type CleanReport, type DashSync, type HostRead, type RowProg, type WhereView,
} from "./dashview";
import { landedCard } from "./landedview";
import { issueOverlay, type RailFrom, type RailRow } from "./issueview";
import { stepThread, type GhIssueRead } from "./issue";
import { filterQueue, foldQueue, plainRows, queueTally, rankQueue, searchQueue, type QueueFilter } from "./queue";
import { foldBots, layoutGraph, parseRefs, ROW_H, type GraphCommit, type GraphMark, type LiteRow } from "./graph";
import {
  advisoryBrief, depReason, depSilent, depTally, FIX_TEXT, groupAdvisories, outdatedBrief, outRows, prBrief,
  renovateDashboard, verifyCommands,
  type Advisory, type DepManifest, type DepPr, type DepReport, type DepTool, type OutdatedRun, type OutRow,
} from "./deps";
import { depSheet, depsOverlay, type DepTab } from "./depsview";
import {
  ciRows, clampMaint, coverRows, coverSetups, domainStates, errorSummary, FACET_TAB, facetCells, findings, forgeText, hostSummary, offers, outdatedText, probeRows, prodChecks, projectBand,
  tabFindings, tabModel, type BoardId, type Door, type MaintInput,
} from "./maint";
import { maintOfferHtml } from "./maintoffer";
import { askingFor, maintAny, maintInput, maintOf, maintOn, maintSnap, maintStale, projectProgress, scanProject, thumbsFor } from "./maintscan";
import { progressText, readingNow } from "./maintbadge";
import { findSource, type Facet } from "./maintsources";
import { maintAdv, maintClick, maintKey, type MaintHost } from "./maintui";
import { MAINT_SUBS, maintDashHtml, type MaintDash, type MaintSub } from "./maintview";
import type { Place } from "./nav";
import { discoverTasks, execCmd } from "./tasks";
import { atlasAt, atlasClick, atlasTab, enterAtlas, goAtlas, lookAtlas, paintAtlas } from "./atlasui";
import {
  applyPick, emptyPick, pickNone, pickState, rangeOutcome, togglePickAll,
  type Pick, type PickCtx, type PickKind,
} from "./pick";
import { openBranchPop, openCheckoutPop } from "./bpop";
import {
  branchRows, checkoutRows, chosenCheckouts, chosenWorktrees, filterRows, localPicks, lockText,
  cleanupBrief, NO_PROTECT, orderRows, removableCheckouts, remoteFor, remotePicks, selectable,
  switchable, switchOptions, trunkOf, trunkOptions, type BranchFilter, type BranchInfo,
  type BranchPick, type BranchRow, type CheckoutRow, type MergedPrs, type ProtectCtx, type SweepResult,
  type WtInfo,
} from "./branches";
import { openMenu } from "./menu";
import { openBranchMenu, openGhPicker } from "./projmenu";
import {
  ALLOW_ALL, claims, claimForSession, DEFAULT_POLICY, defaultBase, defaultWhere, dispatchBases,
  dispatchBranch, dropClaim, headProblem, recordClaim, resolveClaim, whereProblem,
  type ClaimAllow, type ClaimOutcome, type ClaimPolicy, type DispatchWhere, type HeadRead,
} from "./claim";
import {
  bucketed, claimComment, closeComment, filterWork, ghPickable, ghReadsAs, ghWho, holderOf, isoDay, quietFor,
  releaseComment, staleCandidates, workTally, type GhResult, type GhThread, type KeptIssue, type WorkKind,
} from "./ghwork";
import { can, checkoutHint, forgeLabel, hostSetup, type HostSetup, type PrChecks, type PrChecksRead } from "./forge";
import { factsOf, forgetFacts } from "./projfacts";
import type { HistEntry } from "./history";
import { addNote, noteList, removeNote, type SharedNote } from "./notes";
import { GLYPH, GCLASS } from "./sidebarview";
import {
  dayFacts, dayIsClosed, isBotAuthor, projectDayFacts, sharedDay,
  type TrailCommit, type TrailDay,
} from "./trail";
import { isAgent, statusKey, type GitActionResult, type WorkingSet, type WtHead } from "./types";
import { dayDetail, usageWindow } from "./usage";
import { digestCover, digestMisses } from "./sync";
import {
  leaseFor, projectIdOf, projectTeamSpend, publishDigest, publishNote, releaseLeases, serverDigest, serverNotes, syncOn, takeLease,
} from "./synclink";
import {
  accentFor, cmpBase, dashMirror, dirtyByFolder, effectiveAgent, episkoBackend, externals, ghAccountFor, ghLogins, ghOutdated,
  looseDir, permissionModeFor, proposals, removingWt, sessions, setActiveId, setMirror, shareModeOf, whereAnswering, whereQueued,
  claudeFound, dashSummaries, noModelNow, setDashSummariesState, signedOut,
} from "./state";
import { providerPermissionMode } from "./providers";
import { inLoose } from "./loose";
import { SIGN_IN } from "./providers/signin";
import { checkLogin, copyText, refreshGhAccounts } from "./actions";
import { prefillFresh } from "./panes";

// What this pane does but does not own; one host object rather than a dozen setters.
export interface DashHost {
  openMaintSetup: () => void;
  setMaint: (root: string, on: boolean) => void;
  // `string | null`, never `unknown`: call sites guard on `typeof sid !== "string"`, and
  // a `void`-returning launch would make all of them take the failure branch silently.
  launch: (project: string, workdir: string, opts?: { colorKey?: string; agent?: string; worktree?: string | null; branch?: string }) => Promise<string | null>;
  // What a person's ＋ wants: the new-session dialog on a repo, a plain launch elsewhere.
  // `launch` above is the unconditional verb a dispatch wants.
  requestLaunch: (project: string, path: string, known: { branch: string } | null) => void;
  openTerminal: (dir: string) => void;
  // Prefill, never run: `git_action` refuses what it cannot finish safely and names the
  // command that would; this is where that command goes.
  handToTerminal: (project: string, dir: string, cmd: string) => void;
  // The switch itself; every guard lives behind it (./worktree's `switchCheckout`).
  switchBranch: (project: string, dir: string, branch: string, base: string | null) => Promise<boolean>;
  openRun: (root: string) => void;
  /** `mark` lights a span in the panel and pages down to it; the verb tiles pass none. */
  openGraph: (root: string, mark?: GraphMark) => void;
  // The working-set overlay, on a folder. `focus` unfolds one file, as the explorer's ↵ does.
  openDiff: (workdir: string, title: string, focus?: string) => void;
  openHistory: (root: string) => void;
  openFolder: (dir: string) => void;
  copyPath: (dir: string) => void;
  /** Clipboard + toast for anything that is not a path (a commit sha, so far). */
  copyText: (text: string, said: string) => void;
  // The two narrow pickers behind the Set up for chips — not the whole project menu, which
  // also offers Appearance, Group and Remove and answers none of what those chips say.
  openAgentPicker: (root: string) => void;
  openGhPicker: (root: string) => void;
  openProjectSettings: (root: string) => void;
  setActive: (id: string) => void;
  renderAll: () => void;
  // ---- what the Branches view needs and this module doesn't own ----
  refreshGit: () => Promise<void>;   // re-read the ⑃ roster; renderAll only paints it
  openReview: (project: string, root: string, number: number) => void;   // ./reviewui's stage
  saveTrunk: (repoDir: string, ref: string) => void;   // a stored preference, so the write is actions.ts's
  // Pin the project to a GitHub account (`null` follows gh's active one). A stored
  // preference like `saveTrunk`; the write also drops the previous account's cached reads.
  setGhAccount: (root: string, login: string | null) => void;
  // Maintenance's way across projects: the fleet's, on that tab, narrowed to `root` so its picker widens it.
  openFleetMaint: (sub: MaintSub, root: string) => void;
  // The Runs on card's doors: the `[deploy]` proposal (actions.ts) and the committed file itself.
  proposeDeploy: (root: string) => void;
  proposeMaint: (root: string) => void; // a Coverage row's: the `[maintenance]` proposal
  stopPropose: (root: string) => void; // either one's Stop while it reads
  openConfig: (root: string) => void;
  openSettings: (section: string, row?: string) => void; // Maintenance's doors to Settings › Maintenance
  /** Settings › Code hosts with this host filled in, for a project whose remote names one Episko does not know. */
  setupForge?: (h: HostSetup) => void;
}
let host: DashHost = {
  launch: async () => null, requestLaunch: () => {}, openTerminal: () => {},
  switchBranch: async () => false,
  openRun: () => {}, openMaintSetup: () => {}, setMaint: () => {}, openGraph: () => {}, openDiff: () => {}, openHistory: () => {}, openFolder: () => {},
  copyPath: () => {}, copyText: () => {},
  openAgentPicker: () => {}, openGhPicker: () => {}, openProjectSettings: () => {}, setActive: () => {}, renderAll: () => {},
  refreshGit: async () => {}, openReview: () => {}, handToTerminal: () => {}, saveTrunk: () => {},
  setGhAccount: () => {}, openFleetMaint: () => {}, proposeDeploy: () => {}, proposeMaint: () => {}, stopPropose: () => {}, openConfig: () => {},
  openSettings: () => {},
};
export function setDashHost(h: DashHost) { host = h; }

// Gap between a dispatched prompt and its Enter: in one burst Claude's REPL treats the
// `\r` as a pasted newline rather than a submit.
const SUBMIT_MS = 250;

// ---------- preferences ----------
// One window, not a preference: the band measures from your last visit and the ribbon is the
// month behind it, so a picker only ever changed how much history was read for the same answer.
export const dashRange = DASH_RANGE_DEFAULT;
// Generated day summaries cost money, hence the switch.
export function setDashSummaries(on: boolean) {
  setDashSummariesState(on);
  localStorage.setItem("cc-dash-summaries", on ? "1" : "0");
  if (dashMirror()) { if (on) void runSummaryQueue(); else renderDash(); }
}
// Projects that said yes to creating `.episko/digest.md` (asked once, as tasks.rs does for tasks.toml).
const OK_KEY = "cc-digest-ok";
const digestOk = (): string[] => readList<string>(OK_KEY).filter((x) => typeof x === "string");
function allowDigest(root: string) {
  const l = digestOk();
  if (!l.includes(root)) localStorage.setItem(OK_KEY, JSON.stringify([...l, root]));
}

// ---------- state ----------
let facts: ProjectFacts | null = null;
let tier: ProjectTier = "none";
let days: TrailDay[] = [];
let heads: WtHead[] = [];
let hasDigest = false;
// The main checkout: its working set, and its position against the upstream as of the last
// fetch (stale on purpose; see `loadSync`). `WorkingSet extends DiffStat`, so the Repository
// card reads the same object the Working set card lists. Three states, ./state's map's own:
// `undefined` not read yet, `null` read and answerless (an unborn HEAD is a repo with no
// working set), a value. Merging the first two would skeleton a fresh `git init` forever.
let mainWork: WorkingSet | null | undefined;
// The remote op in flight and the folder it runs in; a path so that switching project
// mid-pull shows "Pulling…" only where it is true. One at a time app-wide, and never
// folded into `loading`: a write must not blank the timeline.
let syncing: { root: string; op: SyncOp } | null = null;
// Separate wait flags, not one `isLoading`: each starts and ends at a different moment
// and skeletons a different part of the screen.
let loading = false;                 // the local reads: facts, history, git log, digest
// Whether `project_facts` has answered for the project on screen. Not `loading`: a range
// change reloads the timeline without putting the tier back in doubt.
let factsKnown = false;
let ghLoading = false;               // the code host's half, which lands after the local reads
// A host that is missing, logged out or unreachable is `available: false` plus a reason, shown as
// one quiet row rather than as breakage.
let gh: GhResult = { available: false, reason: null, threads: [], viewer: null };
// The board's checks, read once it has painted; only the newest board read may answer.
let prChecks = new Map<number, PrChecks>();
let checksNote = "";
let ghGen = 0, depGen = 0;
let kept: KeptIssue[] = [];
let allow: ClaimAllow = ALLOW_ALL;
let shared: SharedNote[] = [];       // the project's committed notes

// Where this project's shared notes and work log go: project menu › Sharing (docs/sync.md).
const shareMode = () => shareModeOf(root());
const pid = () => projectIdOf(root());
/** Committed notes and the server's as one list, one row per id; the later `at` wins. */
function sharedNow(): SharedNote[] {
  const by = new Map<string, SharedNote>(shared.map((n) => [n.id, n]));
  for (const n of serverNotes(pid())) { const h = by.get(n.id); if (!h || n.at >= h.at) by.set(n.id, n); }
  return [...by.values()];
}
const canShareHere = () => {
  const m = shareMode();
  return m === "off" ? false : m === "server" ? syncOn() && !!pid() : canShare(tier);
};
// Off by default in server mode, where nothing would be written: the offer is a question about git.
const NO_KEY = "cc-digest-no";
const offerRefused = () => readList<string>(NO_KEY).includes(root());
// The confirm sheet up, if any: both writes are public, so nothing is written unseen.
// The dependency sheet carries its whole brief rather than a row id: the text is what is
// sent, it is editable in the sheet, and re-deriving it on submit would discard the edit.
type Sheet =
  | { kind: "close" | "dispatch"; t: GhThread }
  | { kind: "deps"; title: string; brief: string };
let sheet: Sheet | null = null;
/// What this dispatch would write, editable in the sheet before it is sent.
let policy: ClaimPolicy = { ...DEFAULT_POLICY, comment: true, label: "agent: running" };
// Where it runs. The kind picked last is remembered for the run, never persisted, like `policy`.
let where: DispatchWhere = { kind: "here" };
let whereLast: "here" | "new" = "here";
let dispBranches: BranchInfo[] | null = null;   // the base list; `branchData`'s when that is loaded
let baseTouched = false;
let dispHead: HeadRead | null = null;   // a pull request the board named no branch for (`headProblem`)
// Generated summaries, keyed by day and kept apart from `days` so a reload keeps what was
// paid for. `summaries` is your day (your sessions and spend; never reaches a file);
// `teamSummaries` is the project's (commits and PRs; the half `.episko/digest.md` holds).
const summaries = new Map<string, string>();
const teamSummaries = new Map<string, string>();
// Days whose project line came from the server rather than the file or this machine: only those
// can be redone, once a run, when this checkout holds commits the line never saw.
const fromServer = new Set<string>();
const redone = new Set<string>();
type DashView = "notes" | "work" | "triage" | "branches" | "deps" | "issue";
let openView: DashView | null = null;
// When you last opened each project, machine-wide and capped; the band measures from it.
let seen = readSeen();
// This project's stamp as it was BEFORE this visit wrote a new one (see `openDashboard`).
let sinceAt = 0;
let queueFilter: QueueFilter = "all";
// The search narrows the pool the chips then count over; it lives here rather than in the
// markup, because the queue is repainted by every answer that lands while you are typing.
let queueQuery = "";
// Which folded runs are showing their rows. Keyed so a repaint keeps one open, and in
// memory only: what you unfolded to read once is not a preference.
const queueOpen = new Set<string>();
// The Open work view's narrowing, in memory only and dropped with the project.
let workKind: WorkKind = "all";
let workLabels = new Set<string>();
let workFree = false;
let workQuery = "";
/// ---- the thread reader ----
// Which thread a row opened, kept apart from `openView` so a failed read still knows what it
// was reading, and `null` data means "not answered yet" rather than "nothing there".
let issueAt: { number: number; kind: string } | null = null;
let issueData: GhIssueRead | null = null;
let issueLoading = false;
// The list a thread was read from is the reader's rail. `railNums` is that rail as last painted,
// which is what ↑/↓ walk; `listScroll` puts the full table back where it was left.
let readFrom: RailFrom = "queue";
let railNums: number[] = [];
let railOpen = false;        // a narrow pane hides the rail until asked
let revealRail = false;      // a keyboard step must keep the lit row on screen
// An entrance plays once, on the paint that asked for it: the markup is rebuilt on every change,
// so an animation in it would replay each time a claim or an age moved.
let enter: "main" | "rail" | null = null;
let listScroll = 0;
let restoreScroll = 0;
let botFold = true;                  // runs of bot commits folded in the Landed card
// One page of `git_graph`, kept in module state: a render never fetches.
let landed: GraphPage | null = null;
let landedLoading = false;

/// ---- the Dependencies view ----------------------------------------------------------
// The host's half rides `loadGh`'s timing (fired early, awaited by nothing); the manifests
// and the tool probe are local and cheap. `null` is "not read", which is not "none".
let depReport: DepReport | null = null;
let depLoading = false;
let depManifests: DepManifest[] = [];
let depTools: DepTool[] = [];
let depVerify: string[] = [];      // this project's own checks, for the brief
let depTab: DepTab = "vulns";
let depSel: Pick = emptyPick();
let depOutSel: Pick = emptyPick();
// The one thing on this pane that RUNS something, so it is never on a load path and its
// answer is kept apart from the reads: `depScanned` is the tool whose rows are on screen.
let depRun: OutdatedRun | null = null;
let depScanning = "";
let depScanned = "";
let depScanError = "";

/// ---- the Branches view ----------------------------------------------------------
// Read when the view opens, not with the dashboard: three git calls and a network one
// for a surface most visits never open. `null` means not read yet (the skeleton).
let branchData: { branches: BranchInfo[]; worktrees: WtInfo[] } | null = null;
// Both lists at once: the committed one refuses the delete (git.rs re-reads it), the host's is
// read-only evidence about the remote ref. `branchLock` decides which one a row is wearing.
let branchProtect: ProtectCtx = NO_PROTECT;
let branchPrs: MergedPrs | null = null;
let branchPrsLoading = false;
let branchPrsGen = 0;                // bumped to drop an answer in flight
// Two sets, not one: the halves run different commands, so a tick on one side must not arm the other.
// One selection for one table; the button pressed decides where a delete lands, never what
// may be ticked. Each table's anchor rides inside its own `Pick` (./pick), so no two share one.
let branchSel: Pick = emptyPick();
let branchTab: "branches" | "checkouts" = "branches";
let branchFilter: BranchFilter = "all";
let branchQuery = "";
let coSel: Pick = emptyPick();
let branchBusy = false;
let branchResult: CleanReport | null = null;
// Each row's place in a running delete, so a batch of thirteen checkouts is not one "Working…".
const rowProg = new Map<string, RowProg>();
function setProg(keys: Iterable<string>, st: RowProg["st"], note?: string): void {
  for (const k of keys) if (rowProg.get(k)?.st !== "failed") rowProg.set(k, { st, note });
  renderDash();
}
// The one day out at the model right now; a value, not a set, because `runSummaryQueue` is sequential.
let writing: { key: string; scope: "me" | "project" } | null = null;
// A day went unwritten because Episko's model has nothing to use; the band says so rather than going quiet.
let noModel = false;
// Which half of a pass is running; lets a shared box be drawn before its sentence exists.
// Gated on the stage, not the queue, since stage 1 can be a fortnight of calls.
let stage: "me" | "project" | null = null;

// Which tab of the pane is up; "today" is labelled Overview. Not persisted, and Today again on a project switch: the pane is
// opened for what moved, and Maintenance is the weekly question (docs/maintenance.md).
type DashTab = "today" | "maint" | "atlas";
let dashTab: DashTab = "today";
let maintFor = "";            // the root this open has scanned; "" until the tab asks
let maintLoading = false;     // its own flag in aria-busy, cleared inside the root() guard
let maintSeq = 0;             // a rescan over a running one: only the newest clears the flag
// Maintenance's own sub-tab: remembered for the session across projects, as the fleet's is.
let dashSub: MaintSub = "overview";

const root = () => dashMirror()?.root ?? "";
// Maintenance switched off for this project (Settings › Maintenance, or its own settings): its tab is the offer,
// Today has no CI rows, and nothing is read.
const maintHere = () => !!root() && maintOn(root());
const name = () => dashMirror()?.name ?? "";
const tabHere = (tab: DashTab): boolean => tab === "today" || (tab === "maint" ? !!root() : atlasTab(root()));
const toTab = (v: string | undefined): DashTab => v === "maint" || v === "atlas" ? v : "today";

// What ＋ Session needs when the dashboard holds the stage: `requestLaunch`'s zero-IPC
// signals only cover folders something is running in, and this pane has already paid
// for `project_facts` and `worktree_heads`. Null while the first load is in flight.
export function dashLaunchHint(): { branch: string } | null {
  if (!dashMirror() || !facts?.is_repo) return null;
  return { branch: heads.find((h) => h.is_main)?.branch ?? "" };
}

// Off a code host the tab stays and says why it is empty; a host without a feed has no such tab.
const hasFeed = () => can(facts?.forge, "advisories");

// ---------- data ----------
async function loadDash(): Promise<void> {
  const r = root();
  if (!r) { loading = false; return; }   // openDashboard already set loading
  loading = true;
  ghLoading = false;
  summaries.clear();
  teamSummaries.clear();
  fromServer.clear();
  redone.clear();
  renderDash();
  try {
    // `project_facts` first and alone: it decides which of the calls below are worth making.
    const f = await factsOf(r, true);
    if (root() !== r) return;   // another project's load owns the state now
    facts = f;
    tier = projectTier(facts);
    factsKnown = true;
    // The code host's half starts here, before the local reads: it is not awaited, and firing
    // it later would only queue the network behind the transcript scan.
    loadForge(r);
    void loadDepsLocal(r);   // manifests, tools and the project's own checks: no network, any tier
    host.renderAll();   // the tier is painted by renderAll; say so before the slow reads below
    const wantGit = tier !== "none";
    const [hist, commits, wt, digest, sn] = await Promise.all([
      invoke<HistEntry[]>("list_session_history", { limit: 400 }).catch((e) => {
        dlog("warn", `dash: history scan failed: ${e}`);
        return [] as HistEntry[];
      }),
      wantGit ? invoke<TrailCommit[]>("git_log_days", { roots: [r], days: dashRange }).catch(() => [] as TrailCommit[])
              : Promise.resolve([] as TrailCommit[]),
      wantGit ? invoke<WtHead[]>("worktree_heads", { dir: r }).catch(() => [] as WtHead[])
              : Promise.resolve([] as WtHead[]),
      // the committed work log, read before anything is generated
      wantGit ? invoke<Record<string, string>>("read_digest", { root: r }).catch(() => ({}))
              : Promise.resolve({} as Record<string, string>),
      wantGit ? invoke<SharedNote[]>("list_shared_notes", { root: r }).catch(() => [] as SharedNote[])
              : Promise.resolve([] as SharedNote[]),
    ]);
    if (root() !== r) return;
    shared = sn;
    heads = wt.filter((w) => w.exists);
    // Fired, not awaited: nothing else waits on either of them.
    if (wantGit) { void loadSync(r); void loadLanded(r); } else { mainWork = null; landed = null; }
    // The digest is the project's line, never yours: it seeds `teamSummaries` only.
    for (const [k, v] of Object.entries(digest)) if (v) teamSummaries.set(k, v);
    const anyDigest = Object.keys(digest).length > 0
      || (wantGit && await invoke<boolean>("has_digest", { root: r }).catch(() => false));
    if (root() !== r) return;   // a second await, so the stage may have moved again since
    hasDigest = anyDigest;
    days = dashDays(r, hist, commits, usageWindow(dashRange), (k) => projectCost({ [k]: dayDetail(k) }, k, [projectIdOf(r), name()]));
  } finally {
    if (root() === r) loading = false;   // guarded: the next project's load may be running
  }
  renderDash();
  if (dashSummaries) void runSummaryQueue();
}

/** Everything the code host answers for, or the empty board where there is none. Not awaited. */
function loadForge(r: string, force = false): void {
  if (tier === "forge") {
    ghLoading = true;
    depLoading = true;
    void loadGh(r, force);
    void loadDepsGh(r, force);
    return;
  }
  ghGen++; depGen++;   // whatever is still in flight was asked of a host this project no longer has
  ghLoading = depLoading = false;
  gh = { available: false, reason: null, threads: [], viewer: null };
  kept = [];
  prChecks = new Map(); checksNote = "";
  depReport = null;
}

// Re-read that half after the account preference changes (./actions calls back through here).
// Silent when the dashboard is closed or on another project. The advisories go with the board:
// they were answered by the identity you have just stopped using.
export function reloadDashGh(r: string): void {
  if (!dashMirror() || r !== root() || tier !== "forge") return;
  loadForge(r, true);
  renderDash();
  // Maintenance's cache was forgotten with the account; the tab re-asks now, or on its next look.
  maintFor = "";
  if (dashTab === "maint") void loadMaint(true);
}

// A look at the tab, once per open, asks only past the window (`maintStale`): going between the
// fleet and this tab re-reads nothing just read. ⟳ and an account switch go to `loadMaint` direct.
function lookMaint(): void {
  const r = root();
  if (!maintHere()) return;
  maintFor = r;
  if (r && maintStale(r)) void loadMaint();
}

// One project's Maintenance scan, shaped like `loadBranches`: a render never asks, and the
// answers land in ./maintscan's cache, which renderAll paints.
async function loadMaint(force = false): Promise<void> {
  const r = root();
  if (!r) return;
  const seq = ++maintSeq;
  maintFor = r;
  maintLoading = true;
  renderDash();
  await scanProject(r, force);
  if (root() !== r || seq !== maintSeq) return;   // another project's flag now, or a newer scan's
  maintLoading = false;
  renderDash();
}

/** The configured code hosts changed, so every folder's facts may have, this pane's included. */
export async function reloadDashForge(): Promise<void> {
  forgetFacts();
  const r = root();
  if (!r) return;
  const f = await factsOf(r);
  if (root() !== r || !f) return;
  facts = f;
  tier = projectTier(f);
  factsKnown = true;
  // Both were the old host's answers; an open Branches view asks again at once.
  branchPrs = null; branchPrsLoading = false; branchPrsGen++;
  branchProtect = { ...branchProtect, forge: [] };
  loadForge(r, true);
  host.renderAll();
  if (openView === "branches") void loadBranchPrs(r);
}

// Issues, PRs, the keep list and the claim ceiling. Separate from `loadDash` so a slow
// or absent host never delays the timeline.
async function loadGh(r: string, force = false): Promise<void> {
  const gen = ++ghGen;
  // The account list rides along: the picker is drawn in the same pass as the result.
  const [res, k, a] = await Promise.all([
    invoke<GhResult>("gh_threads", { root: r, force, account: ghAccountFor(r) }).catch((e) => ({
      available: false, reason: String(e), threads: [], viewer: null,
    } as GhResult)),
    invoke<KeptIssue[]>("list_kept", { root: r }).catch(() => [] as KeptIssue[]),
    invoke<ClaimAllow>("claim_policy", { root: r }).catch(() => ALLOW_ALL),
    can(facts?.forge, "accounts") ? refreshGhAccounts() : undefined,
  ]);
  if (root() !== r || gen !== ghGen) return;   // the user moved on while this was in flight
  ghLoading = false;   // inside the guard: a stale call must not take another project's skeleton down
  // A mark stands for one commit: a pull request that moved loses its own until it is read again.
  const was = new Map(gh.threads.map((t) => [t.number, t.head_oid]));
  prChecks = new Map([...prChecks].filter(([n]) => res.threads.some((t) => t.number === n && t.head_oid === was.get(n))));
  checksNote = "";
  gh = res; kept = k; allow = a;
  renderDash();
  void loadChecks(r, gen, force);
}

// Up to a request per pull request on some hosts, so the board never waits for it.
async function loadChecks(r: string, gen: number, force: boolean): Promise<void> {
  const prHeads = gh.threads.flatMap((t) => (t.kind === "pr" && t.head_oid ? [{ number: t.number, oid: t.head_oid }] : []));
  if (!prHeads.length) return;
  const res = await invoke<PrChecksRead>("pr_checks", { root: r, heads: prHeads, force, account: ghAccountFor(r) })
    .catch((e) => ({ available: false, reason: String(e), prs: [] } as PrChecksRead));
  if (root() !== r || gen !== ghGen) return;
  if (res.available) prChecks = new Map(res.prs.map((p) => [p.number, p]));
  checksNote = res.reason ? `Checks: ${res.reason}` : "";
  if (checksNote) dlog("warn", `dash: ${checksNote}`);
  renderDash();
}

// Advisories and the bots' pull requests. Fired beside `loadGh` and awaited by nothing,
// for the same reason: it is the network, and the timeline must not wait on it.
async function loadDepsGh(r: string, force = false): Promise<void> {
  const gen = ++depGen;
  const res = await invoke<DepReport>("dep_report", { root: r, force, account: ghAccountFor(r) })
    .catch((e) => ({ available: false, reason: String(e), alerts: [], prs: [], enabled: false } as DepReport));
  if (root() !== r || gen !== depGen) return;
  depLoading = false;
  depReport = res;
  renderDash();
}

// What the manifests declare, which package managers could be asked, and the checks a brief
// should tell an agent to verify with. All local; the tool probe never runs the project.
async function loadDepsLocal(r: string): Promise<void> {
  const [m, t, tasks] = await Promise.all([
    invoke<DepManifest[]>("dep_manifests", { root: r }).catch(() => [] as DepManifest[]),
    invoke<DepTool[]>("dep_tools", { root: r }).catch(() => [] as DepTool[]),
    discoverTasks(r).catch(() => []),
  ]);
  if (root() !== r) return;
  depManifests = m;
  depTools = t;
  depVerify = verifyCommands(tasks.map((x) => ({ cmd: execCmd(x), group: x.group, blocked: x.blocked })));
  renderDash();
}

// The main checkout against its remote, for ⇣ Pull and ⇡ Push, and the files behind the
// Working set card: one `git status --porcelain=v2 --branch` via `git_working_set`, and
// never a fetch, which could hang 45s on a dead remote. So the numbers are as old as the
// last fetch, and the verb fetches itself. `git_working_set` is `git_diffstat`'s own
// process with the entries kept, so naming the files costs nothing over counting them.
async function loadSync(r: string): Promise<void> {
  worksetSweptAt = Date.now();   // the gate is time since the last read, not since the last tick
  const g = await invoke<WorkingSet | null>("git_working_set", { workdir: mainCheckout(heads, r) })
    .catch(() => null);
  if (root() !== r) return;   // the user moved on while this was in flight
  mainWork = g;
  renderDash();   // the Repository and Working set cards are where this lands
}

// One page of the history for the Landed card, re-read with the pane and after a pull: never
// on a timer, and never from a render. `scope: "all"` rather than "head" — git calls a bare
// log fatal on an unborn HEAD, where "all" answers with an empty page the card draws as absent.
type GraphPage = { commits: GraphCommit[]; more: boolean };
const LANDED_PAGE = 40;
// What the section shows, out of that page: what fits under the working set, never the history
// — which is what the ⤢ panel is for. The page stays long because folding a run needs the run.
// Eight until the column has been measured once (`fitLanded`), and never fewer than MIN.
const LANDED_ROWS = 8;
const LANDED_MIN = 3;
async function loadLanded(r: string): Promise<void> {
  landedLoading = true;
  renderDash();
  const page = await invoke<GraphPage>("git_graph",
    { workdir: mainCheckout(heads, r), skip: 0, limit: LANDED_PAGE, scope: "all" }).catch(() => null);
  if (root() !== r) return;   // the user moved on while git was working
  landedLoading = false;      // inside the guard: a stale answer must not take the next project's skeleton down
  landed = page;
  renderDash();
}

// The working set goes stale under a running agent, and this pane runs nothing else on a
// schedule; main.ts drives it beside the sidebar dot's sweep. One local `git status` per
// sweep, only while a dashboard is up, and never across a git op that is mid-flight.
const WORKSET_SWEEP_MS = 15_000;
let worksetSweptAt = 0;
export function refreshDashWorkset(force = false): void {
  const r = root();
  if (!r || !factsKnown || tier === "none" || syncing) return;
  if (!force && Date.now() - worksetSweptAt < WORKSET_SWEEP_MS) return;
  void loadSync(r);
}

// Which checkout the Working set card reads, and what the overlay calls it.
const worksetDir = () => (root() ? mainCheckout(heads, root()) : "");
const worksetTitle = () => {
  const b = heads.find((h) => h.is_main)?.branch ?? "";
  return b ? `${name()} · ${b}` : name();
};

// Null until the tier is known, so the card never appears then vanishes on a non-repo;
// `busy` is keyed to this project, so a fetch in one repo cannot grey another's buttons.
function syncNow(): DashSync | null {
  if (!factsKnown || tier === "none") return null;
  return {
    branch: heads.find((h) => h.is_main)?.branch ?? "",
    g: mainWork ?? null,
    busy: syncing?.root === root() ? syncing.op : "",
  };
}

// Pull or push the main checkout. Fetch first, always: nothing here runs git on a schedule,
// and `git_action` short-circuits on a stale ahead/behind. Anything unsafe is refused by
// the backend, which hands back the working command as `suggest`.
async function syncMain(op: SyncOp): Promise<void> {
  const r = root(), n = name();
  if (!r || syncing || tier === "none") return;
  const dir = mainCheckout(heads, r);
  syncing = { root: r, op };
  renderDash();
  let reloading = false;   // the pane is being re-read; skip the finally's re-probe
  let settled = false;     // mainWork already holds the post-op truth
  // A refusal is not an error: the backend names the command that would work, so hand it
  // over. `verb` rather than `op` because the opening fetch reports under its own name.
  const report = (verb: string, res: GitActionResult): boolean => {
    dlog(res.ok ? "info" : "warn", `dash git ${verb} · ${n} · ${res.summary}`);
    if (res.ok) { toast(`${verb}: ${res.summary}`); return true; }
    if (res.suggest) {
      toast(`${verb}: ${res.summary} → opening a terminal`);
      host.handToTerminal(n, dir, res.suggest);
    } else toast(`${verb}: ${res.summary}`);
    return false;
  };
  try {
    if (!report("fetch", await invoke<GitActionResult>("git_action", { workdir: dir, op: "fetch" }))) return;
    // `upstream` separates the two zeroes: a branch that tracks nothing also reads 0 behind
    // and 0 ahead, and the backend's refusal is what names the `--set-upstream-to`.
    const g = await invoke<WorkingSet | null>("git_working_set", { workdir: dir }).catch(() => null);
    if (root() !== r) return;
    mainWork = g;
    if (g?.upstream && (op === "pull" ? g.behind === 0 : g.ahead === 0)) {
      toast(op === "pull"
        ? `pull: already up to date with ${g.upstream}`
        : `push: nothing to send to ${g.upstream}`);
      settled = true;
      return;
    }
    if (!report(op, await invoke<GitActionResult>("git_action", { workdir: dir, op }))) return;
    // A pull can bring a colleague's digest and notes, so it re-reads the whole pane; a
    // push changes nothing the timeline reads, and the finally re-reads the counts.
    if (op === "pull" && root() === r) { reloading = true; void loadDash(); }
    // A push moved the remote refs the Landed card's chips and lane names are read from.
    else if (root() === r) void loadLanded(r);
  } catch (e) {
    dlog("error", `dash ${op} failed: ${e}`);
    toast(`git ${op}: ${e}`);
  } finally {
    syncing = null;
    if (root() === r) {
      if (!reloading && !settled) void loadSync(r);   // a failed fetch must not leave the old numbers up
      renderDash();
    }
  }
}

// The ⑃ dialog switched this project's main checkout. Half the pane reads through HEAD
// (the git log, the ⇣ ⇡ rows, the Checkouts card), so this is the same full re-read a
// pull does. Guarded on the project: the dialog is reachable from the sidebar too.
export function dashBranchSwitched(repoDir: string): void {
  if (!dashMirror() || root() !== repoDir) return;
  void loadDash();
}

// Ask for the missing summaries one at a time: each spawns a `claude -p`, and navigating
// away stops the queue. A request arriving mid-pass is deferred, never dropped, or a
// project opened while another's call is in flight never gets its summaries.
let queueRunning = false;
let queueAgain = false;   // a pass was asked for while one ran; the loop re-runs
async function runSummaryQueue(): Promise<void> {
  if (queueRunning) { queueAgain = true; return; }
  queueRunning = true;
  try {
    do {
      queueAgain = false;   // cleared before the pass, so a request during it is not swallowed
      await summaryPass();
    } while (queueAgain && dashMirror() && dashSummaries);
  } finally {
    queueRunning = false;
    renderDash();   // a pass answered from cache never renders on its own
  }
}

/** An agent signed in while a dashboard was open: write what its pass had to leave. */
export function resumeSummaries(): void {
  if (!noModel || !episkoBackend()) return;
  noModel = false;
  if (dashMirror() && dashSummaries) void runSummaryQueue();
}

// Which days a pass may buy a sentence for. Your line has exactly one consumer — the band,
// which prints SINCE_LINES of `bandFacts`' keys — so a day past that is a `claude -p` nothing
// can ever show. The project's line has a second one, the committed digest, and that wants the
// whole window wherever it is being written (docs/dashboard.md).
function summaryDays(now: number, scope: "me" | "project"): TrailDay[] {
  if (scope === "project" && canShare(tier) && (hasDigest || digestOk().includes(root()))) return days;
  if (scope === "project" && shareMode() === "server" && syncOn()) return days;
  const keys = new Set(bandFacts(days, sinceAt, now, isBotAuthor).keys.slice(0, SINCE_LINES));
  return days.filter((d) => keys.has(d.key));
}

// One pass, two stages: your line for each day the band can print (the headline), then the
// project's. Within each, closed days first: they answer from disk, while today is forced and
// costs a model call. `now` is pinned so the partition and each day's `force` agree across midnight.
async function summaryPass(): Promise<void> {
  const r = root();
  const now = Date.now();
  const closedFirst = (ds: TrailDay[]) =>
    [...ds.filter((d) => dayIsClosed(d, now)), ...ds.filter((d) => !dayIsClosed(d, now))];
  try {
    stage = "me";
    for (const d of closedFirst(summaryDays(now, "me"))) if (!await summariseDay(d, r, now, "me")) return;
    stage = "project";
    renderDash();   // draw the shared boxes stage 2 fills before the first call goes out
    for (const d of closedFirst(summaryDays(now, "project"))) {
      if (!await summariseDay(d, r, now, "project")) return;
    }
  } finally {
    stage = null;
  }
}

// One day, one scope. Returns false when the pass should stop entirely.
async function summariseDay(d: TrailDay, r: string, now: number, scope: "me" | "project"): Promise<boolean> {
  if (!dashMirror() || root() !== r || !dashSummaries) return false;   // left, or switched off
  const mine = scope === "me";
  const into = mine ? summaries : teamSummaries;
  const closed = dayIsClosed(d, now);
  const shas = d.commits.map((c) => c.sha);
  const held = mine ? undefined : serverDigest(pid())[d.key];
  // A teammate's line that missed commits held here is redone with it as a starting point.
  const toServer = shareMode() !== "off" && syncOn() && !!pid();
  const redo = !mine && closed && toServer && fromServer.has(d.key) && !redone.has(d.key) && digestMisses(held, shas);
  if (into.has(d.key) && !redo) return true;                   // cache or digest already had it
  const allowed = digestOk().includes(r);
  // The project's line is only bought if something will use it: shown when the day had
  // more than one human committer, written when the project keeps a digest.
  const toGit = shareMode() === "git" && canShare(tier) && (allowed || hasDigest);
  if (!mine && !sharedDay(d) && !toGit && !(toServer && shareMode() === "server")) return true;
  // The project's line is only about commits; an empty record would buy "quiet day".
  const base = mine ? dayFacts(d) : projectDayFacts(d);
  if (!base.trim()) return true;
  const f = redo && held ? `${base}\nearlier summary by a teammate, which missed some of these commits: ${held.line}` : base;
  if (redo) redone.add(d.key);
  writing = { key: d.key, scope };   // past every early return: a cached or skipped day is not waiting
  renderDash();
  // Resolved per day: a model chosen mid-pass takes over at the next one. With none, Rust still answers from its cache.
  const backend = episkoBackend();
  try {
    const line = await invoke<string>("summarize_day", {
      root: r, key: d.key, facts: f, backend, tier: "quick", scope, force: !closed || redo,
    });
    if (backend) noModel = false;
    if (root() !== r) return false;   // both maps are the next project's now
    if (!line) return true;
    into.set(d.key, line);
    fromServer.delete(d.key);
    // Only this half is shared, and only a closed day (today's line changes as the day
    // goes on). Creating the file needs a yes; contributing to one already in the repo
    // does not, or a pulled digest becomes one person's diary.
    if (!mine && closed && toGit) {
      void invoke("write_digest", { root: r, key: d.key, line, create: allowed }).catch(() => {});
    }
    // The server is the fast path beside the file, or the only path where the repo stays clean.
    if (!mine && closed && toServer) publishDigest(pid()!, d.key, line, digestCover(held, shas));
  } catch (e) {
    // No summary is a fine state: the band prints one line fewer and nothing else reads it.
    noModel = !backend;
    dlog(backend ? "warn" : "info", `dash: ${scope} summary for ${d.key} failed: ${e}`);
    // Signed out, every day after this one fails the same way; `resumeSummaries` picks the pass up again.
    if (backend && backend.kind !== "api" && (await checkLogin(backend.kind))?.state === "out") { noModel = !episkoBackend(); return false; }
  } finally {
    writing = null;   // safe unconditionally: the queue is sequential
    if (root() === r) renderDash();
  }
  return true;
}

// ---------- render ----------
// Assign only when the markup changed: `renderDash` is on `renderAll`'s path, and an
// `innerHTML` assignment destroys the node under the pointer (docs/architecture.md).
const painted = new Map<string, string>();
function paint(id: string, html: string): boolean {
  if (painted.get(id) === html) return false;
  painted.set(id, html);
  $(id).innerHTML = html;
  return true;
}
// Every id in the cache is this module's alone, so nothing else can put the DOM out of step
// with it; the clear is for the project switch, where the markup of the folder you left must
// never count as a hit for the one you opened.
function invalidatePaintCache(): void { painted.clear(); }

/** Whether the next `paint` of `id` would write. Asked BEFORE a layout read, never after. */
const wouldPaint = (id: string, html: string): boolean => painted.get(id) !== html;

// A search box that lives inside painted markup is replaced by its own repaint — and by
// every answer that lands while you are typing. The value is rendered from state, so
// only the focus and the caret have to come back. Both boxes on this pane go through here.
function keepCaret(box: HTMLElement, sel: string, repaint: () => void): void {
  const cur = box.querySelector<HTMLInputElement>(sel);
  const caret = cur && document.activeElement === cur ? cur.selectionStart : null;
  repaint();
  if (caret === null) return;
  const back = box.querySelector<HTMLInputElement>(sel);
  if (back) { back.focus(); back.setSelectionRange(caret, caret); }
}

// Column C: the queue, the host's excuse if it has one, and the missing-card notice. `#dashNext`
// IS the scroller and the assignment rebuilding it resets scrollTop, so an answer landing
// while you read throws you back to the top of a list that no longer has an 8-row cap. The guard
// is asked first: `scrollTop` is a layout read, and on `renderAll`'s path a read on an unchanged
// pass forces the reflow the cache exists to avoid.
function paintNext(html: string): void {
  if (!wouldPaint("dashNext", html)) return;
  const box = $("dashNext");
  const keep = box.scrollTop;
  keepCaret(box, ".qq", () => { paint("dashNext", html); });
  box.scrollTop = keep;   // after keepCaret: focus() scrolls the box to reveal the field
}

// The overlay, keeping its scroll position: `paint` rebuilds the subtree, and ticking a
// checkbox halfway down the Branches table changes counts and labels too, so there is no
// smaller repaint. Restored only when the same view is still up — and, as above, nothing is
// measured on a pass that is not going to write.
function paintOverlay(view: string, html: string): void {
  const ovl = $("dashOverlay");
  if (!wouldPaint("dashOverlay", html)) { ovl.dataset.view = view; return; }
  const same = ovl.dataset.view === view;
  const keep = same ? ovl.querySelector<HTMLElement>(".ovl-b")?.scrollTop ?? 0 : restoreScroll;
  restoreScroll = 0;
  ovl.dataset.view = view;
  // A view with its own scrollers names them; a key that changed (another thread) starts at 0.
  const inner = same ? new Map([...ovl.querySelectorAll<HTMLElement>("[data-keep-scroll]")]
    .map((el) => [el.dataset.keepScroll!, el.scrollTop] as const)) : null;
  keepCaret(ovl, ".bvq", () => { paint("dashOverlay", html); });
  if (keep) {
    const b = ovl.querySelector<HTMLElement>(".ovl-b");
    if (b) b.scrollTop = keep;
  }
  for (const el of inner ? ovl.querySelectorAll<HTMLElement>("[data-keep-scroll]") : []) {
    const top = inner!.get(el.dataset.keepScroll!);
    if (top) el.scrollTop = top;
  }
}

// ---------- the thread reader ----------
// A row reads one thread in full. `gh_issue` caches on the same TTL as the board it
// was opened from, so closing a thread and opening it again is free. Guarded on the project
// AND the thread: a second read while the first is in flight must not paint the wrong body.
async function loadIssue(number: number, kind: string): Promise<void> {
  const r = root();
  issueAt = { number, kind };
  issueData = null;
  issueLoading = true;
  renderDash();
  let res: GhIssueRead | null = null;
  try {
    res = await invoke<GhIssueRead>("gh_issue", { root: r, number, kind, force: false, account: ghAccountFor(r) });
  } catch (e) {
    dlog("warn", `dash: reading #${number} failed: ${e}`);
  }
  if (root() !== r || issueAt?.number !== number) return;
  issueLoading = false;
  issueData = res;
  enter = "main";
  renderDash();
}

// Opening a thread from a list makes that list the rail; a rail row or a key moves within it.
function openThread(n: number, from?: RailFrom): void {
  if (from) {
    if (from !== "queue") listScroll = $("dashOverlay").querySelector<HTMLElement>(".ovl-b")?.scrollTop ?? 0;
    readFrom = from;
  }
  railOpen = false;   // a narrow pane's rail is a drawer, and picking from it closes it
  enter = "main";
  const th = gh.threads.find((x) => x.number === n);
  openView = "issue";
  void loadIssue(n, th?.kind === "pr" ? "pr" : "issue");
}

// ↑/↓ (and j/k) between the rail's threads, while the reader is up and nothing is typed into.
export function dashKey(e: KeyboardEvent): boolean {
  if (!dashMirror() || openView !== "issue" || !issueAt || sheet) return false;
  if (e.metaKey || e.ctrlKey || e.altKey || $("scrim").classList.contains("show")) return false;
  const el = e.target as HTMLElement | null;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return false;
  const dir = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
  if (!dir) return false;
  const n = stepThread(railNums, issueAt.number, dir);
  if (n !== null) { revealRail = true; openThread(n); }
  return true;
}

// One derivation for the card and the overlay: grouping and the verdict are the same work,
// and two call sites computing it separately is how two surfaces start disagreeing.
// An advisory its lockfiles already clear is no work, so it leaves the queue and the tally.
function depsNow(): { adv: Advisory[]; cleared: Advisory[]; prs: DepPr[]; out: OutRow[] } {
  const all = groupAdvisories(depReport?.alerts ?? [], depManifests);
  return {
    adv: all.filter((a) => !a.cleared),
    cleared: all.filter((a) => a.cleared),
    prs: depReport?.prs ?? [],
    out: outRows(depRun, depManifests),
  };
}

// ---------- how many rows Landed draws ----------
// The one measured number on this page, and the measurement is RELATIVE: `free` is the slack
// the last paint left over, never the list's own top. Why that, and why it leaves a column
// that hugs its content alone, is docs/dashboard.md.
let landedFit = LANDED_ROWS;
let landedDrawn = 0;    // rows the last paint actually had; a short page cannot fill the space
let fitting = false;    // the one extra pass a new fit costs must not ask for another
function fitLanded(): boolean {
  const col = $("dashMoved");
  const last = col.lastElementChild as HTMLElement | null;
  if (!last || !col.querySelector(".lgrows")) return false;   // no list drawn: nothing to fit
  const pad = parseFloat(getComputedStyle(col).paddingBottom) || 0;
  const used = last.getBoundingClientRect().bottom
    - col.getBoundingClientRect().top - col.clientTop + col.scrollTop + pad;
  const free = Math.floor((col.clientHeight - used) / ROW_H);
  // Banking room a page of this length cannot use would spend it in one overflowing paint on
  // the next project, which is longer.
  if (free > 0 && landedDrawn < landedFit) return false;
  const n = Math.max(LANDED_MIN, Math.min(LANDED_PAGE, landedFit + free));
  if (n === landedFit) return false;
  landedFit = n;
  return true;
}

// Teammates' spend over the band's window: every day of the range from `since`, not only the days
// you worked, since a teammate's busy day may be one you never opened the project.
function bandTeamSpend(since: number) {
  const keys = usageWindow(dashRange).map((u) => u.key).filter((k) => new Date(`${k}T00:00:00`).getTime() >= since);
  return shareMode() === "off" ? [] : projectTeamSpend(pid(), keys);
}

const liveIn = (path: string) => [...sessions.values()].filter((s) => (s.workdir || "") === path).length;
const liveHere = () => [...sessions.values()].filter((s) => s.colorKey === root());

export function renderDash(): void {
  if (!dashMirror()) return;
  // A teammate's work-log line can arrive over sync while the pane is open; a file's line wins.
  for (const [k, v] of Object.entries(serverDigest(pid()))) {
    if (!teamSummaries.has(k)) { teamSummaries.set(k, v.line); fromServer.add(k); }
    else if (fromServer.has(k)) teamSummaries.set(k, v.line);   // a newer server line for the same day
  }
  // The bars are `<i>`s of colour, so aria-busy is what says the pane is working.
  $("dashPane").setAttribute("aria-busy",
    loading || ghLoading || landedLoading || queueRunning || maintLoading ? "true" : "false");
  const now = Date.now();
  paintMaint(now);
  if (dashTab === "atlas") paintAtlas();

  // ---- column A: what is running here, this project's verbs, the repo and its checkouts ----
  // Externals count as running here: they are somebody else's terminal in this project, they
  // already have a row in the sidebar, and a section that ignored them said "nothing running"
  // over four live sessions.
  const live: LiveRow[] = [
    ...liveHere().map((s) => ({
      id: s.id,
      label: s.title || s.branch || "session",
      glyph: GLYPH[statusKey(s)] ?? "○",
      cls: GCLASS[statusKey(s)] ?? "g-idle",
      ctx: s.ctxPct != null ? `${Math.round(s.ctxPct)}%` : "",
      branch: s.branch ?? "",
    })),
    ...externals.filter((e) => (e.repo_root || e.cwd) === root()).map((e) => ({
      id: e.session_id,
      label: e.name || basename(e.cwd) || "terminal",
      glyph: "»",
      cls: extWorking(e) ? "g-work" : "g-idle",
      ctx: "",
      branch: e.branch ?? "",
      ext: true,
    })),
  ];
  const forge = facts?.forge ?? null;
  const on: HostRead = { label: forgeLabel(forge), checks: prChecks };
  const accounts = tier === "forge" && can(forge, "accounts");
  // The main checkout is read by this pane and swept into `dirtyByFolder` for the dot, so
  // prefer the pane's own: two reads of one folder must not put two numbers on one screen.
  const statFor = (p: string) => (p === worksetDir() ? mainWork : dirtyByFolder.get(p));
  // The Repository card crosses the `loading` branch: it answers from `factsKnown` and the
  // heads probe, both already in hand, and waiting on the transcript scan would hide it.
  paint("dashHere", liveHereCard(live)
    + verbTiles()
    + (loading ? cardSkeleton(2) : checkoutCard(syncNow(), factsKnown, heads, liveIn, statFor))
    + projectFoot(effectiveAgent(root()).label,
      accounts ? ghWho(ghAccountFor(root()), ghLogins).login ?? "" : "", claimsOn(),
      ghPickable(ghLogins), accounts ? ghOutdated : null, overrideCount(root()), on.label));

  // ---- column B: what moved since you were last here, the working set, what landed ----
  const f = bandFacts(days, sinceAt, now, isBotAuthor);
  // The offer counts closed days with commits, not sentences in hand: a solo day's
  // project line is not bought until somebody wants a digest.
  const unshared = shareMode() === "git" && !offerRefused() && canShare(tier) && !hasDigest && !digestOk().includes(root())
    ? days.filter((d) => dayIsClosed(d) && d.commits.length > 0).length
    : 0;
  // A day stage 2 is going to ask for gets its box before the sentence exists; `stage` says
  // the pass is that far along and `summaryDays` that this day is one it will reach, so a box
  // is never promised for a day the pass is no longer paying for.
  const byKey = new Map(days.map((d) => [d.key, d]));
  const willBuy = new Set(summaryDays(now, "project").map((d) => d.key));
  const pending = (k: string): boolean => {
    const d = byKey.get(k);
    return !!d && dashSummaries && stage === "project" && sharedDay(d)
      && !teamSummaries.has(k) && willBuy.has(k);
  };
  // Which already-paid-for sentence each day has is decided here, never in the view: your
  // own line first, the project's where you have none.
  const lines: BandLine[] = f.keys.map((k) => ({
    key: k,
    when: byKey.get(k)?.when ?? 0,
    commits: byKey.get(k)?.commits.length ?? 0,
    text: summaries.get(k) ?? teamSummaries.get(k) ?? "",
    team: !summaries.has(k) && teamSummaries.has(k),
    writing: writing?.key === k || pending(k),
  })).filter((l) => l.text || l.writing).slice(0, SINCE_LINES);
  const layout = layoutGraph(landed?.commits ?? []);
  const rows: LiteRow[] = (botFold
    ? foldBots(layout.rows, isBotAuthor)
    : layout.rows.map((row) => ({ kind: "commit", row } as const))).slice(0, landedFit);
  // Both figures are of the rows SHOWN: the chip would otherwise count commits nothing on the
  // page stands for, and the graph cell would keep a track no visible row reaches.
  const hidden = rows.reduce((n, r) => n + (r.kind === "fold" ? r.fold.commits.length : 0), 0);
  const span = rows.reduce((n, r) => Math.max(n, (r.kind === "commit" ? r.row : r.fold.row).span), 1);
  // The page is its own cheapest source for HEAD, and no HEAD on it means no ring: a page of
  // every ref cannot name the checkout, and row 0 is whichever branch happens to be newest.
  const head = layout.rows.find((r) => parseRefs(r.c.refs).some((c) => c.kind === "head"))?.c.sha ?? "";
  landedDrawn = rows.length;
  const movedChanged = paint("dashMoved", (loading
      ? bandSkeleton(tier)
      : sinceBand(f, lines, densePerDay(days, dashRange, now), dashRange, tier, factsKnown, unshared, bandTeamSpend(f.since), noModel && dashSummaries ? { text: noModelNow(), signIn: claudeFound !== false && signedOut().includes("claude") } : null))
    + worksetCard(worksetDir(), worksetTitle(), mainWork, factsKnown && tier !== "none")
    + landedCard({
      rows, span, head, hidden, on: botFold,
      loading: landedLoading, known: factsKnown && tier !== "none",
    }));

  // ---- column C: one ranked queue over what were four cards ----
  const holder = (t: GhThread) => holderOf(t, gh.viewer, claims.filter((c) => c.root === root()), now,
    leaseFor(pid(), t.kind === "pr" ? "pr" : "issue", t.number), ghLogins.map((a) => a.login));
  const stale = staleCandidates(gh.threads, kept, now).map((t) => ({ t, why: quietFor(t.updated_at, now) }));
  const dn = depsNow();
  const dtally = depTally(dn.adv, dn.prs, dn.out);
  // A note of yours that is also committed is one row, not two; the shared copy is theirs.
  const theirs = sharedNow().filter((n) => !noteList(root()).some((x) => x.id === n.id));
  const items = rankQueue({
    threads: gh.threads, stale, adv: dn.adv, prs: dn.prs, out: dn.out,
    notes: noteList(root()), shared: theirs, holder, now,
    // The cache and the snapshot only: Today never scans, and a scan kept from last session dates its row.
    ci: maintHere() ? ciRows(maintOf(root())?.kept ? null : maintInput(root()), maintSnap(root()), now) : [],
  });
  // The search is the pool and the chips narrow it: the tally is of everything the search
  // left, never of what the filter left, so a chip still says what it would reveal.
  const found = searchQueue(items, queueQuery);
  // A search folds nothing: its result is the pool you asked for (docs/dashboard.md).
  const shown = filterQueue(found, queueFilter);
  // Read from the queue, the queue IS the list: the reader covers the other two columns only.
  const beside = openView === "issue" && readFrom === "queue" && issueAt !== null;
  paintNext(queueCard(queueQuery.trim() ? plainRows(shown) : foldQueue(shown, queueOpen),
      queueTally(found), queueFilter, queueQuery, gh.available || !ghLoading, !depLoading,
      beside ? issueAt!.number : null, on)
    + boardNote(on.label, [...(gh.available ? gh.problems ?? [] : []), ...(checksNote ? [checksNote] : [])])
    + (tier === "forge" && !gh.available && gh.reason
      ? ghUnavailable(gh.reason, facts, ghLogins, ghWho(ghAccountFor(root()), ghLogins), ghOutdated) : "")
    + missingCard(tier, facts));

  const ovl = $("dashOverlay");
  ovl.classList.toggle("show", openView !== null);
  ovl.classList.toggle("beside", beside);
  if (openView === null) ovl.dataset.view = "";
  else if (openView === "notes") {
    const mineShared = new Set(sharedNow().map((n) => n.id));
    paintOverlay(openView, notesOverlay(noteList(root()), theirs, mineShared, canShareHere()));
  }
  else if (openView === "work") {
    const f = { kind: workKind, labels: workLabels, free: workFree, query: workQuery };
    const held = (t: GhThread) => holder(t) !== null;
    const rows = filterWork(gh.threads, f, held);
    paintOverlay(openView, workOverlay({
      groups: bucketed(rows, now), slug: facts?.slug ?? name(), total: gh.threads.length,
      shown: rows.length, filter: f, tally: workTally(gh.threads, f, held), holder, on,
      loading: ghLoading || !factsKnown, missing: gh.available ? (gh.problems ?? []).join("; ") : gh.reason ?? "",
    }));
  }
  else if (openView === "triage") paintOverlay(openView, triageOverlay(stale, kept, canShare(tier)));
  else if (openView === "issue" && issueAt) {
    const t = gh.threads.find((x) => x.number === issueAt!.number);
    // The rail is the list in the order it was on screen: the table's buckets, the queue's rank.
    const rows: RailRow[] = readFrom === "work"
      ? bucketed(filterWork(gh.threads, { kind: workKind, labels: workLabels, free: workFree, query: workQuery },
        (x) => holder(x) !== null), now).flatMap((g) => g.rows).map((x) => ({ t: x, held: holder(x) }))
      : readFrom === "triage"
        ? stale.map(({ t: x, why }) => ({ t: x, held: holder(x), why, triage: true }))
        : shown.flatMap((i) => i.kind === "work" && i.thread ? [{ t: i.thread, held: holder(i.thread), triage: !!i.triage }] : []);
    railNums = rows.map((r) => r.t.number);
    paintOverlay(openView, issueOverlay({
      rail: { from: readFrom, rows, open: railOpen },
      number: issueAt.number, kind: issueAt.kind, slug: facts?.slug ?? name(), forge,
      data: issueData, loading: issueLoading, held: t ? holder(t) : null, now,
    }));
    if (revealRail) {
      revealRail = false;
      ovl.querySelector<HTMLElement>(".rd-rail .rr.on")?.scrollIntoView({ block: "nearest" });
      if (beside) document.querySelector<HTMLElement>("#dashNext .qrow.reading")?.scrollIntoView({ block: "nearest" });
    }
    if (enter) {
      ovl.querySelector<HTMLElement>(enter === "main" ? ".rd-main > .iss" : ".rd-rail")?.classList.add("enter");
      enter = null;
    }
  }
  else if (openView === "deps") {
    paintOverlay(openView, depsOverlay({
      tab: depTab, adv: dn.adv, cleared: dn.cleared, prs: dn.prs, out: dn.out,
      manifests: depManifests, tools: depTools, tally: dtally,
      picked: depSel.picked, outPicked: depOutSel.picked,
      headState: pickState(pickCtx("advisories"), depSel.picked),
      outHeadState: pickState(pickCtx("stale"), depOutSel.picked),
      slug: facts?.slug ?? name(), loading: depLoading,
      host: on.label, feed: hasFeed(),
      scanning: depScanning, scanned: depScanned, scanError: depScanError,
      // A reason only when it cost us something: an unavailable half with rows anyway
      // (the PR list answered, the alert scope did not) still says why the alerts are absent.
      reason: tier !== "forge"
        ? "Advisories and bot pull requests need a code host. The manifests and the scan below do not."
        : depReason(depReport, hasFeed()),
      dashboard: renovateDashboard(gh.threads),
    }));
  }
  else if (openView === "branches") {
    const rows = branchRowsNow();
    paintOverlay(openView, branchesOverlay({
      tab: branchTab, rows, checkouts: checkoutRowsNow(),
      root: root(), project: name(),
      picked: branchSel.picked, cpicked: coSel.picked,
      headState: pickState(pickCtx("branches"), branchSel.picked),
      coHeadState: pickState(pickCtx("checkouts"), coSel.picked),
      filter: branchFilter, query: branchQuery, now, untouchedDays: untouchedDays(),
      trunk: trunkOf(branchData?.branches ?? []), remoteName: remoteFor(rows),
      protect: branchProtect,
      prs: branchPrs, prsLoading: branchPrsLoading,
      busy: branchBusy, prog: rowProg, loading: branchData === null, result: branchResult,
    }));
  }

  $("dashSheet").classList.toggle("show", sheet !== null);
  $("dashScrim").classList.toggle("show", sheet !== null);
  if (sheet?.kind === "close") paint("dashSheet", closeSheet(sheet.t, closeComment(sheet.t, now), facts?.slug ?? name(), on.label));
  else if (sheet?.kind === "dispatch") {
    const agent = effectiveAgent(root());
    const mode = providerPermissionMode(agent.id, permissionModeFor(agent.id, root()));
    const html = dispatchSheet(sheet.t, policy, allow, `${agent.label} · ${mode?.label ?? "terminal config"}`, holder(sheet.t), whereView());
    keepCaret($("dashSheet"), "#dashDispBranch", () => { paint("dashSheet", html); });
  } else if (sheet?.kind === "deps") {
    const agent = effectiveAgent(root());
    const mode = providerPermissionMode(agent.id, permissionModeFor(agent.id, root()));
    paint("dashSheet", depSheet(sheet.title, sheet.brief,
      `${agent.label} · ${mode?.label ?? "terminal config"}`, sheet.brief.split("\n").length));
  }

  // The fit is an INPUT to the markup, so it is measured once the markup is down and only after
  // a pass that wrote: an unchanged paint moved nothing, and a layout read on every renderAll
  // frame would force the reflow the guards exist to avoid. A hidden column measures 0, so only on Today.
  if (movedChanged && !landedLoading && !fitting && dashTab === "today") {
    fitting = true;
    try { if (fitLanded()) renderDash(); } finally { fitting = false; }
  }
}

// Name and location only: a project has no branch chip or session title, and the
// project verbs live in the inspector.
export function renderDashHeader(): void {
  // ✕ leaves the pane rather than closing anything of the project's — this is a place you
  // look, not a session you own — and lands on the home stage, as Escape does.
  const xb = $("btnClose") as HTMLButtonElement;
  xb.hidden = false;
  xb.title = "Close this project view (Esc)";
  $("hProj").textContent = name();
  const hb = $("hBranch");
  hb.hidden = true;
  $("hTitle").textContent = "";
  setHeadPath(root());
  // The project wears its own icon and colour here, as it does in the sidebar: one glyph store.
  const av = $("hAvatar");
  const ic = iconFor(root());
  av.style.background = ic ? "transparent" : accentFor(root());
  av.innerHTML = ic
    ? `<img class="picon" src="${escAttr(ic)}" alt="" />`
    : esc((name()[0] || "?").toUpperCase());
  // What the folder IS, on its own line: the remote it answers to and whether its work log is
  // committed. Both are facts about the project, not about the session you happen to be in.
  $("hChips").innerHTML = [
    facts?.slug ? `<span class="chip">${esc(facts.slug)}</span>` : "",
    facts?.host && !facts.slug ? `<span class="chip">${esc(facts.host)}</span>` : "",
    !factsKnown ? "" : tier === "none" ? `<span class="chip warn">not a repo</span>` : "",
    hasDigest ? `<span class="chip acc" title="This project has a committed .episko/digest.md">.episko/ shared</span>` : "",
  ].filter(Boolean).join("");
}

// ---------- open / close ----------
export function openDashboard(project: string, path: string, tab?: DashTab, door?: Door): void {
  // Its loads read manifests and tasks; the "No project" group draws no door to it, and this holds the rest.
  if (inLoose(path, looseDir)) return;
  const changed = root() !== path;
  invalidatePaintCache();   // unconditionally: a session visited in between overwrote #inspector
  setMirror({ kind: "dash", root: path, name: project });
  setActiveId(null);
  for (const x of sessions.values()) x.pane.classList.remove("active");
  takeStage("dash");
  document.documentElement.style.setProperty("--accent", accentFor(path));
  // A new project inherits nothing: everything below is an answer about a folder, and
  // `renderAll` paints before `loadDash` reaches its first await.
  if (changed) {
    // Read this project's stamp BEFORE writing today's over it: the other order leaves the
    // band measuring from now, so it says nothing has moved for ever and no test sees it.
    sinceAt = seenAt(seen, path);
    seen = stampSeen(seen, path, Date.now());
    saveSeen(seen);
    days = []; heads = []; facts = null; openView = null; dispBranches = null;
    queueFilter = "all"; queueQuery = ""; queueOpen.clear(); botFold = true;
    workKind = "all"; workLabels = new Set(); workFree = false; workQuery = "";
    landed = null; landedLoading = false;
    issueAt = null; issueData = null; issueLoading = false; railNums = []; railOpen = false;
    tier = "none"; factsKnown = false; loading = true; ghLoading = false;
    gh = { available: false, reason: null, threads: [], viewer: null };
    prChecks = new Map(); checksNote = "";
    kept = []; shared = []; hasDigest = false; sheet = null; writing = null;
    // Branch state never carries across projects: another repo's merges must not vouch for this one.
    branchData = null; branchPrs = null; branchPrsLoading = false; branchPrsGen++; branchProtect = NO_PROTECT;
    branchSel = emptyPick(); coSel = emptyPick(); branchResult = null; branchBusy = false;
    branchTab = "branches"; branchFilter = "all"; branchQuery = "";
    // Another project's advisories must never be read under this one's name; the scan is
    // dropped with them, since it was an answer about that folder's lockfile.
    depReport = null; depManifests = []; depTools = []; depVerify = []; depLoading = false;
    depSel = emptyPick(); depOutSel = emptyPick(); depTab = "vulns";
    depRun = null; depScanned = ""; depScanError = ""; depScanning = "";
    // `syncing` is not reset: it names a folder a real git process is still running in.
    mainWork = undefined;
    dashTab = "today"; maintLoading = false;
    $("dashMaint").innerHTML = "";   // the paint cache was just cleared, so this is its write too
  }
  maintFor = "";   // the first look at Maintenance per open asks; a scan in flight keeps its own guard
  if (tab) dashTab = tab;
  enterAtlas(project, path);
  if (!tabHere(dashTab)) dashTab = "today";
  showTab();
  host.renderAll();
  void loadDash();
  if (dashTab === "maint") lookMaint();
  if (dashTab === "atlas") lookAtlas();
  if (door) openDashDoor(door);
}

// A Maintenance board number's door: the view that acts on what it counts, with that already picked.
function openDashDoor(d: Door): void {
  if (d.to === "branches") { branchFilter = d.filter; branchQuery = ""; openDashView("branches"); return; }
  if (d.to === "checkouts") { openDashView(d.to); return; }
  // After the view opens: its tier fallback must not override the tab the number counts.
  if (d.to === "deps") { openDashView("deps"); if (d.tab) { depTab = d.tab; renderDash(); } return; }
  if (d.to === "work") {
    openDashView("work");
    workKind = d.kind; workLabels = new Set(); workFree = false; workQuery = "";
    renderDash();
    return;
  }
  if (d.to !== "landed") return;   // a fetch and a page never leave Maintenance
  if (dashTab !== "today") setDashTab("today");
  renderDash();
  $("dashMoved").scrollIntoView({ block: "start" });
}

export function closeDashboard(): void {
  if (!dashMirror()) return;
  setMirror(null);
  openView = null;
  takeStage("home");   // the collapsed rail is dash-only, and renderAll never re-takes the stage
}

// Esc steps out one layer at a time: sheet, overlay, then the pane. Same rule as the
// commit graph's overlay, which is why main.ts calls this rather than closeDashboard.
export function dashEscape(): boolean {
  if (!dashMirror()) return false;
  if (sheet) { sheet = null; renderDash(); return true; }
  if (openView) { openView = null; renderDash(); return true; }
  closeDashboard();
  host.renderAll();
  return true;
}

// The ribbon's day popover. Everything in it is already in `days`, so a click on the chart
// never reaches disk; `densePerDay` is re-run only to name the day a quiet bar stands for,
// from the same inputs the paint used. ./dash decides what is in the card, ./menu draws it.
function openDayMenu(at: HTMLElement): void {
  const key = at.dataset.dashday!, r = root();
  const when = densePerDay(days, dashRange, Date.now()).find((x) => x.key === key)?.when ?? 0;
  const card = dayCard(days.find((x) => x.key === key));
  openMenu(at, {
    title: fmtDayLong(when),
    sub: card.tally,
    accent: accentFor(r),
    groups: card.groups,
    onPick: (id) => {
      if (id === "graph") host.openGraph(r, { from: when, to: when + 86_400_000, label: fmtDayLong(when) });
      else if (id.startsWith("sha:")) {
        const sha = id.slice(4);
        host.copyText(sha, `${sha.slice(0, 7)} copied`);
      }
    },
  });
}

// An enlarge overlay, from a card's ⤢ on either tab. Checkouts is a tab of the Branches view,
// not a view: one table, one selection model.
function openDashView(v: string): void {
  const was = openView;
  const branchy = v === "branches" || v === "checkouts";
  if (branchy) branchTab = v === "checkouts" ? "checkouts" : "branches";
  openView = branchy ? "branches" : (v as typeof openView);
  // Advisories is the wrong first tab where there can never be one; without a code host
  // the scan is the only half of this view there is.
  if (openView === "deps" && tier !== "forge") depTab = "stale";
  else if (openView === "deps" && !hasFeed() && depTab === "vulns") depTab = "prs";
  // Opened from a narrowed queue, the view starts on the same kind.
  if (openView === "work" && was === null) workKind = queueFilter === "iss" || queueFilter === "pr" ? queueFilter : "all";
  if (was === "issue" && openView === readFrom) restoreScroll = listScroll;
  renderDash();
  if (branchy) void loadBranches();
}

// ---------- the Maintenance tab ----------
// The columns are hidden, never rebuilt, so the draft in #dashJot and Landed's fit both survive. The tabs
// stand in the stage header, which carries the tab as well: its atlas controls belong to one of them.
function showTab(): void {
  $("dashPane").dataset.tab = $("stageHead").dataset.tab = dashTab;
  for (const b of $("dashTabs").querySelectorAll<HTMLElement>("[data-dashtab]")) {
    const on = b.dataset.dashtab === dashTab;
    b.hidden = !tabHere(toTab(b.dataset.dashtab));
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  }
  fitHeadTabs();
}

/** A tab somebody asked for: what lay over the pane does not cover the header, so it has to go. */
function toDashTab(tab: DashTab): void {
  openView = null; branchResult = null; sheet = null;
  setDashTab(tab);
}

function setDashTab(tab: DashTab): void {
  dashTab = tabHere(tab) ? tab : "today";
  showTab();   // now, not on the coalesced pass: ⌘I and the tour read the pane's tab straight after
  if (tab === "maint" && maintFor !== root()) lookMaint();
  if (dashTab === "atlas") lookAtlas();
  host.renderAll();   // ◨ is greyed or lit from the truth by the pass
}

/** The tour's "today" need: a step lighting a Today column must not find it hidden. */
export function dashToday(): void { if (dashMirror() && dashTab !== "today") setDashTab("today"); }

/** Where on this pane the stage is: what main.ts's `here()` records for back/forward (./nav). */
export const dashPlace = (): Place => dashTab === "maint" ? { tab: "maint", sub: dashSub }
  : dashTab === "atlas" ? atlasAt() : { tab: "today" };

/** A place on a tab the project no longer has would lead to Today, and Back would never get past it. */
export const dashPlaceLive = (r: string, at?: Place): boolean => at?.tab === "atlas" ? atlasTab(r) : true;

/** Back/forward's way in. Same project: only the tab moves, since `openDashboard` re-reads it all. */
export function openDashboardAt(project: string, path: string, at?: Place): void {
  const tab = at && toTab(at.tab);
  if (at?.tab === "maint" && MAINT_SUBS.includes(at.sub as MaintSub)) dashSub = at.sub as MaintSub;
  // A step within the atlas moves the viewer only: a look at the tab would read every capture again.
  if (tab && root() === path) { if (tab !== "atlas" || dashTab !== "atlas") setDashTab(tab); }
  else openDashboard(project, path, tab);
  if (tab === "atlas") goAtlas(at?.hash ?? "");   // after the project is the atlas's too
}

/** ⌘K's way to the tab, and *Undo*'s after *Not for this project*. */
export function openDashboardAtlas(project: string, path: string): void {
  if (root() !== path) { openDashboard(project, path, "atlas"); return; }
  enterAtlas(project, path);
  toDashTab("atlas");
}

/** Whether this pane shows its project's Maintenance, so that a setup answered here stays here. */
export const dashMaintUp = (): boolean => !!dashMirror() && dashTab === "maint" && maintHere();
/** Switched on while the offer stood here: the tab is already up, and looking at it is the first ask. */
export function dashMaintSwitched(on: string[]): void {
  if (dashMaintUp() && on.includes(root())) lookMaint();
}

/** Whether this project has the tab may have changed; one that has gone falls back to Today. */
export function atlasTabChanged(): void {
  if (!dashMirror()) return;
  if (tabHere(dashTab)) showTab();
  else setDashTab("today");
}

/** The header's Maintenance popover: this project's tab, at a sub-tab and board when a line names one.
 *  Choosing the tab is the ask, as a click on it here is. */
export function openDashboardMaint(project: string, path: string, sub: MaintSub = "overview", board?: BoardId | null): void {
  if (root() !== path) openDashboard(project, path, "maint");
  else if (dashTab !== "maint") setDashTab("maint");
  openMaintSub(sub, board);
}

// Painted now so the board is there to scroll to; scoped, since the fleet draws the same ids. A cell
// that cannot check lands on its tab's Coverage, which says why.
function openMaintSub(sub: MaintSub, board?: BoardId | null, cover = false): void {
  dashSub = sub;
  if (dashTab !== "maint") setDashTab("maint");
  renderDash();
  host.renderAll();   // the pass records the sub-tab for back/forward
  if (board === undefined && !cover) return;
  const box = $("dashMaint");
  const at = cover ? box.querySelector<HTMLElement>(".mt-cover") : board ? box.querySelector<HTMLElement>(`#mtb-${board}`) : null;
  (at ?? box.querySelector(".mt-tabs"))?.scrollIntoView({ block: "start" });
  (at ?? box.querySelector<HTMLElement>(".mt-tabs .bvtab.on"))?.focus({ preventScroll: true });
}

const emptyInput = (): MaintInput => ({ det: null, reports: {}, skip: [] });

// The cache only: `loadMaint` is the one thing here that asks, and a render never reaches it.
// The sub-tabs are the fleet's model narrowed to this project (docs/maintenance.md).
function maintNow(now: number): MaintDash {
  const r = root(), e = maintOf(r), inp = maintInput(r) ?? emptyInput(), nm = name();
  const th = clampMaint(inp.det?.config.thresholds);
  const cells = facetCells(inp, th, now), rows = tabFindings(r, inp, th, now), prod = prodChecks(inp);
  const dn = depsNow(), tally = depTally(dn.adv, dn.prs, dn.out);
  const quiet = depSilent(tally, depTools) && !depLoading;
  const host = hostSummary(inp, th, now);
  const prog = projectProgress(r);
  const busy = [...new Set([...e?.live ?? []].flatMap((id): Facet[] => { const f = findSource(id)?.facet; return f ? [f] : []; }))];
  const model = tabModel(dashSub === "overview" ? null : dashSub, [{ path: r, inp, cells, rows }], r, now);
  return {
    card: {
      path: r, name: nm, accent: accentFor(r), icon: iconFor(r), sub: "", cells, findings: rows, band: projectBand(cells),
      reading: maintLoading || (!!e && (e.detecting || e.out > 0)), err: e?.err ?? null,
      stale: !!e && (e.detecting || e.out > 0) && e.at > 0, prog: prog && prog.frac, busy,
    },
    rows, offers: offers(r, inp), setups: coverSetups(r, inp), checked: e?.at ?? 0,
    progress: prog && { frac: prog.frac, text: progressText(prog, true), now: readingNow(prog) },
    tab: {
      ...model, thumbs: thumbsFor(model.boards?.probes.map((x) => x.thumb) ?? []),
      where: { reading: proposals.get(r)?.kind === "deploy" ? [r] : [], queued: whereQueued.filter((x) => x === r), answering: whereAnswering.has(r) ? [r] : [] },
      sub: dashSub, filter: { root: r, name: nm }, adv: { ...maintAdv }, names: { [r]: nm },
      faces: { [r]: { icon: iconFor(r), accent: accentFor(r) } }, accounts: ghReadsAs([r], ghAccountFor, ghLogins),
      prod: { projects: prod.length ? 1 : 0, checking: askingFor(r, prod), sources: prod, hosts: host?.allowed ? [host.alias] : [] },
      dash: {
        outdated: quiet ? null : outdatedText(depScanned !== "", tally.outdated, depTools.find((x) => !x.blocked)?.label ?? null),
        deps: !quiet,
        proposing: proposals.get(r) ?? null,
        fixes: Object.fromEntries(dn.adv.flatMap((a) => [a.ghsa, a.cve ?? ""].filter(Boolean).map((k) => [k.toUpperCase(), FIX_TEXT[a.worst]]))),
      },
    },
    cover: coverRows(inp), forge: forgeText(inp), unreadable: !!inp.det && !inp.det.config.readable,
    deploy: inp.det?.deploy ?? null, detected: !!inp.det, probes: probeRows(inp, th, now), host,
    domains: domainStates(inp, th, now), errors: errorSummary(inp, th, now),
  };
}

// The tab's count is the card's red and amber lines, from whatever the cache holds; it never asks.
function paintMaint(now: number): void {
  const r = root(), inp = maintHere() ? maintInput(r) : null;
  const fs = inp ? findings(r, inp, clampMaint(inp.det?.config.thresholds), now) : [];
  const bad = fs.filter((f) => f.level === "bad").length, n = bad + fs.filter((f) => f.level === "warn").length;
  const badge = $("dashMaintN");
  badge.textContent = n ? String(n) : "";
  badge.className = `n${bad ? " l-bad" : n ? " l-warn" : ""}`;
  fitHeadTabs();
  if (dashTab === "maint") {
    const box = $("dashMaint"), html = maintHere() ? maintDashHtml(maintNow(now)) : maintOfferHtml(name(), maintAny());
    if (wouldPaint("dashMaint", html)) { painted.set("dashMaint", html); holdMaintPlace(box, html); }
  }
}

// Prefilled, never sent, as on the fleet. The target is the finding's, not the stage's:
// the verb awaited task discovery first, and the stage may have moved since.
async function prefillAgent(project: string, path: string, text: string): Promise<void> {
  const sid = await host.launch(project, path, { colorKey: path });
  if (typeof sid !== "string") return;   // the launch already toasted
  prefillFresh(sid, text);
  toast("Started and prefilled. Read it, then press Enter");
}

const maintHost: MaintHost = {
  scan: (force) => { void loadMaint(force); },
  nameOf: (r) => r === root() ? name() : basename(r),
  prefill: (project, path, text) => { void prefillAgent(project, path, text); },
  terminal: (project, path, cmd) => host.handToTerminal(project, path, cmd),
  pickAccount: (at, r, then) => openGhPicker(at, r, then),
  // Review lands here: on this project it is a tab switch, not a second load of the pane.
  openDashboard: (n, p, tab, door) => {
    if (p !== root()) openDashboard(n, p, tab, door);
    else if (door) openDashDoor(door);
    else setDashTab(tab ?? "maint");
  },
  openTab: (sub, _root, board) => openMaintSub(sub, board),
  openCover: (facet) => openMaintSub(FACET_TAB[facet], null, true),
  render: () => renderDash(),
  openView: (v) => openDashView(v),
  openAcross: (sub) => host.openFleetMaint(sub, root()),
  deploy: (r, what) => { if (what === "file") host.openConfig(r); else if (what === "stop") host.stopPropose(r); else host.proposeDeploy(r); },
  setup: (r, what) => { if (what === "file") host.openConfig(r); else if (what === "stop") host.stopPropose(r); else host.proposeMaint(r); },
  roots: () => [root()],
  openSettings: (section, row) => host.openSettings(section, row),
};

// ---------- events ----------
// One delegated listener, bound once: the markup is rebuilt wholesale on every change.
export function wireDashboard(): void {
  // The box Landed is fitted to changes on a window resize, on ⌘I and when the rail collapses,
  // and none of the three reaches this module as an event. Observing the column is safe: its
  // own box is the grid's, so painting into it cannot call this back. Behind Maintenance it
  // measures 0, which would fit Landed to nothing; the return to Today fires it at full size.
  new ResizeObserver(() => { if (dashMirror() && dashTab === "today" && fitLanded()) renderDash(); }).observe($("dashMoved"));
  $("dashPane").addEventListener("keydown", (e) => { maintKey(e, maintHost); });

  // The tabs and the atlas's controls are in the stage header, outside the pane.
  tabRowKeys($("dashTabs"));
  tabRowKeys($("atlasViewList"));
  $("stageHead").addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const tab = t.closest<HTMLElement>("[data-dashtab]");
    if (tab) toDashTab(toTab(tab.dataset.dashtab)); else atlasClick(t, e.detail === 0);
  });

  $("dashPane").addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    // Maintenance's cards are not this pane's rows: their one prober is asked before any data-dash*.
    if (maintClick(t, maintHost)) return;
    const offer = t.closest<HTMLElement>("[data-mtoffer]");
    if (offer) { if (offer.dataset.mtoffer === "on") host.setMaint(root(), true); else host.openMaintSetup(); return; }
    if (atlasClick(t)) return;
    const tab = t.closest<HTMLElement>("[data-dashtab]");
    if (tab) { setDashTab(toTab(tab.dataset.dashtab)); return; }

    // Select-all, for every tick-box table on this pane: the header tick and the bar's
    // buttons write the same attribute, so one branch answers four tables.
    const pall = t.closest<HTMLElement>("[data-dashpickall]");
    if (pall) { setSel(pall.dataset.dashpickall as PickKind, (cur, ctx) => togglePickAll(cur, ctx)); return; }
    const pnone = t.closest<HTMLElement>("[data-dashpicknone]");
    if (pnone) { setSel(pnone.dataset.dashpicknone as PickKind, () => pickNone()); return; }

    // A day of the band's ribbon. The click must stop here: main.ts's outside-click closer
    // would otherwise shut the popover this very click just opened.
    const bar = t.closest<HTMLElement>("[data-dashday]");
    if (bar) { e.stopPropagation(); openDayMenu(bar); return; }

    // The Repository card carries the inspector's `data-dashact` verbs: one vocabulary, two hosts.
    const gact = t.closest<HTMLElement>("[data-dashact]");
    if (gact) { dashAction(gact.dataset.dashact!); return; }

    // The queue's chips narrow one list; the ⤢ beside them is what opens a view. An empty
    // chip is `aria-disabled` rather than `disabled` — a disabled control swallows the pointer
    // events ./dom's tooltip listens for, and that tip is what says why the chip is empty —
    // so the inert half is refused here instead.
    const qf = t.closest<HTMLElement>("[data-dashqfilter]");
    if (qf) {
      if (qf.classList.contains("off")) return;
      queueFilter = qf.dataset.dashqfilter as QueueFilter;
      renderDash();
      return;
    }
    // The search's ✕ empties the box and puts the caret back in it: clearing a search is
    // usually the start of the next one.
    if (t.closest("[data-dashqclear]")) {
      queueQuery = "";
      renderDash();
      $("dashNext").querySelector<HTMLInputElement>(".qq")?.focus();
      return;
    }
    // A folded run opens and closes in place; the ranking decided where it sits.
    const qfold = t.closest<HTMLElement>("[data-dashqfold]");
    if (qfold) {
      const k = qfold.dataset.dashqfold!;
      if (!queueOpen.delete(k)) queueOpen.add(k);
      renderDash();
      return;
    }
    // One probe for the Landed card's chip and every folded row: both mean the same thing.
    const fold = t.closest<HTMLElement>("[data-dashfold]");
    if (fold) { botFold = !botFold; renderDash(); return; }

    // Mark read moves the band's floor to now for this visit only. The stored stamp was already
    // written when the pane opened, so there is nothing to save and nothing to undo on the next one.
    const seenBtn = t.closest<HTMLElement>("[data-dashseen]");
    if (seenBtn) { sinceAt = Date.now(); renderDash(); return; }

    if (t.closest("[data-dashworklog]")) { void enableDigest(); return; }
    if (t.closest("[data-dashworklogno]")) {
      localStorage.setItem(NO_KEY, JSON.stringify([...readList<string>(NO_KEY), root()]));
      toast("Not offered again here. Project menu › Sharing decides where notes go");
      renderDash();
      return;
    }

    if (t.closest("[data-dashsetup]")) {
      // An unsettled match is mended on a host already there, so nothing new is filled in.
      const h = facts?.problem ? { webUrl: "", sshHost: "" } : hostSetup(facts);
      if (h) host.setupForge?.(h);
      return;
    }

    const view = t.closest<HTMLElement>("[data-dashopen-view]");
    if (view) { openDashView(view.dataset.dashopenView!); return; }
    if (t.closest("[data-dashclose-view]")) { openView = null; branchResult = null; renderDash(); return; }
    if (t.closest("[data-dashrail]")) { railOpen = !railOpen; enter = railOpen ? "rail" : null; renderDash(); return; }
    // The drawer covers its own ☰, so the dimmed reader beside it is what closes it.
    if (railOpen && t.closest(".rd-main")) { railOpen = false; renderDash(); return; }

    // ---- the Open work view ----
    // A row's label sits inside the row's `data-dashurl`, so it is probed long before that.
    const wkind = t.closest<HTMLElement>("[data-dashwkind]");
    if (wkind) { workKind = wkind.dataset.dashwkind as WorkKind; renderDash(); return; }
    if (t.closest("[data-dashwfree]")) { workFree = !workFree; renderDash(); return; }
    const wlabel = t.closest<HTMLElement>("[data-dashwlabel]");
    if (wlabel) {
      const l = wlabel.dataset.dashwlabel!;
      workLabels = new Set(workLabels);
      if (!workLabels.delete(l)) workLabels.add(l);
      renderDash();
      return;
    }
    if (t.closest("[data-dashwlabelclear]")) { workLabels = new Set(); renderDash(); return; }
    if (t.closest("[data-dashwreset]")) {
      e.preventDefault();
      workKind = "all"; workLabels = new Set(); workFree = false; workQuery = "";
      renderDash();
      return;
    }

    // ---- the Branches view ----
    // Every nested control is probed before the row that contains it; a row-level probe
    // placed first would swallow the click meant for the button inside it.
    const brtab = t.closest<HTMLElement>("[data-dashbrtab]");
    if (brtab) { branchTab = brtab.dataset.dashbrtab as typeof branchTab; renderDash(); return; }

    const brfilter = t.closest<HTMLElement>("[data-dashbrfilter]");
    if (brfilter) { branchFilter = brfilter.dataset.dashbrfilter as BranchFilter; renderDash(); return; }


    if (t.closest("[data-dashbrask]")) { void askCleanup(); return; }
    if (t.closest("[data-dashbrreadon]")) { void loadBranchPrs(root(), true); renderDash(); return; }
    const brsw = t.closest<HTMLElement>("[data-dashbrsw]");
    if (brsw) { void switchTo(brsw.dataset.dashbrsw!); return; }

    // The same menu the right-click opens, at the button rather than at the pointer. The click
    // must stop here: main.ts's outside-click closer would otherwise shut the menu this opened.
    const brmenu = t.closest<HTMLElement>("[data-dashbrmenu]");
    if (brmenu) {
      e.stopPropagation();
      const box = brmenu.getBoundingClientRect();
      openRowMenu(brmenu.dataset.dashbrmenu!, box.left, box.bottom + 4);
      return;
    }

    const brswitch = t.closest<HTMLElement>("[data-dashswitch]");
    if (brswitch) { openSwitchPop(brswitch); return; }

    const brrun = t.closest<HTMLElement>("[data-dashbrrun]");
    if (brrun) { void runClean(brrun.dataset.dashbrrun === "both"); return; }
    if (t.closest("[data-dashbrdone]")) { branchResult = null; renderDash(); return; }
    if (t.closest("[data-dashbrterm]")) {
      const cmd = branchResult?.local?.suggest;
      // Never run from a click: a `-D` goes to a terminal where it can be read first.
      if (cmd) { openView = null; branchResult = null; renderDash(); host.handToTerminal(name(), root(), cmd); }
      return;
    }
    const brtrunk = t.closest<HTMLElement>("[data-dashbrtrunk]");
    if (brtrunk) { openBranchPop(brtrunk, trunkOptions(branchData?.branches ?? []).map((o) => ({ ...o })), cmpBase[root()] ?? "", (ref) => {
      host.saveTrunk(root(), ref);
      branchData = null;                 // the numbers are git's, so they have to be re-read
      renderDash();
      void loadBranches(true);
    }); return; }

    // ---- the Checkouts tab ----
    if (t.closest("[data-dashcorun]")) { void runCheckoutClean(); return; }

    const drop = t.closest<HTMLElement>("[data-dashdrop]");
    if (drop) { removeNote(drop.dataset.dashdrop!); renderDash(); return; }
    const disp = t.closest<HTMLElement>("[data-dashdispatch]");
    if (disp) { void dispatchNote(disp.dataset.dashdispatch!); return; }

    const wtadd = t.closest<HTMLElement>("[data-dashwtadd]");
    if (wtadd) { void host.launch(name(), wtadd.dataset.dashwtadd!, { colorKey: root() }); return; }
    const wtterm = t.closest<HTMLElement>("[data-dashwtterm]");
    if (wtterm) { host.openTerminal(wtterm.dataset.dashwtterm!); return; }
    // After both buttons: they are nested inside the row, and this branch would swallow them.
    // Only a dirty checkout carries the attribute, so this never opens an empty overlay.
    const wt = t.closest<HTMLElement>("[data-dashwt]");
    if (wt) {
      const dir = wt.dataset.dashwt!;
      const w = heads.find((h) => h.path === dir);
      host.openDiff(dir, `${name()} · ${w?.branch || basename(dir)}`);
      return;
    }
    // The Checkouts tab's row, after the ＋/❯ nested in it, like the card's row above.
    const co = t.closest<HTMLElement>("[data-dashco]");
    if (co) { pickRow("checkouts", co.dataset.dashco!, e.shiftKey); return; }
    // The Branches tab's row, last of its family: ⇄ and the box both sit inside it.
    const br = t.closest<HTMLElement>("[data-dashbr]");
    if (br) { pickRow("branches", br.dataset.dashbr!, e.shiftKey); return; }

    // ---- Dependencies ----
    // `dashdepopen` is a button INSIDE an advisory row and a whole row on the card, so it
    // is probed before `dashdep`; `return` ends a branch, not the propagation.
    const dopen = t.closest<HTMLElement>("[data-dashdepopen]");
    if (dopen?.dataset.dashdepopen) { void openUrl(dopen.dataset.dashdepopen).catch(() => {}); return; }
    const dtab = t.closest<HTMLElement>("[data-dashdeptab]");
    if (dtab) { depTab = dtab.dataset.dashdeptab as DepTab; renderDash(); return; }
    const dtool = t.closest<HTMLElement>("[data-dashdeptool]");
    if (dtool) { void runOutdated(dtool.dataset.dashdeptool!); return; }
    const drun = t.closest<HTMLElement>("[data-dashdeprun]");
    if (drun) { openDepSheet(drun.dataset.dashdeprun!); return; }
    const dpr = t.closest<HTMLElement>("[data-dashdeppr]");
    if (dpr) { openPrSheet(+dpr.dataset.dashdeppr!); return; }
    const dout = t.closest<HTMLElement>("[data-dashdepout]");
    // No range from the queue's copy of the row: `pickCtx("stale")` is the overlay's order and
    // the queue ranks the same packages differently, so a span there would tick rows between
    // neither of them. A plain toggle means the same thing in both.
    if (dout) { pickRow("stale", dout.dataset.dashdepout!, e.shiftKey && !dout.closest(".qcard")); return; }
    const dep = t.closest<HTMLElement>("[data-dashdep]");
    if (dep) { pickRow("advisories", dep.dataset.dashdep!, e.shiftKey); return; }

    // ---- the code host's half ----
    const rev = t.closest<HTMLElement>("[data-dashreview]");
    if (rev) { host.openReview(name(), root(), +rev.dataset.dashreview!); return; }
    const prs = t.closest<HTMLElement>("[data-dashprsession]");
    if (prs) {
      if (issueData?.number === +prs.dataset.dashprsession!) void prSession(issueData);
      return;
    }
    const work = t.closest<HTMLElement>("[data-dashwork]");
    if (work) {
      const th = gh.threads.find((x) => x.number === +work.dataset.dashwork!);
      // Never straight to a dispatch: it sends a prompt AND writes to a public repo.
      if (th) openDispatch(th);
      return;
    }
    const close = t.closest<HTMLElement>("[data-dashclose]");
    if (close) {
      const th = gh.threads.find((x) => x.number === +close.dataset.dashclose!);
      if (th) { sheet = { kind: "close", t: th }; renderDash(); }
      return;
    }
    const keep = t.closest<HTMLElement>("[data-dashkeep]");
    if (keep) { void setKept(+keep.dataset.dashkeep!, true); return; }
    const unkeep = t.closest<HTMLElement>("[data-dashunkeep]");
    if (unkeep) { void setKept(+unkeep.dataset.dashunkeep!, false); return; }
    const share = t.closest<HTMLElement>("[data-dashshare]");
    if (share) { void toggleShare(share.dataset.dashshare!); return; }
    const dtext = t.closest<HTMLElement>("[data-dashdispatchtext]");
    if (dtext) { void dispatchText(dtext.dataset.dashdispatchtext!); return; }
    const claimSw = t.closest<HTMLElement>("[data-dashclaim]");
    if (claimSw) { togglePolicy(claimSw.dataset.dashclaim!); return; }
    // `data-dashissue` is a whole row, so it is probed after every verb nested in one; its
    // ↗ is a `data-dashurl` INSIDE the row and has to win over it.
    const url = t.closest<HTMLElement>("[data-dashurl]");
    const iss = t.closest<HTMLElement>("[data-dashissue]");
    if (iss && !(url && iss.contains(url))) {
      // A row in a list opens the reader with that list as its rail; a rail row stays in it.
      const from: RailFrom | undefined = openView === "issue" ? undefined
        : openView === "work" || openView === "triage" ? openView : "queue";
      openThread(+iss.dataset.dashissue!, from);
      return;
    }
    if (url?.dataset.dashurl) { void openUrl(url.dataset.dashurl).catch(() => {}); return; }
  });

  // The filter boxes; everything else in this pane is a click. A `type="search"` field
  // clears itself with its own ✕, which arrives here as an input event like any other.
  $("dashPane").addEventListener("input", (e) => {
    const el = e.target as HTMLElement;
    const wq = el.closest<HTMLInputElement>(".wq");
    if (wq) { workQuery = wq.value; renderDash(); return; }
    const q = el.closest<HTMLInputElement>(".bvq");
    if (q) { branchQuery = q.value; renderDash(); return; }
    const s = el.closest<HTMLInputElement>(".qq");
    if (s) { queueQuery = s.value; renderDash(); }
  });

  // The sheets sit over the whole stage, outside #dashPane, so they get their own handler.
  $("dashSheet").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-dashsheet]");
    if (!b) return;
    const act = b.dataset.dashsheet!;
    if (act === "cancel") { sheet = null; renderDash(); return; }
    if (act === "close") { void doClose(); return; }
    if (act === "dispatch") { void doDispatch(); return; }
    if (act === "deps") { void doDepDispatch(); return; }
  });
  $("dashSheet").addEventListener("change", (e) => {
    const el = e.target as HTMLSelectElement;
    if (sheet?.kind !== "dispatch") return;
    if (el.id === "dashDispWhere") pickWhere(sheet.t, el.value);
    else if (el.id === "dashDispBase" && where.kind === "new") { where = { ...where, base: el.value }; baseTouched = true; renderDash(); }
  });
  $("dashSheet").addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id === "dashDispBranch" && where.kind === "new") { where = { ...where, branch: el.value }; renderDash(); }
  });
  // A branch row's menu. Checkout rows carry `data-wt` instead and are answered by ./projmenu's
  // document-level handler, which is the same menu a ⑃ cluster header opens.
  $("dashPane").addEventListener("contextmenu", (e) => {
    const br = (e.target as HTMLElement).closest<HTMLElement>("[data-dashbr]");
    if (!br?.dataset.dashbr) return;
    e.preventDefault();
    e.stopPropagation();
    openRowMenu(br.dataset.dashbr, e.clientX, e.clientY);
  });

  $("dashScrim").addEventListener("click", () => { sheet = null; renderDash(); });

  // The form is static markup, outside everything this module paints.
  const jot = () => {
    const box = $("dashNote") as HTMLTextAreaElement;
    if (addNote(box.value, root())) { box.value = ""; renderDash(); }
  };
  ($("dashJot") as HTMLElement).addEventListener("submit", (e) => { e.preventDefault(); jot(); });
  // A textarea swallows Enter, and a note is one line far more often than several: Enter
  // files it, ⇧Enter is how you get the second line, which is what the hint says.
  ($("dashNote") as HTMLElement).addEventListener("keydown", (e) => {
    const k = e as KeyboardEvent;
    if (k.key !== "Enter" || k.shiftKey || k.altKey || k.metaKey || k.ctrlKey) return;
    k.preventDefault();
    jot();
  });
}

// A claim is "on" when anything at all would be written: the project's own `[claim]` table can
// veto the preference, so the answer is `resolveClaim`'s, never the stored switch alone.
function claimsOn(): boolean {
  const r = resolveClaim(policy, allow);
  return r.assign.value || r.comment.value || !!r.label.value;
}

function dashAction(act: string): void {
  const r = root(), n = name();
  if (act === "launch") host.requestLaunch(n, r, dashLaunchHint());
  else if (act === "terminal") host.openTerminal(r);
  else if (act === "run") host.openRun(r);
  else if (act === "pull") void syncMain("pull");
  else if (act === "push") void syncMain("push");
  else if (act === "graph") host.openGraph(r);
  else if (act === "signin") host.handToTerminal(n, r, SIGN_IN.claude);
  else if (act === "cleanup") openBranchesView(n, r);
  else if (act === "history") host.openHistory(r);
  else if (act === "folder") host.openFolder(r);
  else if (act === "copypath") host.copyPath(r);
  else if (act === "agent") host.openAgentPicker(r);
  else if (act === "ghpick") host.openGhPicker(r);
  else if (act === "prefs") host.openProjectSettings(r);
  // `ghacctclear` is its own verb, so a truncated `ghacct:` can never read as "clear the pin".
  else if (act === "ghacctclear") host.setGhAccount(r, null);
  else if (act.startsWith("ghacct:")) host.setGhAccount(r, act.slice(7));
}

// ---------- Dependencies ----------
// The rules are ./deps (pure, tested); this reads, runs the one command it is allowed to
// run, and hands a brief to an agent. Nothing here writes to the code host.

const depCtx = () => ({
  project: name(), slug: facts?.slug ?? name(), manifests: depManifests, verify: depVerify,
});

// The one verb on this pane that runs a command in the project. Explicit, one at a time,
// and its answer is kept rather than folded into the reads: a scan is a different fact
// from an advisory, and a stale one must never read as a fresh one.
async function runOutdated(tool: string): Promise<void> {
  const r = root();
  if (!r || depScanning) return;
  depScanning = tool;
  depScanError = "";
  renderDash();
  const res = await invoke<OutdatedRun>("dep_outdated", { root: r, tool })
    .catch((e) => ({ tool, ok: false, reason: String(e), rows: [] } as OutdatedRun));
  if (root() !== r) return;   // the scan outlived the stage; its answer is another folder's
  depScanning = "";           // inside the guard: a stale answer must not unlock the next folder's scan
  if (res.ok) {
    depRun = res;
    depScanned = tool;
    depOutSel = emptyPick();   // a stale tick may name a package this run no longer lists
  } else {
    depScanError = `${tool}: ${res.reason ?? "no answer"}`;
    dlog("warn", `deps · ${depScanError}`);
  }
  renderDash();
}

// Nothing is sent from a click: the brief is long, it is what the agent will act on, and
// the sheet is where you read and trim it (the dispatch rule, docs/dashboard.md).
function openDepSheet(which: string): void {
  const d = depsNow();
  if (which === "stale") {
    const picked = d.out.filter((r) => depOutSel.picked.has(r.pkg));
    if (!picked.length) return;
    sheet = { kind: "deps", title: `Update ${picked.length} package${picked.length === 1 ? "" : "s"}`,
      brief: outdatedBrief(picked, depCtx()) };
  } else {
    const picked = d.adv.filter((a) => depSel.picked.has(a.ghsa));
    if (!picked.length) return;
    sheet = { kind: "deps", title: `Work through ${picked.length} advisor${picked.length === 1 ? "y" : "ies"}`,
      brief: advisoryBrief(picked, depCtx()) };
  }
  renderDash();
}

function openPrSheet(number: number): void {
  const p = (depReport?.prs ?? []).find((x) => x.number === number);
  if (!p) return;
  sheet = { kind: "deps", title: `Review ${p.bot} PR #${p.number}`, brief: prBrief(p, depCtx()) };
  renderDash();
}

// Sent, not prefilled, unlike the issue dispatch beside it: the brief was edited in the sheet,
// so the sheet was the reading. Newlines go as a CR inside ONE chunk (a paste-newline, never a
// submit) and the submitting one is a write of its own, a beat behind (./taskrun's contract).
async function doDepDispatch(): Promise<void> {
  if (sheet?.kind !== "deps") return;
  const brief = ($("dashDepText") as HTMLTextAreaElement | null)?.value ?? sheet.brief;
  const title = sheet.title;
  sheet = null;
  renderDash();
  const sid = await host.launch(name(), root(), { colorKey: root() });
  if (typeof sid !== "string") return;   // the launch already toasted; no second complaint
  setTimeout(() => {
    void invoke("write_pty", { sessionId: sid, data: brief.replace(/\n/g, "\r") })
      .then(() => new Promise((go) => setTimeout(go, SUBMIT_MS)))
      .then(() => invoke("write_pty", { sessionId: sid, data: "\r" }))
      .catch(() => {});
  }, 1400);
  depSel = emptyPick();
  depOutSel = emptyPick();
  toast(title);
}

// ---------- the Branches view ----------
// The reading, the running and the reporting; the rules are ./branches (pure, tested).

async function loadBranches(force = false): Promise<void> {
  const r = root();
  if (!r || (branchData && !force)) return;
  const [branches, worktrees, protect] = await Promise.all([
    invoke<BranchInfo[]>("git_branch_list", { repoDir: r, base: cmpBase[r] ?? null }).catch(() => [] as BranchInfo[]),
    invoke<WtInfo[]>("list_worktrees", { repoDir: r }).catch(() => [] as WtInfo[]),
    readProtect(r),
  ]);
  if (root() !== r) return;                      // the stage moved to another project
  branchData = { branches, worktrees };
  branchProtect = protect;
  // Nothing is ticked on arrival: deleting is opt-in, and a stale tick may name a branch that is gone.
  branchSel = emptyPick();
  coSel = emptyPick();
  renderDash();
  void loadBranchPrs(r);   // never awaited: it is the network, and no caller needs its answer
}

// `force` is the view's own button: a slow host answers in part, and each read goes further.
async function loadBranchPrs(r: string, force = false): Promise<void> {
  if ((branchPrs && !force) || branchPrsLoading) return;
  const gen = ++branchPrsGen;
  branchPrsLoading = true;
  const [prs, ghLocks] = await Promise.all([
    invoke<MergedPrs>("gh_merged_prs", { root: r, force, account: ghAccountFor(r) }).catch(() => null),
    invoke<GhProtected>("gh_protected_branches", { root: r, force, account: ghAccountFor(r) }).catch(() => null),
  ]);
  if (gen !== branchPrsGen) return;   // another project's now, or asked of hosts that have changed since
  branchPrsLoading = false;
  branchPrs = prs ?? { available: false, reason: "the code host could not be reached", prs: [] };
  // An unreachable host is already said once, by the merged-PR note; an empty list here just
  // means it protects nothing we could see.
  branchProtect = { ...branchProtect, forge: ghLocks?.available ? ghLocks.names : [], label: facts?.forge?.label };
  renderDash();   // the answer can only add rows, and they arrive unticked like the rest
}

const branchRowsNow = (): BranchRow[] => branchData ? branchRows({
  branches: branchData.branches,
  worktrees: branchData.worktrees,
  prs: branchPrs?.prs ?? [],
  liveIn: (p) => [...sessions.values()].filter((s) => s.workdir === p).length,
  externalIn: (p) => externals.some((e) => e.cwd === p),
  protect: branchProtect,
}) : [];

const checkoutRowsNow = (): CheckoutRow[] => branchData ? checkoutRows({
  worktrees: branchData.worktrees,
  liveIn: (p) => [...sessions.values()].filter((s) => s.workdir === p).length,
  externalIn: (p) => externals.some((e) => e.cwd === p),
  protect: branchProtect,
}) : [];

// What the table is showing right now, which is what `All` and a shift-click range mean.
const shownRows = () => orderRows(filterRows(branchRowsNow(), branchFilter, branchQuery, Date.now(), untouchedDays()));
// Untouched lists what Maintenance's hygiene board counts, so it reads the same threshold.
function untouchedDays(): number { return clampMaint(maintInput(root())?.det?.config.thresholds).staleBranchDays; }

// Delete the ticked branches here, or here and on the remote. Checkouts first (git refuses to
// delete a branch a worktree holds), then the local refs, then the remote ones: a remote
// delete that ran first would leave the evidence for the local half gone.
async function runClean(shared: boolean): Promise<void> {
  const r = root();
  const rows = branchRowsNow();
  const picks = localPicks(rows, branchSel.picked);
  const rpicks = shared ? remotePicks(rows, branchSel.picked) : [];
  if (!r || branchBusy || (!picks.length && !rpicks.length)) return;
  const remote = remoteFor(rows);
  // The one write other people see, so it is asked at the moment rather than armed beforehand.
  if (shared && !await ask(`git push ${remote} --delete removes ${rpicks.length === 1 ? "this branch" : "these branches"} for everyone, `
    + `not just on this machine.\n\nEach deleted branch's sha is reported, so it can be pushed back while somebody still has it.`
    + (picks.length ? `\n\nThe ${picks.length} local ref${picks.length === 1 ? "" : "s"} ticked go${picks.length === 1 ? "es" : ""} too.` : ""),
  { title: `Delete ${rpicks.length} branch${rpicks.length === 1 ? "" : "es"} on ${remote}?`, kind: "warning",
    okLabel: `Delete on ${remote}`, cancelLabel: "Cancel" })) return;
  branchBusy = true;
  rowProg.clear();
  setProg(new Set([...picks, ...rpicks].map((p) => p.branch)), "queued");
  // A row is done only once every half it was ticked for has gone.
  const settle = (s: SweepResult, pending: ReadonlySet<string>) => {
    for (const d of s.deleted) setProg([d.branch], pending.has(d.branch) ? "queued" : "done");
    for (const k of s.kept) setProg([k.branch], "failed", k.reason);
  };
  const report: CleanReport = { wts: [], local: null, remote: null, summary: "" };
  try {
    if (picks.length) {
      for (const w of chosenWorktrees(rows, branchSel.picked)) {
        setProg([w.branch], "working");
        // The branch stays for the sweep, which reports its sha and forces where the row earned it.
        const res = await removeOne(r, w, false);
        report.wts.push(res);
        if (!res.ok) setProg([w.branch], "failed", res.note);
      }
      setProg(picks.map((p) => p.branch), "working");
      report.local = await invoke<SweepResult>("sweep_branches", { repoDir: r, picks });
      dlog("info", `branches · ${report.local.summary}`);
      settle(report.local, new Set(rpicks.map((p) => p.branch)));
    }
    if (rpicks.length) {
      setProg(rpicks.map((p) => p.branch), "working");
      const swept = await invoke<SweepResult>("delete_remote_branches", { repoDir: r, remote, picks: rpicks });
      dlog(swept.deleted.length ? "info" : "warn", `branches · ${remote} · ${swept.summary}`);
      settle(swept, new Set());
      report.remote = { swept, remote };
      // A remote delete leaves refs/remotes alone until a fetch prunes them.
      await invoke("git_action", { workdir: r, op: "fetch" }).catch(() => {});
    }
    report.summary = [report.local?.summary, report.remote?.swept.summary].filter(Boolean).join(" · ");
    // Guarded on the project throughout: a sweep outlives a stage switch, and its result
    // and toast belong to the repo it ran in, not to whatever is on screen when it lands.
    if (root() !== r) return;
    toast(report.summary);
    branchResult = report;
  } catch (e) {
    dlog("error", `branches clean failed: ${e}`);
    if (root() === r) toast("branches: " + e);
  } finally {
    branchBusy = false;
    rowProg.clear();
    branchSel = emptyPick();
    if (root() === r) {
      await loadBranches(true);        // re-read: the roster and the branch list both moved
      await host.refreshGit();
      void loadLanded(r);              // the sweep moved the refs the Landed chips and lane names read
    }
    renderDash();
  }
}

// Remove the ticked checkouts. Every one reaching here is clean, unlocked and idle, so the
// branch goes with it only where git's safe delete accepts it (`deleteBranch`).
async function runCheckoutClean(): Promise<void> {
  const r = root();
  const rows = chosenCheckouts(checkoutRowsNow(), coSel.picked);
  if (!r || branchBusy || !rows.length) return;
  branchBusy = true;
  rowProg.clear();
  setProg(rows.map((c) => c.wt.path), "queued");
  const report: CleanReport = { wts: [], local: null, remote: null, summary: "" };
  for (const c of rows) {
    setProg([c.wt.path], "working");
    const res = await removeOne(r, c.wt);
    report.wts.push(res);
    setProg([c.wt.path], res.ok ? "done" : "failed", res.note);
  }
  const ok = report.wts.filter((w) => w.ok).length;
  report.summary = `${ok} of ${rows.length} checkout${rows.length === 1 ? "" : "s"} removed`;
  branchBusy = false;
  rowProg.clear();
  coSel = emptyPick();
  if (root() === r) {
    toast(report.summary);
    branchResult = report;
    await loadBranches(true);
    await host.refreshGit();
    void loadLanded(r);   // `removeOne` deletes the branch too, so the Landed refs moved with it
  }
  renderDash();
}

/** One `remove_worktree`, reported the way both runs above report it. The rail is marked for
 *  the whole call, so a batch spins each folder where it lives rather than dropping it. */
async function removeOne(repoDir: string, w: WtInfo, deleteBranch = true): Promise<{ label: string; ok: boolean; note: string }> {
  const label = w.path.split(/[/\\]/).filter(Boolean).pop() ?? w.path;
  removingWt.set(w.path, repoDir);
  host.renderAll();
  try {
    const res = await invoke<{ ok: boolean; summary: string; stranded?: unknown }>(
      "remove_worktree", { repoDir, path: w.path, branch: w.branch, deleteBranch });
    dlog(res.ok ? "info" : "warn", `branches · worktree ${label} · ${res.summary}`);
    // A stranded removal is `ok: true`: the worktree is unregistered, so the branch is deletable.
    return { label, ok: res.ok, note: res.stranded ? "removed; folder still on disk" : res.summary };
  } catch (e) {
    return { label, ok: false, note: String(e) };
  } finally {
    removingWt.delete(w.path);
  }
}

/** The Repository card's branch chip. It reads for itself rather than through `loadBranches`,
 *  whose arrival unticks the Branches view and asks the host twice for a menu of names. */
function openSwitchPop(anchor: HTMLElement): void {
  const r = root();
  openCheckoutPop(anchor, r, cmpBase[r] ?? null, heads.find((h) => h.is_main)?.branch ?? "",
    (row) => void runSwitch(row), () => root() === r);
}

// The ⇄ on a row, judged against the table it was clicked in.
async function switchTo(branch: string): Promise<void> {
  const target = switchable(switchOptions(branchData?.branches ?? [], branchData?.worktrees ?? [], root()))
    .find((o) => o.name === branch);
  if (!target) { toast(`${branch} is checked out elsewhere`); return; }
  await runSwitch(target);
}

// One switch for the row and the picker: every guard in the backend, and the refusal handed to
// a terminal rather than swallowed.
async function runSwitch(row: BranchPick): Promise<void> {
  const r = root();
  if (!r || branchBusy) return;
  await host.switchBranch(name(), r, row.name, row.base ?? null);
  branchData = null;
  renderDash();
  void loadBranches(true);
}

// ---------- selecting rows, in all four tables ----------
// ./pick owns the rule (toggle, shift-extends-and-adds, an off row is never ticked); this
// only says what each table's rows ARE and where its selection is kept. Four tables had
// three answers to "select everything" and shift in exactly one of them.

function pickCtx(kind: PickKind): PickCtx {
  if (kind === "branches") {
    const shown = shownRows();
    return { order: shown.map((r) => r.name), pickable: selectable(shown) };
  }
  if (kind === "checkouts") {
    const rows = checkoutRowsNow();
    return { order: rows.map((c) => c.wt.path), pickable: removableCheckouts(rows) };
  }
  const d = depsNow();
  // Nothing on either dependency table is ever refused: a row you can see is a row an
  // agent can be pointed at, even when the verdict is `unknown`.
  const keys = kind === "stale" ? d.out.map((r) => r.pkg) : d.adv.map((a) => a.ghsa);
  return { order: keys, pickable: new Set(keys) };
}

const selOf = (kind: PickKind): Pick =>
  kind === "branches" ? branchSel : kind === "checkouts" ? coSel : kind === "stale" ? depOutSel : depSel;

function setSel(kind: PickKind, next: (cur: Pick, ctx: PickCtx) => Pick): void {
  const cur = selOf(kind);
  const v = next(cur, pickCtx(kind));
  if (kind === "branches") branchSel = v;
  else if (kind === "checkouts") coSel = v;
  else if (kind === "stale") depOutSel = v;
  else depSel = v;
  renderDash();
}

function pickRow(kind: PickKind, key: string, shift: boolean): void {
  // The rows refuse a text selection in CSS; this clears one anchored outside the table,
  // which is the other half of why a shift-click used to paint a blue blob over it.
  if (shift) window.getSelection()?.removeAllRanges();
  const before = selOf(kind), ctx = pickCtx(kind);
  setSel(kind, (cur, c) => applyPick(cur, key, { ...c, range: shift }));
  // Most branches are not deletable, so a range over ten rows ticks two and the other eight
  // stay as they were. Unsaid, that is indistinguishable from the range not having worked.
  if (!shift || !before.anchor || before.anchor === key) return;
  const { took, refused } = rangeOutcome(ctx, before.anchor, key);
  if (refused) toast(`${took} ticked · ${refused} not offered — see why on the row`);
}

// ---------- the lock, and the row menu that sets it ----------

/// What `git::list_protected_branches` answers; `readable: false` is a file that exists and
/// does not parse, which protects nothing and must not read as an empty list.
interface ProtectList { patterns: string[]; readable: boolean }
interface GhProtected { available: boolean; reason: string | null; names: string[] }

async function readProtect(r: string): Promise<ProtectCtx> {
  const list = await invoke<ProtectList>("list_protected_branches", { repoDir: r })
    .catch(() => ({ patterns: [], readable: true } as ProtectList));
  // The host's half arrives later, with the merged PRs; the committed one is local and instant.
  return { patterns: list.patterns, readable: list.readable, forge: branchProtect.forge, label: branchProtect.label };
}

/** The lock is committed, so the very first one asks (`withConsent`): a new file in someone's
 *  repo is a real side effect. Only an exact name is ever written — a glob is hand-edited,
 *  and the menu row says so rather than offering a click that would unprotect its siblings. */
async function setProtect(branch: string, protect: boolean): Promise<void> {
  const r = root();
  if (!r) return;
  try {
    const wrote = await withConsent(
      (create) => invoke("set_protected_branch", { repoDir: r, branch, protect, create }),
      ".episko/episko.toml",
      "Protecting a branch stops Episko deleting it, for everyone who pulls the repo.");
    if (!wrote) return;
    branchProtect = await readProtect(r);
    toast(protect ? `${branch} is protected` : `${branch} is no longer protected`);
    renderDash();
  } catch (e) {
    toast(`Could not write .episko/episko.toml: ${e}`);
  }
}

/** ＋ on a row: a session on this branch wherever it already lives, and a worktree for it
 *  where it lives nowhere. A remote-only row cuts its local ref from the remote one, which is
 *  the `base` rule `switch_branch` and the ⑃ dialog already share. */
async function newSessionOn(r: BranchRow): Promise<void> {
  const proj = root();
  if (!proj || branchBusy) return;
  const title = name();
  if (r.wt) {
    void host.launch(title, r.wt.path, { colorKey: proj, worktree: r.wt.branch, branch: r.name });
    return;
  }
  if (r.br.current) {
    void host.launch(title, proj, { colorKey: proj, worktree: null, branch: r.name });
    return;
  }
  branchBusy = true;
  renderDash();
  try {
    const base = r.hasLocal ? null : (r.br.upstream || r.remoteRef || null);
    const path = await invoke<string>("create_worktree", { repoDir: proj, branch: r.name, base });
    void host.launch(title, path, { colorKey: proj, worktree: r.name, branch: r.name });
    toast(`Worktree ${r.name} created`);
    await host.refreshGit();
  } catch (e) {
    dlog("error", `branches · worktree ${r.name}: ${e}`);
    toast("worktree: " + e);
  } finally {
    branchBusy = false;
    await loadBranches(true);
    renderDash();
  }
}

/** The reader's *Session on branch*: an agent already on the PR's head, else its checkout, else
 *  a worktree cut from the remote branch — the ladder ./reviewui's Session takes. */
async function prSession(i: GhIssueRead): Promise<void> {
  const r = root(), head = i.head_ref;
  if (!r || !head || !i.same_repo || branchBusy) return;
  const live = [...sessions.values()].find((s) => isAgent(s) && !s.external && s.colorKey === r && s.branch === head);
  if (live) { host.setActive(live.id); return; }
  const wt = heads.find((h) => h.branch === head);
  if (wt) {
    void host.launch(name(), wt.path, { colorKey: r, worktree: wt.is_main ? null : head, branch: head });
    return;
  }
  branchBusy = true;
  renderDash();
  const make = () => invoke<string>("create_worktree", { repoDir: r, branch: head, base: `origin/${head}` });
  try {
    let path: string;
    try { path = await make(); } catch (e) {
      // Nobody has fetched the branch here yet: fetch once, then the remote ref exists.
      if (!/no such commit/.test(String(e))) throw e;
      await invoke<GitActionResult>("git_action", { workdir: r, op: "fetch" });
      path = await make();
    }
    if (root() === r) heads = [...heads, { path, branch: head, is_main: false, exists: true }];
    void host.launch(name(), path, { colorKey: r, worktree: head, branch: head });
    toast(`Worktree ${head} created`);
    void host.refreshGit();
  } catch (e) {
    dlog("error", `pr #${i.number} · worktree ${head}: ${e}`);
    toast("worktree: " + e);
  } finally {
    branchBusy = false;
    renderDash();
  }
}

// Where a session on this row would start: its own worktree, the project's folder when the
// branch is checked out there, and nowhere at all until one is made.
const dirOf = (r: BranchRow) => r.wt ? r.wt.path : r.br.current ? root() : "";

function openRowMenu(branch: string, x: number, y: number): void {
  const proj = root();
  const r = branchRowsNow().find((q) => q.name === branch);
  if (!proj || !r) return;
  const dir = dirOf(r);
  // Why this checkout cannot move to the branch, in `switchOptions`' own words; a row that is
  // simply absent from the list is one this folder was never offered.
  const opt = switchOptions(branchData?.branches ?? [], branchData?.worktrees ?? [], proj)
    .find((o) => o.name === branch);
  openBranchMenu({
    branch,
    root: proj,
    dir,
    live: dir ? [...sessions.values()].filter((sess) => sess.workdir === dir).length : 0,
    lock: r.lock ? { by: r.lock.by, exact: r.lock.exact, text: lockText(r.lock) } : null,
    // `current` is git's answer for `root` itself, which is the folder `switchTo` moves — not
    // the roster's `is_main`, which names a different folder when the project IS a worktree.
    hereBranch: branchData?.branches.find((b) => b.current)?.name ?? "",
    switchNote: !opt ? `${basename(proj)}/ was not offered this branch`
      // `switchOptions` writes its notes for a picker anchored on a folder, so its "here" is
      // said again here, where the label has just named which folder that is.
      : r.br.current ? "it is already checked out there"
      : opt.disabled ? opt.note : "",
  }, x, y, (act) => { void runRowAct(act, branch); });
}

async function runRowAct(act: string, branch: string): Promise<void> {
  const r = branchRowsNow().find((q) => q.name === branch);
  if (!r) return;
  if (act === "brcopy") { void copyText(branch, "Branch name copied"); return; }
  if (act === "brswitch") { void switchTo(branch); return; }
  if (act === "brterm") { const d = dirOf(r); if (d) host.openTerminal(d); return; }
  if (act === "brlaunch") { await newSessionOn(r); return; }
  if (act === "brprotect" || act === "brunprotect") await setProtect(branch, act === "brprotect");
}

// Open the view from anywhere; the ⑃ dialog's brooms point here.
export function openBranchesView(project: string, path: string): void {
  if (root() !== path) openDashboard(project, path);
  openView = "branches";
  branchResult = null;
  renderDash();
  void loadBranches();
}

// Turn a note into a running agent. Prefilled without a trailing newline: the human presses Enter.
async function dispatchNote(id: string): Promise<void> {
  const n = noteList(root()).find((x) => x.id === id);
  if (!n) return;
  const sid = await host.launch(name(), root(), { colorKey: root() });
  if (typeof sid !== "string") return;   // a failed launch already toasted; don't eat the note too
  removeNote(id);
  renderDash();
  prefillFresh(sid, n.text);
  toast("Dispatched and prefilled. Press Enter to send");
}

// The project's ceiling wins: a switch the project turned off is greyed, not hidden.
function togglePolicy(k: string): void {
  const r = resolveClaim(policy, allow);
  if (k === "assign" && r.assign.source !== "project") policy = { ...policy, assign: !policy.assign };
  else if (k === "comment" && r.comment.source !== "project") policy = { ...policy, comment: !policy.comment };
  else if (k === "label" && r.label.source !== "project") {
    policy = { ...policy, label: policy.label ? "" : "agent: running" };
  }
  renderDash();
}

// Comment, then close. The only destructive write Episko makes to a code host, hence the
// permanent confirm sheet and the editable comment.
async function doClose(): Promise<void> {
  if (sheet?.kind !== "close") return;
  const t = sheet.t, r = root();
  const comment = ($("dashCloseText") as HTMLTextAreaElement | null)?.value ?? "";
  sheet = null;
  renderDash();
  try {
    await invoke("gh_close_issue", { root: r, number: t.number, comment, account: ghAccountFor(r) });
    toast(`#${t.number} closed`);
    await loadGh(r, true);
  } catch (e) {
    toast(`Could not close #${t.number}: ${e}`);
  }
}

// Committed, so it needs the same create-gate as the digest; reviewable and undoable in the ⤢ view.
// A new committable file is never created without asking (CLAUDE.md). The backend refuses a
// missing file when `create` is false, and that refusal is the only "does it exist?" this side
// can trust; a yes is the write, and a no leaves the repo as it was.
async function withConsent(write: (create: boolean) => Promise<unknown>, file: string, why: string): Promise<boolean> {
  try {
    await write(false);
    return true;
  } catch (e) {
    if (!String(e).includes("no .episko/")) throw e;
    const ok = await ask(`Create ${file}?\n\n${why}\n\nIt is committed with the project, so your colleagues get it too.`,
      { title: "A new file in the repo", kind: "info", okLabel: "Create", cancelLabel: "Cancel" });
    if (!ok) return false;
    await write(true);
    return true;
  }
}

async function setKept(number: number, keep: boolean): Promise<void> {
  const r = root();
  const who = gh.viewer || "someone";
  try {
    const wrote = await withConsent(
      (create) => invoke("set_kept", { root: r, number, who, at: isoDay(Date.now()), keep, create }),
      ".episko/episko.toml",
      "Keeping an issue out of triage is a decision for the whole team, so it is recorded in the project.");
    if (!wrote) return;
    kept = await invoke<KeptIssue[]>("list_kept", { root: r }).catch(() => kept);
    toast(keep ? `#${number} kept. Nobody on the team is asked again` : `#${number} back in triage`);
    renderDash();
  } catch (e) {
    toast(`Could not write .episko/episko.toml: ${e}`);
  }
}

// Start an agent on a thread and say so where colleagues can see it. The prompt is prefilled,
// never sent: a thread rarely wants the generic ask as it stands. The claim is written after the
// session exists, never before.
async function doDispatch(): Promise<void> {
  if (sheet?.kind !== "dispatch") return;
  const t = sheet.t, r = root(), n = name(), w = where;
  if (whereView()?.problem) return;
  sheet = null;
  renderDash();
  const dir = await dispatchDir(r, w);
  if (!dir) return;
  // Follows the project provider preference; claim release rides the provider-neutral `pty-exit`.
  const sid = await host.launch(n, dir.path, { colorKey: r, worktree: dir.branch, ...(dir.branch ? { branch: dir.branch } : {}) });
  if (typeof sid !== "string") return;   // launch already toasted the spawn error; no claim either
  // The server's lease goes whatever the claim policy writes: it is the fast path, the thread itself the floor.
  const p = pid();
  if (p && shareMode() !== "off") takeLease(p, t.kind === "pr" ? "pr" : "issue", t.number, gh.viewer || "someone", sid);

  const eff = resolveClaim(policy, allow);
  // Pass every argument the command declares, `body` included: Tauri rejects the whole
  // invoke on one missing key (test/ipc.test.ts).
  if (eff.assign.value || eff.comment.value || eff.label.value) {
    const kind = t.kind === "pr" ? "pr" : "issue";
    const account = ghAccountFor(r);
    void invoke<ClaimOutcome>("gh_claim", {
      root: r, number: t.number, kind,
      assign: eff.assign.value, comment: eff.comment.value,
      label: eff.label.value, body: claimComment(gh.viewer || "", Date.now()), account,
    }).then((out) => {
      // Record what actually landed, not what was asked for — the release undoes this.
      recordClaim({ threadId: `${r}#${t.number}`, root: r, number: t.number,
        kind, sessionId: sid, at: Date.now(), who: gh.viewer || "", account,
        wrote: { assigned: out.assigned, label: out.labeled ? eff.label.value : "" } });
      if (out.problems.length) {
        dlog("warn", `claim #${t.number} partial: ${out.problems.join("; ")}`);
        toast(`Started on #${t.number}, but the claim didn't fully land: ${out.problems.join("; ")}`);
      }
      void loadGh(r, true);
    }).catch((e) => {
      dlog("warn", `claim #${t.number} failed: ${e}`);
      toast(`Started on #${t.number}, but nothing could be written to it: ${e}`);
    });
  }

  prefillFresh(sid, `Work on ${t.kind === "pr" ? "PR" : "issue"} #${t.number}: ${t.title}\n${t.url}`);
  toast(`Started on #${t.number} and prefilled. Edit it, then press Enter`);
}

function openDispatch(t: GhThread): void {
  baseTouched = false;
  const bases = dispatchBases(branchData?.branches ?? dispBranches ?? []);
  where = defaultWhere(t, heads, whereLast, defaultBase(t, bases));
  sheet = { kind: "dispatch", t };
  renderDash();
  const r = root();
  dispHead = t.kind === "pr" && !t.branch ? "reading" : null;
  if (dispHead) void readHead(t, r);
  if (branchData || tier === "none") return;
  // The base list only: `loadBranches` would also ask the host twice for a menu of names.
  void invoke<BranchInfo[]>("git_branch_list", { repoDir: r, base: cmpBase[r] ?? null }).catch(() => [] as BranchInfo[])
    .then((list) => {
      if (root() !== r) return;
      dispBranches = list;
      if (sheet?.kind === "dispatch" && where.kind === "new" && !baseTouched) where = { ...where, base: defaultBase(sheet.t, dispatchBases(list)) };
      renderDash();
    });
}

// The board could not say which branch this pull request is on, so its own page is asked: a new
// worktree starts there or not at all, never on the trunk under the pull request's number.
async function readHead(t: GhThread, r: string): Promise<void> {
  const i = await invoke<GhIssueRead>("gh_issue", { root: r, number: t.number, kind: "pr", force: false, account: ghAccountFor(r) })
    .catch(() => null);
  if (sheet?.kind !== "dispatch" || sheet.t !== t) return;
  dispHead = !i?.available ? "failed" : i.head_ref && i.same_repo ? "known" : "away";
  if (dispHead === "known") {
    const named = { ...t, branch: i!.head_ref };
    if (where.kind === "new" && where.branch === dispatchBranch(t)) {
      where = defaultWhere(named, heads, "new", defaultBase(named, dispatchBases(branchData?.branches ?? dispBranches ?? [])));
    }
    sheet = { kind: "dispatch", t: named };
  }
  renderDash();
}

function pickWhere(t: GhThread, v: string): void {
  if (v === "here") { where = { kind: "here" }; whereLast = "here"; }
  else if (v === "new") {
    where = { kind: "new", branch: dispatchBranch(t), base: defaultBase(t, dispatchBases(branchData?.branches ?? dispBranches ?? [])) };
    whereLast = "new";
    baseTouched = false;
  } else if (v.startsWith("wt:")) where = { kind: "wt", path: v.slice(3) };
  renderDash();
}

/** The Where block, or `null` off a repository, where there is nowhere else to run. */
function whereView(): WhereView | null {
  if (tier === "none") return null;
  const branches = branchData?.branches ?? dispBranches ?? [];
  const exists = where.kind === "new" && branches.some((b) => !b.remote && b.name === (where as { branch: string }).branch.trim());
  const n = sheet?.kind === "dispatch" ? sheet.t.number : 0;
  // A branch that is already here is attached as it is, so nothing has to be known about the head.
  const head = exists ? null : headProblem(n, dispHead, checkoutHint(facts?.forge, n));
  return { where, heads, bases: dispatchBases(branches), exists, problem: whereProblem(where, heads, head) };
}

/** The folder a dispatch launches in, cutting its worktree first when it asked for one. */
async function dispatchDir(r: string, w: DispatchWhere): Promise<{ path: string; branch: string | null } | null> {
  if (w.kind === "here") return { path: r, branch: null };
  if (w.kind === "wt") return { path: w.path, branch: heads.find((h) => h.path === w.path)?.branch || null };
  const branch = w.branch.trim();
  const make = () => invoke<string>("create_worktree", { repoDir: r, branch, base: w.base || null });
  try {
    const path = await make().catch(async (e) => {
      // A pull request's branch nobody has fetched here yet: fetch once, then its ref exists.
      if (!w.base.startsWith("origin/") || !/no such commit/.test(String(e))) throw e;
      toast(`Fetching ${w.base} first…`);
      await invoke("git_action", { workdir: r, op: "fetch" });
      return make();
    });
    if (root() === r) heads = [...heads, { path, branch, is_main: false, exists: true }];
    void host.refreshGit();
    return { path, branch };
  } catch (e) {
    dlog("error", `dispatch · worktree ${branch}: ${e}`);
    toast("worktree: " + e);
    return null;
  }
}

export function releaseClaimFor(sessionId: string): void {
  releaseLeases(sessionId);
  const rec = claimForSession(sessionId);
  if (!rec) return;
  dropClaim(rec.threadId);
  // `label` and `body` are required arguments (Tauri rejects the invoke without them).
  // `unassign` is only what we wrote, never `@me`: guessing strips assignments a human made.
  void invoke<ClaimOutcome>("gh_release", {
    root: rec.root, number: rec.number, kind: rec.kind,
    unassign: rec.wrote?.assigned ?? false,
    label: rec.wrote?.label ?? "",
    // The claim's own signature: this runs on `pty-exit`, when `gh.viewer` may belong to
    // another project's board, or to none. An older ledger entry has no `who`.
    body: releaseComment(rec.who ?? (rec.root === root() ? gh.viewer || "" : ""), Date.now()),
    account: rec.account ?? null,
  }).then((out) => {
    if (out.problems.length) dlog("warn", `release #${rec.number} partial: ${out.problems.join("; ")}`);
  }).catch((e) => { dlog("warn", `release #${rec.number} failed: ${e}`); });
}

// Promote a note into the project or take it back. Sharing needs git, not a code host: it is a file.
async function toggleShare(id: string): Promise<void> {
  const r = root();
  const n = noteList(r).find((x) => x.id === id);
  if (!n) return;
  const on = sharedNow().some((x) => x.id === id);
  const mode = shareMode(), p = pid();
  if (mode === "off") { toast("Sharing is off for this project (project menu › Sharing)"); return; }
  const note = { id, text: n.text, who: gh.viewer || "someone", at: isoDay(Date.now()) };
  if (mode === "server") {
    if (!syncOn() || !p) { toast(syncOn() ? "This folder has no project id to share under" : "Set up Settings › Sync to share through the server"); return; }
    publishNote(p, on ? null : note, id);
    toast(on ? "Note is yours again" : "Shared with the team through the sync server");
    renderDash();
    return;
  }
  if (syncOn() && p) publishNote(p, on ? null : note, id);
  try {
    const wrote = await withConsent((create) => invoke("set_shared_note", {
      root: r, id, text: n.text, who: gh.viewer || "someone",
      at: isoDay(Date.now()), share: !on, create,
    }), ".episko/notes.toml", "A shared note is written into the project rather than kept on your machine.");
    if (!wrote) return;
    shared = await invoke<SharedNote[]>("list_shared_notes", { root: r }).catch(() => shared);
    toast(on ? "Note is yours again" : "Shared. Commit .episko/notes.toml to send it");
    renderDash();
  } catch (e) {
    toast(`Could not write .episko/notes.toml: ${e}`);
  }
}

// The Branches view's cleanup job, handed to an agent in the project's folder. Prefilled:
// the brief ends in "wait for my go-ahead", and the human is the one who sends it.
async function askCleanup(): Promise<void> {
  const rows = branchRowsNow();
  const text = cleanupBrief(checkoutRowsNow(), rows, {
    project: name(), trunk: trunkOf(branchData?.branches ?? []), remote: remoteFor(rows),
  });
  openView = null;
  renderDash();
  await dispatchText(text);
}

// Start an agent on a colleague's note. Prefilled, not sent: it is somebody else's sentence.
async function dispatchText(text: string): Promise<void> {
  const sid = await host.launch(name(), root(), { colorKey: root() });
  if (typeof sid !== "string") return;
  prefillFresh(sid, text);
  toast("Dispatched and prefilled. Press Enter to send");
}

// Start writing the shared work log; asked once per project (see `OK_KEY`). Every closed
// day whose project line is in hand is written at once so the first commit carries history;
// the rest come from the re-run. `teamSummaries`, never `summaries`: your line stays private.
export async function enableDigest(): Promise<void> {
  const r = root();
  if (!r || !canShare(tier) || shareMode() !== "git") return;
  allowDigest(r);
  const done = [...teamSummaries.entries()].filter(([k]) => days.some((d) => d.key === k && dayIsClosed(d)));
  // Consent with nothing written yet is still consent: the re-run writes each day as it lands.
  if (!done.length) {
    toast("Work log on. .episko/digest.md is written as each day is summarised");
    host.renderAll();
    void runSummaryQueue();
    return;
  }
  let wrote = 0;
  for (const [k, line] of done) {
    const ok = await invoke("write_digest", { root: r, key: k, line, create: true })
      .then(() => true)
      .catch((e) => { dlog("warn", `digest: ${e}`); return false; });
    if (ok) wrote++;
  }
  // Only claim the file exists once a write landed: `hasDigest` drives the chip and the queue's consent.
  if (!wrote) { toast("Could not write .episko/digest.md"); return; }
  hasDigest = true;
  toast("Work log written to .episko/digest.md. Commit it to share");
  host.renderAll();
  void runSummaryQueue();   // the solo days now have a file to go in
}
export const digestAllowed = (r: string) => digestOk().includes(r);
