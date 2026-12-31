// The app's mutable state: the session map, the stage pointer, every persisted preference.
// Reads are the live ESM binding (`activeId`, never `state.activeId`); a `setX` assigns and
// nothing else. Preferences are read at module scope, so a test imports ./localstorage first.
import { basename, clampTitlePrefs, hslToHex, nfcKeys, nfcPath, type TitlePrefs } from "./format";
import { readList, readObj, safeParse } from "./store";
import { readHandoffs, type HandoffRec } from "./handoff";
import { clampAttnPrefs, type AttnPrefs } from "./attn";
import { clampAutoFetchPrefs, type AutoFetchPrefs, type FetchState } from "./autofetch";
import type { DiffMode } from "./diff";
import { clampOpenReviews, type OpenReview, type RailLayout } from "./review";
import { clampKeyPrefs, serializeKeyPrefs, type KeyPrefs } from "./keys";
import { IS_MAC } from "./dom";
import { clampPeekPrefs, type PeekPrefs } from "./peek";
import { clampRevivePrefs, type RevivePrefs } from "./revive";
import { clampGroups, type GroupStore } from "./projgroups";
import { shipRule, clampProjPrefs, fetchFor, permOverride, toolsFor, type ProjPrefStore } from "./projprefs";
import type { ShipRule } from "./shiplevel";
import { clampSoundPrefs, type SoundPrefs } from "./sound";
import { clampOutlinePrefs, type OutlinePrefs } from "./outline";
import { clampMdPrefs, type MdPrefs } from "./markdown";
import { clampScrollback, clampVitalsPrefs, type VitalsPrefs } from "./perf";
import { agentInstalled, CLAUDE_CLI, pickAgent } from "./types";
import type { AgentCli, DiffStat, Engine, ExtSession, Res, Restorable, Sess, WtHead } from "./types";
import { parseBarPrefs, type BarPrefs } from "./barprefs";
import { parseFootPrefs, type FootPrefs } from "./footprefs";
import { parseInspCards, type InspCards } from "./inspcards";
import { parseRowPrefs, type RowPrefs } from "./rowprefs";
import type { GhAccount } from "./ghwork";
import type { HostInfo, ProxyStatus } from "./forge";
import { parseMotionPrefs, type MotionPrefs } from "./motion";
import { clampAccts, type ClaudeAcct } from "./accounts";
import { paneKillMode, type PaneKill } from "./closeplan";
import { procWatchMode, type ProcWatch } from "./servers";
import { clampSpawnPrefs, type SpawnPrefs } from "./spawn";
import { clampFleetAuto, type FleetAuto, type FleetFlag } from "./fleetauto";
import { clampApis, clampChoice, clampCodex, noModelText, resolveBackend, type ApiEntry, type ApiWindow, type BackendSpec, type CodexModels, type CodexState, type ModelChoice } from "./eskmodel";
import { CODEX_ID } from "./providers/ids";
import type { Proposing } from "./proposing";

export interface Favorite { name: string; path: string }
const DEFAULT_FAVORITES: Favorite[] = [];
// Names are re-derived from the path: older installs stored the full backslash path as the name.
export let FAVORITES: Favorite[] = favList(localStorage.getItem("cc-favorites"))
  .map((f: Favorite) => ({ ...f, name: basename(f.path) }));
export function setFavorites(f: Favorite[]) { FAVORITES = f; }
export function saveFavorites() { localStorage.setItem("cc-favorites", JSON.stringify(FAVORITES)); }
export let projOrder: string[] = strList(localStorage.getItem("cc-proj-order")).map(nfcPath);
export function setProjOrder(o: string[]) { projOrder = o; }
export function saveProjOrder() { localStorage.setItem("cc-proj-order", JSON.stringify(projOrder)); }
// Membership only, never an ordering: `projOrder` stays the one answer to sidebar order.
export let projGroups: GroupStore = clampGroups(safeParse(localStorage.getItem("cc-proj-groups")));
export function setProjGroups(g: GroupStore) { projGroups = clampGroups(g); }
export function saveProjGroups() { localStorage.setItem("cc-proj-groups", JSON.stringify(projGroups)); }
// The pull requests open in the sidebar, in the order they were opened (./review's rules).
export let openReviews: OpenReview[] = clampOpenReviews(safeParse(localStorage.getItem("cc-review-open")))
  .map((r) => ({ ...r, root: nfcPath(r.root) }));
export function setOpenReviews(l: OpenReview[]) { openReviews = l; }
export function saveOpenReviews() { localStorage.setItem("cc-review-open", JSON.stringify(openReviews)); }
export type SortMode = "manual" | "active" | "attention";
export const SORT_MODES: SortMode[] = ["manual", "active", "attention"];
export let sortMode: SortMode = (localStorage.getItem("cc-sort") as SortMode) || "manual";
if (!SORT_MODES.includes(sortMode)) sortMode = "manual";
export function setSortMode(m: SortMode) { sortMode = m; }
// The rail's ranks while the pointer is on it (./grouping's `railRanks`, armed by ./sidebar); null otherwise.
export let railHold: ReadonlyMap<string, number> | null = null;
export function setRailHold(h: ReadonlyMap<string, number> | null) { railHold = h; }
export const SORT_META: Record<SortMode, { glyph: string; label: string }> = {
  manual:    { glyph: "≡", label: "Manual order · drag to arrange" },
  active:    { glyph: "◷", label: "Latest activity first" },
  attention: { glyph: "◆", label: "Needs you first" },
};
// --- sidebar worktree grouping -------------------------------------------------
// Only toplevel also splits projectList(); a project with one checkout always renders flat.
export type WtGroup = "off" | "subheader" | "toplevel" | "chip";
const WT_GROUPS: WtGroup[] = ["off", "subheader", "toplevel", "chip"];
export let wtGroup: WtGroup = (localStorage.getItem("cc-worktree-group") as WtGroup) || "subheader";
if (!WT_GROUPS.includes(wtGroup)) wtGroup = "subheader";
export function setWtGroup(m: WtGroup) { wtGroup = WT_GROUPS.includes(m) ? m : "subheader"; }

// --- the trunk each project is measured against -----------------------------------
// Per-repo trunk override; display only, never committed, and `git_branch_list` re-validates it.
export let cmpBase: Record<string, string> = (safeParse<Record<string, string>>(localStorage.getItem("cc-cmp-base")) ?? {}) as Record<string, string>;
export function setCmpBase(repoDir: string, ref: string) {
  const next = { ...cmpBase };
  if (ref) next[repoDir] = ref; else delete next[repoDir];
  cmpBase = next;
}

// --- the OSC title a pane shows ---------------------------------------------------
// Whether Claude's spinner frames are stripped off the terminal title, and what counts
// as a frame on top of the built-in table. One JSON blob under cc-title for the same
// reason as cc-peek below. The table, the parsing and the clamping live in ./format,
// which is pure and tested; this only holds the value.
export let titlePrefs: TitlePrefs = clampTitlePrefs(safeParse(localStorage.getItem("cc-title")));
export function setTitlePrefs(p: TitlePrefs) { titlePrefs = clampTitlePrefs(p); }

// --- sidebar peek ---------------------------------------------------------------
export let peekPrefs: PeekPrefs = clampPeekPrefs(safeParse(localStorage.getItem("cc-peek")));
export function setPeekPrefs(p: PeekPrefs) { peekPrefs = clampPeekPrefs(p); }

// --- the "needs you" set -----------------------------------------------------------
export let attnPrefs: AttnPrefs = clampAttnPrefs(safeParse(localStorage.getItem("cc-attn")));
export function setAttnPrefs(p: AttnPrefs) { attnPrefs = clampAttnPrefs(p); }

// --- sound alerts ---------------------------------------------------------------
export let soundPrefs: SoundPrefs = clampSoundPrefs(safeParse(localStorage.getItem("cc-sound")));
export function setSoundPrefs(p: SoundPrefs) { soundPrefs = clampSoundPrefs(p); }

// --- reviving a session the API killed --------------------------------------------
// Ships off; `clampRevivePrefs` demands an explicit `true`, since this types into a terminal unattended.
export let revivePrefs: RevivePrefs = clampRevivePrefs(safeParse(localStorage.getItem("cc-revive")));
export function setRevivePrefs(p: RevivePrefs) { revivePrefs = clampRevivePrefs(p); }

// --- auto-fetch ------------------------------------------------------------------
export let autoFetchPrefs: AutoFetchPrefs = clampAutoFetchPrefs(safeParse(localStorage.getItem("cc-autofetch")));
export function setAutoFetchPrefs(p: AutoFetchPrefs) { autoFetchPrefs = clampAutoFetchPrefs(p); }
// --- a project's own answers to global settings (./projprefs) ----------------------
// Keyed by `colorKey`, like the agent pin; local-only, since each field changes what runs.
export let projPrefs: ProjPrefStore = clampProjPrefs(safeParse(localStorage.getItem("cc-proj-prefs")));
export function setProjPrefs(p: ProjPrefStore) { projPrefs = p; }
export const autoFetchFor = (colorKey: string): AutoFetchPrefs => fetchFor(autoFetchPrefs, projPrefs, colorKey);
// Off until switched on: the tools' instructions change how every agent works (docs/mcp.md).
export let agentTools: boolean = localStorage.getItem("cc-agent-tools") === "1";
export function setAgentTools(on: boolean) { agentTools = on; }
export const agentToolsFor = (colorKey: string): boolean => toolsFor(agentTools, projPrefs, colorKey);
// Whether an agent with those tools may start sessions of its own, and how deep (./spawn).
export let spawnPrefs: SpawnPrefs = clampSpawnPrefs(safeParse(localStorage.getItem("cc-agent-spawn")));
// The fleet session's folder (fleet_dir), asked once at boot; a session there gets the fleet tools.
// Launches wait for it, or a fleet session restored at boot would come back with a project's tools.
export let fleetDir = "";
let finishFleetDir: (() => void) | null = null;
export const fleetDirReady = new Promise<void>((resolve) => { finishFleetDir = resolve; });
export function setFleetDir(d: string) {
  fleetDir = d;
  finishFleetDir?.();
  finishFleetDir = null;
}
// The home folder (loose_dir), where sessions without a project run (./loose); launches wait for it like fleetDir.
export let looseDir = "";
let finishLooseDir: (() => void) | null = null;
/** Panes closed this run: an event still on its way from one is late, not lost. */
export const closedPanes = new Set<string>();
export const looseDirReady = new Promise<void>((resolve) => { finishLooseDir = resolve; });
export function setLooseDir(d: string) {
  looseDir = d;
  finishLooseDir?.();
  finishLooseDir = null;
}
// How far the Fleet agent goes on its own; a project may answer the three switches itself (./fleetauto).
export let fleetAuto: FleetAuto = clampFleetAuto(safeParse(localStorage.getItem("cc-fleet-auto")));
export function setFleetAuto(p: FleetAuto) { fleetAuto = clampFleetAuto(p); }
export const fleetAutoFor = (f: FleetFlag, colorKey: string): boolean => projPrefs[colorKey]?.[f] ?? fleetAuto[f];
export const shipRuleFor = (colorKey: string): ShipRule => shipRule({ level: fleetAuto.ship, tidy: fleetAuto.tidy }, projPrefs, colorKey);
export const shipsAnywhere = (): boolean => fleetAuto.ship !== "none" || Object.values(projPrefs).some((p) => p.ship && p.ship !== "none");
/** On somewhere: the Fleet agent itself is in no project, so one that says yes decides what it is launched with. */
export const fleetFlagAnywhere = (f: FleetFlag): boolean => fleetAuto[f] || Object.values(projPrefs).some((p) => p[f] === true);
export function setSpawnPrefs(p: SpawnPrefs) { spawnPrefs = clampSpawnPrefs(p); }
// Settings › Accounts: setup-token accounts in priority order; empty launches on the login (./accounts).
export let claudeAccts: ClaudeAcct[] = clampAccts(safeParse(localStorage.getItem("cc-claude-accounts")));
export function setClaudeAccts(list: ClaudeAcct[]) { claudeAccts = clampAccts(list); }
// The last check per label (in memory): whether its token worked, and why not.
export interface AcctCheck { ok: boolean; error: string | null; at: number; busy?: boolean }
export const acctChecks: Record<string, AcctCheck> = {};
export let foundTokens: string[] | null = null; // labels with a token in the keychain, as last listed
export function setFoundTokens(l: string[] | null) { foundTokens = l; }
// Maintenance's service tokens (docs/accounts.md), in memory: each kind and host saved, and its last check by `kind@host`.
export interface MaintToken { kind: string; host: string }
export interface MaintTokenCheck { ok: boolean; who: string | null; missing: string[]; error: string | null; at: number; busy?: boolean }
export let maintTokens: MaintToken[] | null = null;
export function setMaintTokens(l: MaintToken[] | null) { maintTokens = l; }
export const maintTokenChecks: Record<string, MaintTokenCheck> = {};
// Episko's model (./eskmodel): the choice, the APIs, and in memory which have a key, the last Test
// per entry, and whether a claude was found (null until the probe answers).
export let episkoModel: ModelChoice = clampChoice(localStorage.getItem("cc-episko-model"));
export function setEpiskoModel(c: ModelChoice) { episkoModel = clampChoice(c); }
export let episkoApis: ApiEntry[] = clampApis(safeParse(localStorage.getItem("cc-episko-apis")));
export function setEpiskoApis(l: ApiEntry[]) { episkoApis = clampApis(l); }
export let apiKeys: string[] | null = null;
export function setApiKeys(l: string[] | null) { apiKeys = l; }
export interface ApiTest { ok: boolean; text: string; at: number; busy?: boolean; window?: ApiWindow | null }
export const apiTests: Record<string, ApiTest> = {};
export let claudeFound: boolean | null = null;
export function setClaudeFound(f: boolean | null) { claudeFound = f; }
export let episkoCodex: CodexModels = clampCodex(safeParse(localStorage.getItem("cc-episko-codex")));
export function setEpiskoCodex(m: CodexModels) { episkoCodex = clampCodex(m); }
// The dashboard's one sentence per day; ./dashboard writes them.
export let dashSummaries = (localStorage.getItem("cc-dash-summaries") ?? "1") === "1";
export function setDashSummariesState(on: boolean) { dashSummaries = on; }
// Runtime only: what each CLI last said about its login (logins.rs, docs/setup.md); absent until asked.
export interface Login { state: "missing" | "in" | "out" | "unknown"; how: string }
export const logins: Record<string, Login> = {};
export const signedOut = (): string[] => Object.keys(logins).filter((id) => logins[id].state === "out");
export const episkoBackend = (): BackendSpec | null => resolveBackend(episkoModel, episkoApis, claudeFound, codexState(), signedOut());
export const noModelNow = (): string => noModelText(claudeFound, signedOut());
// Keyed by repo, not by checkout: one fetch moves every worktree's behind count at once.
export const fetchedByRepo = new Map<string, FetchState>();

// --- keyboard shortcuts ----------------------------------------------------------
// Held resolved (the keydown handler reads it per keystroke) but stored as overrides only, so a
// later default reaches old installs. Read a chord through `activeBind`, never `keyPrefs.binds[id]`.
export let keyPrefs: KeyPrefs = clampKeyPrefs(safeParse(localStorage.getItem("cc-keys")), IS_MAC);
export function setKeyPrefs(p: KeyPrefs) { keyPrefs = clampKeyPrefs(serializeKeyPrefs(p, IS_MAC), IS_MAC); }
// Narrowing reads, declared so they hoist. A bad value is dropped whole: a throw here is a blank window.
function strMap(raw: string | null): Record<string, string> {
  const v = safeParse<Record<string, string>>(raw);
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v).filter(([, m]) => typeof m === "string")) as Record<string, string>;
}
function strList(raw: string | null): string[] {
  const v = safeParse<string[]>(raw);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
// A store keyed by project path: the same narrowing, the key spelled as ./format's `nfcPath`.
function pathMap(raw: string | null): Record<string, string> { return nfcKeys(strMap(raw)); }
function favList(raw: string | null): Favorite[] {
  const v = safeParse<Favorite[]>(raw);
  if (!Array.isArray(v)) return DEFAULT_FAVORITES;
  const out: Favorite[] = [];
  for (const f of v) {
    if (!f || typeof f !== "object" || typeof f.path !== "string") continue;
    const path = nfcPath(f.path); // both spellings of one folder fold into one project
    if (!out.some((o) => o.path === path)) out.push({ ...f, path });
  }
  return out;
}

export const colorOverrides: Record<string, string> = pathMap(localStorage.getItem("cc-colors"));
// Not in format.ts: it reads `colorOverrides`, and format.ts must not depend on state.
export function accentFor(key: string): string {
  if (colorOverrides[key]) return colorOverrides[key];
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return hslToHex(h % 360, 0.68, 0.63);
}

// ---------- model ----------
export const sessions = new Map<string, Sess>();
export let activeId: string | null = null;
export function setActiveId(id: string | null) { activeId = id; }
// The stage shows exactly one thing: `activeId` and `mirror` are mutually exclusive
// (.claude/rules/stage.md). "ext" carries the pid because Claude's session_id rotates on
// /clear, /compact and /resume; `refreshExternals` re-binds through the pid.
export let mirror:
  | { kind: "ext"; id: string; pid: number }
  | { kind: "past"; id: string }
  | { kind: "dash"; root: string; name: string }
  | { kind: "fleet" }
  | { kind: "review"; root: string; name: string; number: number }
  | null = null;
export function setMirror(m: typeof mirror) { mirror = m; }
export const extMirrorId = (): string | null => (mirror?.kind === "ext" ? mirror.id : null);
export const extMirrorPid = (): number | null => (mirror?.kind === "ext" ? mirror.pid : null);
export const pastMirrorId = (): string | null => (mirror?.kind === "past" ? mirror.id : null);
export const dashMirror = () => (mirror?.kind === "dash" ? mirror : null);
export const fleetMirror = () => (mirror?.kind === "fleet" ? mirror : null);
export const reviewMirror = () => (mirror?.kind === "review" ? mirror : null);
// A run group tiled beside the focused pane; `activeId` still names that pane. Exclusive with `mirror`.
export let stageGroup: string | null = null;
export function setStageGroup(g: string | null) { stageGroup = g; }
export const collapsedRuns = new Set<string>(); // not persisted: run ids are per-launch uuids
// Checkouts a removal is running in, path → repo root. Not persisted; the roster re-read at
// the end of the removal is what clears an entry. ./grouping keeps the row and its project
// alive while one is here, because a removal closes the sessions the rail is drawn from.
export const removingWt = new Map<string, string>();
// The headless proposals out right now, project root → what they have looked at (./proposing).
// Not persisted: the read dies with the app.
export const proposals = new Map<string, Proposing>();
// The projects waiting for a read of where they run (./actions' proposeDeploys), in the order they will be read,
// and those whose read is done and whose Apply is not answered yet: neither may be asked again meanwhile.
export const whereQueued: string[] = [];
export const whereAnswering = new Set<string>();
export let externals: ExtSession[] = [];
export function setExternals(l: ExtSession[]) { externals = l; }
export let dormants: Restorable[] = [];
export function setDormants(l: Restorable[]) { dormants = l; }
// Sessions handed to or from another machine (./handoff); a sent one locks its dormant row.
export let handoffs: HandoffRec[] = readHandoffs(readList("cc-handoff"), Date.now());
export function setHandoffs(l: HandoffRec[]) { handoffs = l; }
// Every PTY the backend holds, keyed `<provider>:<session id>`. After a webview reload the map is
// empty while every PTY runs on (#47), so this is what lets `dormantBusy`/`histBusy` refuse a resume.
export let backendLive: ReadonlySet<string> = new Set();
export function setBackendLive(s: ReadonlySet<string>) { backendLive = s; }
// Backend `telemetry-health`; while down, every Claude pane goes quiet with no error and the rail says idle.
export let telemetryUp = true;
export function setTelemetryUp(v: boolean) { telemetryUp = v; }
// Background-shell log root as the backend resolved it. `moved` still works; it warns that the path changed.
export interface BgLogHealthEvent {
  state: "ok" | "moved" | "blind";
  root: string; rank: number; discovered: boolean; tried: string[];
}
export let bgLogHealth: BgLogHealthEvent | null = null;
export function setBgLogHealth(v: BgLogHealthEvent | null) { bgLogHealth = v; }
export interface EngineDef { id: Engine; label: string; sub: string }
export const ALL_ENGINES: EngineDef[] = [
  { id: "embedded", label: "Embedded", sub: "In-app terminal" },
  { id: "ghostty",  label: "Ghostty",  sub: "External window · tinted" },
  { id: "terminal", label: "Terminal", sub: "macOS Terminal.app" },
  { id: "iterm",    label: "iTerm",    sub: "iTerm2" },
];
export function engineDef(id: Engine): EngineDef { return ALL_ENGINES.find((e) => e.id === id) || ALL_ENGINES[0]; }
export let availEngines: Engine[] = ["embedded"];
export let diffMode: DiffMode = localStorage.getItem("cc-diff-mode") === "split" ? "split" : "unified";
export function setDiffMode(m: DiffMode) { diffMode = m; }
// Both file rails (the working-set viewer's and a review's) share it: one preference, one look.
export let railLayout: RailLayout = localStorage.getItem("cc-diff-tree") === "flat" ? "flat" : "tree";
export function setRailLayout(l: RailLayout) { railLayout = l; }
export const TERM_FONT_DEFAULT = 12.5;
export let termFontSize = parseFloat(localStorage.getItem("cc-term-font") || "") || TERM_FONT_DEFAULT;
export function setTermFontSize(v: number) { termFontSize = v; }
export function setAvailEngines(l: Engine[]) { availEngines = l; }
// --- agent providers ------------------------------------------------------------
// Filled once from `list_agents`; rows with a missing binary stay so the picker can say why.
export let availAgents: AgentCli[] = [];
let finishAgentDiscovery: (() => void) | null = null;
/** Launches wait for the startup probe, or a persisted non-Claude choice would fall back to Claude. */
export const agentDiscoveryReady = new Promise<void>((resolve) => { finishAgentDiscovery = resolve; });
let agentsListed = false;
export function setAvailAgents(l: AgentCli[]) {
  availAgents = l;
  agentsListed = true;
  finishAgentDiscovery?.();
  finishAgentDiscovery = null;
}
export function installedAgents(): AgentCli[] { return availAgents.filter(agentInstalled); }
/** Codex for Episko's model: installed per the agent list, null until that list answers. */
export const codexState = (): CodexState =>
  ({ ...episkoCodex, found: agentsListed ? installedAgents().some((a) => a.id === CODEX_ID) : null });
export function agentDef(id: string): AgentCli | undefined {
  return id === CLAUDE_CLI.id ? CLAUDE_CLI : availAgents.find((a) => a.id === id);
}
export function allAgents(): AgentCli[] { return [CLAUDE_CLI, ...installedAgents()]; }
/** What a started session or the Fleet agent can run on: installed and taking Episko's tools, Claude first. */
export const briefClis = (): AgentCli[] =>
  [...(claudeFound === false ? [] : [CLAUDE_CLI]), ...installedAgents()].filter((a) => a.capabilities.includes("episko-tools"));
export function missingAgents(): AgentCli[] { return availAgents.filter((a) => !agentInstalled(a)); }
// --- which agent a new session runs -------------------------------------------
// Resolution order and the uninstalled fallback: `pickAgent` in ./types.
export let defaultAgent: string = localStorage.getItem("cc-agent") || CLAUDE_CLI.id;
export function setDefaultAgent(id: string) { defaultAgent = id; }
// Keyed by `colorKey` so every worktree of a repo inherits it; personal, never committed.
export const agentByProject: Record<string, string> = pathMap(localStorage.getItem("cc-agent-by-project"));
export function setProjectAgent(colorKey: string, id: string | null) {
  if (id) agentByProject[colorKey] = id; else delete agentByProject[colorKey];
}
// Read at the launch site, never stored on a `Sess`: a second copy could go stale.
export function effectiveAgent(colorKey: string): AgentCli {
  return pickAgent(colorKey, defaultAgent, agentByProject, availAgents);
}
// --- which GitHub account a project reads as ---------------------------------
// `gh` switches accounts globally, so a two-identity machine needs a per-project pin; never committed.
export const ghAccountByProject: Record<string, string> = pathMap(localStorage.getItem("cc-gh-account"));
export function setProjectGhAccount(colorKey: string, login: string | null) {
  if (login) ghAccountByProject[colorKey] = login; else delete ghAccountByProject[colorKey];
}
// Passed to the backend per call; never stored on a `Sess` or pushed there as a second copy.
export const ghAccountFor = (colorKey: string): string | null => ghAccountByProject[colorKey] ?? null;
// --- where a project's shared notes and work log go (docs/sync.md) -------------
// Absent is `git`, today's committed files; `server` keeps .episko out of the repo; `off` shares nothing.
export type ShareMode = "git" | "server" | "off";
export const shareByProject: Record<string, string> = pathMap(localStorage.getItem("cc-episko-share"));
export const shareModeOf = (colorKey: string): ShareMode => {
  const m = shareByProject[colorKey];
  return m === "server" || m === "off" ? m : "git";
};
export function setShareMode(colorKey: string, m: ShareMode) {
  if (m === "git") delete shareByProject[colorKey]; else shareByProject[colorKey] = m;
}
// Runtime only, never persisted: gh's state, and a stale copy would offer a logged-out account.
export let ghLogins: GhAccount[] = [];
export function setGhLogins(a: GhAccount[]) { ghLogins = a; }
// The installed gh's version when it is too old to list accounts, else null.
export let ghOutdated: string | null = null;
export function setGhOutdated(v: string | null) { ghOutdated = v; }
// Runtime only as well: Rust owns the configured code hosts and the proxy setting.
export let forgeHosts: HostInfo[] = [];
export function setForgeHosts(h: HostInfo[]) { forgeHosts = h; }
export let forgeHostsErr: string | null = null; // the stored list could not be read
export function setForgeHostsErr(e: string | null) { forgeHostsErr = e; }
export let proxyStatus: ProxyStatus | null = null; // null until it was asked
export function setProxyStatus(s: ProxyStatus | null) { proxyStatus = s; }
// Ignores project overrides but keeps a launch's fallback, so the row names what would run.
export function defaultAgentDef(): AgentCli { return pickAgent("", defaultAgent, {}, availAgents); }
export let termEngine: Engine = (localStorage.getItem("cc-term-engine") as Engine) || "embedded";
export function setTermEngine(e: Engine) { termEngine = e; }
// ⌘T beside the session on stage (on) or in a pane of its own (off); only ever read as "0" or not.
export let termSplit: boolean = localStorage.getItem("cc-term-split") !== "0";
export function setTermSplit(on: boolean) { termSplit = on; }
// A github.com PR link clicked anywhere (./weblink) opens the review stage when a project here is that repo.
export let prLinksInApp: boolean = localStorage.getItem("cc-pr-links") !== "0";
export function setPrLinksInApp(on: boolean) { prLinksInApp = on; }
// Settings › Sidebar: shelved rows under their checkout's ⑃ header rather than below the project.
export let shelvedInTree: boolean = localStorage.getItem("cc-shelved-tree") === "1";
export function setShelvedInTree(on: boolean) { shelvedInTree = on; }
// Projects whose earlier shelved rows are unfolded (./grouping `foldPast`); folded is the default.
export let pastOpen: ReadonlySet<string> = new Set(strList(localStorage.getItem("cc-past-open")).map(nfcPath));
export function setPastOpen(s: ReadonlySet<string>) { pastOpen = s; }
// Settings › Sidebar: where the "No project" group (./loose) sits, or that it is left out.
export type LoosePlace = "bottom" | "top" | "hidden";
const LOOSE_PLACES: LoosePlace[] = ["bottom", "top", "hidden"];
export let loosePlace: LoosePlace = "bottom";
export function setLoosePlace(m: string | null) { loosePlace = LOOSE_PLACES.find((x) => x === m) ?? "bottom"; }
setLoosePlace(localStorage.getItem("cc-loose-place"));
// ✕ on a live agent that is NOT mid-turn asks first (on) or closes at once; mid-turn always asks.
export let closeAskIdle: boolean = localStorage.getItem("cc-close-ask") !== "0";
export function setCloseAskIdle(on: boolean) { closeAskIdle = on; }
// What a pane starts runs below the desktop (on) or at normal priority; the backend applies it.
export let paneLow: boolean = localStorage.getItem("cc-pane-priority") !== "0";
export function setPaneLow(on: boolean) { paneLow = on; }
// Quitting Episko ends what every pane started (on) or leaves it running; the backend applies it.
export let quitKills: boolean = localStorage.getItem("cc-quit-kills") !== "0";
export function setQuitKills(on: boolean) { quitKills = on; }
// How much of what a pane started its close ends; the backend applies it (./closeplan).
export let paneKill: PaneKill = paneKillMode(localStorage.getItem("cc-pane-kill"));
export function setPaneKill(m: PaneKill) { paneKill = m; }
// What the process poll watches; ./serversui reads it before every poll.
export let procWatch: ProcWatch = procWatchMode(localStorage.getItem("cc-proc-watch"));
export function setProcWatch(m: ProcWatch) { procWatch = m; }
// CPU as percent of one core (top, Activity Monitor) or of the machine (Task Manager).
export let cpuPerCore: boolean = localStorage.getItem("cc-cpu-core") !== "0";
export function setCpuPerCore(on: boolean) { cpuPerCore = on; }
// Before a close that ends more than the pane itself, list what goes and what is kept.
export let closePreview: boolean = localStorage.getItem("cc-close-preview") !== "0";
export function setClosePreview(on: boolean) { closePreview = on; }
export let driftAuto: boolean = localStorage.getItem("cc-drift-auto") !== "0";
export function setDriftAuto(on: boolean) { driftAuto = on; }
// Ctrl+Shift+C copies the selection (on) or is left to the webview, whose inspector it opens.
export let copyChord: boolean = localStorage.getItem("cc-copy-chord") !== "0";
export function setCopyChord(on: boolean) { copyChord = on; }
// --- how each provider starts -------------------------------------------------
// Keyed by provider; definitions and validation are ./providers'. The old Claude-only key migrates one way.
function loadPermissionModes(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem("cc-perm-modes") || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, mode]) => typeof mode === "string")) as Record<string, string>;
  } catch { return {}; }
}
const storedPermissionModes = loadPermissionModes();
const legacyPermMode = localStorage.getItem("cc-perm-mode") || "default";
if (!storedPermissionModes[CLAUDE_CLI.id]) storedPermissionModes[CLAUDE_CLI.id] = legacyPermMode;
export const permissionModes = storedPermissionModes;
// With no `colorKey` this is the global choice, which is what Settings shows and edits.
export function permissionModeFor(provider: string, colorKey = ""): string {
  return (colorKey && permOverride(projPrefs, colorKey, provider)) || permissionModes[provider] || "default";
}
export function setProviderPermissionMode(provider: string, mode: string) {
  permissionModes[provider] = mode;
}
// By folder, not session: the sidebar dot reads it too, and `Sess.git` is only fresh on stage.
export const dirtyByFolder = new Map<string, DiffStat | null>();
export const isDirty = (g?: DiffStat | null): boolean => !!g && (g.files > 0 || g.untracked > 0);
export const folderDirty = (f: string): boolean => isDirty(dirtyByFolder.get(f));
export const dirtyStale = new Set<string>(); // filled by markWorkdirStale, drained by refreshDirtyStates
// An allowlist of readers, so a tool added to Claude Code later defaults to a cheap re-read.
const READONLY_TOOLS = new Set(["Read", "Glob", "Grep", "WebFetch", "WebSearch", "TodoWrite", "ExitPlanMode", "BashOutput", "AskUserQuestion"]);
export function markWorkdirStale(s: Sess, tool: string) {
  if (!s.workdir || READONLY_TOOLS.has(tool)) return;
  dirtyStale.add(s.workdir);
}

// Every checkout of a repo, session or not; filled by `refreshWorktrees` from `worktree_heads`.
export const worktreesByRepo = new Map<string, WtHead[]>();
export const wtSig = (l: WtHead[]) => l.map((w) => `${w.path} ${w.branch} ${w.exists ? 1 : 0}`).join("");

// App-wide, not per session, shown on every session like `rl.ts`'s limits (docs/architecture.md).
export const ioAll: Res = { readBps: 0, writeBps: 0, readMb: 0, writtenMb: 0, primed: false };

export let footPrefs: FootPrefs = parseFootPrefs(localStorage.getItem("cc-foot"));
export function setFootPrefs(p: FootPrefs) { footPrefs = p; }

export let barPrefs: BarPrefs = parseBarPrefs(localStorage.getItem("cc-bars"));
export function setBarPrefs(p: BarPrefs) { barPrefs = p; }

export let rowPrefs: RowPrefs = parseRowPrefs(localStorage.getItem("cc-row-tags"));
export function setRowPrefs(p: RowPrefs) { rowPrefs = p; }

export let motionPrefs: MotionPrefs = parseMotionPrefs(localStorage.getItem("cc-motion"));
export function setMotionPrefs(p: MotionPrefs) { motionPrefs = p; }

// Not `document.hasFocus()`: the webview and the OS window disagree during a drag.
export let winFocused = true;
export function setWinFocused(v: boolean) { winFocused = v; }

export let vitalsPrefs: VitalsPrefs = clampVitalsPrefs(safeParse(localStorage.getItem("cc-vitals")));
export function setVitalsPrefs(p: VitalsPrefs) { vitalsPrefs = clampVitalsPrefs(p); }

// The inspector's conversation outline (./outline); one blob, like cc-peek.
export let outlinePrefs: OutlinePrefs = clampOutlinePrefs(safeParse(localStorage.getItem("cc-outline")));
export function setOutlinePrefs(p: OutlinePrefs) { outlinePrefs = clampOutlinePrefs(p); }
// Which inspector cards show and fold (./inspcards). Before the key exists, cc-outline's switch decides Your questions.
export let inspCards: InspCards = parseInspCards(
  localStorage.getItem("cc-insp-cards") === null ? null : readObj<unknown>("cc-insp-cards"), outlinePrefs.enabled);
export function setInspCards(p: InspCards) { inspCards = p; }
// The markdown reader (./markdown); one blob, like cc-outline.
export let mdPrefs: MdPrefs = clampMdPrefs(safeParse(localStorage.getItem("cc-markdown")));
export function setMdPrefs(p: MdPrefs) { mdPrefs = clampMdPrefs(p); }

export let termScrollback: number = clampScrollback(localStorage.getItem("cc-scrollback"));
export function setTermScrollback(n: number) { termScrollback = clampScrollback(n); }
