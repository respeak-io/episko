// The settings window: a tab list, a declarative control table (SET_TABS) and one
// dispatcher. Adding a setting means adding a descriptor, not markup. It owns nothing it
// changes: every setter arrives through the SettingsHost object main.ts hands over.

import { openUrl } from "@tauri-apps/plugin-opener";
import { $, actToast, dropScrim, FILE_MANAGER, IS_MAC, IS_WIN, toast } from "./dom";
import { glyphIcon, icon, keyCap, type IconName } from "./svgicons";
import {
  basename, cleanTitle, esc, escAttr, tccLabel, tilde, TITLE_DEFAULTS, titleExtra, TITLE_EXTRA_MAX,
  type TitlePrefs,
} from "./format";
import { agentCapabilitySummary, CLAUDE_CLI, type Engine, type SessKind } from "./types";
import {
  highlight, isSearching, matchRow, parseQuery, SEARCH_FILTERS, type SearchHit, type SearchRow,
} from "./setsearch";
import { agentLogo } from "./providers/logos";
import {
  allAgents, attnPrefs, autoFetchPrefs, availEngines, briefClis, defaultAgentDef, engineDef, barPrefs, footPrefs,
  installedAgents, motionPrefs,
  keyPrefs, missingAgents,
  mdPrefs, outlinePrefs, inspCards, activeId, peekPrefs, permissionModeFor, revivePrefs, rowPrefs, sessions, termScrollback, titlePrefs, vitalsPrefs,
  setTermFontSize, TERM_FONT_DEFAULT,
  SORT_META, SORT_MODES, sortMode, soundPrefs, termEngine, termFontSize, termSplit, driftAuto, prLinksInApp, copyChord, closeAskIdle, paneLow, quitKills, paneKill, procWatch, cpuPerCore, closePreview, wtGroup, shelvedInTree, loosePlace,
  type LoosePlace, type SortMode, type WtGroup,
  FAVORITES, projOrder, shareModeOf, agentByProject, projPrefs, agentTools, spawnPrefs, fleetAuto,
  claudeAccts, acctChecks, foundTokens, maintTokens, maintTokenChecks,
  forgeHosts, forgeHostsErr, proxyStatus,
  episkoModel, episkoApis, apiKeys, apiTests, claudeFound, episkoBackend, episkoCodex, codexState,
  dashSummaries, signedOut,
} from "./state";
import { acctFull, acctReady, addAcct, moveAcct, pickAcct, toggleAcct, validLabel, type ClaudeAcct } from "./accounts";
import { accountsPanelHtml, apisPanelHtml, codexPanelHtml, maintTokensHtml, type ApiDraft } from "./accountsview";
import {
  API_PREFIX, backendLabel, codexModelsText, codexProblem, contextOf, entryProblem, formatOf, FORMATS, modelOptions, newEntryId,
  type ApiEntry, type ApiFormat, type CodexModels, type ModelChoice,
} from "./eskmodel";
import { tokenPage, type HostInfo, type HostSetup, type ProxyProbe } from "./forge";
import { forgesPanelHtml, webAddress, type ForgeCheck, type ForgeDraft } from "./forgesview";
import { networkPanelHtml, proxySummary, type NetDraft } from "./proxyview";
import {
  ATTN_DEFAULTS, ATTN_HIGHLIGHT_RANGE, ATTN_HIGHLIGHT_STEP, ATTN_ORDERS,
  isDefaultAttnPrefs, type AttnOrder, type AttnPrefs,
} from "./attn";
import { AUTOFETCH_DEFAULTS, AUTOFETCH_EVERY, type AutoFetchPrefs } from "./autofetch";
import { clampRunLimit, RUN_LIMITS } from "./runline";
import { SPAWN_DEFAULTS, SPAWN_DEPTHS, type SpawnPrefs } from "./spawn";
import {
  isDefaultRevivePrefs, REVIVE_ATTEMPTS_RANGE, REVIVE_BASE_RANGE, REVIVE_DEFAULTS,
  REVIVE_FACTOR_RANGE, REVIVE_FACTOR_STEP, REVIVE_JITTER_RANGE, REVIVE_JITTER_STEP,
  REVIVE_KINDS, REVIVE_MAX_RANGE, reviveBaseStep, reviveGap, reviveMaxStep, revivePlan,
  reviveWindowMs, type ReviveKind, type RevivePrefs,
} from "./revive";
import { LIT_COLOR } from "./sidebarview";
import { BARS, barHidden, barShown, isBarItem, type BarId, type BarItem } from "./barprefs";
import { DEFAULT_FOOT, FOOT_SEGS, footShown, type FootSeg } from "./footprefs";
import { CARDS, cardShown, isCardId, type CardId } from "./inspcards";
import {
  CTX_SHOWS, ctxShow, DEFAULT_ROWS, isDefaultRows, isRowCell, ROW_KINDS, rowShown, SWITCH_TAGS, tagsHidden, toggleRowCell, withCtx, type CtxShow, type RowPrefs,
} from "./rowprefs";
import { DEFAULT_MOTION, fxOn, VISUAL_FX, type VisualFx } from "./motion";
import {
  driftVerdict, fmtPerHour, fmtSpanShort, leakSuspects, SCROLLBACK_DEFAULT, SCROLLBACK_OPTS, VITALS,
  VITALS_DEFAULTS, VITALS_EVERY, type VitalsDrift, type VitalsPrefs,
} from "./perf";
import { OUTLINE_DEFAULTS, OUTLINE_LINES, type OutlinePrefs } from "./outline";
import { MD_DEFAULTS, MD_SIZES, MD_WIDTHS, type MdPrefs, type MdSize, type MdWidth } from "./markdown";
import { IMG_BGS, type ImgBg } from "./imgview";
import {
  bindKey, bindableCombo, comboKeys, comboOf, comboText, parseCombo, defaultKeyBinds, defaultKeyPrefs,
  isDefaultBind, isDefaultKeyPrefs, keyActionDef, KEY_GROUPS, resetKey, unbindKey,
  type KeyAction, type KeyPrefs,
} from "./keys";
import {
  isDefaultSoundPrefs, SOUND_EVENTS, soundDefaults, toneDef, TONES, VOLUME_RANGE,
  VOLUME_STEP, type SoundEvent, type SoundEventDef, type SoundPrefs, type SoundWhen,
  type ToneId,
} from "./sound";
import { previewEvent, previewTone } from "./chime";
import {
  PEEK_CLOSE_RANGE, PEEK_DEFAULTS, PEEK_IDLE, PEEK_OPEN_RANGE, peekEnter, peekLeave,
  peekLeaveAll, peekNextDeadline, peekStaysOpen, peekTick, type PeekPrefs, type PeekState,
} from "./peek";
import {
  ALL_PROVIDERS, clearStopRule, DEFAULT_TASK_PREFS, explicitlyTrusted, PROVIDER_LABEL, saveTaskPrefs,
  stopRules, taskPrefs, untrustProject, type Provider, type TaskPrefs,
} from "./tasks";
import { isDone, parseTourState, pickerChapters, TOUR_KEY } from "./tour";
import { costPopHtml, ioPopHtml, usageRow } from "./usageview";
import { enginePopHtml, popGoHtml, shortPopHtml } from "./footerview";
import { acctReading, accountName, loginAcct, TOKEN_ID, type Forecast } from "./rl";
import { installedPluginProviders, providerAdapter, providerPermissionMode } from "./providers";
import { ask } from "./confirm";
import {
  activity as syncActivity, devices as syncDevices, excluded as syncExcluded, health as syncHealthNow, invite as syncInvite,
  memorySyncOn, onlineDevices, pending as syncPending, prefsArrived, requestInvite, serverHandoff, serverMemory, setExcluded, setMemorySync,
  status as syncStatus,
} from "./synclink";
import { syncPanelHtml, syncSummary, type ProjectSyncRow, type SyncDraft } from "./syncview";
import { overriders } from "./projprefs";
import { SHIP_LEVELS, TIDY, type ShipLevel, type Tidy } from "./shiplevel";
import { FLEET_AUTO_DEFAULTS, FLEET_ROUNDS, type FleetAuto, type FleetFlag } from "./fleetauto";
import { deviceName, devicesByUser, parseHeaders } from "./sync";
import { disclosure, facetDef, SOURCES, tokenKinds, tokenRow, type TokenDef } from "./maintsources";
import { deployHosts, maintPrefs, setMaintHost, setMaintOff, setMaintPublic } from "./maintscan";
import { tokenSends } from "./maint";
import { COST_WORD } from "./maintguide";
import { sourceLogo } from "./maintlogos";
import { CHANNEL, updateChannel } from "./channelhook";
import { isGroupToken } from "./projgroups";
import type { Channel } from "./channel";
import { paneKillMode, type PaneKill } from "./closeplan";
import { procWatchMode, type ProcWatch } from "./servers";
import { checkSet, registryOf, valueLabel, type SetEntry, type SetOutcome } from "./setreg";

// What this dialog changes but does not own; main.ts fills it at startup, no-ops until then.
export interface SettingsHost {
  /** Replay a tour chapter; ./tourui owns the walking. */
  startTour: (chapterId: string) => void;
  openSetup: () => void;
  setDashSummaries: (on: boolean) => void;
  setSort: (m: SortMode, announce?: boolean) => void;
  setEngine: (id: Engine) => void;
  setTermSplit: (on: boolean) => void;
  setDriftAuto: (on: boolean) => void;
  setPrLinks: (on: boolean) => void;
  setShelvedTree: (on: boolean) => void;
  setLoosePlace: (m: LoosePlace) => void;
  setCopyChord: (on: boolean) => void;
  setCloseAskIdle: (on: boolean) => void;
  setPaneLow: (on: boolean) => void;
  setQuitKills: (on: boolean) => void;
  setPaneKill: (m: PaneKill) => void;
  setProcWatch: (m: ProcWatch) => void;
  setCpuPerCore: (on: boolean) => void;
  setClosePreview: (on: boolean) => void;
  bumpFont: (d: number) => void;
  applyFontSize: () => void;
  // The setters below must be the app-level ones (./actions), which clamp, persist and
  // repaint; state.ts's same-named setters only assign. They come through the host
  // because ./actions imports this module and a direct import back would be a cycle.
  setWtGroup: (m: WtGroup) => void;
  setPermMode: (provider: string, mode: string) => void;
  setDefaultAgent: (id: string) => void;
  setPeekPrefs: (p: PeekPrefs) => void;
  // `repaintPanel` is for the DOM, not the data: the field commits on every keystroke, and
  // a repaint mid-word would replace the <input> being typed into, caret and all.
  setTitlePrefs: (p: TitlePrefs, repaintPanel?: boolean) => void;
  setSoundPrefs: (p: SoundPrefs) => void;
  setKeyPrefs: (p: KeyPrefs) => void;
  setAttnPrefs: (p: AttnPrefs) => void;
  setAutoFetchPrefs: (p: AutoFetchPrefs) => void;
  setAgentTools: (on: boolean) => void;
  setSpawnPrefs: (p: SpawnPrefs) => void;
  setFleetAuto: (p: FleetAuto) => void;
  setMaintOn: (on: boolean) => void;
  openMaintSetup: () => void;
  setFootSeg: (id: FootSeg) => void;
  setBarButton: (id: BarItem) => void; // toggles; ./actions raises the Undo
  resetBar: (bar: BarId) => void;
  setRowPrefs: (p: RowPrefs) => void;
  setFx: (id: VisualFx) => void;
  setRevivePrefs: (p: RevivePrefs) => void;
  setVitalsPrefs: (p: VitalsPrefs) => void;
  setOutlinePrefs: (p: OutlinePrefs) => void;
  setInspCard: (id: CardId) => void; // toggles whether a card shows; ./actions raises the Undo
  setMdPrefs: (p: MdPrefs) => void;
  setScrollback: (lines: number) => void;
  // macOS permission dialogs. This module reaches no IPC, so the probe, the pane and the
  // log scan all arrive as promises; none of them grants anything (docs/macos-access.md).
  fullDiskAccess: () => Promise<boolean>;
  openPrivacyPane: (pane: string) => Promise<void>;
  resetAppDataPrompts: () => Promise<void>;
  privacyAsks: () => Promise<PrivacyAsk[]>;
  // The rail's doors, and the one fact `@new` needs: whether a version was read in What's new.
  openUsage: () => void;
  openWhatsNew: () => void;
  versionUnread: (version: string) => boolean;
  // Not settings, hence no cc- key: an inspector, a reload and a reading of ./debug's ring.
  openDevtools: () => void;
  reloadUi: () => void;
  resetCompositor: () => void;
  vitalsDrift: () => VitalsDrift | null;
  // Sync (docs/sync.md): the connection is ./synclink's, reached through here like the rest.
  syncPair: (url: string, code: string, label: string, user: string, headers: [string, string][]) => Promise<void>;
  syncReview: () => void;
  syncSetHeaders: (headers: [string, string][]) => Promise<void>;
  syncForget: () => Promise<void>;
  syncReconnect: () => void;
  openProjectSettings: (colorKey: string) => void;
  // Claude accounts (docs/accounts.md): ./actions stores, checks and reads tokens; none reaches here.
  saveClaudeAccts: (list: ClaudeAcct[]) => void;
  listClaudeTokens: () => Promise<string[]>;
  checkClaudeAcct: (label: string) => Promise<void>;
  addClaudeToken: (label: string, token: string) => Promise<boolean>;
  setupClaudeToken: (label: string) => Promise<void>;
  removeClaudeAcct: (label: string) => Promise<void>;
  // Maintenance's service tokens, the same shape: saved, checked and forgotten by kind and host, never read back.
  listMaintTokens: () => Promise<unknown>;
  addMaintToken: (kind: string, host: string, token: string) => Promise<boolean>;
  checkMaintToken: (kind: string, host: string) => Promise<void>;
  removeMaintToken: (kind: string, host: string) => Promise<void>;
  // Episko's model and its APIs (docs/headless.md): a key is sealed in Rust and never read back here.
  setEpiskoModel: (c: ModelChoice) => void;
  setEpiskoCodex: (m: CodexModels) => void;
  listApiKeys: () => Promise<unknown>;
  saveEpiskoApi: (entry: ApiEntry, key: string) => Promise<boolean>;
  testEpiskoApi: (id: string) => Promise<void>;
  removeEpiskoApi: (id: string) => Promise<void>;
  // Code hosts (docs/forges.md) and the proxy (docs/network.md): Rust owns both, a refusal rejects
  // with a sentence. `saveForge` answers null when the unencrypted address was declined; `token`
  // absent keeps the stored one, "" removes it.
  loadForges: () => Promise<void>;
  saveForge: (webUrl: string, sshHosts: string[], token?: string) => Promise<HostInfo | null>;
  checkForge: (webUrl: string) => Promise<void>;
  forgetForge: (webUrl: string) => Promise<boolean>;
  loadProxy: () => Promise<void>;
  saveProxy: (d: NetDraft) => Promise<void>;
  testProxy: () => Promise<ProxyProbe[]>;
  openLink: (url: string) => void;
  // Keeps the choice and checks at once (./update), so a switch is offered from here.
  setUpdateChannel: (c: Channel) => void;
  // Re-probe the agent catalogue after installing/removing a provider plugin so capabilities update.
  refreshAgents: () => Promise<void>;
}
// Computed rather than fixed: with one agent installed, the useful half is that others
// exist and where to look for them.
function agentMore(): string {
  const missing = missingAgents().length;
  return "⌘N, the new-session dialog and a worktree launch all follow this; a project can pin a different agent from its own menu"
    + (missing ? `, which also lists the ${missing} agents Episko supports that are not on your PATH` : "")
    + ". Each row lists what its provider integrates, and one with no adapter still gets a real terminal, worktree and project tools.";
}
// Codex never opens externally, so an external engine silences the tool rows only when no such agent is installed.
// One of the Fleet agent's switches; a project can answer each for itself.
const fleetToggle = (f: FleetFlag, c: Pick<Extract<SetControl, { kind: "toggle" }>, "label" | "hint" | "more" | "aliases">): SetControl => ({
  kind: "toggle", set: `fleetauto:${f}`, key: "cc-fleet-auto", ...c, since: "0.44.0",
  dim: () => !spawnPrefs.on, on: () => fleetAuto[f], elsewhere: () => overriders(projPrefs, f),
  isDefault: () => fleetAuto[f] === FLEET_AUTO_DEFAULTS[f], reset: () => host.setFleetAuto({ ...fleetAuto, [f]: FLEET_AUTO_DEFAULTS[f] }),
});
const toolsInert = (): boolean =>
  termEngine !== "embedded" && !briefClis().some((a) => !a.capabilities.includes("external-terminal"));
function permissionControl(): SetControl {
  const agent = defaultAgentDef();
  const provider = providerAdapter(agent.id);
  const modes = provider?.permissionModes ?? [];
  if (!agent.capabilities.includes("launch-permissions") || !modes.length) {
    return {
      kind: "note", label: `Permission mode · ${agent.label}`,
      hint: `${agent.label} does not expose an integrated launch-policy picker. Configure its permissions in the agent's own terminal or config.`,
    };
  }
  const active = providerPermissionMode(agent.id, permissionModeFor(agent.id)) ?? modes[0];
  const dflt = providerPermissionMode(agent.id, "default") ?? modes[0];
  return {
    kind: "seg", set: `permmode:${agent.id}`, key: "cc-perm-modes", label: `Permission mode · ${provider?.label ?? agent.label}`,
    hint: "How much a new session may do before it asks.",
    more: "Stored per agent, so switching agents brings back that agent's last choice. Each value maps to a fixed CLI flag; nothing typed here reaches a command line.",
    aliases: ["bypass", "plan", "accept edits", "dangerously", "auto", "approvals", "ask"],
    active: () => active.id, isDefault: () => active.id === dflt.id, reset: () => host.setPermMode(agent.id, dflt.id),
    elsewhere: () => overriders(projPrefs, "perm", agent.id),
    segs: () => modes.map((mode) => ({ value: mode.id, label: mode.label, sub: mode.sub, glyph: mode.glyph })),
  };
}

let host: SettingsHost = {
  startTour: () => {}, openSetup: () => {}, setDashSummaries: () => {},
  setSort: () => {}, setEngine: () => {}, setTermSplit: () => {}, setDriftAuto: () => {}, setPrLinks: () => {}, setShelvedTree: () => {}, setLoosePlace: () => {}, setCopyChord: () => {}, setCloseAskIdle: () => {}, setPaneLow: () => {}, setQuitKills: () => {}, setPaneKill: () => {}, setProcWatch: () => {}, setCpuPerCore: () => {}, setClosePreview: () => {},
  bumpFont: () => {}, applyFontSize: () => {},
  setWtGroup: () => {}, setPermMode: () => {}, setDefaultAgent: () => {}, setPeekPrefs: () => {}, setSoundPrefs: () => {},
  setTitlePrefs: () => {},
  setKeyPrefs: () => {}, setAttnPrefs: () => {}, setAutoFetchPrefs: () => {}, setAgentTools: () => {}, setSpawnPrefs: () => {}, setFleetAuto: () => {}, setMaintOn: () => {}, openMaintSetup: () => {}, setFootSeg: () => {}, setBarButton: () => {}, resetBar: () => {}, setRowPrefs: () => {}, setFx: () => {}, setRevivePrefs: () => {},
  setVitalsPrefs: () => {}, setOutlinePrefs: () => {}, setInspCard: () => {}, setMdPrefs: () => {}, setScrollback: () => {}, openDevtools: () => {}, reloadUi: () => {}, resetCompositor: () => {},
  fullDiskAccess: () => Promise.resolve(false), openPrivacyPane: () => Promise.resolve(),
  resetAppDataPrompts: () => Promise.resolve(), privacyAsks: () => Promise.resolve([]),
  vitalsDrift: () => null,
  openUsage: () => {}, openWhatsNew: () => {}, versionUnread: () => false,
  syncPair: () => Promise.resolve(), syncForget: () => Promise.resolve(), syncReconnect: () => {},
  syncSetHeaders: () => Promise.resolve(), openProjectSettings: () => {},
  syncReview: () => {},
  saveClaudeAccts: () => {}, listClaudeTokens: () => Promise.resolve([]), checkClaudeAcct: () => Promise.resolve(),
  addClaudeToken: () => Promise.resolve(false), setupClaudeToken: () => Promise.resolve(), removeClaudeAcct: () => Promise.resolve(),
  listMaintTokens: () => Promise.resolve([]), addMaintToken: () => Promise.resolve(false), checkMaintToken: () => Promise.resolve(),
  removeMaintToken: () => Promise.resolve(),
  setEpiskoModel: () => {}, setEpiskoCodex: () => {}, listApiKeys: () => Promise.resolve([]), saveEpiskoApi: () => Promise.resolve(false),
  testEpiskoApi: () => Promise.resolve(), removeEpiskoApi: () => Promise.resolve(),
  setUpdateChannel: () => {},
  refreshAgents: () => Promise.resolve(),
  loadForges: () => Promise.resolve(), saveForge: () => Promise.resolve(null), checkForge: () => Promise.resolve(), forgetForge: () => Promise.resolve(false),
  loadProxy: () => Promise.resolve(), saveProxy: () => Promise.resolve(), testProxy: () => Promise.resolve([]), openLink: () => {},
};
export function setSettingsHost(h: SettingsHost) { host = h; }

// Every control writes through the same setter the rest of the app uses; there is no
// separate settings store.
type SetSeg = { value: string; label: string; sub?: string; glyph?: string; logo?: string };
// A switch and the one number it governs, on one row: fetching and how often to fetch are
// a single decision, and split into two rows neither half reads as a sentence.
type SetCadence = { set: string; label: string; active: () => string; segs: () => SetSeg[] };
// What every control carries besides its shape: the folded why, the words the search may
// match, and the three answers a row can give (a summary, whether it is at its default, how
// to put it back). `id` is the row's address for deep links and the fold state.
interface SetMeta {
  id?: string; label: string; hint?: string; more?: string; aliases?: string[];
  key?: string;                   // the cc- key behind it, for `@key:`
  since?: string;                 // the release it arrived in, for `@new`
  summary?: () => string;         // the folded panel's one line
  isDefault?: () => boolean;      // absent: never marked changed
  reset?: () => void;
  lines?: () => { label: string; value: string }[]; // inside a panel, for the search
  previewLabel?: string;          // the fold button of a toggle's preview
  dim?: () => boolean;            // a stored value that currently decides nothing; not disabled, so switching back restores it
  elsewhere?: () => string[];     // the projects that answer this for themselves (./projprefs)
}
type SetShape =
  | { kind: "seg"; set: string; active: () => string; segs: () => SetSeg[] }
  | { kind: "font" }
  | { kind: "wtpreview"; active: () => string; segs: () => SetSeg[] }
  // peek, sound, attn, revive, keys and title are each one control with a panel under it:
  // they are one decision, and the panel folds behind its summary.
  | { kind: "peek" } | { kind: "sound" } | { kind: "keys" } | { kind: "attn" } | { kind: "revive" } | { kind: "title" }
  | { kind: "toggle"; set: string; on: () => boolean; preview?: () => string; cadence?: SetCadence; disabled?: () => boolean; note?: () => string }
  // Prose with no control under it: a rule governing the group below.
  | { kind: "note"; hint: string }
  | { kind: "guide" }
  | { kind: "sync" }
  | { kind: "accounts" }
  | { kind: "maintTokens"; token: TokenDef }
  | { kind: "eskApis" }
  | { kind: "eskCodex" }
  | { kind: "forges" }
  | { kind: "network" }
  | { kind: "multi"; set: string; on: () => string[]; segs: () => SetSeg[]; empty?: string }
  // Named switches behind one fold, each with the sentence that decides it; `data-val` is the item, and toggles.
  | { kind: "switches"; set: string; items: () => SetSwitch[] }
  // A verb rather than a stored choice, on the same data-set/data-val join; `danger` is the confirm dialog's red.
  | { kind: "action"; set: string; btn: string; danger?: boolean; preview?: () => string };
interface SetSwitch { value: string; label: string; sub: string; on: boolean; logo?: string; idle?: string; chips?: SetSwChip[] } // `logo`: trusted markup; `idle`: why it decides nothing now
// In place of the switch: one toggle per thing the item applies to (a tag per kind of row); `value` is what `data-val` carries.
interface SetSwChip { value: string; label: string; on: boolean; ic?: IconName }
type SetControl = SetMeta & SetShape;
type SetGroupId = "look" | "work" | "app";
// `when`: a section about an OS the app is not running on is worse than none; `os` tags its rows for `@mac`.
interface SetTab {
  id: string; label: string; glyph: string; group: SetGroupId; sub: string;
  when?: () => boolean; os?: "mac"; controls: () => SetControl[];
}

const MD_WIDTH_LABEL: Record<MdWidth, { label: string; glyph: string; sub: string }> = {
  narrow: { label: "Book", glyph: "▯", sub: "About 90 characters a line, the easiest to read" },
  wide: { label: "Wide", glyph: "▭", sub: "More room for tables and code" },
  full: { label: "Full", glyph: "▬", sub: "As wide as the window" },
};
// Where this file's tables mean something other than ./svgicons' shared glyph map.
const SET_IC: Record<string, IconName> = { "▤": "squareTerminal", "⧉": "appWindow", "◎": "circleUser", "🔧": "wrench" };
const setIcon = (g?: string) => (!g ? "" : SET_IC[g] ? icon(SET_IC[g], "solo") : glyphIcon(g));
const MD_SIZE_LABEL: Record<MdSize, string> = { s: "Small", m: "Medium", l: "Large" };
// Why a card's switch decides nothing for the session on stage; the sentence is the same everywhere else.
function cardIdle(id: CardId): string | undefined {
  const s = activeId ? sessions.get(activeId) : undefined;
  if (id === "plan" && !s?.todos.length) return "Only while the agent keeps a plan.";
  if (id === "branch" && !s?.git) return "Only in a git checkout.";
  return undefined;
}
const kindLabel = (k: SessKind) => ROW_KINDS.find((r) => r.id === k)?.label ?? k;
const KIND_IC: Record<SessKind, IconName> = { agent: "bot", task: "playSolid", shell: "squareTerminal" };
const IMG_BG_LABEL: Record<ImgBg, string> = { checker: "Checkerboard", dark: "Dark", light: "Light" };
const SORT_SHORT: Record<SortMode, string> = { manual: "Manual", active: "Active", attention: "Attention" };
const WT_GROUP_SEGS: SetSeg[] = [
  { value: "off",       label: "Off",       glyph: "≡", sub: "Flat rows; branch shown only as a fallback label" },
  { value: "subheader", label: "Subheader", glyph: "⑃", sub: "A branch header per worktree, sessions nested beneath" },
  { value: "toplevel",  label: "Top level", glyph: "⊞", sub: "Each worktree becomes its own top-level project group" },
  { value: "chip",      label: "Chip",      glyph: "◆", sub: "Flat rows; each worktree row carries a colour-coded chip" },
];

const LOOSE_SEGS: SetSeg[] = [
  { value: "bottom", label: "Bottom", sub: "After every project" },
  { value: "top",    label: "Top",    sub: "Before every project" },
  { value: "hidden", label: "Hidden", sub: "Only while one of them asks you something" },
];

// ---- Settings > Footer: what each switch controls, drawn ----
// Each row shows its segment closed and open. The closed half is the footer's real markup
// (index.html, the `.fpv-bar` selectors in styles.css), so it cannot drift; the open half is
// a sketch. The figures are sample data on purpose: on a fresh install the live ones are blank.
const CARET = icon("chevronUp", "solo");
const comboKeysOf = (c: string) => [comboKeys(parseCombo(c), IS_MAC)];
const FPV_CLOSED: Record<FootSeg, string> = {
  sessions: `<span class="fseg">3 sessions</span>`,
  cost: `<span class="fseg fclick">today <b>$4.61</b><span class="fcaret">${CARET}</span></span>`,
  limits: `<span class="fseg fclick"><span class="flabel">limits</span><b class="s-ok">12%</b><span class="fsub">5h</span>`
    + `<span class="freset">↻ 28m</span><span class="fmid">·</span><b class="s-ok">4%</b><span class="fsub">7d</span>`
    + `<span class="freset">↻ 4d 7h</span><span class="fcaret">${CARET}</span></span>`,
  io: `<span class="fseg fclick"><span class="flabel">disk</span><b>1.2 GiB</b><span class="fsub">read</span>`
    + `<span class="fmid">·</span><b>348 MiB</b><span class="fsub">write</span><span class="fcaret">${CARET}</span></span>`,
  engine: `<span class="fseg fclick">new in <b>embedded</b> <span class="fcaret">${CARET}</span></span>`,
  shortcuts: `<span class="fseg fclick"><kbd class="fkbd">${keyCap("⌘")}</kbd><span class="flabel">Shortcuts</span><span class="fcaret">${CARET}</span></span>`,
  debug: `<span class="fpv-dbg">${icon("bug", "solo")}</span>`,
};

const fpvRow = (l: string, r: string) => `<div class="fpv-r">${esc(l)}${r}</div>`;

// Sample forecast. `resetTs` is relative to now, so "in 28m" never drifts to "in -3h".
const fpvFc = (used: number, proj: number, secLeft: number): Forecast => ({
  status: "ok", used, proj, etaSec: null, secLeft,
  resetTs: Math.floor(Date.now() / 1000) + secLeft, runsOut: false, hasRate: true, rate: null,
});

// The open half, per segment: the popover's own renderer and classes, so neither can drift.
// `sessions` has no open half (clicking it does nothing); `debug` opens a panel, not a
// popover, so it is the one hand-drawn entry.
const FPV_OPEN: Partial<Record<FootSeg, { cls: string; body: string }>> = {
  cost: {
    cls: "costpop",
    body: costPopHtml({
      total: 4.61,
      projects: [
        { key: "episko", label: "episko", sub: "", usd: 2.84 },
        { key: "site", label: "site", sub: "", usd: 1.35 },
        { key: "", label: "unattributed", sub: "", usd: 0.42 },
      ],
      sessions: [
        { key: "s1", label: "Footer previews", sub: "episko", usd: 1.9 },
        { key: "s2", label: "Call sheet", sub: "episko", usd: 0.94 },
      ],
      split: 4.19,
    }, new Set(["s1"])),
  },
  limits: {
    cls: "usagepop",
    // The header is hand-drawn, like the foot below it — but its quick open is the real
    // renderer, so this preview cannot claim an icon the popover does not have.
    body: `<div class="up-h">Claude usage limits${
      popGoHtml({ go: "usage", label: "Usage & spend", sub: "the burn rate behind these, and every day so far" })
    }</div>`
      + usageRow("Session", "5-hour window", fpvFc(12, 13, 28 * 60))
      + usageRow("Weekly", "7-day window", fpvFc(4, 10, 4 * 86400 + 7 * 3600))
      + `<div class="up-foot"><span>today <b>$110.19</b></span><span>8 live · account-wide</span></div>`,
  },
  io: {
    cls: "iopop",
    body: ioPopHtml({
      readBps: 280 * 1024, writeBps: 45 * 1024, primed: true, running: 3, note: null,
      windows: [
        { label: "today", tip: "", text: "1.2 GiB read · 348 MiB written" },
        { label: "this run", tip: "", text: "412 MiB read · 96 MiB written" },
        { label: "recorded", tip: "", text: "8.1 GiB read · 2.1 GiB written" },
      ],
    }),
  },
  engine: { cls: "", body: enginePopHtml(["embedded", "ghostty", "terminal"], "embedded") },
  shortcuts: {
    cls: "shortpop",
    body: shortPopHtml([
      { label: "Command palette", chords: comboKeysOf("mod+k") },
      { label: "Toggle sidebar", chords: comboKeysOf("mod+b") },
      { label: "Run a task…", chords: comboKeysOf("mod+shift+r") },
    ], false),
  },
  debug: {
    cls: "",
    body: `<div class="fpv-h">Debug console</div>`
      + fpvRow("telemetry", `<b>1 284</b>`) + fpvRow("paints", `<b>206</b>`) + fpvRow("errors", `<b>0</b>`),
  },
};

function footPreview(id: FootSeg): string {
  const open = FPV_OPEN[id];
  const col = (cap: string, body: string) =>
    `<div class="fpv-col"><span class="fpv-cap">${cap}</span>${body}</div>`;
  return `<div class="fpv${footShown(footPrefs, id) ? "" : " off"}">`
    + col("on the bar", `<div class="fpv-bar">${FPV_CLOSED[id]}</div>`)
    + (open ? col("when clicked", `<div class="fpv-pop menupop ${open.cls}">${open.body}</div>`) : "")
    + `</div>`;
}

const onOff = (b: boolean) => (b ? "on" : "off");
const swChips = (set: string, it: SetSwitch) => `<div class="chips set-swchips">${it.chips!.map((ch) =>
  `<button class="chip-opt ${ch.on ? "on" : ""}" data-set="${set}" data-val="${escAttr(ch.value)}" aria-pressed="${ch.on}"`
  + ` title="${escAttr(`${it.label} on ${ch.label.toLowerCase()}: ${ch.on ? "shown, click to hide" : "hidden, click to show"}`)}">`
  + `${ch.ic ? icon(ch.ic, "solo") : ""}${esc(ch.label)}</button>`).join("")}</div>`;
const fxDefault = (id: VisualFx) => fxOn(motionPrefs, id) === fxOn(DEFAULT_MOTION, id);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

const SET_GROUPS: { id: SetGroupId; label: string }[] = [
  { id: "look", label: "Look" }, { id: "work", label: "Work" }, { id: "app", label: "App" },
];
// A section is named for the surface or the question, never for the feature that shipped it.
// `hint` is the one sentence on the page; `more` is the why, folded (docs/settings.md).
const SET_TABS: SetTab[] = [
  {
    id: "appearance", label: "Appearance", glyph: "◐", group: "look", sub: "Type size, effects",
    controls: () => [
      { kind: "font", id: "font", key: "cc-term-font", label: "Terminal font size", hint: "Text size in the embedded terminals.",
        more: "⌘+, ⌘− and ⌘0 do the same from any pane.", aliases: ["zoom", "text size", "bigger", "smaller"],
        isDefault: () => termFontSize === TERM_FONT_DEFAULT, reset: () => setFontFromSettings("reset") },
      ...VISUAL_FX.map((fx): SetControl => ({
        kind: "toggle", set: `fx:${fx.id}`, key: "cc-motion", label: fx.label, hint: fx.hint, more: fx.more, aliases: fx.aliases,
        on: () => fxOn(motionPrefs, fx.id), isDefault: () => fxDefault(fx.id), reset: () => host.setFx(fx.id),
      })),
    ],
  },
  {
    id: "sidebar", label: "Sidebar", glyph: "◧", group: "look", sub: "Order, worktrees, hover",
    controls: () => [
      { kind: "seg", set: "sort", key: "cc-sort", label: "Sort", hint: "What order projects and sessions are listed in.",
        more: "Manual is drag to arrange. The other two re-sort as things happen.", aliases: ["order", "arrange", "drag", "urgency", "recent"],
        active: () => sortMode, isDefault: () => sortMode === "manual", reset: () => host.setSort("manual"),
        segs: () => SORT_MODES.map((m) => ({ value: m, label: SORT_SHORT[m], sub: SORT_META[m].label, glyph: SORT_META[m].glyph })) },
      { kind: "wtpreview", id: "wtgroup", key: "cc-worktree-group", label: "Worktree grouping", hint: "How a repo's other checkouts sit inside its project group.",
        more: "Four layouts, each previewed on the same demo roster.", aliases: ["checkout", "branch", "worktree", "nested", "layout"],
        active: () => wtGroup, segs: () => WT_GROUP_SEGS, summary: () => WT_GROUP_SEGS.find((s) => s.value === wtGroup)?.label ?? wtGroup,
        lines: () => WT_GROUP_SEGS.map((s) => ({ label: s.label, value: s.sub ?? "" })),
        isDefault: () => wtGroup === "subheader", reset: () => host.setWtGroup("subheader") },
      { kind: "toggle", set: "shelvedtree", key: "cc-shelved-tree", label: "Shelved sessions under their checkout",
        hint: "A shelved session is listed under its branch's header instead of below the project.",
        more: "Only when Worktree grouping is set to Subheader. A shelved session whose checkout is gone stays below the project.",
        aliases: ["shelved", "dormant", "branch", "worktree", "nested", "tree"], since: "0.38.0", dim: () => wtGroup !== "subheader",
        on: () => shelvedInTree, isDefault: () => !shelvedInTree, reset: () => host.setShelvedTree(false) },
      // One question, so one row: each tag keeps its sentence, and its chips name the rows it can show on.
      { kind: "switches", set: "rowtag", key: "cc-row-tags", label: "What a session row shows beside its name",
        hint: "Every tag shown takes room from the name. Each chip is a kind of row the tag shows on; a hidden one is still in the row's hover card.",
        more: "Processes and CPU appear only while a pane runs something beyond itself, and need Watch what sessions run, in Launching, set to Everything.",
        aliases: ["tags", "chips", "row", "name", "cpu", "load", "busy", "usage", "processes", "branch", "checkout", "truncated", "narrow", "agent", "task", "shell"], since: "0.43.0",
        summary: () => { const n = tagsHidden(rowPrefs).length; return !n ? "everything" : n === SWITCH_TAGS.flatMap((t) => t.kinds).length ? "only the name" : `${n} hidden`; },
        lines: () => SWITCH_TAGS.map((t) => ({ label: t.label, value: t.kinds.filter((k) => rowShown(rowPrefs, t.id, k)).map(kindLabel).join(", ") || "hidden" })),
        items: () => SWITCH_TAGS.map((t) => ({ value: t.id, label: t.label, sub: t.sub, on: t.kinds.some((k) => rowShown(rowPrefs, t.id, k)),
          chips: t.kinds.map((k) => ({ value: `${t.id}:${k}`, label: kindLabel(k), on: rowShown(rowPrefs, t.id, k), ic: KIND_IC[k] })) })),
        isDefault: () => isDefaultRows(rowPrefs), reset: () => host.setRowPrefs(withCtx({ hidden: [...DEFAULT_ROWS.hidden] }, ctxShow(rowPrefs))) },
      { kind: "seg", set: "rowctx", key: "cc-row-tags", label: "Context used on a session row", hint: "How full a session's context window is, in percent.",
        more: "The inspector always has the figure.", aliases: ["context", "percent", "%", "tokens", "hover", "full"], since: "0.44.0",
        active: () => ctxShow(rowPrefs), isDefault: () => ctxShow(rowPrefs) === "always", reset: () => host.setRowPrefs(withCtx(rowPrefs, "always")),
        segs: () => CTX_SHOWS.map((c) => ({ value: c.id, label: c.label, sub: c.sub })) },
      { kind: "seg", set: "looseplace", key: "cc-loose-place", label: "Sessions without a project",
        hint: "Where the sidebar lists sessions that run in your home folder, under No project.",
        more: "Hidden leaves the group out until one of its sessions asks you something. ⌘K, Needs you and the tray still list them.",
        aliases: ["no project", "home", "loose", "hide", "top", "bottom"], since: "0.43.0",
        active: () => loosePlace, isDefault: () => loosePlace === "bottom", reset: () => host.setLoosePlace("bottom"),
        segs: () => LOOSE_SEGS },
      { kind: "peek", id: "peek", key: "cc-peek", label: "Reveal idle checkouts on hover", hint: "Idle checkouts stay hidden until you rest on the project.",
        more: "Off lists them all the time. The preview runs the real timings, so what you set is what you will feel.",
        aliases: ["hover", "idle", "peek", "slide", "collapse", "delay"],
        summary: () => `${onOff(peekPrefs.enabled)} · opens ${peekPrefs.openMs} ms · closes ${peekPrefs.closeMs} ms`,
        lines: () => [
          { label: "Opens after", value: `${peekPrefs.openMs} ms` }, { label: "Closes after", value: `${peekPrefs.closeMs} ms` },
          { label: "Keep them listed in projects with a session", value: onOff(peekPrefs.pinLive) },
        ],
        isDefault: () => peekPrefs.enabled === PEEK_DEFAULTS.enabled && peekPrefs.pinLive === PEEK_DEFAULTS.pinLive
          && peekPrefs.openMs === PEEK_DEFAULTS.openMs && peekPrefs.closeMs === PEEK_DEFAULTS.closeMs,
        reset: () => { host.setPeekPrefs({ ...PEEK_DEFAULTS }); peekDemoReset(); } },
      { kind: "title", id: "title", key: "cc-title", label: "Clean up session names", hint: "Strips the spinner Claude Code puts in front of a session's title.",
        more: "When a new spinner character turns up in the sidebar, add it below. Ranges like a-b work, and the field only ever adds to the built-in list.",
        aliases: ["spinner", "title", "rename", "strip", "braille"],
        summary: () => { const n = titleExtra(titlePrefs.extra).length; return `${onOff(titlePrefs.scrub)}${n ? ` · ${n} extra` : ""}`; },
        lines: () => [{ label: "Extra characters to strip", value: titlePrefs.extra || "none" }],
        isDefault: () => titlePrefs.scrub === TITLE_DEFAULTS.scrub && titlePrefs.extra === TITLE_DEFAULTS.extra,
        reset: () => host.setTitlePrefs({ ...TITLE_DEFAULTS }) },
    ],
  },
  {
    id: "inspector", label: "Inspector", glyph: "◨", group: "look", sub: "Cards, your questions",
    controls: () => [
      // One question, so one row; it absorbed "List your questions" and keeps its search words.
      { kind: "switches", set: "cards", key: "cc-insp-cards", label: "Cards the inspector shows",
        hint: "Status, and anything that needs you, always shows. Click a card's title to fold it instead.",
        more: "Right-click anywhere in the inspector for the same switches. A hidden card is gone from every session until it is switched back on.",
        aliases: ["cards", "inspector", "hide", "panel", "prompts", "outline", "questions", "conversation", "jump", "processes", "plan", "todo", "context", "files", "branch", "working set"],
        since: "0.44.0",
        summary: () => { const n = inspCards.hidden.length; return !n ? "all of them" : `${n} hidden`; },
        lines: () => CARDS.map((c) => ({ label: c.label, value: cardShown(inspCards, c.id) ? "shown" : "hidden" })),
        items: () => CARDS.map((c) => ({ value: c.id, label: c.label, sub: c.hint, on: cardShown(inspCards, c.id), idle: cardIdle(c.id) })),
        isDefault: () => !inspCards.hidden.length, reset: () => [...inspCards.hidden].forEach((id) => host.setInspCard(id)) },
      { kind: "seg", set: "outline:lines", key: "cc-outline", label: "Lines per question", hint: "How many lines of a long prompt a row shows.",
        aliases: ["truncate", "clamp"], dim: () => !cardShown(inspCards, "questions"),
        active: () => String(outlinePrefs.lines), isDefault: () => outlinePrefs.lines === OUTLINE_DEFAULTS.lines,
        reset: () => host.setOutlinePrefs({ ...outlinePrefs, lines: OUTLINE_DEFAULTS.lines }),
        segs: () => OUTLINE_LINES.map((n) => ({ value: String(n), label: n === 1 ? "One line" : `${n} lines`, glyph: "≡" })) },
      { kind: "toggle", set: "outline:hover", key: "cc-outline", label: "Expand a question on hover", hint: "Rest on a row and it unfolds to the whole prompt.",
        more: "Off, the whole prompt is in the tooltip.", aliases: ["unfold", "tooltip"], dim: () => !cardShown(inspCards, "questions"),
        on: () => outlinePrefs.hover, isDefault: () => outlinePrefs.hover === OUTLINE_DEFAULTS.hover,
        reset: () => host.setOutlinePrefs({ ...outlinePrefs, hover: OUTLINE_DEFAULTS.hover }) },
    ],
  },
  {
    id: "reader", label: "Reader", glyph: "¶", group: "look", sub: "Markdown files, images and pull requests, read in the app",
    controls: () => {
      const off = () => !mdPrefs.enabled;
      const put = (p: Partial<MdPrefs>) => () => host.setMdPrefs({ ...mdPrefs, ...p });
      return [
        { kind: "toggle", set: "md:on", key: "cc-markdown", label: "Open markdown files in Episko",
          hint: "A .md link in a pane, the Context card or ⌘P opens in a reader here instead of your default app.",
          more: "Off, it goes to whatever your OS opens .md files with, like every other file. The reader's open-in-app button does that for one file either way, and links inside a document open the next one in place, with ← to go back.",
          aliases: ["markdown", "readme", "md", "preview", "render", "viewer", "docs"], since: "0.33.0",
          on: () => mdPrefs.enabled, isDefault: () => mdPrefs.enabled === MD_DEFAULTS.enabled, reset: put({ enabled: MD_DEFAULTS.enabled }) },
        { kind: "seg", set: "md:width", key: "cc-markdown", label: "Reading width", hint: "How wide a line of text may run.",
          aliases: ["measure", "column", "wide"], dim: off,
          active: () => mdPrefs.width, isDefault: () => mdPrefs.width === MD_DEFAULTS.width, reset: put({ width: MD_DEFAULTS.width }),
          segs: () => MD_WIDTHS.map((w) => ({ value: w, label: MD_WIDTH_LABEL[w].label, glyph: MD_WIDTH_LABEL[w].glyph, sub: MD_WIDTH_LABEL[w].sub })) },
        { kind: "seg", set: "md:size", key: "cc-markdown", label: "Text size", hint: "The reader's type size; code and tables follow it.",
          aliases: ["font", "zoom", "bigger", "smaller"], dim: off,
          active: () => mdPrefs.size, isDefault: () => mdPrefs.size === MD_DEFAULTS.size, reset: put({ size: MD_DEFAULTS.size }),
          segs: () => MD_SIZES.map((z) => ({ value: z, label: MD_SIZE_LABEL[z], glyph: "A" })) },
        { kind: "toggle", set: "md:outline", key: "cc-markdown", label: "List the headings beside the text",
          hint: "A contents rail on the left; click a heading to jump to it.", aliases: ["contents", "toc", "outline", "headings"], dim: off,
          on: () => mdPrefs.outline, isDefault: () => mdPrefs.outline === MD_DEFAULTS.outline, reset: put({ outline: MD_DEFAULTS.outline }) },
        { kind: "toggle", set: "md:images", key: "cc-markdown", label: "Show images from disk",
          hint: "Pictures that sit beside the document, such as a README's screenshots.",
          more: "Read from disk and drawn as they are; nothing is fetched. Off, each image is a link that opens the file.",
          aliases: ["pictures", "screenshots", "png", "svg"], dim: off,
          on: () => mdPrefs.images, isDefault: () => mdPrefs.images === MD_DEFAULTS.images, reset: put({ images: MD_DEFAULTS.images }) },
        { kind: "toggle", set: "md:remote", key: "cc-markdown", label: "Load images from the web",
          hint: proxyStatus?.mode === "manual"
            ? "Held back while a proxy is set in Network: the reader's window would fetch them without it."
            : "Badges and pictures a document links from the internet.",
          more: "Off by default: drawing one fetches it, which tells that server you opened the file. Off, each is a link you can open in your browser.",
          aliases: ["badges", "shields", "network", "privacy", "tracking", "remote"], dim: () => off() || proxyStatus?.mode === "manual",
          on: () => mdPrefs.remote, isDefault: () => mdPrefs.remote === MD_DEFAULTS.remote, reset: put({ remote: MD_DEFAULTS.remote }) },
        { kind: "toggle", set: "md:img", key: "cc-markdown", label: "Open images in Episko",
          hint: "An image in a pane, the Context card, ⌘P or a document opens in a viewer here instead of your default app.",
          more: "Zoom with the wheel or a pinch, drag to move, turn and mirror it, and use ← and → for the other images in its folder. Off, an image goes to whatever your OS opens it with.",
          aliases: ["image", "picture", "photo", "png", "jpg", "svg", "screenshot", "viewer", "zoom"], since: "0.43.0",
          on: () => mdPrefs.imgOpen, isDefault: () => mdPrefs.imgOpen === MD_DEFAULTS.imgOpen, reset: put({ imgOpen: MD_DEFAULTS.imgOpen }) },
        { kind: "seg", set: "md:imgbg", key: "cc-markdown", label: "Behind transparent images", hint: "What the image viewer shows where a picture has no pixels.",
          aliases: ["transparency", "alpha", "checkerboard", "background"], dim: () => !mdPrefs.imgOpen,
          active: () => mdPrefs.imgBg, isDefault: () => mdPrefs.imgBg === MD_DEFAULTS.imgBg, reset: put({ imgBg: MD_DEFAULTS.imgBg }),
          segs: () => IMG_BGS.map((b) => ({ value: b, label: IMG_BG_LABEL[b] })) },
        { kind: "toggle", set: "prlinks", key: "cc-pr-links", label: "Open pull request links in Episko",
          hint: "A pull request link in a pane, a conversation's questions or the reader, on GitHub or a code host you set up, opens on the review stage instead of your browser.",
          more: "Only when one of your projects is that repository; any other link still goes to the browser. The review's own link still opens it in the browser.",
          aliases: ["github", "pr", "pull request", "review", "browser", "link", "url"], since: "0.35.0",
          on: () => prLinksInApp, isDefault: () => prLinksInApp, reset: () => host.setPrLinks(true) },
      ];
    },
  },
  {
    id: "bars", label: "Header buttons", glyph: "⋯", group: "look", sub: "What stands in the top bar, the session header and beside Projects",
    controls: () => BARS.map((bar): SetControl => ({
      kind: "switches", set: `bars:${bar.id}`, key: "cc-bars", label: bar.label, hint: bar.hint, aliases: [...bar.aliases, "button", "toolbar", "hide", "show", "⋯"], since: "0.44.0",
      more: `Right-click ${bar.where} for the same switches. Whatever is off stays in the ⋯ menu there, and its shortcut works either way.`,
      summary: () => { const n = barHidden(barPrefs, bar.id).length; return !n ? "all of them" : n === bar.items.length ? "only the ⋯" : `${bar.items.length - n} of ${bar.items.length}`; },
      lines: () => bar.items.map((i) => ({ label: i.label, value: barShown(barPrefs, i.id) ? "shown" : "hidden" })),
      items: () => bar.items.map((i) => ({ value: i.id, label: i.label, sub: i.hint, on: barShown(barPrefs, i.id) })),
      isDefault: () => !barHidden(barPrefs, bar.id).length, reset: () => host.resetBar(bar.id),
    })),
  },
  {
    id: "statusbar", label: "Status bar", glyph: "≡", group: "look", sub: "Which segments show",
    // One switch per ./footprefs segment. What that table omits cannot be switched off, hence the note.
    controls: () => [
      { kind: "note", label: "What the status bar shows",
        hint: "The version and What's new always stay, so the bar is never empty and an update can't be hidden by accident. The repo link is in Settings › Updates." },
      ...FOOT_SEGS.map((seg): SetControl => ({
        kind: "toggle", set: `foot:${seg.id}`, key: "cc-foot", label: seg.label, hint: seg.hint, more: seg.more,
        aliases: ["footer", "status bar", ...(seg.aliases ?? [])],
        on: () => footShown(footPrefs, seg.id), preview: () => footPreview(seg.id),
        isDefault: () => footShown(footPrefs, seg.id) === footShown(DEFAULT_FOOT, seg.id), reset: () => host.setFootSeg(seg.id),
      })),
    ],
  },
  {
    id: "launching", label: "Launching", glyph: "▷", group: "work", sub: "What runs, where, how it starts and closes",
    controls: () => [
      // Outermost first: what runs, then where its terminal opens, then how it starts.
      { kind: "seg", set: "agent", key: "cc-agent", label: "Agent", hint: "What a new session runs.", more: agentMore(),
        aliases: ["provider", "default agent", ...allAgents().map((a) => a.label)],
        // What a launch resolves, not a stale persisted id for an uninstalled agent.
        active: () => defaultAgentDef().id, isDefault: () => defaultAgentDef().id === CLAUDE_CLI.id, reset: () => host.setDefaultAgent(CLAUDE_CLI.id),
        elsewhere: () => Object.keys(agentByProject),
        segs: () => allAgents().map((a) => ({ value: a.id, label: a.label, logo: agentLogo(a.id), sub: agentCapabilitySummary(a) })) },
      { kind: "seg", set: "engine", key: "cc-term-engine", label: "Launch engine", hint: "Where a new session's terminal opens.",
        more: "An agent with no external-terminal support stays embedded whatever is picked. A session in an external tab is mirrored into its pane.",
        aliases: ["ghostty", "terminal.app", "iterm", "external", "embedded", "mirror", "tab"],
        dim: () => !defaultAgentDef().capabilities.includes("external-terminal"),
        active: () => termEngine, isDefault: () => termEngine === "embedded", reset: () => host.setEngine("embedded"),
        segs: () => availEngines.map((id) => { const d = engineDef(id); return { value: id, label: d.label, sub: d.sub, glyph: id === "embedded" ? "▤" : "⧉" }; }) },
      { kind: "toggle", set: "termsplit", key: "cc-term-split", label: "Open a terminal beside the session", hint: "The shell splits the stage with the session it was opened from, so the command you are copying stays in view.",
        more: "Off, a terminal is its own pane and its own row. The other layout is one chord away either way; Keys lists both. A shell opened from a task chain or an external session is always its own pane.",
        aliases: ["split", "side by side", "tile", "shell", "beside"], since: "0.29.0",
        dim: () => termEngine !== "embedded",
        on: () => termSplit, isDefault: () => termSplit, reset: () => host.setTermSplit(true) },
      permissionControl(),
      { kind: "toggle", set: "agenttools", key: "cc-agent-tools", label: "Let agents run tasks through Episko",
        hint: "A new Claude Code or Codex session can list this project's tasks and run one in its own pane, rather than in Bash.",
        more: "It starts with a small tool server of Episko's: the run gets a pane you can watch, your PATH, overrides and remembered inputs, and the agent gets its exit code and output back. It can also read what Maintenance last found in its own project, and in no other. Each run still asks through the usual permission prompt. A session already running keeps what it started with. Claude Code in an embedded pane and Codex only, and only one-shot tasks; a dev server is still yours to start.",
        aliases: ["mcp", "tools", "run_task", "tasks", "runnables", "agent", "scripts", "tool server"], since: "0.35.0",
        dim: toolsInert,
        on: () => agentTools, elsewhere: () => overriders(projPrefs, "tools"),
        isDefault: () => !agentTools, reset: () => host.setAgentTools(false) },
      { kind: "toggle", set: "spawn:on", key: "cc-agent-spawn", label: "Let agents start sessions of their own",
        hint: "A session with Episko's tools can hand work to a new Claude Code or Codex session: its own pane, row and worktree, which you can watch and talk to.",
        more: "The agent writes the brief and Episko starts it as a session like any other, by default in a new worktree on its own branch, with this project's permission mode rather than one the agent picks. The agent can wait for its answer and read what it changed. Depth counts sessions started by sessions, so 1 lets only the ones you started do it. Needs the task tools above. Turning it on reaches sessions started from now on; turning it off also stops the ones already running.",
        aliases: ["start_session", "subagent", "sub-agent", "orchestrator", "spawn", "delegate", "worktree", "fleet", "depth", "recursion"], since: "0.42.0",
        dim: () => toolsInert() || !agentTools,
        on: () => spawnPrefs.on,
        isDefault: () => spawnPrefs.on === SPAWN_DEFAULTS.on && spawnPrefs.depth === SPAWN_DEFAULTS.depth,
        reset: () => host.setSpawnPrefs({ ...spawnPrefs, on: SPAWN_DEFAULTS.on, depth: SPAWN_DEFAULTS.depth }),
        cadence: {
          set: "spawn:depth", label: "Levels deep", active: () => String(spawnPrefs.depth),
          segs: () => SPAWN_DEPTHS.map((d) => ({
            value: String(d), label: d ? String(d) : "No limit",
            sub: d === 1 ? "Only a session you started can start others"
              : d === 0 ? "Any session can start more, however deep" : `A chain of ${d} sessions below yours, at most`,
          })),
        } },
      { kind: "toggle", set: "spawn:ask", key: "cc-agent-spawn", label: "Ask before an agent starts a session",
        hint: "Each start shows you the agent's brief and where it will work, and waits for your yes.",
        more: "Off, it starts at once, the way Claude's own subagents do; you see it arrive in the sidebar and can close it. A no is passed back to the agent as a refusal.",
        aliases: ["confirm", "approve", "start_session", "spawn", "permission"], since: "0.42.0",
        dim: () => toolsInert() || !agentTools || !spawnPrefs.on,
        on: () => spawnPrefs.ask,
        isDefault: () => spawnPrefs.ask === SPAWN_DEFAULTS.ask, reset: () => host.setSpawnPrefs({ ...spawnPrefs, ask: SPAWN_DEFAULTS.ask }) },
      ...providerPluginControls(),
      { kind: "toggle", set: "panelow", key: "cc-pane-priority", label: "Run sessions below your other apps",
        hint: "What agents, tasks and shells start gives way to the apps you are using, so a fleet running its tests at once cannot freeze the machine.",
        more: "They still get every core nothing else wants, so on an idle machine nothing runs slower; only while you work alongside them do builds and tests wait their turn. On Windows a change reaches sessions already running; on macOS it applies to the next one started, since only an administrator can raise a process back. A Docker container or a system service a command talks to keeps its own priority.",
        aliases: ["cpu", "priority", "nice", "below normal", "slow", "freeze", "frozen", "unresponsive", "load", "100%", "background", "throttle", "limit", "tests"], since: "0.41.0",
        on: () => paneLow, isDefault: () => paneLow, reset: () => host.setPaneLow(true) },
      { kind: "seg", set: "procwatch", key: "cc-proc-watch", label: "Watch what sessions run",
        hint: "Every 4 seconds Episko looks at the processes its sessions started: what they cost the CPU, which servers they opened, and what a closed one left running.",
        more: "Everything shows the CPU and memory in the sidebar, the inspector and the home screen's Processes. Without CPU keeps finding servers nobody announced and what a closed session left behind, and stops reading the CPU. Off reads no processes at all: the servers list then shows only what an agent or task announced, nothing warns about a process a closed session left behind, and closing a session can miss one whose parent had already exited. A Docker container is listed either way.",
        aliases: ["cpu", "process", "processes", "monitor", "monitoring", "poll", "load", "memory", "ram", "left behind", "ports", "servers", "overhead", "performance"], since: "0.43.0",
        active: () => procWatch, isDefault: () => procWatch === "full", reset: () => host.setProcWatch("full"),
        segs: () => [
          { value: "full", label: "Everything", sub: "CPU and memory in the sidebar, the inspector and on the home screen" },
          { value: "nofigures", label: "Without CPU", sub: "Servers and what a closed session left behind, with no CPU reading" },
          { value: "off", label: "Off", sub: "No process is read; only announced servers are listed" },
        ] },
      { kind: "toggle", set: "cpucore", key: "cc-cpu-core", label: "Count CPU per core",
        hint: "A process keeping one core busy reads 100%, as Activity Monitor and top count it.",
        more: "Off, it reads its share of the whole machine instead, as Windows Task Manager counts: one busy core on a 16-core machine is about 6%. Either way a busy core turns red, so the colour says the same thing. Applies to the sidebar, the inspector and the home screen.",
        aliases: ["cpu", "core", "percent", "task manager", "top", "activity monitor", "machine", "share"], since: "0.43.0", dim: () => procWatch !== "full",
        on: () => cpuPerCore, isDefault: () => cpuPerCore, reset: () => host.setCpuPerCore(true) },
      { kind: "seg", set: "panekill", key: "cc-pane-kill", label: "When a session closes",
        hint: "How much of what a session started ends when you close or shelve it.",
        more: "Its own work ends either way: the servers, watchers and builds it ran, including one whose parent already exited, which is how a watcher outlives its script. Spare windows leaves anything with a window of its own, such as an editor started from its shell or a browser a login opened, the build daemons other sessions share (Gradle, turbo, nx, sccache), and everything those started. Everything ends the whole tree, editor and browser included. On Windows, while sessions run below your other apps, an app kept this way stays at that lower priority until you restart it.",
        aliases: ["close", "shelve", "kill", "tree", "job", "editor", "vs code", "browser", "daemon", "gradle", "turbo", "safe", "aggressive", "everything", "spare"], since: "0.42.0",
        active: () => paneKill, isDefault: () => paneKill === "safe", reset: () => host.setPaneKill("safe"),
        segs: () => [
          { value: "safe", label: "Spare windows", sub: "Editors, browsers and shared daemons stay open" },
          { value: "aggressive", label: "Everything", sub: "The whole tree the session started" },
        ] },
      { kind: "toggle", set: "closepreview", key: "cc-close-preview", label: "List what a close will end",
        hint: "Before closing or shelving a session ends more than the session itself, say what goes and what stays.",
        more: "The list is the plan the close then carries out, so the two cannot disagree. A session's own tool servers are left off it, since they always end with it. Closing several at once, as signing off or removing a worktree does, asks once for all of them. The question's own tick turns this off.",
        aliases: ["preview", "list", "processes", "close", "shelve", "confirm", "what ends", "don't show again"], since: "0.42.0",
        on: () => closePreview, isDefault: () => closePreview, reset: () => host.setClosePreview(true) },
      { kind: "toggle", set: "quitkills", key: "cc-quit-kills", label: "Quitting Episko ends what sessions started",
        hint: "Dev servers, watchers and anything else a session left running stop when Episko quits.",
        more: "Closing or shelving a session always ends what it started, sparing what When a session closes says to. Quitting follows that same rule; this switch decides only whether it ends anything at all. Off, on Windows servers keep running after Episko is gone, and the next start lists them under Left behind if they run in a project it knows. On macOS quitting closes every session's terminal, so a server still running in one gets a hangup and usually stops either way. With Everything, Windows ends them even if Episko crashes; with Spare windows Episko ends them itself on the way out, so a crash leaves them running.",
        aliases: ["quit", "exit", "close", "kill", "orphan", "left behind", "dev server", "background", "process", "cleanup"], since: "0.42.0",
        on: () => quitKills, isDefault: () => quitKills, reset: () => host.setQuitKills(true) },
      { kind: "toggle", set: "closeask", key: "cc-close-ask", label: "Ask before closing a finished session",
        hint: "Closing an agent that has finished its turn asks first; off, it closes at once.",
        more: "A session that is still working always asks, whatever this says, since closing stops the turn it is in. Either way the conversation comes back from History. The question's own tick turns this off.",
        aliases: ["close", "confirm", "don't ask again", "quit", "end", "✕"], since: "0.39.0",
        on: () => closeAskIdle, isDefault: () => closeAskIdle, reset: () => host.setCloseAskIdle(true) },
    ],
  },
  {
    id: "fleetagent", label: "Fleet agent", glyph: "⌂", group: "work", sub: "How far it goes on its own",
    controls: () => [
      fleetToggle("unasked", { label: "Let it start work without asking",
        hint: "It starts sessions, and agents for what Maintenance found, straight away. It runs in auto mode itself.",
        more: "Agents for maintenance findings get their brief sent instead of typed in for you to press Enter. Closing sessions, removing worktrees, changing a setting and running a check that leaves this machine are still put to you. Read when a Fleet conversation starts or resumes; needs agents to be allowed to start sessions, in Launching.",
        aliases: ["auto", "automode", "autonomous", "unattended", "approve", "permission", "start_session", "confirm", "ask"] }),
      fleetToggle("autoMode", { label: "Run what it starts in auto mode",
        hint: "Its sessions work through their brief without stopping at each command, in the agent's own auto mode.",
        more: "Claude's classifier, or Codex's workspace sandbox, decides what may run; Episko never starts one with every check bypassed. A project with a permission mode of its own keeps that one, unless it switches this on itself in its project settings.",
        aliases: ["auto", "automode", "permission mode", "classifier", "sandbox", "unattended"] }),
      fleetToggle("notify", { label: "Its sessions report back",
        hint: "When one finishes, fails or has been waiting for you, the Fleet agent is told, reads its answer and can write back.",
        more: "The notice starts a turn in the Fleet agent, so it spends tokens while you are away. It only writes to sessions it started, and what it writes arrives as its message, never as yours: it cannot answer a permission prompt. Works between Claude sessions started after you switch it on; a Codex session it started still reports back, but cannot be written to.",
        aliases: ["notify", "notification", "message", "message_session", "talk", "communicate", "report", "done", "ready", "wake"] }),
      { kind: "seg", set: "fleetauto:rounds", key: "cc-fleet-auto", label: "Rounds without you",
        hint: "How many reports in a row may set the Fleet agent to work before it waits for a prompt from you.",
        more: "Reports that come in together count as one. At the limit its row asks for you and nothing is lost: what came in meanwhile is told once you write anything.",
        aliases: ["limit", "loop", "budget", "tokens", "rounds", "turns", "runaway"], since: "0.44.0",
        dim: () => !spawnPrefs.on || !fleetAuto.notify,
        active: () => String(fleetAuto.rounds), isDefault: () => fleetAuto.rounds === FLEET_AUTO_DEFAULTS.rounds,
        reset: () => host.setFleetAuto({ ...fleetAuto, rounds: FLEET_AUTO_DEFAULTS.rounds }),
        segs: () => FLEET_ROUNDS.map((n) => ({ value: String(n), label: n ? String(n) : "No limit" })) },
      { kind: "seg", set: "fleetauto:ship", key: "cc-fleet-auto", label: "When a session's work is green",
        hint: "How far the Fleet agent may take work it had done, once every check has passed.",
        more: "Episko runs the project's own tests and checks itself; one that fails gets a second run on its own, so a busy machine does not count as a failure. A merge also waits for the CI on the pull request, and goes into the project's trunk unless its settings name another branch. A project's settings are also where you pick its deploy task and write down what a release means there. Read when a Fleet conversation starts or resumes.",
        aliases: ["commit", "push", "pull request", "merge", "deploy", "release", "green", "tests pass", "ci", "autonomous", "finish_session"], since: "0.44.0",
        dim: () => !spawnPrefs.on, elsewhere: () => overriders(projPrefs, "ship"),
        active: () => fleetAuto.ship, isDefault: () => fleetAuto.ship === FLEET_AUTO_DEFAULTS.ship,
        reset: () => host.setFleetAuto({ ...fleetAuto, ship: FLEET_AUTO_DEFAULTS.ship }),
        segs: () => SHIP_LEVELS.map((l) => ({ value: l.id, label: l.label, sub: l.sub })) },
      { kind: "seg", set: "fleetauto:tidy", key: "cc-fleet-auto", label: "Put a finished session away",
        hint: "When a session whose work went through leaves the sidebar's open rows for the shelf.",
        more: "Shelving ends its process and keeps the conversation: its row brings it back. Its worktree and branch stay. One that is working, waiting for you, or holds changes nobody pushed is left open.",
        aliases: ["clean up", "cleanup", "close", "shelve", "tidy", "done"], since: "0.44.0",
        dim: () => !spawnPrefs.on, elsewhere: () => overriders(projPrefs, "tidy"),
        active: () => fleetAuto.tidy, isDefault: () => fleetAuto.tidy === FLEET_AUTO_DEFAULTS.tidy,
        reset: () => host.setFleetAuto({ ...fleetAuto, tidy: FLEET_AUTO_DEFAULTS.tidy }),
        segs: () => TIDY.map((t) => ({ value: t.id, label: t.label, sub: t.sub })) },
    ],
  },
  {
    id: "accounts", label: "Accounts", glyph: "◎", group: "work", sub: "Which subscription a session spends",
    controls: () => [
      { kind: "accounts", id: "claudeaccts", key: "cc-claude-accounts", label: "Claude accounts",
        hint: "Subscriptions a new Claude session can start on, in order. When the first is full, the next takes over.",
        more: "Each account is a long-lived token from claude setup-token, kept in this machine's keychain and handed to one session at a time, so nothing is logged in or out. A running session keeps its account; when one hits its limit, Episko offers to resume it on the next. The usage probe answers nothing for a token, so a model's own weekly window (Fable's) shows only for the account you're logged in to.",
        aliases: ["subscription", "login", "logout", "max", "pro", "token", "setup-token", "fallback", "limit", "quota", "oauth", "keychain", "second account"], since: "0.39.0",
        summary: () => acctSummary() },
    ],
  },
  {
    // A plain word: a tab label with an apostrophe could never be named by a tour card.
    id: "model", label: "Model", glyph: "◈", group: "work", sub: "Who answers when Episko itself asks",
    controls: () => [
      { kind: "seg", set: "eskmodel", key: "cc-episko-model", label: "Episko's model",
        hint: "What answers when Episko asks a model something of its own, such as the Trail's one sentence about a day.",
        more: "Asking a running session, as the fleet's ask_session and a handoff brief do, always uses that session's own agent, Claude Code or Codex, whatever this says. Reading a project (Describe, Propose, the sweep's checks) runs on this too; an API reads it through Episko's own read-only tools, confined to the project. Auto takes Claude Code when it is installed, then Codex, then the first API below. Each job asks for a quick model or a strong one; Codex and each API name their own model for each.",
        aliases: ["llm", "ai", "api", "provider", "summary", "summaries", "trail", "haiku", "sonnet", "openai", "anthropic", "ollama", "local model", "auto", "gpt"], since: "0.43.0",
        active: activeModel, isDefault: () => activeModel() === "auto", reset: () => host.setEpiskoModel("auto"),
        segs: () => modelOptions(episkoApis, claudeFound, codexState(), signedOut()) },
      { kind: "toggle", set: "daysums", key: "cc-dash-summaries", label: "Day summaries",
        hint: "One generated sentence for each day on a project's page.",
        more: "Written by the model above, once per day and only for a day that had work in it. Switched off, sentences already written stay hidden and nothing new is asked.",
        aliases: ["summary", "summaries", "trail", "generated", "dashboard", "overview"], since: "0.44.0",
        on: () => dashSummaries, isDefault: () => dashSummaries, reset: () => host.setDashSummaries(true) },
      // Only while Codex is installed: a field for an agent that is not there decides nothing.
      ...(codexState().found ? [{ kind: "eskCodex" as const, id: "eskcodex", key: "cc-episko-codex", label: "Codex models",
        hint: "The Codex models Episko's own jobs use when Episko's model is Codex. Blank uses Codex's own default.",
        more: "One model for quick jobs, such as the Trail's sentence, and one for the rest, such as Ask Episko. Each job runs in a thread Codex does not keep, read-only and never asking. These never change what a Codex session of yours runs on. Asking a Codex session (ask_session) uses the quick one, or the strong one when the Fleet agent asks for sonnet.",
        aliases: ["gpt", "model id", "openai"], since: "0.43.0",
        summary: () => codexModelsText(episkoCodex),
        isDefault: () => !episkoCodex.quick && !episkoCodex.strong, reset: () => { cxDraft = { quick: "", strong: "" }; host.setEpiskoCodex(cxDraft); } }] : []),
      { kind: "eskApis", id: "eskapis", key: "cc-episko-apis", label: "Model APIs",
        hint: "APIs Episko's model can be, OpenAI-compatible or Anthropic, each with a model for quick jobs and one for the rest.",
        more: "A key is kept in this machine's keychain and never shown again once saved. It goes only to its API's base URL, and over plain http only to a server on this machine; a local server such as Ollama or LM Studio needs none. Nothing here syncs. Test asks the quick model for one word, then how much the other reads at once; on Ollama or LM Studio that loads it.",
        aliases: ["api", "api key", "key", "openai", "anthropic", "ollama", "lm studio", "openrouter", "vllm", "llm", "base url", "endpoint", "local model", "keychain"], since: "0.43.0",
        summary: apiSummary },
    ],
  },
  {
    id: "attention", label: "Attention", glyph: "🔔", group: "work", sub: "Highlight, badge, sounds",
    controls: () => [
      { kind: "attn", id: "attn", key: "cc-attn", label: "When a session wants you", hint: "How a session tells you it needs you.",
        more: "A finished turn, a killed one, a permission, a failed run: the row lights for a few seconds and the top bar's badge queues them. Opening a session clears it, except a permission, which stays until you answer.",
        aliases: ["badge", "highlight", "needs you", "notify", "notification", "tray", "your turn"],
        summary: () => `${onOff(attnPrefs.highlight)} · ${attnOrderLabel().toLowerCase()} · ${attnPrefs.clearOnOpen ? "clears on open" : "stays"}`,
        lines: () => [
          { label: "Fades over", value: `${(attnPrefs.highlightMs / 1000).toFixed(1)}s` }, { label: "Queue order", value: attnOrderLabel() },
          { label: "Clear it when you open the session", value: onOff(attnPrefs.clearOnOpen) },
        ],
        isDefault: () => isDefaultAttnPrefs(attnPrefs), reset: () => host.setAttnPrefs(ATTN_DEFAULTS) },
      { kind: "sound", id: "sound", key: "cc-sound", label: "Sounds", hint: "Which moments are worth hearing.",
        more: "Every other signal Episko has needs the window in front of you; a sound doesn't. Click a sound's name to change it, and every button here plays what it does. One sound per moment, and the more urgent one wins.",
        aliases: ["chime", "bell", "mute", "volume", "audio", "alert", "beep", "quiet", "silence", "tone"],
        summary: () => soundPrefs.enabled
          ? `${SOUND_EVENTS.filter((d) => soundPrefs.events[d.id].on).length} of ${SOUND_EVENTS.length} events · ${soundPrefs.volume}%` : "off",
        lines: () => [
          ...SOUND_EVENTS.map((d) => ({ label: d.label, value: soundPrefs.events[d.id].on ? toneDef(soundPrefs.events[d.id].tone).label : "off" })),
          { label: "Volume", value: `${soundPrefs.volume}%` }, { label: "Play", value: WHEN_SEGS.find((w) => w.value === soundPrefs.when)?.label ?? "" },
        ],
        isDefault: () => isDefaultSoundPrefs(soundPrefs), reset: () => { soundPick = null; host.setSoundPrefs(soundDefaults()); } },
      { kind: "toggle", set: "taskattn", key: "cc-task-prefs", label: "Raise attention when a run fails", hint: "A failed run gets the same badge and tray notice as a blocked session.",
        aliases: ["task", "failed run", "badge"],
        on: () => taskPrefs.attention, isDefault: () => taskPrefs.attention === DEFAULT_TASK_PREFS.attention,
        reset: () => applySetting("taskattn", DEFAULT_TASK_PREFS.attention ? "1" : "0") },
    ],
  },
  {
    id: "auto", label: "On its own", glyph: "↻", group: "work", sub: "What Episko does without asking",
    controls: () => [
      { kind: "revive", id: "revive", key: "cc-revive", label: "Carry on after an API error", hint: "When an API error ends a turn, Episko waits and types a carry-on for you.",
        more: "A 529 at midnight otherwise costs eight hours. It never types into a session that is asking you something, never retries what waiting can't fix (bad credentials, billing, a malformed request), and holds its attempts while the machine has no network. It is off until you switch it on.",
        aliases: ["retry", "529", "overloaded", "backoff", "resume", "unattended", "overnight", "revive", "network"],
        summary: () => revivePrefs.enabled ? `on · rides out ~${reviveGap(reviveWindowMs(revivePrefs))}` : "off",
        lines: () => [
          { label: "First wait", value: reviveGap(revivePrefs.baseMs) }, { label: "Then ×", value: String(revivePrefs.factor) },
          { label: "Never longer than", value: reviveGap(revivePrefs.maxMs) }, { label: "Give up after", value: `${revivePrefs.attempts} tries` },
          { label: "Scatter by", value: `${revivePrefs.jitterPct}%` },
          { label: "Failures worth retrying", value: REVIVE_KINDS.filter((k) => revivePrefs.kinds.includes(k.id)).map((k) => k.label).join(", ") },
        ],
        isDefault: () => revivePrefs.enabled === REVIVE_DEFAULTS.enabled && isDefaultRevivePrefs(revivePrefs),
        reset: () => host.setRevivePrefs({ ...REVIVE_DEFAULTS }) },
      { kind: "toggle", set: "fetch:on", key: "cc-autofetch", label: "Fetch for the session on screen",
        hint: "An ahead/behind count is only as fresh as your last fetch, so Episko fetches the checkout you are looking at.",
        more: "That one only: a repo nobody is reading isn't worth a round trip, and the checkouts of one repo share a fetch. The cadence is a ceiling rather than a timer — nothing is fetched while you are elsewhere, and arriving at a pane whose count is older than that is what triggers one. An unreachable remote is backed off, and the git card's tooltip says so.",
        aliases: ["auto-fetch", "behind", "ahead", "remote", "pull", "sync", "git", "origin", "interval", "how often"], since: "0.28.0",
        on: () => autoFetchPrefs.enabled, elsewhere: () => overriders(projPrefs, "fetch"),
        isDefault: () => autoFetchPrefs.enabled === AUTOFETCH_DEFAULTS.enabled && autoFetchPrefs.everyMs === AUTOFETCH_DEFAULTS.everyMs,
        reset: () => host.setAutoFetchPrefs({ ...AUTOFETCH_DEFAULTS }),
        cadence: {
          set: "fetch:every", label: "At most every", active: () => String(autoFetchPrefs.everyMs),
          segs: () => AUTOFETCH_EVERY.map((ms) => ({
            value: String(ms),
            label: `${ms / 60_000} min`,
            glyph: ms <= 60_000 ? "◕" : ms <= 300_000 ? "◑" : "◔",
            sub: ms <= 60_000 ? "A fetch most times you switch pane"
              : ms <= 300_000 ? "A colleague's push shows up within five minutes"
              : ms <= 900_000 ? "Quiet: a handful of fetches an hour"
              : "Quietest: a count may be half an hour old",
          })),
        } },
      { kind: "toggle", set: "driftauto", key: "cc-drift-auto", label: "Follow a session into the checkout it works in",
        hint: "When an agent starts writing in another worktree, the header, working set and git buttons switch to that worktree. The agent keeps running where it started.",
        more: "The session's row, header and inspector say which folder it started in. Move session here restarts it in the new folder, so its conversation lives there too; that is never done for you. Off, the inspector asks each time.",
        aliases: ["drift", "worktree", "moved", "track", "show it here", "checkout", "branch"], since: "0.34.0",
        on: () => driftAuto, isDefault: () => driftAuto, reset: () => host.setDriftAuto(true) },
      // Set from the project's task panel; reviewed and revoked here.
      { kind: "multi", set: "unstop", key: "cc-task-onstop", label: "Run after a session stops",
        hint: "The projects that have a task set to run each time an agent finishes a turn — a test suite, a build. Set in a project's task panel; this is where you review and remove them.",
        more: "It runs unfocused and never takes the stage; a failure keeps its pane and offers the output back to the session.",
        aliases: ["run on stop", "hook", "after turn", "test on stop", "task"],
        summary: () => { const n = Object.keys(stopRules).length; return n ? `${n} rule${n === 1 ? "" : "s"}` : "none"; },
        lines: () => Object.entries(stopRules).map(([path, r]) => ({ label: `${basename(path)} · ${r.label}`, value: tilde(path) })),
        on: () => Object.keys(stopRules),
        segs: () => Object.entries(stopRules).map(([path, r]) => ({ value: path, label: `${basename(path)} · ${r.label}`, sub: tilde(path) })),
        empty: "No project has one. Set one from a project's task panel (⌘K → Manage this project's tasks)." },
      { kind: "seg", set: "dismiss", key: "cc-task-prefs", label: "Dismiss successful runs", hint: "When a passed run's pane closes on its own.",
        more: "A failed run stays until you close it or the same task runs again: a new run replaces the last finished one, so retries keep one row.", aliases: ["auto close", "finished runs", "task", "green"],
        active: () => String(taskPrefs.dismissMs), isDefault: () => taskPrefs.dismissMs === DEFAULT_TASK_PREFS.dismissMs,
        reset: () => applySetting("dismiss", String(DEFAULT_TASK_PREFS.dismissMs)),
        segs: () => [
          { value: "0", label: "Never", glyph: "◉", sub: "Keep every finished run" },
          { value: "20000", label: "After 20s", glyph: "◔", sub: "Unless you're looking at it" },
          { value: "1", label: "At once", glyph: "○", sub: "Close as soon as it passes" },
        ] },
    ],
  },
  {
    id: "tasks", label: "Tasks", glyph: "▶", group: "work", sub: "Discovery, trust, where they run",
    controls: () => [
      { kind: "multi", set: "prov", key: "cc-task-prefs", label: "Scan for task files", hint: "Which task files the Run picker looks for.",
        aliases: ["justfile", "taskfile", "mise", "npm", "package.json", "makefile", "cargo", "tasks.json", "launch.json"],
        summary: () => `${taskPrefs.providers.length} of ${ALL_PROVIDERS.length}`,
        lines: () => ALL_PROVIDERS.map((p) => ({ label: PROVIDER_LABEL[p], value: onOff(taskPrefs.providers.includes(p)) })),
        on: () => taskPrefs.providers, segs: () => ALL_PROVIDERS.map((p) => ({ value: p, label: PROVIDER_LABEL[p] })),
        isDefault: () => sameSet(taskPrefs.providers, DEFAULT_TASK_PREFS.providers),
        reset: () => { taskPrefs.providers = [...DEFAULT_TASK_PREFS.providers]; saveTaskPrefs(); renderSettings(); } },
      { kind: "toggle", set: "introspect", key: "cc-task-prefs", label: "Run a project's own tool to list its tasks",
        hint: "A justfile, Taskfile or mise file only names its tasks when the tool is run, and running it executes code from the folder — so Episko does it in trusted folders only.",
        more: "A folder is trusted by being one of your projects, or by your saying yes the one time Episko asks. Off, the tool is never run and those tasks stay undiscovered; the file-based ones (package.json, tasks.json, Makefile) are read either way.",
        aliases: ["trust", "security", "execute", "evaluate", "safe", "introspect", "just", "mise"],
        on: () => taskPrefs.introspect, isDefault: () => taskPrefs.introspect === DEFAULT_TASK_PREFS.introspect,
        reset: () => applySetting("introspect", DEFAULT_TASK_PREFS.introspect ? "1" : "0") },
      { kind: "multi", set: "untrust", key: "cc-trusted", label: "Trusted projects",
        hint: "Folders you said yes to when Episko asked to run their own task tool. Click one to take that back.",
        more: "A folder you added as a project is trusted by being one and is not listed here; anything else asks once, the first time listing its tasks would mean running its tool. Revoking sends those tasks back to undiscovered until you say yes again.",
        aliases: ["revoke", "trust", "folder", "permission"],
        summary: () => { const n = explicitlyTrusted().length; return n ? `${n} by hand` : "none by hand"; },
        lines: () => explicitlyTrusted().map((p) => ({ label: basename(p), value: tilde(p) })),
        on: () => explicitlyTrusted(),
        segs: () => explicitlyTrusted().map((p) => ({ value: p, label: basename(p), sub: tilde(p) })),
        empty: "Nothing trusted by hand yet — your own project folders already are, and nothing else has asked." },
      { kind: "seg", set: "taskcwd", key: "cc-task-prefs", label: "Working directory", hint: "Where a task runs when several worktrees are open.",
        more: "A task that declares its own directory keeps it.", aliases: ["cwd", "worktree", "repo root", "directory"],
        active: () => taskPrefs.cwd, isDefault: () => taskPrefs.cwd === DEFAULT_TASK_PREFS.cwd, reset: () => applySetting("taskcwd", DEFAULT_TASK_PREFS.cwd),
        segs: () => [
          { value: "session", label: "Active session", glyph: "▤", sub: "The worktree you're looking at" },
          { value: "root", label: "Repo root", glyph: "⌂", sub: "Always the main checkout" },
        ] },
      { kind: "seg", set: "taskatonce", key: "cc-task-prefs", label: "Runs at once",
        hint: "How many tests, builds and checks agents may have running through Episko at the same time. The rest wait and start by themselves.",
        more: "Lower it when tests fail only because the machine is busy. It covers every session and project together, and what runs after a turn waits in the same line. A run you start yourself never waits, and servers and apps do not count. What an agent runs in Bash is outside it, so it needs *Let agents run tasks through Episko*.",
        aliases: ["parallel", "concurrent", "limit", "queue", "cpu", "load", "slow", "flaky", "timeout", "tests", "simultaneous"], since: "0.44.0",
        active: () => String(taskPrefs.atOnce), isDefault: () => taskPrefs.atOnce === DEFAULT_TASK_PREFS.atOnce,
        reset: () => applySetting("taskatonce", String(DEFAULT_TASK_PREFS.atOnce)),
        segs: () => RUN_LIMITS.map((n) => ({ value: String(n), label: n ? String(n) : "No limit" })) },
    ],
  },
  {
    // This machine's half of Maintenance: all of it local, since it changes what leaves the machine (docs/maintenance.md).
    id: "maint", label: "Maintenance", glyph: "🔧", group: "work", sub: "What it may ask from here, and with what",
    controls: () => [
      { kind: "note", label: "This machine's half",
        hint: "Nothing here syncs, since it decides what leaves this machine. What a project tracks and when something counts as drifting are the team's, in its .episko/episko.toml: [maintenance], which Project settings › Maintenance sets up, and [maintenance.thresholds]." },
      { kind: "toggle", set: "maint:on", key: "cc-maint-prefs", label: "Read every project",
        hint: "Maintenance checks each project's CI, security advisories, dependencies, releases, branches and production. Off, it reads nothing.",
        more: "Off by default, since some of its sources leave this machine. A project's own settings can switch it on or off for that project alone; with this off and none switched on, the board, the dashboard's Maintenance tab and the header chip are gone.",
        aliases: ["maintenance", "enable", "disable", "switch off", "turn off", "hide", "board", "opt in"], since: "0.42.0",
        on: () => maintPrefs.on === true, elsewhere: () => overriders(projPrefs, "maint"),
        isDefault: () => maintPrefs.on !== true, reset: () => host.setMaintOn(false) },
      { kind: "action", set: "maint:setup", label: "Projects and sources", btn: "Choose…",
        hint: "One sheet for which projects Maintenance reads and what it may ask, grouped by where each question goes.",
        aliases: ["maintenance", "setup", "set up", "projects", "which projects", "onboarding"], since: "0.42.0" },
      { kind: "multi", set: "maintread", key: "cc-maint-prefs", label: "Sources to read",
        hint: "Everything Maintenance can read. Switch one off and this machine never asks it, on a check or on a click.",
        more: "A skipped source reads as skipped here on its cards and in Coverage, never as healthy, and the next check reads it again once it is back on. A project can switch a whole facet off for the team in its own file; this list is yours.",
        aliases: ["skip", "skipped here", "source", "sources", "maintenance", "ci", "forge", "facet", "read"], since: "0.42.0",
        summary: () => { const n = skippedSources().length; return n ? `${SOURCES.length - n} of ${SOURCES.length}` : `all ${SOURCES.length}`; },
        lines: () => SOURCES.map((s) => ({ label: s.label, value: maintPrefs.off.includes(s.id) ? "skipped" : "read" })),
        on: () => SOURCES.filter((s) => !maintPrefs.off.includes(s.id)).map((s) => s.id),
        segs: () => SOURCES.map((s) => ({ value: s.id, label: s.label, sub: `${facetDef(s.facet).label} · ${COST_WORD[s.cost]}`, logo: sourceLogo(s.id) })),
        isDefault: () => !skippedSources().length, reset: () => setMaintOff([]) },
      // One row for every public source; each switch keeps its disclosure beside it, since it says what that switch sends.
      { kind: "switches", set: "maintpub", key: "cc-maint-prefs", label: "Public services every check may ask",
        hint: `${listOf(publicSources().map((s) => s.label))} answer from the names a project's files list. Off, one is asked only when you click Check with it on a project; the list says what each receives.`,
        more: "On, the same is sent on every check instead of on a click. This machine only: none of it syncs, because it changes what leaves the machine. A source switched off under Sources to read is never asked, whatever its switch here says.",
        aliases: ["maintenance", "security", "public", "privacy", "every check", "on a click", "vulnerability", "advisory", "lockfile", "cve",
          "dependencies", "runtime", "end of life", "eol", "outdated", "major", "behind", "latest", "registry", "upgrade",
          "domain", "registration", "expiry", "registrar", "renewal", "prod"],
        summary: () => { const n = askedPublic().length, all = publicSources().length; return !n ? "none" : n === all ? `all ${all}` : `${n} of ${all}`; },
        lines: () => publicSources().map((s) => ({ label: s.label, value: maintPrefs.public.includes(s.id) ? "every check" : "on a click" })),
        items: () => publicSources().map((s) => ({ value: s.id, label: s.label, sub: disclosure(s) ?? "", on: maintPrefs.public.includes(s.id), logo: sourceLogo(s.id),
          idle: maintPrefs.off.includes(s.id) ? "Switched off under Sources to read, so it is not asked at all." : undefined })),
        isDefault: () => !askedPublic().length, reset: () => askedPublic().forEach((s) => setMaintPublic(s.id, false)) },
      // A trust list like Trusted projects: allowing is a grant, so it has no reset.
      { kind: "multi", set: "mainthost", key: "cc-maint-prefs", label: "Servers this machine may check",
        hint: "The [deploy] hosts Check prod may reach from here, over your own ssh. Click one to allow it or take it back.",
        more: "A project's host is committed, and a teammate's push must not choose where this machine connects, so none is allowed until you say so, here or with Allow on its card. Allowing connects nowhere: Check prod still asks, with one read-only script, and nothing is written under ~/.ssh.",
        aliases: ["ssh", "host", "server", "deploy", "prod", "production", "allow", "disallow", "vps", "check prod"], since: "0.42.0",
        summary: () => { const n = maintPrefs.hosts.length; return n ? `${n} allowed` : "none allowed"; },
        lines: () => hostSegs().map((s) => ({ label: s.label, value: maintPrefs.hosts.includes(s.value) ? "allowed" : "not allowed" })),
        on: () => maintPrefs.hosts, segs: hostSegs,
        empty: "No project read here names a [deploy] host. A project's Runs on card sets one, and Allow there lets this machine check it." },
      // One per kind of service token the manifest names: its label, default host, page and scopes are data.
      ...tokenKinds().map((t): SetControl => ({
        kind: "maintTokens", token: t, id: tokenRow(t.id), label: `${t.label} tokens`,
        hint: "Tokens Maintenance reads errors in production with, only on a click, kept in this machine's keychain.",
        more: `A token needs the scopes ${t.scopes.join(", ")}. ${tokenSends(t.label)} A host the team's .episko/episko.toml names picks among the tokens saved here and never gets one that is not. Nothing shows a token again once it is saved, and it never syncs.`,
        aliases: [t.label.toLowerCase(), "error tracker", "errors", "token", "auth token", "api token", "maintenance", "prod", "keychain", "accounts"],
        summary: () => tokSummary(t.id) })),
    ],
  },
  {
    id: "keys", label: "Keys", glyph: "⌨", group: "work", sub: "Every chord, rebindable",
    controls: () => [
      { kind: "keys", id: "keys", key: "cc-keys", label: "Keyboard shortcuts", hint: "Click a chord and press the one you want.",
        more: "The ban button turns one off, reset puts it back, the switch turns off the lot. Nothing is lost either way: switching back on brings the chords you kept, and a row you cleared stays cleared. Escape and a terminal's own copy and paste sit below this; the switch under it is Ctrl+Shift+C's own.",
        aliases: ["keybinding", "hotkey", "chord", "⌘", "rebind", "shortcut", "cmd", "keyboard"],
        summary: () => {
          if (!keyPrefs.enabled) return "off";
          const all = KEY_GROUPS.flatMap((g) => g.actions);
          const touched = all.filter((id) => !isDefaultBind(keyPrefs.binds, id, IS_MAC)).length;
          return `${all.length} bindings${touched ? ` · ${touched} changed` : ""}`;
        },
        lines: () => KEY_GROUPS.flatMap((g) => g.actions).map((id) => ({ label: keyActionDef(id).label, value: comboText(keyPrefs.binds[id], IS_MAC) || "off" })),
        isDefault: () => isDefaultKeyPrefs(keyPrefs, IS_MAC), reset: () => applyKeySetting("resetall") },
      { kind: "toggle", set: "copychord", key: "cc-copy-chord", label: "Ctrl+Shift+C copies the selection",
        hint: "In every pane and anywhere else text is selected, instead of opening the web inspector.",
        more: "Off, the chord is left to the webview, which opens its inspector. A pane never receives it as Ctrl+C either way; Settings › Diagnostics opens the inspector too.",
        aliases: ["copy", "clipboard", "devtools", "inspector", "ctrl+shift+c", "selection"], since: "0.34.0",
        on: () => copyChord, isDefault: () => copyChord, reset: () => host.setCopyChord(true) },
    ],
  },
  {
    // macOS only, and hidden rather than dimmed elsewhere: nothing on it has a meaning on an OS with no TCC (docs/macos-access.md).
    id: "privacy", label: "Privacy", glyph: "🔒", group: "app", sub: "macOS permissions", when: () => IS_MAC, os: "mac",
    controls: () => [
      { kind: "note", label: "macOS permissions",
        hint: "macOS blames whichever app is responsible for a process, and every agent, task and shell here is a child of Episko. So a prompt naming Episko is usually a session reading something outside its project. Episko needs none of these permissions itself and can't grant any; the rows below open the panes macOS keeps them in." },
      { kind: "action", set: "priv:fda", label: "Full disk access", btn: "Open System Settings…", hint: "The one grant that ends the prompts, and every agent inherits it.",
        more: "macOS has no pane for the app-data prompts, so this is the only grant that can be made in advance. Episko itself needs nothing here. If it isn't in the list yet, add it with + from Applications.",
        aliases: ["tcc", "permission", "access data from other apps", "library", "would like to access", "grant"], since: "0.28.0",
        preview: () => fdaPreview() },
      { kind: "action", set: "priv:reset", label: "Denied prompts", btn: "Reset", hint: "Takes back a Don't Allow, which macOS otherwise keeps for good.",
        more: "There is no pane for this. Reset clears Episko's answers, and the next session that reaches raises the dialog again.",
        aliases: ["don't allow", "tccutil", "undo", "permission"], since: "0.28.0" },
      { kind: "action", set: "priv:scan", label: "Recent permission checks", btn: "Scan the last day", hint: "Lists the last day's permission checks and which binary made each.",
        more: "Read from the system log, about three seconds. A prompt you saw is one of these; most are answered from the system's cache without asking.",
        aliases: ["log show", "which agent", "binary", "audit"], since: "0.28.0",
        preview: () => asksPreview() },
    ],
  },
  {
    id: "forges", label: "Code hosts", glyph: "⑃", group: "app", sub: "Forgejo and Gitea, beside GitHub",
    controls: () => [
      { kind: "forges", id: "forgehosts", label: "Forgejo and Gitea hosts",
        hint: "Issues, pull requests, reviews and checks for projects on these hosts.",
        more: "A project belongs to a host when its origin remote points there; nothing in a repository can add a host or choose where a token goes. Checks are whatever your runners report to the host on a commit, so Forgejo Actions, Woodpecker, Drone and Jenkins all show. Their runs and logs stay on the host. A host has one login. What it does not offer, such as an advisory feed, is hidden rather than greyed out.",
        aliases: ["codeberg", "github", "gitlab", "forge", "git server", "self-hosted", "issues", "pull requests", "ci", "checks", "pipeline", "runner", "woodpecker", "token"], since: "0.44.0",
        summary: () => (forgeHostsErr ? "Cannot be read" : forgeHosts.length ? forgeHosts.map((h) => h.web_url.replace(/^https?:\/\//, "")).join(", ") : "GitHub only") },
    ],
  },
  {
    id: "network", label: "Network", glyph: "⇄", group: "app", sub: "The proxy connections go through",
    controls: () => [
      { kind: "network", id: "proxy", label: "Proxy",
        hint: "One proxy for Episko's own connections and for the agents, shells and tasks it starts.",
        more: "What Episko starts gets the proxy as environment variables, which is what git, gh, npm, cargo and the agents read. Sync, updates and code hosts use it directly. If the saved setting cannot be read, everything is blocked rather than sent around the proxy.",
        aliases: ["http proxy", "https proxy", "no_proxy", "corporate", "firewall", "vpn", "socks", "bypass", "cntlm", "px", "offline", "connection"], since: "0.44.0",
        summary: () => proxySummary(proxyStatus),
        isDefault: () => proxyStatus?.mode !== "manual", reset: () => saveNet({ ...netFields(), mode: "env" }) },
    ],
  },
  {
    id: "sync", label: "Sync", glyph: "⇅", group: "app", sub: "Your settings and spend on every machine",
    controls: () => [
      { kind: "sync", id: "syncserver", label: "Sync server", hint: "Carries your preferences, spend and limits between your machines.",
        more: "A server you run yourself (one binary, one SQLite file). Nothing conversational goes over it (no prompts, transcripts, tool output or diffs) except what you opt into: a session you explicitly send, and Claude's memory files once both switches are on. Permission modes, trusted projects and task rules never leave this machine. With the server down everything keeps working and the top bar says so.",
        aliases: ["sync", "server", "devices", "machines", "pair", "invite", "laptop", "desktop", "team", "self-hosted", "memory"], since: "0.32.0",
        summary: () => syncSummary(syncStatus, syncHealthNow()) },
    ],
  },
  {
    id: "diag", label: "Diagnostics", glyph: "🐞", group: "app", sub: "Weight, scrollback, reload",
    // Recording first: it is the only row that has to be switched on before the day it is needed.
    controls: () => [
      { kind: "toggle", set: "perf:vitals", key: "cc-vitals", label: "Record performance vitals", hint: "Logs what the interface is holding, one line every few minutes.",
        more: "DOM nodes, heap, terminal buffers, the per-session structures, written to the rolling log where they survive a crash and a reload. After a day with a fleet the interface can get heavier until it feels sluggish, and the reload that fixes it destroys the evidence, so this has to be on before the day it is needed. Readings under a minute apart are mostly noise from whatever turn is running; over a quarter of an hour, a slow slide has too few points to show where it began.",
        aliases: ["leak", "memory", "sluggish", "slow", "heap", "log", "dom nodes", "growth", "interval", "sampling"],
        on: () => vitalsPrefs.enabled, preview: () => vitalsPreview(), previewLabel: "readings",
        isDefault: () => vitalsPrefs.enabled === VITALS_DEFAULTS.enabled && vitalsPrefs.everyMs === VITALS_DEFAULTS.everyMs,
        reset: () => host.setVitalsPrefs({ ...vitalsPrefs, enabled: VITALS_DEFAULTS.enabled, everyMs: VITALS_DEFAULTS.everyMs }),
        cadence: {
          set: "perf:every", label: "One reading every", active: () => String(vitalsPrefs.everyMs),
          segs: () => VITALS_EVERY.map((ms) => ({
            value: String(ms),
            label: ms < 3_600_000 ? `${ms / 60_000} min` : `${ms / 3_600_000} h`,
            glyph: ms === 60_000 ? "◕" : ms === 300_000 ? "◑" : "◔",
            sub: ms === 60_000 ? "Finest; four hours of readings in memory"
              : ms === 300_000 ? "A full day of readings in memory"
              : "Coarsest; lightest log, and a slow slide has few points to show where it began",
          })),
        } },
      { kind: "seg", set: "perf:scroll", key: "cc-scrollback", label: "Terminal scrollback", hint: "Lines of history each pane keeps.",
        more: "Across a fleet this is the biggest thing Episko holds, and a pane only gives it back when its session ends. Lowering it applies to open panes at once.",
        aliases: ["history", "lines", "buffer", "memory", "xterm"],
        active: () => String(termScrollback), isDefault: () => termScrollback === SCROLLBACK_DEFAULT, reset: () => host.setScrollback(SCROLLBACK_DEFAULT),
        segs: () => SCROLLBACK_OPTS.map((n) => ({
          value: String(n),
          label: `${n.toLocaleString()} lines`,
          glyph: n === 1000 ? "▁" : n === 4000 ? "▄" : "█",
          sub: n === 1000 ? "Lightest; roughly a screen of recent history" : n === 4000 ? "Half the default" : "The default",
        })) },
      { kind: "action", set: "perf:reload", label: "Reload the interface", btn: "Reload", hint: "Rebuilds the window; no session is lost.",
        more: "Episko itself holds the terminals, so every pane comes back with its scrollback. This is the fix once it has gone sluggish.",
        aliases: ["restart", "refresh", "sluggish", "reset ui"] },
      ...(IS_WIN ? [{ kind: "action" as const, set: "perf:compositor", label: "Reset the compositor", btn: "Reset", hint: "Clears Chromium's frame bookkeeping in place; nothing reloads.",
        more: "A webview open for a day or more can pile up one record per finished animation, until hover lags by seconds. Episko does this by itself while the window is in the background; this is for when it gets slow before you leave. The window blinks once.",
        aliases: ["lag", "hover", "slow", "stutter", "sluggish"] }] : []),
      { kind: "action", set: "perf:devtools", label: "Web inspector", btn: "Open", hint: "The webview's own developer tools.",
        more: "A heap snapshot compared against one from just after a reload is what turns “something is growing” into a name.",
        aliases: ["devtools", "console", "heap snapshot", "profile", "inspect"] },
    ],
  },
  {
    id: "updates", label: "Updates", glyph: "⇡", group: "app", sub: "Releases, or a preview of what is next",
    controls: () => [
      { kind: "seg", set: "channel", key: "cc-update-channel", label: "Update channel",
        hint: `Which builds Episko offers to update to. This one is ${CHANNEL === "preview" ? "a preview" : "a release"}.`,
        more: "A preview is one build of a feature that has not shipped, replaced each time it changes. Settings you change in it stay with the preview, and switching back is a downgrade to the latest release, after which Episko asks whether to bring along any settings the preview kept. Your sessions, spend, notes and accounts are shared by both.",
        aliases: ["preview", "beta", "stable", "release", "channel", "update", "downgrade", "early access"], since: "0.40.0",
        active: () => updateChannel(), isDefault: () => updateChannel() === "stable", reset: () => host.setUpdateChannel("stable"),
        segs: () => [
          { value: "stable", label: "Releases", sub: "Only versions that have shipped", glyph: "✓" },
          { value: "preview", label: "Preview", sub: "A build of what is coming, before it ships", glyph: "✦" },
        ] },
      { kind: "action", set: "about:repo", label: "Source code", btn: "Open on GitHub", hint: "respeak-io/episko: the code, the issues and every release.",
        aliases: ["github", "repository", "repo", "source", "issues", "bug report", "about"] },
    ],
  },
  {
    id: "guide", label: "Guide", glyph: "ⓘ", group: "app", sub: "The tour, chapter by chapter",
    controls: () => [
      { kind: "guide", id: "tour", key: "cc-tour", label: "Setup and tour", hint: "Go through the first-run setup again, or replay any chapter.",
        more: "Nothing here opens by itself after the first run. When a release adds something worth showing, What's new offers the chapter and you can say no.",
        aliases: ["onboarding", "first run", "wizard", "sign in", "help", "walkthrough", "tutorial", "what's new", "intro"],
        summary: () => { const st = parseTourState(localStorage.getItem(TOUR_KEY)); const ch = pickerChapters(); return `${ch.filter((c) => isDone(st, c)).length} of ${ch.length} walked`; },
        lines: () => { const st = parseTourState(localStorage.getItem(TOUR_KEY)); return pickerChapters().map((c) => ({ label: c.name, value: isDone(st, c) ? "walked" : "" })); } },
    ],
  },
];
const REPO_URL = "https://github.com/respeak-io/episko";
const attnOrderLabel = () => ATTN_ORDERS.find((o) => o.id === attnPrefs.order)?.label ?? attnPrefs.order;

// Reports with a window of their own (0.26.0): not settings, so outside the count, but the
// search still answers "usage" and the rail still shows the door.
const ELSEWHERE: { open: "usage" | "whatsnew"; name: string; hint: string; more: string; aliases: string[] }[] = [
  { open: "usage", name: "Usage & spend", hint: "A report, so it has a window of its own.",
    more: "Today's spend by project and session, both limit windows with a forecast, every day so far, every model by name.",
    aliases: ["usage", "spend", "cost", "money", "limits", "tokens", "model", "forecast", "burn rate", "dollars", "budget", "quota", "5-hour", "7-day", "report", "chart"] },
  { open: "whatsnew", name: "What's new", hint: "The changelog, release by release.",
    more: "With the chapter a release offers to walk you through, when there is one.",
    aliases: ["changelog", "release", "version", "update", "notes", "release notes"] },
];

export let setTab = "appearance";
let query = "";                         // the search box, mirrored so a repaint can read it
const openPanels = new Set<string>();  // folded panels opened by hand; a search hit opens one without touching this
const openWhy = new Set<string>();
let spyHold = 0;                        // the spy stands down until then: a rail click is scrolling
let landed: { row: string; at: number } | null = null; // a door's row, lit through the repaints its listings cause
const LIT_MS = 3200;                    // styles.css's `set-lit`

export function settingsOpen() { return $("setDlg").classList.contains("show"); }
export function openSettings() {
  $("scrim").classList.add("show"); $("setDlg").classList.add("show"); refreshAccess(); refreshProviderPlugins(); renderSettings();
  void host.listClaudeTokens(); // a token added by hand since shows up without a restart
  void host.listMaintTokens();
  void host.listApiKeys();
  void host.loadForges().then(renderSettings);
  void host.loadProxy().then(renderSettings);
  $("setQ").focus(); // typing filters at once
}
// `setTab` is a module `let` and an ESM import of it is read-only, so this is the seam.
// A row lands lit, the way a session row lights when it wants you: this arrives from
// somewhere else (a popover's quick open, the ⑃ dialog, the tour), and landing at the top
// of a section reads as a broken link. A section id names its own row when one shares it
// (`keys`), so a quick open at a one-row section lights the row.
export function openSettingsOn(tab: string, row?: string) {
  setQuery("");
  setTab = tab;
  landed = null;
  // A row whose switches all sit behind its fold lands open: its summary alone changes nothing.
  if (row && findControl(row)?.kind === "switches") openPanels.add(row);
  openSettings();
  const body = $("setBody");
  const hit = body.querySelector<HTMLElement>(`[data-setrow="${CSS.escape(row ?? tab)}"]`);
  const target = hit ?? body.querySelector<HTMLElement>(`.set-sec[data-sec="${CSS.escape(tab)}"]`);
  if (!target) return;
  scrollBodyTo(target, hit ? 120 : 0);
  if (hit) { hit.classList.remove("set-lit"); void hit.offsetWidth; hit.classList.add("set-lit"); landed = { row: row ?? tab, at: Date.now() }; }
  markTab(tab);
}
/** The dashboard's way in: a host its project's remote names, filled in and ready for a token. */
export function openForgeSettings(h: HostSetup) {
  const known = forgeHosts.find((x) => x.web_url === h.webUrl);
  forgeDraft = { url: h.webUrl, ssh: known ? known.ssh_hosts.join(", ") : h.sshHost, token: "" };
  forgeErr = null;
  openSettingsOn("forges", "forgehosts");
}
export function closeSettings() {
  forgeDraft.token = "";
  // Disarm first: the recorder listens on `window` and would go on swallowing every chord.
  stopKeyRec();
  $("setDlg").classList.remove("show");
  dropScrim();
  landed = null;
  // A token pasted and never saved is not written back on the next open: the fields are write-only.
  acctDraft.token = "";
  for (const d of Object.values(tokDrafts)) d.token = "";
  apiDraft.key = "";
}
function setQuery(v: string) {
  query = v;
  const q = $("setQ") as HTMLInputElement;
  if (q.value !== v) q.value = v;
}

const tabsShown = () => SET_TABS.filter((t) => t.when?.() ?? true);
const rowId = (c: SetControl) => c.id ?? ("set" in c ? c.set : c.kind);
const groupLabel = (id: SetGroupId) => SET_GROUPS.find((g) => g.id === id)?.label ?? id;
const isChanged = (c: SetControl) => (c.isDefault ? !c.isDefault() : false);
const isNew = (c: SetControl) => !!c.since && host.versionUnread(c.since);
/** The one picker a row carries, wherever it sits: a seg row is one, a toggle may govern one. */
const rowPicker = (c: SetControl) => (c.kind === "seg" ? c : c.kind === "toggle" ? c.cadence : undefined);
const activeLabel = (c: SetControl) => { const p = rowPicker(c); return p?.segs().find((s) => s.value === p.active())?.label; };

function searchRow(t: SetTab, c: SetControl): SearchRow {
  return {
    id: rowId(c), tab: t.id, tabLabel: t.label, group: t.group, groupLabel: groupLabel(t.group),
    label: c.label, hint: c.hint ?? "", more: c.more, value: c.summary?.() ?? activeLabel(c),
    options: ("segs" in c ? c.segs() : rowPicker(c)?.segs())?.map((s) => s.label),
    lines: c.lines?.().map((l) => `${l.label} ${l.value}`),
    aliases: c.aliases, key: c.key, since: c.since, changed: isChanged(c), isNew: isNew(c), mac: t.os === "mac",
  };
}
const doorRow = (d: (typeof ELSEWHERE)[number]): SearchRow => ({
  id: d.open, tab: "elsewhere", tabLabel: "Elsewhere", group: "else", groupLabel: "Elsewhere",
  label: d.name, hint: d.hint, more: d.more, aliases: d.aliases, changed: false, isNew: false, mac: false,
});

/** Every setting that names the release it arrived in, for What's new. */
export function settingsSince(): { label: string; tab: string; row: string; since: string }[] {
  return tabsShown().flatMap((t) => t.controls().filter((c) => c.kind !== "note" && !!c.since)
    .map((c) => ({ label: c.label, tab: t.id, row: rowId(c), since: c.since! })));
}
/** Settings, opened on a search: What's new's door to one release's settings. */
export function openSettingsSearch(q: string) {
  setQuery(q);
  landed = null;
  openSettings();
  $("setBody").scrollTop = 0;
}

/** Every setting, for ⌘K: the label, where it lives, and how to land on it. */
export function settingsIndex(): { label: string; tab: string; row: string; sub: string; tabLabel: string; hint: string }[] {
  return tabsShown().flatMap((t) => t.controls().filter((c) => c.kind !== "note")
    .map((c) => ({
      label: c.label, tab: t.id, row: rowId(c), sub: `Setting · ${t.label}`, tabLabel: t.label,
      hint: [c.hint, c.more, ...(c.aliases ?? [])].filter(Boolean).join(" "),
    })));
}

// One page: every section in order, each under a sticky header, and the rail a table of
// contents. Typing filters the rows in place; the sections that keep none disappear and the
// rail shows a count per section instead of its dot.
export function renderSettings() {
  if (!settingsOpen()) return;
  const q = parseQuery(query);
  const searching = isSearching(q);
  const tabs = tabsShown();
  const controls = new Map(tabs.map((t) => [t.id, t.controls()]));
  const counts = new Map<string, number>();
  let shown = 0, secs = 0, fuzzyAny = false, html = "";
  for (const t of tabs) {
    const kept: [SetControl, SearchHit | null][] = [];
    for (const c of controls.get(t.id)!) {
      if (!searching) { kept.push([c, null]); continue; }
      if (c.kind === "note") continue;
      const h = matchRow(searchRow(t, c), q);
      if (h) { kept.push([c, h]); fuzzyAny ||= h.fuzzy; }
    }
    const n = kept.filter(([c]) => c.kind !== "note").length;
    counts.set(t.id, n);
    if (searching && !n) continue;
    shown += n; secs++;
    html += `<section class="set-sec" data-sec="${t.id}"><div class="set-sech"><h3>${esc(t.label)}</h3>`
      + `<span class="set-secsub">${esc(t.sub)}</span>${t.os ? `<span class="set-tag">macOS only</span>` : ""}`
      + `<span class="set-secgrp">${esc(groupLabel(t.group))}</span></div>`
      + kept.map(([c, h]) => renderSetControl(c, h, q.words)).join("") + `</section>`;
  }
  const doors = searching ? ELSEWHERE.filter((d) => matchRow(doorRow(d), q)) : [];
  if (doors.length) {
    html += `<section class="set-sec" data-sec="elsewhere"><div class="set-sech"><h3>Elsewhere</h3>`
      + `<span class="set-secsub">Reports with a window of their own</span></div>` + doors.map((d) => doorHtml(d, q.words)).join("") + `</section>`;
  }
  const body = $("setBody");
  const sc = body.scrollTop; // preserved across the rebuild; a stepper press must not jump the page
  // An answer landing mid-typing (a token's Check) hands the field back as it was: focus and caret.
  const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.id && body.contains(document.activeElement)
    ? { id: document.activeElement.id, from: document.activeElement.selectionStart, to: document.activeElement.selectionEnd } : null;
  body.innerHTML = html || `<div class="set-none">Nothing matches <b>${esc(query.trim())}</b>.<p>Fewer words, or ${
    SEARCH_FILTERS.map((f) => `<button class="set-chip" data-setq="${f}">${f}</button>`).join(" ")}.</p></div>`;
  body.scrollTop = sc;
  const field = typing && document.getElementById(typing.id);
  if (typing && field instanceof HTMLInputElement) {
    field.focus({ preventScroll: true });
    try { field.setSelectionRange(typing.from, typing.to); } catch { /* a type with no caret */ }
  }
  // A door's row stays lit, mid-animation, through the repaints its own listings cause, and its scroll goes on.
  const since = landed ? Date.now() - landed.at : Infinity;
  const lit = landed && since < LIT_MS ? body.querySelector<HTMLElement>(`[data-setrow="${CSS.escape(landed.row)}"]`) : null;
  if (lit) {
    lit.style.animationDelay = `-${since}ms`;
    lit.classList.add("set-lit");
    if (since < 700) scrollBodyTo(lit, 120);
  }
  // The rail: a count per section while searching, a dot where something is changed.
  const tabHtml = (t: SetTab) => {
    const n = counts.get(t.id) ?? 0;
    const chg = !searching && controls.get(t.id)!.some(isChanged);
    return `<button class="set-tab${t.id === setTab ? " on" : ""}${searching && !n ? " zero" : ""}" data-settab="${t.id}">`
      + `<span class="set-tglyph">${setIcon(t.glyph)}</span>${esc(t.label)}`
      + (searching ? `<span class="set-tn">${n}</span>` : chg ? `<span class="set-tdot" title="Something here is changed"></span>` : "") + `</button>`;
  };
  $("setTabs").innerHTML = SET_GROUPS.map((g) => `<div class="set-grp">${esc(g.label)}</div>${tabs.filter((t) => t.group === g.id).map(tabHtml).join("")}`).join("")
    + `<div class="set-grp">Elsewhere</div>` + ELSEWHERE.map((d) =>
      `<button class="set-tab set-door" data-setgo="${d.open}" title="Opens in its own window"><span class="set-tglyph">${icon("externalLink", "solo")}</span>${esc(d.name)}</button>`).join("");
  const all = [...controls.values()].flat().filter((c) => c.kind !== "note");
  const n = { "@changed": all.filter(isChanged).length, "@new": all.filter(isNew).length,
    "@mac": tabs.filter((t) => t.os === "mac").flatMap((t) => controls.get(t.id)!.filter((c) => c.kind !== "note")).length };
  $("setChips").innerHTML = SEARCH_FILTERS.filter((f) => f !== "@mac" || IS_MAC).map((f) =>
    `<button class="set-chip${query.includes(f) ? " on" : ""}" data-setq="${f}">${f} <b>${n[f]}</b></button>`).join("");
  $("setCount").textContent = searching ? "" : String(all.length);
  $("setStatus").innerHTML = !searching ? "" : `<b>${shown}</b> setting${shown === 1 ? "" : "s"} in <b>${secs}</b> section${secs === 1 ? "" : "s"}`
    + (doors.length ? ` · <b>${doors.length}</b> elsewhere` : "")
    + (fuzzyAny ? ` · <span class="set-fz">no whole-word match; closest by letters</span>` : "")
    + (q.unknown.length ? ` · <span class="set-fz">unknown ${esc(q.unknown.join(", "))}</span>` : "");
  $("setDlg").classList.toggle("searching", searching);
  $("setSearch").classList.toggle("has", query.length > 0);
  spy();
}
function doorHtml(d: (typeof ELSEWHERE)[number], words: string[]): string {
  return `<div class="set-row" data-setrow="${d.open}"><div class="set-inline"><div class="set-itxt">`
    + `<div class="set-glabel">${highlight(d.name, words)}<span class="set-tag">own window</span></div>`
    + `<div class="set-hint">${highlight(d.hint, words)}</div><div class="set-more set-more-on">${highlight(d.more, words)}</div>`
    + `</div><div class="set-ctl"><button class="set-abtn" data-setgo="${d.open}">Open ${icon("externalLink", "solo")}</button></div></div></div>`;
}
// The rail lights the section under the READING LINE, a third of the way down the pane — not
// whichever header has crept past the top edge, which lit a long section's neighbour for the
// whole of its last screenful. A line rather than a count of visible pixels, because every
// section then owns the rail for its own height of scrolling: on pixels a slim section (Keys
// is one row) can never outweigh a tall neighbour, so it never lit at all.
function spy() {
  if (Date.now() < spyHold) return;
  const body = $("setBody");
  const view = body.getBoundingClientRect();
  // A third down, but only as far as the scroll can put it: at the very top the line is the
  // top edge, and over the last screenful it slides to the foot of the pane. Without that,
  // the sections at either end never reach it — nothing can scroll them any further.
  const left = body.scrollHeight - body.clientHeight - body.scrollTop;
  const line = view.top + Math.min(body.scrollTop, Math.max(view.height / 3, view.height - left));
  let cur = "";
  for (const sec of body.querySelectorAll<HTMLElement>(".set-sec")) {
    if (sec.dataset.sec !== "elsewhere" && sec.getBoundingClientRect().top <= line) cur = sec.dataset.sec!;
  }
  if (cur) markTab(cur);
}
function markTab(id: string) {
  setTab = id;
  for (const b of $("setTabs").querySelectorAll<HTMLElement>("[data-settab]")) b.classList.toggle("on", b.dataset.settab === id);
}
function scrollBodyTo(el: HTMLElement, offset: number) {
  const body = $("setBody");
  spyHold = Date.now() + 700;
  body.scrollTo({ top: el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - offset, behavior: "smooth" });
}
function goToTab(id: string) {
  const sec = $("setBody").querySelector<HTMLElement>(`.set-sec[data-sec="${CSS.escape(id)}"]`);
  if (sec) scrollBodyTo(sec, 0);
  markTab(id);
}
function openDoor(which: string) {
  closeSettings();
  if (which === "usage") host.openUsage(); else host.openWhatsNew();
}
function findControl(id: string): SetControl | undefined {
  for (const t of tabsShown()) for (const c of t.controls()) if (rowId(c) === id) return c;
  return undefined;
}
// ↓/↑ walk the visible rows from the search box; ↵ hands focus to the row's control.
function moveCursor(dir: 1 | -1) {
  const rows = [...$("setBody").querySelectorAll<HTMLElement>(".set-row")];
  if (!rows.length) return;
  const at = rows.findIndex((r) => r.classList.contains("cur"));
  const next = rows[at < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + dir))];
  rows.forEach((r) => r.classList.toggle("cur", r === next));
  next.scrollIntoView({ block: "nearest" });
}

// Demo roster for the grouping previews: static, and self-contained so the real sidebar
// renderers stay out of a settings pane.
const WT_DEMO_HUE: Record<string, string> = { dev: "#818cf8", "agent-1": "#2dd4bf", "agent-2": "#f472b6" };
const WT_DEMO_ORDER = ["dev", "agent-1", "agent-2"];
const WT_DEMO: { title: string; st: "work" | "done"; ctx: number; branch: string }[] = [
  { title: "Fix telemetry routing", st: "work", ctx: 12, branch: "dev" },
  { title: "Bump CI actions",       st: "done", ctx: 61, branch: "dev" },
  { title: "Worktree cleanup",      st: "work", ctx: 34, branch: "agent-1" },
  { title: "Settings previews",     st: "done", ctx: 8,  branch: "agent-2" },
];
function wtDemoClusters() {
  return WT_DEMO_ORDER.map((b) => ({ branch: b, hue: WT_DEMO_HUE[b], isMain: b === "dev", sessions: WT_DEMO.filter((s) => s.branch === b) }));
}
function wtDemoRow(s: (typeof WT_DEMO)[number], chip = false): string {
  const chipHtml = chip ? `<span class="p-chip" style="--h:${WT_DEMO_HUE[s.branch]}">${icon("gitBranch")}${esc(s.branch)}</span>` : "";
  return `<div class="p-row"><span class="p-dot p-${s.st}"></span><span class="p-lbl">${esc(s.title)}</span>${chipHtml}<span class="p-ctx">${s.ctx}%</span></div>`;
}
function wtDemoHead(name: string, count: number, wt?: string): string {
  const suffix = wt ? `<span class="p-pwt">· ${esc(wt)}</span>` : "";
  return `<div class="p-phead"><span class="p-pdot"></span><span class="p-pname">${esc(name)}${suffix}</span><span class="p-pcount">${count}</span></div>`;
}
// Mirrors groupBody()'s shape per mode, so the card previews what the real sidebar does.
function wtPreviewBody(mode: WtGroup): string {
  if (mode === "subheader") {
    return wtDemoHead("episko", WT_DEMO.length) + wtDemoClusters().map((c) =>
      `<div class="p-wthead"><span class="p-fork" style="color:${c.hue}">${icon("gitBranch", "solo")}</span>`
      + `<span class="p-wtname" style="color:${c.hue}">${esc(c.branch)}</span>`
      + `<span class="p-wtcount">${c.sessions.length}</span></div>`
      + `<div class="p-wts" style="--h:${c.hue}">${c.sessions.map((s) => wtDemoRow(s)).join("")}</div>`
    ).join("");
  }
  if (mode === "toplevel") {
    const cs = wtDemoClusters();
    const main = cs.find((c) => c.isMain)!;
    let h = wtDemoHead("episko", main.sessions.length) + `<div class="p-rows">${main.sessions.map((s) => wtDemoRow(s)).join("")}</div>`;
    for (const c of cs.filter((c) => !c.isMain)) h += wtDemoHead("episko", c.sessions.length, c.branch) + `<div class="p-rows">${c.sessions.map((s) => wtDemoRow(s)).join("")}</div>`;
    return h;
  }
  const chip = mode === "chip";
  return wtDemoHead("episko", WT_DEMO.length) + `<div class="p-rows">${WT_DEMO.map((s) => wtDemoRow(s, chip)).join("")}</div>`;
}
// Cards carry the same data-set/data-val as the seg picker, so #setBody's handler needs no new wiring.
function renderWtPreview(active: string): string {
  const cards = WT_GROUP_SEGS.map((m) => {
    const on = m.value === active;
    return `<button class="wtcard${on ? " on" : ""}" data-set="wtgroup" data-val="${esc(m.value)}" aria-pressed="${on}">`
      + `<div class="wtcard-h"><span class="wtcard-glyph">${setIcon(m.glyph)}</span><span class="wtcard-name">${esc(m.label)}</span><span class="wtcard-check">${icon("check", "solo")}</span></div>`
      + `<div class="p-mini">${wtPreviewBody(m.value as WtGroup)}</div>`
      + `<div class="wtcard-desc">${esc(m.sub || "")}</div></button>`;
  }).join("");
  return `<div class="wt-grid has-sel">${cards}</div>`;
}
// ---------- the peek control: two steppers and something to hover ----------
// The real `.pgroup`/`.pgpeek`/`.pkrow` classes driven by the real ./peek reducer; only
// the sessions are fake. The third project has no sessions on purpose: it is the exemption
// switch's whole preview, and keeps the steppers demonstrable with that switch on.
const PEEK_DEMO = [
  { path: "demo:episko", name: "episko", hue: "#818cf8", rows: [
      { title: "Fix telemetry routing", st: "work" as const, ctx: 12 },
      { title: "Review PR #49", st: "done" as const, ctx: 61 },
    ], idle: [{ g: "⌂", b: "dev" }, { g: "⑃", b: "exp/overview" }, { g: "⑃", b: "feat/board" }] },
  { path: "demo:redactor", name: "pii-redactor", hue: "#2dd4bf", rows: [
      { title: "Regex fallback pass", st: "done" as const, ctx: 18 },
    ], idle: [{ g: "⌂", b: "main" }, { g: "⑃", b: "spike/onnx" }] },
  { path: "demo:site", name: "docs-site", hue: "#f472b6", rows: [],
    idle: [{ g: "⌂", b: "main" }, { g: "⑃", b: "chore/deps" }] },
];
function peekDemoHtml(): string {
  const groups = PEEK_DEMO.map((p) => {
    // The same question ./sidebarview asks of the same function, so the two cannot disagree.
    const open = peekStaysOpen(peekPrefs, p.rows.length > 0);
    // "idle" rather than 0: the pill is why this group still collapses.
    const count = p.rows.length ? String(p.rows.length) : "idle";
    return `<div class="pgroup" data-peekdemo="${esc(p.path)}">`
      + `<div class="p-phead"><span class="p-pdot" style="background:${p.hue}"></span>`
      + `<span class="p-pname">${esc(p.name)}</span><span class="p-pcount">${count}</span>`
      + `<span class="parm"></span></div>`
      + (p.rows.length ? `<div class="p-rows">${p.rows.map((r) =>
          `<div class="p-row"><span class="p-dot p-${r.st}"></span><span class="p-lbl">${esc(r.title)}</span>`
          + `<span class="p-ctx">${r.ctx}%</span></div>`).join("")}</div>` : "")
      + `<div class="pgpeek${open ? " open" : ""}"><div class="pgpeek-in">${p.idle.map((w) =>
          `<div class="pkrow"><span class="pkglyph" style="color:${p.hue}">${glyphIcon(w.g)}</span>`
          + `<span class="pkname">${esc(w.b)}</span><span class="pkgo">${icon("plus", "solo")}</span></div>`).join("")}</div></div>`
      + `</div>`;
  }).join("");
  // `pinned` only sizes the box; a preview that resized as you hovered would distract.
  return `<div class="p-mini peekdemo${peekPrefs.enabled && peekPrefs.pinLive ? " pinned" : ""}" id="peekDemo">${groups}</div>`;
}
function stepper(which: "open" | "close", value: number, step: number, range: { min: number; max: number }): string {
  return `<div class="set-font peekstep">
    <span class="peekstep-l">${which === "open" ? "Opens after" : "Closes after"}</span>
    <button class="set-fbtn" data-setpeek="${which}:${-step}" ${value <= range.min ? "disabled" : ""} aria-label="Shorter">−</button>
    <span class="set-fval mono">${value}ms</span>
    <button class="set-fbtn" data-setpeek="${which}:${step}" ${value >= range.max ? "disabled" : ""} aria-label="Longer">+</button>
  </div>`;
}
function renderPeekControl(): string {
  const on = peekPrefs.enabled;
  const dflt = peekPrefs.openMs === PEEK_DEFAULTS.openMs && peekPrefs.closeMs === PEEK_DEFAULTS.closeMs;
  // Named from the demo: the sentence sits over the preview and must match it.
  const busy = PEEK_DEMO.filter((p) => p.rows.length).map((p) => p.name);
  const quiet = PEEK_DEMO.find((p) => !p.rows.length)?.name ?? "the idle project";
  const pin = peekPrefs.pinLive;
  const pinHint = on
    ? "A project you have a session open in keeps its other checkouts on screen, which is the moment the sibling worktree is the next thing you start something in. Projects with nothing running still collapse."
    : "Nothing to exempt while peek is off: every checkout is listed already.";
  return `<div class="peekbox${on ? "" : " off"}">
    <div class="peekrow">
      ${stepper("open", peekPrefs.openMs, 100, PEEK_OPEN_RANGE)}
      ${stepper("close", peekPrefs.closeMs, 250, PEEK_CLOSE_RANGE)}
      <button class="set-freset" data-setpeek="reset" ${dflt ? "disabled" : ""}>Reset</button>
    </div>
    <div class="peeksub set-inline">
      <div class="set-itxt">
        <div class="set-glabel">Keep them listed in projects with a session</div>
        <div class="set-hint">${esc(pinHint)}</div>
      </div>
      <button class="sw${pin ? " on" : ""}" data-setpeek="live" role="switch"
        aria-checked="${pin}" ${on ? "" : "disabled"}></button>
    </div>
    ${peekDemoHtml()}
    <div class="peekhint">${esc(!on
      ? "Peek is off, so idle checkouts stay listed all the time. The preview shows them open."
      : pin
        ? `${busy.join(" and ")} have a session, so their checkouts stay listed. ${quiet} has none, so rest on it to feel the delay.`
        : "Rest on a project above. Moving straight to the other one opens it at once, since the delay is there to ignore a pointer passing over and you are already inside.")}</div>
  </div>`;
}

// ---------- the attention control: a light you can see, and a queue order ----------
// Three real sidebar rows (`.psessions > .srow.lit` is the rail's exact CSS path); only
// the contents are invented. It replays on hover and on every repaint, so a stepper
// press plays the new duration at once.
const ATTN_DEMO: { title: string; k: string; glyph: string; cls: string; ctx: string }[] = [
  { title: "Fix telemetry routing", k: "done",      glyph: "✓", cls: "g-done",  ctx: "12%" },
  { title: "Review PR #49",         k: "attention", glyph: "◆", cls: "g-attn",  ctx: "61%" },
  { title: "fe-check",              k: "error",     glyph: "✕", cls: "g-error", ctx: "exit 1" },
];
function attnDemoHtml(): string {
  // Unlit while the switch is off: the honest preview of what the rail will then do.
  const on = attnPrefs.highlight ? " lit" : "";
  const rows = ATTN_DEMO.map((d) =>
    `<div class="srow${on}" style="--lit-ms:${attnPrefs.highlightMs}ms;--lit-c:${LIT_COLOR[d.k] ?? LIT_COLOR.done}">`
    + `<span class="sglyph ${d.cls}">${glyphIcon(d.glyph)}</span>`
    + `<span class="sbranch">${esc(d.title)}</span>`
    + `<span class="sctx">${esc(d.ctx)}</span></div>`).join("");
  return `<div class="p-mini attndemo" id="attnDemo"><div class="psessions">${rows}</div></div>`;
}
function attnStepper(v: number): string {
  return `<div class="set-font peekstep">
    <span class="peekstep-l">Fades over</span>
    <button class="set-fbtn" data-setattn="hl:${-ATTN_HIGHLIGHT_STEP}" ${v <= ATTN_HIGHLIGHT_RANGE.min ? "disabled" : ""} aria-label="Shorter">−</button>
    <span class="set-fval mono">${(v / 1000).toFixed(1)}s</span>
    <button class="set-fbtn" data-setattn="hl:${ATTN_HIGHLIGHT_STEP}" ${v >= ATTN_HIGHLIGHT_RANGE.max ? "disabled" : ""} aria-label="Longer">+</button>
  </div>`;
}
function renderAttnControl(): string {
  const p = attnPrefs;
  return `<div class="attnbox${p.highlight ? "" : " off"}">
    <div class="peekrow">
      ${attnStepper(p.highlightMs)}
      <button class="set-freset" data-setattn="reset" ${isDefaultAttnPrefs(p) ? "disabled" : ""}>Reset</button>
    </div>
    ${attnDemoHtml()}
    <div class="sndwhen">
      <div class="peekstep-l">Queue order</div>
      <div class="chips">${ATTN_ORDERS.map((o) =>
        `<button class="chip-opt ${p.order === o.id ? "on" : ""}" data-setattn="order:${o.id}" title="${esc(o.sub)}">`
        + `<span class="seg-glyph">${setIcon(o.glyph)}</span>${esc(o.label)}</button>`).join("")}</div>
    </div>
    <div class="peeksub set-inline">
      <div class="set-itxt">
        <div class="set-glabel">Clear it when you open the session</div>
        <div class="set-hint">Going to a session takes it out of the badge, the tray and the palette's “Needs you”. A blocking permission stays until you actually answer it — looking at one doesn't unblock the agent. Off means the badge only empties when the sessions in it move on by themselves.</div>
      </div>
      <button class="sw${p.clearOnOpen ? " on" : ""}" data-setattn="clear" role="switch" aria-checked="${p.clearOnOpen}"></button>
    </div>
    <div class="peekhint">${esc(p.highlight
      ? "The rail is where you catch this: a session finishing three projects down is otherwise one glyph quietly changing colour among twenty. The light stops the moment you open the pane — it is there to point, not to nag."
      : "The highlight is off, so a finished session is announced by its glyph and the badge alone. The queue order and the clearing rule above still apply.")}</div>
  </div>`;
}
// ---------- the revive watchdog ----------
// Five numbers nobody can evaluate individually; the ladder preview (`reviveWindowMs`)
// is the sentence that says what they add up to.

// One stepper row; `cmd` is the data-setrevive verb.
function rvStepper(label: string, cmd: string, shown: string, atMin: boolean, atMax: boolean): string {
  return `<div class="set-font peekstep">
    <span class="peekstep-l">${esc(label)}</span>
    <button class="set-fbtn" data-setrevive="${cmd}:-1" ${atMin ? "disabled" : ""} aria-label="Less">−</button>
    <span class="set-fval mono">${esc(shown)}</span>
    <button class="set-fbtn" data-setrevive="${cmd}:1" ${atMax ? "disabled" : ""} aria-label="More">+</button>
  </div>`;
}

// A rung sitting on the cap is marked: past it, raising `attempts` buys repetition, not reach.
function reviveLadderHtml(p: RevivePrefs): string {
  const plan = revivePlan(p);
  const chips = plan.map((ms, i) =>
    `<span class="rv-rung${ms >= p.maxMs && p.factor > 1 ? " capped" : ""}" title="Attempt ${i + 1}">${esc(reviveGap(ms))}</span>`).join("");
  return `<div class="rv-ladder">
    <div class="rv-rungs">${chips}</div>
    <div class="rv-total">Rides out an outage of about <b>${esc(reviveGap(reviveWindowMs(p)))}</b>, then leaves the session for you.</div>
  </div>`;
}

function renderReviveControl(): string {
  const p = revivePrefs;
  const none = p.kinds.length === 0;
  return `<div class="rvbox${p.enabled ? "" : " off"}">
    <div class="peekrow rv-steps">
      ${rvStepper("First wait", "base", reviveGap(p.baseMs), p.baseMs <= REVIVE_BASE_RANGE.min, p.baseMs >= REVIVE_BASE_RANGE.max)}
      ${rvStepper("Then × ", "factor", p.factor.toFixed(2).replace(/\.?0+$/, ""), p.factor <= REVIVE_FACTOR_RANGE.min, p.factor >= REVIVE_FACTOR_RANGE.max)}
      ${rvStepper("Never longer than", "max", reviveGap(p.maxMs), p.maxMs <= REVIVE_MAX_RANGE.min, p.maxMs >= REVIVE_MAX_RANGE.max)}
    </div>
    <div class="peekrow rv-steps">
      ${rvStepper("Give up after", "att", `${p.attempts} ${p.attempts === 1 ? "try" : "tries"}`, p.attempts <= REVIVE_ATTEMPTS_RANGE.min, p.attempts >= REVIVE_ATTEMPTS_RANGE.max)}
      ${rvStepper("Scatter by", "jit", `${p.jitterPct}%`, p.jitterPct <= REVIVE_JITTER_RANGE.min, p.jitterPct >= REVIVE_JITTER_RANGE.max)}
      <button class="set-freset" data-setrevive="reset" ${isDefaultRevivePrefs(p) ? "disabled" : ""}>Reset</button>
    </div>
    ${reviveLadderHtml(p)}
    <div class="sndwhen">
      <div class="peekstep-l">Failures worth retrying</div>
      <div class="chips">${REVIVE_KINDS.map((k) =>
        `<button class="chip-opt ${p.kinds.includes(k.id) ? "on" : ""}" data-setrevive="kind:${k.id}" title="${escAttr(k.hint)}">`
        + `<span class="seg-glyph">${setIcon(k.glyph)}</span>${esc(k.label)}</button>`).join("")}</div>
    </div>
    <div class="peekhint">${esc(!p.enabled
      ? "Off: a turn the API kills stays killed, and the session waits at its prompt until you send it something. That is what every version of Episko before this one did."
      : none
        ? "Nothing is ticked, so nothing will ever be retried — the switch above is on but this panel has no work. Tick at least one kind of failure."
        : "Scatter keeps a fleet from retrying in lockstep: six sessions killed by the same 529 would otherwise all come back in the same second and be the overload. While the machine has no network at all, waiting costs no attempts — the ladder resumes the moment it is back.")}</div>
  </div>`;
}

// All through host.setRevivePrefs (clamps, persists, repaints), so the markup is always
// drawn from the stored value.
function applyReviveSetting(cmd: string) {
  const p = revivePrefs;
  if (cmd === "reset") { host.setRevivePrefs({ ...REVIVE_DEFAULTS, enabled: p.enabled }); return; }
  if (cmd === "toggle") { host.setRevivePrefs({ ...p, enabled: !p.enabled }); return; }
  const [verb, a] = cmd.split(":");
  const dir = Number(a);
  // The ms knobs step in proportion to their value; clamping is clampRevivePrefs' job.
  if (verb === "base") host.setRevivePrefs({ ...p, baseMs: p.baseMs + dir * reviveBaseStep(p.baseMs) });
  else if (verb === "max") host.setRevivePrefs({ ...p, maxMs: p.maxMs + dir * reviveMaxStep(p.maxMs) });
  else if (verb === "factor") host.setRevivePrefs({ ...p, factor: p.factor + dir * REVIVE_FACTOR_STEP });
  else if (verb === "att") host.setRevivePrefs({ ...p, attempts: p.attempts + dir });
  else if (verb === "jit") host.setRevivePrefs({ ...p, jitterPct: p.jitterPct + dir * REVIVE_JITTER_STEP });
  else if (verb === "kind") {
    const k = a as ReviveKind;
    // Unlike the provider picker, an empty list is a coherent choice; the hint says so.
    host.setRevivePrefs({ ...p, kinds: p.kinds.includes(k) ? p.kinds.filter((x) => x !== k) : [...p.kinds, k] });
  }
}

// All through host.setAttnPrefs (clamps, persists, repaints), so the preview replays at
// the new timing for free.
function applyAttnSetting(cmd: string) {
  const p = attnPrefs;
  if (cmd === "reset") { host.setAttnPrefs(ATTN_DEFAULTS); return; }
  if (cmd === "highlight") { host.setAttnPrefs({ ...p, highlight: !p.highlight }); return; }
  if (cmd === "clear") { host.setAttnPrefs({ ...p, clearOnOpen: !p.clearOnOpen }); return; }
  const [verb, a] = cmd.split(":");
  if (verb === "hl") host.setAttnPrefs({ ...p, highlightMs: p.highlightMs + Number(a) });
  else if (verb === "order") host.setAttnPrefs({ ...p, order: a as AttnOrder });
}
let attnHover: HTMLElement | null = null; // the preview row under the pointer; not persisted
// Restarting a CSS animation needs the class off, a forced layout, then on again (as applyFlash does).
function attnDemoReplay(el: HTMLElement) {
  el.classList.remove("lit");
  if (!attnPrefs.highlight) return;
  void el.offsetWidth;
  el.classList.add("lit");
}

// ---------- the sound control: a volume, a focus rule, and a row per event ----------
// Every button plays what it changes: nobody knows what a "Drop" is until they have heard one.
let soundPick: SoundEvent | null = null; // which row's tone strip is open; not persisted

function volStepper(v: number): string {
  return `<div class="set-font peekstep">
    <span class="peekstep-l">Volume</span>
    <button class="set-fbtn" data-setsound="vol:${-VOLUME_STEP}" ${v <= VOLUME_RANGE.min ? "disabled" : ""} aria-label="Quieter">−</button>
    <span class="set-fval mono">${v}%</span>
    <button class="set-fbtn" data-setsound="vol:${VOLUME_STEP}" ${v >= VOLUME_RANGE.max ? "disabled" : ""} aria-label="Louder">+</button>
  </div>`;
}
// The tone name is a disclosure button, so ten tones × ten events stay out of sight until asked.
function soundRow(d: SoundEventDef): string {
  const cfg = soundPrefs.events[d.id];
  const open = soundPick === d.id;
  const tone = toneDef(cfg.tone);
  const strip = open
    ? `<div class="chips sndtones">${TONES.map((t) =>
        `<button class="chip-opt ${t.id === cfg.tone ? "on" : ""}" data-setsound="tone:${d.id}:${t.id}" title="${esc(t.hint)}">${esc(t.label)}</button>`).join("")}</div>`
    : "";
  return `<div class="sndev${cfg.on ? "" : " off"}">
    <div class="sndev-h">
      <span class="sndev-g">${setIcon(d.glyph)}</span>
      <div class="sndev-t"><div class="sndev-l">${esc(d.label)}</div><div class="sndev-s">${esc(d.hint)}</div></div>
      <button class="sndtone${open ? " on" : ""}" data-setsound="pick:${d.id}" aria-expanded="${open}">${esc(tone.label)}<span class="sndtone-c">${icon("chevronDown", "solo")}</span></button>
      <button class="sndplay" data-setsound="play:${d.id}" title="Play it" aria-label="Play ${esc(d.label)}">${icon("playSolid", "solo")}</button>
      <button class="sw${cfg.on ? " on" : ""}" data-setsound="ev:${d.id}" role="switch" aria-checked="${cfg.on}"></button>
    </div>${strip}
  </div>`;
}
const WHEN_SEGS: { value: SoundWhen; label: string }[] = [
  { value: "always", label: "Always" },
  { value: "away", label: "Only when Episko is in the background" },
];
function renderSoundControl(): string {
  const p = soundPrefs;
  return `<div class="sndbox${p.enabled ? "" : " off"}">
    <div class="peekrow">
      ${volStepper(p.volume)}
      <button class="set-freset" data-setsound="reset" ${isDefaultSoundPrefs(p) ? "disabled" : ""}>Reset</button>
    </div>
    <div class="sndwhen">
      <div class="peekstep-l">Play</div>
      <div class="chips">${WHEN_SEGS.map((w) =>
        `<button class="chip-opt ${p.when === w.value ? "on" : ""}" data-setsound="when:${w.value}">${esc(w.label)}</button>`).join("")}</div>
    </div>
    <div class="sndlist">${SOUND_EVENTS.map(soundRow).join("")}</div>
    <div class="peekhint">${p.enabled
      ? "The last three start switched off: they fire on routine activity, or on something you did yourself. Turning everything on is exactly how a set of alerts becomes background noise you stop hearing, which costs you the permission chime too."
      : "Sounds are off, so nothing below fires by itself. The rows keep what you picked, and the play button still plays, since auditioning is how you decide whether to switch them back on."}</div>
  </div>`;
}

// ---------- the shortcut picker: a row per action, recording a real keypress ----------
// The recorder takes the chord itself through ./keys' `comboOf`, the same normalisation
// the global handler matches with, so what you press and what fires cannot disagree.
let keyRec: KeyAction | null = null; // the armed row; not persisted
// Both of main.ts's global keydown handlers stand down while armed: the `reveal` capture
// listener was registered earlier and so runs before ours; the bubbling dispatcher would
// still see a press this recorder lets through (a bare modifier, an unbindable key).
export function keyRecording() { return keyRec !== null; }

// Reads `keyPrefs.binds` directly, the one allowed exception to `activeBind`: this window
// edits the stored chords, so with the master switch off it must still show them.
function keyChordHtml(id: KeyAction): string {
  const keys = comboKeys(keyPrefs.binds[id], IS_MAC);
  if (!keys.length) return `<span class="kb-none">Off</span>`;
  return keys.map((k) => `<kbd>${keyCap(esc(k))}</kbd>`).join("");
}
function keyRow(id: KeyAction): string {
  const d = keyActionDef(id);
  const rec = keyRec === id;
  const dflt = isDefaultBind(keyPrefs.binds, id, IS_MAC);
  const bound = !!keyPrefs.binds[id];
  // ./keys never reads the platform and knows no file manager; the footer completes it the same way.
  const label = id === "reveal" ? `${d.label} in ${FILE_MANAGER}` : d.label;
  // ⊘ and "turn off", not ✕ and "clear": a state rather than a deletion, and ⟲ puts it back.
  return `<div class="kbrow${rec ? " rec" : ""}${bound ? "" : " off"}">
    <div class="kb-t"><div class="kb-l">${esc(label)}</div>${d.hint ? `<div class="kb-s">${esc(d.hint)}</div>` : ""}</div>
    <button class="kb-chord${rec ? " rec" : ""}" data-setkey="rec:${id}" aria-label="Change the shortcut for ${esc(d.label)}">${
      rec ? `<span class="kb-rec">Press a chord<i>esc</i></span>` : keyChordHtml(id)}</button>
    <button class="kb-x" data-setkey="clear:${id}" title="Turn this one shortcut off; reset puts it back"
      aria-label="Turn off ${esc(d.label)}" ${bound ? "" : "disabled"}>${icon("ban", "solo")}</button>
    <button class="kb-x" data-setkey="reset:${id}" title="Back to ${esc(comboText(defaultKeyBinds(IS_MAC)[id], IS_MAC))}"
      aria-label="Reset ${esc(d.label)}" ${dflt ? "disabled" : ""}>${icon("rotateCcw", "solo")}</button>
  </div>`;
}
function renderKeysControl(): string {
  const groups = KEY_GROUPS.map((g) =>
    `<div class="kbgroup"><div class="kb-gh">${esc(g.label)}</div>${g.actions.map(keyRow).join("")}</div>`
  ).join("");
  // Named rather than counted, and switched-off rows kept apart from rebound ones: which
  // shortcuts will not fire is the one state worth confirming at a glance.
  const touched = KEY_GROUPS.flatMap((g) => g.actions).filter((id) => !isDefaultBind(keyPrefs.binds, id, IS_MAC));
  const names = (l: KeyAction[]) => l.map((id) => keyActionDef(id).label).join(", ");
  const offRows = touched.filter((id) => !keyPrefs.binds[id]);
  const rebound = touched.filter((id) => keyPrefs.binds[id]);
  const on = keyPrefs.enabled;
  // With the switch off, the only thing worth saying is that the chords are kept.
  const summary = !on
    ? "Switched off. Nothing below fires, and your chords are kept."
    : [offRows.length ? `Off: ${names(offRows)}` : "", rebound.length ? `Changed: ${names(rebound)}` : ""]
        .filter(Boolean).join(" · ") || "Every shortcut is at its default";
  return `<div class="kbbox${on ? "" : " off"}">
    <div class="peekrow kb-top">
      <span class="peekstep-l">${esc(summary)}</span>
      <button class="set-freset" data-setkey="resetall" ${isDefaultKeyPrefs(keyPrefs, IS_MAC) ? "disabled" : ""}>Reset all</button>
    </div>
    ${groups}
    <div class="peekhint">${on
      ? "Esc and a terminal's copy/paste aren't listed; they belong to whatever is open."
      : "Esc and a terminal's copy/paste still work. Rows can still be set; they just won't fire."}</div>
  </div>`;
}

/** A press in the shortcut picker. Recording is armed here and captured below. */
function applyKeySetting(cmd: string) {
  if (cmd === "resetall") { stopKeyRec(); host.setKeyPrefs(defaultKeyPrefs(IS_MAC)); return; }
  if (cmd === "toggle") {
    // Disarm first: a row still recording would bind into a layer no longer listening.
    stopKeyRec();
    const enabled = !keyPrefs.enabled;
    host.setKeyPrefs({ ...keyPrefs, enabled });
    toast(enabled ? "Shortcuts on" : "Shortcuts off. Your chords are kept");
    return;
  }
  const [verb, id] = cmd.split(":") as [string, KeyAction];
  if (verb === "rec") {
    // Clicking the armed row again disarms it, so the recorder is never a trap.
    if (keyRec === id) { stopKeyRec(); renderSettings(); return; }
    keyRec = id;
    window.addEventListener("keydown", recordKey, true);
    renderSettings();
    return;
  }
  stopKeyRec();
  if (verb === "clear") host.setKeyPrefs({ ...keyPrefs, binds: unbindKey(keyPrefs.binds, id) });
  else if (verb === "reset") host.setKeyPrefs({ ...keyPrefs, binds: resetKey(keyPrefs.binds, id, IS_MAC) });
}
function stopKeyRec() {
  if (keyRec === null) return;
  keyRec = null;
  window.removeEventListener("keydown", recordKey, true);
}
// Swallows every press while armed (a chord that also reached the app would fire the
// shortcut it is replacing), except a bare modifier: the chord is still being assembled.
function recordKey(e: KeyboardEvent) {
  const id = keyRec;
  if (id === null) return;
  // Esc before normalisation: ./keys refuses to bind a named key, so `comboOf` returns
  // null for it and the only way out of a recording would stay armed forever.
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stopKeyRec(); renderSettings(); return; }
  const c = comboOf(e, { digits: id === "sessionSwitch", mac: IS_MAC });
  if (!c) return; // a lone ⌘/⇧/⌥ held down, or a key this layer won't bind: keep waiting
  e.preventDefault();
  e.stopPropagation();
  if (!bindableCombo(c)) {
    // Refused rather than stored: a bare letter bound app-wide also breaks typing it (see bindableCombo).
    toast(`${comboText(c, IS_MAC)} needs ${IS_MAC ? "⌘ or ⌥" : "Ctrl or Alt"}`);
    return;
  }
  stopKeyRec();
  const { binds, took } = bindKey(keyPrefs.binds, id, c);
  host.setKeyPrefs({ ...keyPrefs, binds });
  // Say who lost it: nobody watches a row they weren't looking at.
  if (took.length) toast(`${comboText(c, IS_MAC)} taken from ${took.map((t) => keyActionDef(t).label).join(", ")}`);
  else toast(`${keyActionDef(id).label} → ${comboText(c, IS_MAC)}`);
}

// ---- Settings > Appearance: the OSC title scrub ---------------------------------
// ./format parses the field and owns every rule; everything here is readout — what it
// understood, and the rule run on a title you can recognise.

type TitleSample = { raw: string; ctx: { title: string; workdir: string; project: string } };

// What the preview runs the rule against, latched while the panel is up: which session
// the rule "currently changes" depends on what you have typed, so re-picking per keystroke
// would swap the example out mid-word. The canned fallback is deliberately not latched —
// its job is to carry the character you just typed.
let heldSample: TitleSample | null = null;
function titleSample(prefs: TitlePrefs): TitleSample {
  if (heldSample) return heldSample;
  let any: TitleSample | null = null;
  for (const sess of sessions.values()) {
    if (!sess.rawTitle) continue;
    const one = { raw: sess.rawTitle, ctx: sess };
    // The pane worth showing is one the rule currently *changes*. `.trim()` is the
    // do-nothing baseline: cleanTitle trims either way, so comparing against the raw
    // string would call every title with a leading space "changed".
    if (cleanTitle(sess.rawTitle, sess, prefs) !== sess.rawTitle.trim()) return (heldSample = one);
    any ||= one;
  }
  if (any) return (heldSample = any);
  const first = titleExtra(prefs.extra)[0];
  return {
    raw: `${first ? String.fromCodePoint(first[0]) : "✳"} Fixing the parser`,
    ctx: { title: "", workdir: "/w/app", project: "app" },
  };
}

// One chip per parsed token. The codepoint count on a range is the honest part —
// `⠀-⣿` is three characters to type and 256 to strip.
function titleChips(extra: string): string {
  const toks = titleExtra(extra);
  if (!toks.length) {
    return `<div class="tnone">${esc(extra.trim()
      ? "Nothing usable in there yet."
      : "Nothing added — the built-in table only.")}</div>`;
  }
  return `<div class="chips">${toks.map(([a, b]) => {
    const ch = (c: number) => `<span class="mono">${esc(String.fromCodePoint(c))}</span>`;
    return a === b
      ? `<span class="tchip">${ch(a)}</span>`
      : `<span class="tchip">${ch(a)}–${ch(b)}<span class="tchip-n">${b - a + 1}</span></span>`;
  }).join("")}</div>`;
}

function renderTitleControl(): string {
  const p = titlePrefs;
  heldSample = null; // a fresh paint re-picks
  const { raw, ctx } = titleSample(p);
  const out = cleanTitle(raw, ctx, p);
  return `<div class="titlebox${p.scrub ? "" : " off"}">
    <label class="tlabel" for="titleExtra">Extra characters to strip</label>
    <input id="titleExtra" class="tfield mono" type="text" spellcheck="false" autocomplete="off"
      maxlength="${TITLE_EXTRA_MAX}" data-titleextra
      placeholder="◐-◗ ◴-◷ ✦✧"
      value="${escAttr(p.extra)}"
      aria-describedby="titleParsed">
    <div class="thint">Single characters, or <span class="mono">a-b</span> for a range. Only ever
      <em>added</em> to the built-in table, never taken from it.</div>
    <div id="titleParsed" class="tparsed">${titleChips(p.extra)}</div>
    ${titlePreviewHtml(raw, out)}
    <div class="trow-end"><button class="set-freset" data-settitle="reset"
      ${p.extra ? "" : "disabled"}>Clear</button></div>
  </div>`;
}

// Split out because the keystroke handler repaints only this row — rebuilding the
// whole control would take the <input> with it.
function titlePreviewHtml(raw: string, out: string): string {
  return `<div class="tprev" id="titlePrev">
    <div class="tprev-r"><span class="tprev-k">Sent</span><span class="tprev-v mono">${esc(raw)}</span></div>
    <div class="tprev-r"><span class="tprev-k">Shown</span><span class="tprev-v mono${out ? "" : " tprev-empty"}">${
      esc(out) || "— the folder name, so the row shows nothing extra"}</span></div>
  </div>`;
}

// One row shape for every kind: text left (the label, one sentence, the folded why), the
// control right, and under it whatever the control folds (a panel, a preview, the cards).
function renderSetControl(c: SetControl, hit: SearchHit | null, words: string[]): string {
  if (c.kind === "note") {
    return `<div class="set-note"><div class="set-glabel">${highlight(c.label, words)}</div><div class="set-hint">${highlight(c.hint, words)}</div></div>`;
  }
  const id = rowId(c);
  const open = openPanels.has(id) || (hit?.lines.length ?? 0) > 0;
  const fold = (label: string) =>
    `<button class="set-fold${open ? " on" : ""}" data-setfold="${id}" aria-expanded="${open}">${esc(label)}<span class="set-foldc">${icon("chevronDown", "solo")}</span></button>`;
  const sw = (on: boolean, attr: string) => `<button class="sw${on ? " on" : ""}" ${attr} role="switch" aria-checked="${on}"></button>`;
  let ctl = "", panel = "", note = "", always = false;
  switch (c.kind) {
    case "peek": ctl = sw(peekPrefs.enabled, `data-setpeek="toggle"`) + fold(c.summary!()); panel = renderPeekControl(); break;
    case "attn": ctl = sw(attnPrefs.highlight, `data-setattn="highlight"`) + fold(c.summary!()); panel = renderAttnControl(); break;
    case "title": ctl = sw(titlePrefs.scrub, `data-settitle="toggle"`) + fold(c.summary!()); panel = renderTitleControl(); break;
    case "revive": ctl = sw(revivePrefs.enabled, `data-setrevive="toggle"`) + fold(c.summary!()); panel = renderReviveControl(); break;
    case "sound": ctl = sw(soundPrefs.enabled, `data-setsound="toggle"`) + fold(c.summary!()); panel = renderSoundControl(); break;
    case "keys": ctl = sw(keyPrefs.enabled, `data-setkey="toggle"`) + fold(c.summary!()); panel = renderKeysControl(); break;
    case "guide": ctl = fold(c.summary!()); panel = renderGuideControl(); break;
    case "accounts": {
      ctl = `<span class="set-nil">${esc(c.summary!())}</span>`;
      const now = Date.now();
      const ready = (l: string) => acctReady(l, acctChecks[l], foundTokens);
      const next = pickAcct(claudeAccts, (l) => acctReading(TOKEN_ID + l), now, undefined, ready);
      panel = accountsPanelHtml({
        rows: claudeAccts.map((acct) => {
          const reading = acctReading(TOKEN_ID + acct.label);
          const missing = !!foundTokens && !foundTokens.includes(acct.label);
          return { acct, reading, full: acctFull(reading, now), check: acctChecks[acct.label], next: next?.label === acct.label,
            blocked: missing ? "no token" : ready(acct.label) ? undefined : "check failed" };
        }),
        found: (foundTokens ?? []).filter((f) => !claudeAccts.some((a) => a.label === f)),
        login: loginAcct ? accountName(loginAcct) : null, draft: acctDraft, external: termEngine !== "embedded", now,
      });
      always = true;
      break;
    }
    case "maintTokens": {
      ctl = `<span class="set-nil">${esc(c.summary!())}</span>`;
      const mine = (maintTokens ?? []).filter((x) => x.kind === c.token.id);
      panel = maintTokensHtml({ def: c.token, listed: maintTokens !== null, draft: tokDraftOf(c.token), now: Date.now(), sends: tokenSends(c.token.label),
        rows: mine.map((x) => ({ host: x.host, check: maintTokenChecks[`${x.kind}@${x.host}`] })) });
      always = true;
      break;
    }
    case "eskCodex":
      ctl = fold(c.summary!());
      panel = codexPanelHtml(cxDraft);
      break;
    case "eskApis": {
      ctl = `<span class="set-nil">${esc(c.summary!())}</span>`;
      const inUse = episkoBackend();
      panel = apisPanelHtml({ listed: apiKeys !== null, draft: apiDraft, now: Date.now(),
        rows: episkoApis.map((entry) => ({ entry, keyed: !!apiKeys?.includes(entry.id), test: apiTests[entry.id],
          chosen: inUse?.kind === "api" && inUse.entryId === entry.id })) });
      always = true;
      break;
    }
    case "forges":
      ctl = `<span class="set-nil">${esc(c.summary!())}</span>`;
      panel = forgesPanelHtml({ hosts: forgeHosts, checks: forgeChecks, draft: forgeDraft, busy: forgeBusy, err: forgeErr, listErr: forgeHostsErr });
      always = true;
      break;
    case "network":
      ctl = `<span class="set-nil${proxyStatus?.error ? " set-nil-bad" : ""}">${esc(c.summary!())}</span>`;
      panel = networkPanelHtml({ st: proxyStatus, draft: netFields(), dirty: netDirty(), busy: netBusy, err: netErr, probes: netProbes });
      always = true;
      break;
    case "sync":
      ctl = `<span class="set-nil">${esc(c.summary!())}</span>`;
      panel = syncPanelHtml({
        st: syncStatus, h: syncHealthNow(), draft: syncDraft, busy: syncBusy, err: syncErr, prefsArrived,
        users: devicesByUser(syncDevices, syncStatus.user, syncStatus.device), online: onlineDevices(),
        activity: syncActivity, pending: Object.values(syncPending), excluded: syncExcluded, invite: syncInvite,
        nameOf: (d) => deviceName(syncDevices, d, syncStatus.device),
        projects: syncStatus.configured ? syncProjects() : [], now: Date.now(), handoff: serverHandoff,
        memory: { on: memorySyncOn(), server: serverMemory },
      });
      always = true;
      break;
    case "wtpreview": ctl = fold(c.summary!()); panel = renderWtPreview(c.active()); break;
    case "font":
      ctl = `<div class="set-font">
        <button class="set-fbtn" data-setfont="-0.5" title="Smaller" aria-label="Smaller">−</button>
        <span class="set-fval mono">${termFontSize}px</span>
        <button class="set-fbtn" data-setfont="0.5" title="Larger" aria-label="Larger">+</button></div>`;
      break;
    case "toggle": {
      const on = c.on();
      const cad = c.cadence;
      const disabled = c.disabled?.() ?? false;
      ctl = (c.preview ? fold(c.previewLabel ?? "preview") : "")
        + `<button class="sw${on ? " on" : ""}" data-set="${c.set}" data-val="${on ? "0" : "1"}" role="switch" aria-checked="${on}"${disabled ? " disabled" : ""}></button>`
        // Dimmed rather than disabled while the switch is off: the stored choice is still there.
        + (cad ? `<span class="set-cad${on ? "" : " off"}"><span class="set-cadl">${esc(cad.label)}</span>`
          + `${segInline({ set: cad.set, label: `${c.label} · ${cad.label}` }, cad.segs(), cad.active())}</span>` : "");
      if (c.note) note = c.note();
      if (c.preview && open) panel = c.preview();
      break;
    }
    case "action":
      // An action's preview is its answer (the grant held, the checks found): never folded.
      ctl = `<button class="set-abtn${c.danger ? " danger" : ""}" data-set="${c.set}" data-val="1">${esc(c.btn)}</button>`;
      if (c.preview) { panel = c.preview(); always = true; }
      break;
    case "multi": {
      const on = c.on();
      const segs = c.segs();
      // An empty list is not a picker: a fold opening on one sentence reads as a control that
      // does nothing, so the sentence goes on the row and the button that opened it goes.
      if (!segs.length) { ctl = `<span class="set-nil">${esc(c.summary?.() ?? "none")}</span>`; note = c.empty || "Nothing here yet."; break; }
      ctl = fold(c.summary?.() ?? String(on.length));
      panel = `<div class="chips">${segs.map((s) =>
        `<button class="chip-opt ${on.includes(s.value) ? "on" : ""}" data-set="${c.set}" data-val="${escAttr(s.value)}" title="${escAttr(s.sub || s.label)}">`
        + `${s.logo ? `<span class="chip-logo">${s.logo}</span>` : s.glyph ? `<span class="seg-glyph">${setIcon(s.glyph)}</span>` : ""}${esc(s.label)}</button>`).join("")}</div>`;
      break;
    }
    case "switches":
      ctl = fold(c.summary?.() ?? "");
      panel = `<div class="sndlist set-sws">${c.items().map((it) => `<div class="sndev${it.idle ? " off" : ""}"><div class="sndev-h">`
        + `${it.logo ? `<span class="sndev-g set-swlogo">${it.logo}</span>` : ""}`
        + `<div class="sndev-t"><div class="sndev-l">${highlight(it.label, words)}</div><div class="sndev-s">${esc(it.sub)}</div>`
        + `${it.idle ? `<div class="sndev-s set-swidle">${esc(it.idle)}</div>` : ""}</div>`
        + (it.chips ? swChips(c.set, it) : sw(it.on, `data-set="${c.set}" data-val="${escAttr(it.value)}" aria-label="${escAttr(it.label)}"`))
        + `</div></div>`).join("")}</div>`;
      break;
    case "seg": {
      const active = c.active();
      const segs = c.segs();
      // A picker with a logo keeps its cards (the agent); everything else is one row of buttons.
      if (segs.some((s) => s.logo)) { ctl = fold(segs.find((s) => s.value === active)?.label ?? active); panel = segCards(c.set, segs, active); }
      else ctl = segInline(c, segs, active);
      break;
    }
  }
  const chg = isChanged(c);
  const reset = chg && c.reset ? `<button class="set-reset" data-setreset="${id}" title="Back to the default" aria-label="Reset ${escAttr(c.label)}">${icon("rotateCcw", "solo")}</button>` : "";
  const why = c.more ? `<button class="set-why" data-setwhy="${id}" aria-expanded="${openWhy.has(id)}">why</button>` : "";
  const pick = rowPicker(c);
  const cur = pick?.segs().find((s) => s.value === pick.active())?.sub;
  // A cadence's line describes what the switch above it is not doing: dimmed with the picker.
  const curOff = c.kind === "toggle" && !c.on();
  const seen = new Set<string>();
  const matched = hit?.why.filter((w) => { const k = w.word + (w.line ?? w.field); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 3) ?? [];
  const showPanel = !!panel && (always || open);
  return `<div class="set-row${chg ? " set-chg" : ""}${c.dim?.() ? " set-dim" : ""}${open ? " set-open" : ""}${openWhy.has(id) ? " set-why-open" : ""}" data-setrow="${id}">
    <div class="set-inline"><div class="set-itxt">
      <div class="set-glabel">${highlight(c.label, words)}${isNew(c) ? `<span class="set-tag set-tag-new">new</span>` : ""}</div>
      ${c.hint ? `<div class="set-hint">${highlight(c.hint, words)}${why}</div>` : ""}
      ${cur ? `<div class="set-cur${curOff ? " off" : ""}">${esc(cur)}</div>` : ""}
      ${note ? `<div class="set-empty">${esc(note)}</div>` : ""}
      ${elsewhereHtml(c.elsewhere?.() ?? [])}
      ${c.more ? `<div class="set-more">${highlight(c.more, words)}</div>` : ""}
      ${matched.length ? `<div class="set-matched">matched ${matched.map((w) => `“<b>${esc(w.word)}</b>” · ${esc(w.line ?? w.field)}`).join(" · ")}</div>` : ""}
    </div><div class="set-ctl">${reset}${ctl}</div></div>
    ${showPanel ? `<div class="set-panel">${panel}</div>` : ""}</div>`;
}
// Without it a global change that one project ignores looks like a setting that does nothing.
function elsewhereHtml(keys: string[]): string {
  if (!keys.length) return "";
  const link = (k: string) => `<button data-setproj="${escAttr(k)}" title="Open ${escAttr(basename(k))}'s settings">${esc(basename(k))}</button>`;
  const named = keys.slice(0, 3).map(link).join(", ") + (keys.length > 3 ? ` and ${keys.length - 3} more` : "");
  return `<div class="set-ovr">${keys.length === 1 ? `${named} decides this for itself` : `${keys.length} projects decide this for themselves: ${named}`}</div>`;
}
function segInline(c: { set: string; label: string }, segs: SetSeg[], active: string): string {
  return `<div class="set-seg" role="radiogroup" aria-label="${escAttr(c.label)}">${segs.map((s) =>
    `<button class="set-segb${s.value === active ? " on" : ""}" data-set="${c.set}" data-val="${escAttr(s.value)}" title="${escAttr(s.sub ?? s.label)}" aria-pressed="${s.value === active}">${esc(s.label)}</button>`).join("")}</div>`;
}
function segCards(set: string, segs: SetSeg[], active: string): string {
  return `<div class="seg">${segs.map((s) =>
    `<button class="seg-opt ${s.value === active ? "on" : ""}" data-set="${set}" data-val="${escAttr(s.value)}">`
    + `<span class="seg-top">${s.logo ? `<span class="seg-glyph agent-logo" aria-hidden="true">${s.logo}</span>` : s.glyph ? `<span class="seg-glyph${[...s.glyph].length === 2 ? " seg-mono" : ""}">${setIcon(s.glyph)}</span>` : ""}<span class="seg-l">${esc(s.label)}</span><span class="seg-check">${icon("check", "solo")}</span></span>`
    + `${s.sub ? `<span class="seg-s">${esc(s.sub)}</span>` : ""}</button>`).join("")}</div>`;
}

// ---- Settings > Diagnostics: the growth series, drawn ----
// The verdict is always shown, the table only when it has rows. Each row spells its kind:
// a `level` reading high is information, a `growth` reading high is a suspect. Only the
// flagged rows are coloured, so the one that misbehaves stays easy to find.
function vitalsPreview(): string {
  const d = host.vitalsDrift();
  const verdict = driftVerdict(vitalsPrefs, d);
  const bad = new Set(leakSuspects(d).map((r) => r.id));
  const cls = bad.size ? "sv-warn" : "";
  const head = `<div class="set-vitals"><div class="sv-verdict ${cls}">${esc(verdict)}</div>`;
  if (!d) return `${head}</div>`;
  const rows = d.rows.map((r) => {
    const def = VITALS.find((v) => v.id === r.id);
    // A rate is a running total: only the per-hour column says anything, so the other two are blanked.
    const rate = r.kind === "rate";
    const sign = r.delta > 0 ? "+" : "";
    return `<tr class="${bad.has(r.id) ? "sv-bad" : ""}" title="${escAttr(def?.hint ?? "")}">`
      + `<td>${esc(r.label)}<span class="sv-kind">${r.kind}</span></td>`
      + `<td class="mono">${rate ? "–" : r.last.toLocaleString()}</td>`
      + `<td class="mono">${rate ? "–" : `${sign}${r.delta.toLocaleString()}`}</td>`
      + `<td class="mono">${sign}${fmtPerHour(r.perHour)}</td></tr>`;
  }).join("");
  return `${head}<table class="sv-tbl"><thead><tr><th>Counter</th><th>Now</th><th>Change</th><th>Per hour</th></tr></thead>`
    + `<tbody>${rows}</tbody></table>`
    + `<div class="sv-foot">${d.samples} samples over ${esc(fmtSpanShort(d.spanMs))} · the full series is in episko.log, one line per sample behind <span class="mono">vitals</span></div></div>`;
}

// ---- Settings > Privacy: what macOS was asked, and by what ----
// `by` is the binary that actually reached, the one fact the dialog itself never shows.
export interface PrivacyAsk { at: string; service: string; by: string }

// `null` is "not looked yet", which is not "no". Both readings arrive from the host and
// repaint; neither is stored, since either can be false by the time you read it again.
let fdaHeld: boolean | null = null;
let asks: PrivacyAsk[] | null = null;
let scanning = false;

/** Re-probe on open: a grant given in System Settings lands while this window is shut. */
export function refreshAccess() {
  if (!IS_MAC) return;
  void host.fullDiskAccess().then((ok) => { fdaHeld = ok; renderSettings(); });
}

// `gen` moves on every probe and toggle, so an answer that predates either is dropped.
interface PluginRowState { installed: boolean | null; busy: boolean; verb: string; err: string | null; gen: number }
const pluginStates = new Map<string, PluginRowState>();
const pluginState = (id: string): PluginRowState => {
  let st = pluginStates.get(id);
  if (!st) pluginStates.set(id, st = { installed: null, busy: false, verb: "", err: null, gen: 0 });
  return st;
};

export function refreshProviderPlugins() {
  for (const p of installedPluginProviders(installedAgents())) {
    const st = pluginState(p.id);
    if (st.busy) continue;
    const gen = ++st.gen;
    void p.plugin.status()
      .then((on) => { if (st.gen === gen) { st.installed = on; st.err = null; } })
      .catch((e) => { if (st.gen === gen) st.err = String(e); })
      .finally(() => { if (settingsOpen()) renderSettings(); });
  }
}

function providerPluginControls(): SetControl[] {
  return installedPluginProviders(installedAgents()).map((p): SetControl => {
    const st = pluginState(p.id);
    return {
      kind: "toggle", id: `plugin:${p.id}`, set: `plugin:${p.id}`,
      label: p.plugin.label, hint: p.plugin.hint, more: p.plugin.more, aliases: p.plugin.aliases,
      on: () => st.installed === true,
      disabled: () => st.busy || (st.installed === null && !st.err),
      note: () => st.busy ? st.verb : st.err ? st.err : st.installed === null ? "Checking\u2026" : "",
    };
  });
}

function toggleProviderPlugin(id: string, want: boolean) {
  const adapter = providerAdapter(id);
  if (!adapter?.plugin) return;
  const st = pluginState(id);
  if (st.busy) return;
  st.gen++; st.busy = true; st.verb = want ? "Installing\u2026" : "Removing\u2026"; st.err = null;
  renderSettings();
  const op = want ? adapter.plugin.install() : adapter.plugin.uninstall();
  void op
    .then(async () => {
      st.installed = want;
      await host.refreshAgents();
      toast(want
        ? `${adapter.plugin!.label} installed — new sessions will report tools and files`
        : `${adapter.plugin!.label} removed`);
    })
    .catch((e) => {
      st.err = String(e);
      toast(String(e));
    })
    .finally(() => {
      st.busy = false; st.verb = "";
      if (settingsOpen()) renderSettings();
    });
}

function fdaPreview(): string {
  const txt = fdaHeld === null
    ? "Checking\u2026"
    : fdaHeld
      ? "Episko holds full disk access, so these dialogs stay quiet \u2014 for it and for everything it launches."
      : "Episko does not hold full disk access. Nothing is broken: a session denied one of these gets a refusal on a folder it had no business in.";
  return `<div class="set-vitals"><div class="sv-verdict">${esc(txt)}</div></div>`;
}

function asksPreview(): string {
  const head = `<div class="set-vitals"><div class="sv-verdict">`;
  if (scanning) return `${head}Reading the log\u2026</div></div>`;
  if (!asks) return `${head}Nothing read yet. The scan covers the last 24 hours and takes a few seconds.</div></div>`;
  if (!asks.length) return `${head}Nothing asked in Episko's name in the last 24 hours.</div></div>`;
  const rows = asks.slice(0, 12).map((a) =>
    `<tr><td class="mono">${esc(a.at.slice(5, 16))}</td><td>${esc(tccLabel(a.service))}</td>`
    + `<td class="mono" title="${escAttr(a.by)}">${esc(basename(a.by))}</td></tr>`).join("");
  const more = asks.length > 12 ? ` \u00b7 ${asks.length - 12} older not shown` : "";
  return `${head}${asks.length} check${asks.length === 1 ? "" : "s"} in the last 24 hours${more}</div>`
    + `<table class="sv-tbl"><thead><tr><th>When</th><th>Checked</th><th>By</th></tr></thead><tbody>${rows}</tbody></table>`
    + `<div class="sv-foot">The <b>By</b> column is the binary that actually reached \u2014 an agent, something it ran, or Episko itself.</div></div>`;
}

// ---- Settings › Sync ----
// The form's text survives a repaint here, not in the DOM: a status change repaints the panel.
const syncDraft: SyncDraft = { url: "", code: "", user: "", label: "", headers: "" };
let syncBusy = false, syncErr: string | null = null;

function applySyncSetting(verb: string) {
  if (verb === "pair" || verb === "headers") {
    if (syncBusy) return;
    const h = parseHeaders(syncDraft.headers);
    if (h.error) { syncErr = h.error; renderSettings(); return; }
    syncBusy = true; syncErr = null; renderSettings();
    const done = verb === "pair"
      ? host.syncPair(syncDraft.url, syncDraft.code, syncDraft.label, syncDraft.user, h.headers).then(() => { syncDraft.code = ""; toast("Paired; this machine now syncs"); })
      : host.syncSetHeaders(h.headers).then(() => toast(h.headers.length ? "Headers saved; reconnecting" : "No extra headers; reconnecting"));
    done
      .then(() => { syncDraft.headers = ""; })
      .catch((e) => { syncErr = String(e); })
      .finally(() => { syncBusy = false; renderSettings(); });
  } else if (verb === "forget") {
    void ask("This machine stops syncing and forgets its token. Everything it holds stays here.\n\nThe server keeps what it was sent.",
      { title: "Forget this machine?", kind: "warning", okLabel: "Forget" })
      .then((ok) => { if (ok) return host.syncForget().then(() => renderSettings()); });
  } else if (verb === "noheaders") {
    host.syncSetHeaders([]).then(() => toast("Extra headers removed; reconnecting")).catch((e) => { syncErr = String(e); })
      .finally(() => renderSettings());
  } else if (verb === "reconnect") host.syncReconnect();
  else if (verb === "reload") void host.reloadUi();
  else if (verb === "review") host.syncReview();
  else if (verb === "invite") requestInvite();
  else if (verb.startsWith("memory|")) { setMemorySync(verb === "memory|1"); renderSettings(); }
  else if (verb.startsWith("excl|")) {
    const [, key, keep] = verb.split("|");
    setExcluded(key, keep === "1");
    renderSettings();
  }
}

// Settings › Accounts. The token field is write-only: emptied once saved, never filled back in.
const acctDraft = { name: "", token: "" };
function acctSummary(): string {
  const on = claudeAccts.filter((a) => a.on).map((a) => a.label);
  return on.length ? `${on.join(", then ")}, then your login` : "Your login only";
}
function applyAcctSetting(verb: string) {
  const [v, label = ""] = verb.split("|");
  if (v === "up" || v === "down") host.saveClaudeAccts(moveAcct(claudeAccts, label, v === "up" ? -1 : 1));
  else if (v === "toggle") host.saveClaudeAccts(toggleAcct(claudeAccts, label));
  else if (v === "add") { host.saveClaudeAccts(addAcct(claudeAccts, label)); void host.checkClaudeAcct(label); }
  else if (v === "check") void host.checkClaudeAcct(label);
  else if (v === "remove") void host.removeClaudeAcct(label);
  else if (v === "setup") {
    const name = acctDraft.name.trim();
    if (!validLabel(name)) { toast(name ? "A name may use letters, digits, dots, dashes and underscores" : "Name the account first"); return; }
    acctDraft.name = "";
    closeSettings(); // the shell it opens is on stage, under this dialog
    void host.setupClaudeToken(name);
  }
  else if (v === "paste") {
    void host.addClaudeToken(acctDraft.name.trim(), acctDraft.token.replace(/\s+/g, "")).then((ok) => {
      if (ok) { acctDraft.name = ""; acctDraft.token = ""; renderSettings(); }
    });
  }
}

// Maintenance's tokens: a draft per kind, its token field write-only as the accounts' is.
const tokDrafts: Record<string, { host: string; token: string }> = {};
const tokDraftOf = (t: TokenDef) => (tokDrafts[t.id] ??= { host: t.host, token: "" });
function tokSummary(kind: string): string {
  const hosts = (maintTokens ?? []).filter((x) => x.kind === kind).map((x) => x.host);
  return maintTokens === null ? "not listed yet" : hosts.length ? hosts.join(", ") : "none saved";
}
// Only ids the manifest still knows: a skipped source it dropped decides nothing.
const skippedSources = () => SOURCES.filter((s) => maintPrefs.off.includes(s.id));
const publicSources = () => SOURCES.filter((s) => s.cost === "public");
const askedPublic = () => publicSources().filter((s) => maintPrefs.public.includes(s.id));
const listOf = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] ?? "");
// Every host a project read here names, and any allowed one none does now, so a grant can still be taken back.
function hostSegs(): SetSeg[] {
  const named = deployHosts();
  return [...new Set([...named.keys(), ...maintPrefs.hosts])].sort().map((h) => {
    const by = named.get(h) ?? [];
    return { value: h, label: h, sub: by.length ? `Named by ${by.map(basename).join(", ")}` : "No project read here names it now" };
  });
}
function applyTokSetting(verb: string) {
  const [v, kind = "", slot = ""] = verb.split("|");
  const def = tokenKinds().find((t) => t.id === kind);
  if (!def) return;
  if (v === "check") void host.checkMaintToken(kind, slot);
  else if (v === "remove") void host.removeMaintToken(kind, slot);
  else if (v === "save") {
    const d = tokDraftOf(def), token = d.token.replace(/\s+/g, "");
    if (!d.host.trim() || !token) { toast(d.host.trim() ? "Paste the token first" : "Name the host the token is for"); return; }
    void host.addMaintToken(kind, d.host.trim(), token).then((ok) => {
      if (ok) { tokDrafts[kind] = { host: def.host, token: "" }; renderSettings(); }
    });
  }
}

// Settings › Model's APIs: one form for adding and editing (`id` "" is a new one), its key write-only.
const blankApi = (format: ApiFormat = "openai"): ApiDraft => ({ id: "", name: "", format, baseUrl: formatOf(format).base, quick: "", strong: "", context: "", key: "" });
let apiDraft: ApiDraft = blankApi();
let cxDraft: CodexModels = { ...episkoCodex };
// The stored choice, or Auto when it names an API since removed: that is what a job runs on.
function activeModel(): string {
  return episkoModel.startsWith(API_PREFIX) && !episkoApis.some((a) => API_PREFIX + a.id === episkoModel) ? "auto" : episkoModel;
}
function apiSummary(): string {
  const n = episkoApis.length;
  return `${n ? `${n} added` : "none added"} · Episko asks ${backendLabel(episkoBackend(), episkoApis)}`;
}
function applyEskSetting(verb: string) {
  const [v, arg = ""] = verb.split("|");
  if (v === "test") { void host.testEpiskoApi(arg); return; }
  if (v === "remove") { void host.removeEpiskoApi(arg).then(() => { if (apiDraft.id === arg) apiDraft = blankApi(); renderSettings(); }); return; }
  if (v === "cxsave") {
    const m = { quick: cxDraft.quick.trim(), strong: cxDraft.strong.trim() };
    const problem = codexProblem(m);
    if (problem) { toast(problem); return; }
    host.setEpiskoCodex(m);
    return;
  }
  if (v === "cancel") apiDraft = blankApi();
  else if (v === "edit") {
    const e = episkoApis.find((a) => a.id === arg);
    if (e) apiDraft = { ...e, context: e.context ? String(e.context) : "", key: "" };
  } else if (v === "fmt") {
    const f = FORMATS.find((x) => x.value === arg);
    // An address still at the other format's default follows the format; one typed by hand stays.
    if (f && (!apiDraft.baseUrl.trim() || FORMATS.some((x) => x.base === apiDraft.baseUrl.trim()))) apiDraft.baseUrl = f.base;
    if (f) apiDraft.format = f.value;
  } else if (v === "save") {
    const d = apiDraft, win = contextOf(d.context);
    const entry: ApiEntry = { id: d.id || newEntryId(episkoApis.map((a) => a.id)), name: d.name.trim(), format: d.format,
      baseUrl: d.baseUrl.trim(), quick: d.quick.trim(), strong: d.strong.trim(), ...(win.context ? { context: win.context } : {}) };
    const problem = entryProblem(entry) ?? win.problem;
    if (problem) { toast(problem); return; }
    void host.saveEpiskoApi(entry, d.key.replace(/\s+/g, "")).then((ok) => { if (ok) { apiDraft = blankApi(); renderSettings(); } });
    return;
  }
  renderSettings();
}

// Settings › Code hosts. The token field is write-only: emptied once saved, never filled back in.
let forgeDraft: ForgeDraft = { url: "", ssh: "", token: "" };
let forgeBusy = false, forgeErr: string | null = null;
const forgeChecks: Record<string, ForgeCheck> = {};

function saveForge(webUrl: string, sshHosts: string[], token?: string) {
  if (forgeBusy) return;
  forgeBusy = true; forgeErr = null; renderSettings();
  host.saveForge(webUrl, sshHosts, token)
    .then((h) => {
      if (!h) return;
      forgeDraft = { url: "", ssh: "", token: "" };
      forgeChecks[h.web_url] = { error: null };
      toast(h.login ? `Saved. Signed in as ${h.login}` : h.has_token ? "Saved" : "Saved without a token");
    })
    .catch((e) => { forgeErr = String(e); })
    .finally(() => { forgeBusy = false; renderSettings(); });
}

function applyForgeSetting(verb: string) {
  const at = verb.indexOf("|");
  const v = at < 0 ? verb : verb.slice(0, at), url = at < 0 ? "" : verb.slice(at + 1);
  const known = forgeHosts.find((h) => h.web_url === url);
  if (v === "save" || v === "page") {
    const web = webAddress(forgeDraft.url);
    if (!web) { forgeErr = "Write the host's web address first, such as https://codeberg.org"; renderSettings(); return; }
    if (v === "page") { host.openLink(tokenPage(web)); return; }
    saveForge(web, forgeDraft.ssh.split(/[\s,;]+/).filter(Boolean), forgeDraft.token.trim() || undefined);
  } else if (v === "notoken" && known) saveForge(url, known.ssh_hosts, "");
  else if (v === "edit" && known) {
    forgeDraft = { url, ssh: known.ssh_hosts.join(", "), token: "" };
    forgeErr = null;
    renderSettings();
    $("fg-token").focus();
  } else if (v === "check") {
    forgeChecks[url] = { busy: true, error: null };
    renderSettings();
    host.checkForge(url).then(() => { forgeChecks[url] = { error: null }; }, (e) => { forgeChecks[url] = { error: String(e) }; })
      .finally(renderSettings);
  } else if (v === "forget") {
    host.forgetForge(url).then((gone) => { if (gone) delete forgeChecks[url]; }).catch((e) => toast(String(e))).finally(renderSettings);
  }
}

// Settings › Network. Null while nothing was typed: the fields then show what is saved.
let netDraft: NetDraft | null = null;
let netBusy: "save" | "test" | null = null, netErr: string | null = null, netProbes: ProxyProbe[] | null = null;
const savedNet = (): NetDraft => ({ mode: proxyStatus?.mode ?? "env", url: proxyStatus?.url ?? "", bypass: proxyStatus?.bypass ?? "" });
const netFields = (): NetDraft => netDraft ?? savedNet();
function netDirty(): boolean {
  const s = savedNet(), d = netFields();
  return d.mode !== s.mode || d.mode === "manual" && (d.url !== s.url || d.bypass !== s.bypass);
}

function saveNet(d: NetDraft) {
  if (netBusy) return;
  netBusy = "save"; netErr = null; netProbes = null; renderSettings();
  host.saveProxy(d)
    .then(() => { netDraft = null; toast(sessions.size ? "Saved. Sessions already open keep the old setting" : "Saved"); })
    .catch((e) => { netErr = String(e); })
    .finally(() => { netBusy = null; renderSettings(); });
}

function applyNetSetting(verb: string) {
  if (verb.startsWith("mode|")) { netDraft = { ...netFields(), mode: verb === "mode|manual" ? "manual" : "env" }; netErr = null; renderSettings(); }
  else if (verb === "save") saveNet(netFields());
  else if (verb === "test") {
    if (netBusy) return;
    if (netDirty()) { toast("Save first: the test uses the saved setting"); return; }
    netBusy = "test"; netErr = null; netProbes = null; renderSettings();
    host.testProxy().then((p) => { netProbes = p; }).catch((e) => { netErr = String(e); })
      .finally(() => { netBusy = null; renderSettings(); });
  }
}

function syncProjects(): ProjectSyncRow[] {
  const keys = [...new Set([...projOrder.filter((e) => !isGroupToken(e)), ...FAVORITES.map((f) => f.path)])].filter(Boolean);
  return keys.map((key) => ({ key, name: basename(key), mode: shareModeOf(key) }));
}

/** A sync status change, repainted unless it would take a field out from under the caret. */
export function repaintSync() {
  if (!settingsOpen()) return;
  if ((document.activeElement as HTMLElement | null)?.closest?.("[data-syncfield]")) return;
  renderSettings();
}

function resetPrompts() {
  host.resetAppDataPrompts()
    .then(() => toast("macOS will ask again the next time a session reaches"))
    .catch((e) => toast(String(e)));
}

function scanAsks() {
  if (scanning) return;
  scanning = true;
  renderSettings();
  host.privacyAsks()
    .then((rows) => { asks = rows; })
    .catch((e) => { asks = []; toast(String(e)); })
    .finally(() => { scanning = false; renderSettings(); });
}

function applySetting(set: string, val: string) {
  if (set === "engine") host.setEngine(val as Engine);
  else if (set === "eskmodel") host.setEpiskoModel(val);
  else if (set === "termsplit") host.setTermSplit(val === "1");
  else if (set === "driftauto") host.setDriftAuto(val === "1");
  else if (set === "prlinks") host.setPrLinks(val === "1");
  else if (set === "shelvedtree") host.setShelvedTree(val === "1");
  else if (set === "daysums") host.setDashSummaries(val === "1");
  else if (set === "looseplace") host.setLoosePlace(val as LoosePlace);
  else if (set === "copychord") host.setCopyChord(val === "1");
  else if (set === "closeask") host.setCloseAskIdle(val === "1");
  else if (set === "panelow") host.setPaneLow(val === "1");
  else if (set === "quitkills") host.setQuitKills(val === "1");
  else if (set === "panekill") host.setPaneKill(paneKillMode(val));
  else if (set === "procwatch") host.setProcWatch(procWatchMode(val));
  else if (set === "cpucore") host.setCpuPerCore(val === "1");
  else if (set === "closepreview") host.setClosePreview(val === "1");
  else if (set === "sort") host.setSort(val as SortMode);
  else if (set === "channel") host.setUpdateChannel(val as Channel);
  else if (set.startsWith("permmode:")) host.setPermMode(set.slice("permmode:".length), val);
  else if (set === "agent") host.setDefaultAgent(val);
  else if (set === "wtgroup") host.setWtGroup(val as WtGroup);
  else if (set === "prov") {
    const p = val as Provider;
    const on = taskPrefs.providers.includes(p);
    // Never let every provider be switched off — an empty picker looks broken.
    if (on && taskPrefs.providers.length === 1) { toast("At least one provider has to stay on"); return; }
    taskPrefs.providers = on ? taskPrefs.providers.filter((x) => x !== p) : [...taskPrefs.providers, p];
    saveTaskPrefs();
  }
  else if (set === "introspect") { taskPrefs.introspect = val === "1"; saveTaskPrefs(); }
  else if (set === "taskatonce") { taskPrefs.atOnce = clampRunLimit(+val); saveTaskPrefs(); }
  else if (set === "taskcwd") { taskPrefs.cwd = val as TaskPrefs["cwd"]; saveTaskPrefs(); }
  else if (set === "dismiss") { taskPrefs.dismissMs = +val; saveTaskPrefs(); }
  else if (set === "taskattn") { taskPrefs.attention = val === "1"; saveTaskPrefs(); }
  // `foot:`, `fx:` and `perf:` prefixes: the ids belong to ./footprefs, ./motion and ./perf,
  // so adding one there means no edit here.
  else if (set.startsWith("foot:")) host.setFootSeg(set.slice(5) as FootSeg);
  else if (set.startsWith("bars:")) { if (isBarItem(val)) host.setBarButton(val); }
  else if (set === "rowctx") host.setRowPrefs(withCtx(rowPrefs, val as CtxShow));
  else if (set === "rowtag") { if (isRowCell(val)) host.setRowPrefs(toggleRowCell(rowPrefs, val)); }
  else if (set.startsWith("fx:")) host.setFx(set.slice(3) as VisualFx);
  else if (set === "cards") { if (isCardId(val)) host.setInspCard(val); }
  else if (set === "outline:lines") host.setOutlinePrefs({ ...outlinePrefs, lines: +val });
  else if (set === "outline:hover") host.setOutlinePrefs({ ...outlinePrefs, hover: val === "1" });
  else if (set === "md:on") host.setMdPrefs({ ...mdPrefs, enabled: val === "1" });
  else if (set === "md:width") host.setMdPrefs({ ...mdPrefs, width: val as MdWidth });
  else if (set === "md:size") host.setMdPrefs({ ...mdPrefs, size: val as MdSize });
  else if (set === "md:outline") host.setMdPrefs({ ...mdPrefs, outline: val === "1" });
  else if (set === "md:images") host.setMdPrefs({ ...mdPrefs, images: val === "1" });
  else if (set === "md:remote") host.setMdPrefs({ ...mdPrefs, remote: val === "1" });
  else if (set === "md:img") host.setMdPrefs({ ...mdPrefs, imgOpen: val === "1" });
  else if (set === "md:imgbg") host.setMdPrefs({ ...mdPrefs, imgBg: val as ImgBg });
  else if (set === "agenttools") host.setAgentTools(val === "1");
  else if (set === "spawn:on") host.setSpawnPrefs({ ...spawnPrefs, on: val === "1" });
  else if (set === "spawn:ask") host.setSpawnPrefs({ ...spawnPrefs, ask: val === "1" });
  else if (set === "spawn:depth") host.setSpawnPrefs({ ...spawnPrefs, depth: +val });
  else if (set === "fleetauto:rounds") host.setFleetAuto({ ...fleetAuto, rounds: +val });
  else if (set === "fleetauto:ship") host.setFleetAuto({ ...fleetAuto, ship: val as ShipLevel });
  else if (set === "fleetauto:tidy") host.setFleetAuto({ ...fleetAuto, tidy: val as Tidy });
  else if (set.startsWith("fleetauto:")) host.setFleetAuto({ ...fleetAuto, [set.slice(10)]: val === "1" });
  else if (set === "maint:on") host.setMaintOn(val === "1");
  else if (set === "maint:setup") { closeSettings(); host.openMaintSetup(); return; }
  else if (set === "maintpub") setMaintPublic(val, !maintPrefs.public.includes(val));
  else if (set === "maintread") setMaintOff(maintPrefs.off.includes(val) ? maintPrefs.off.filter((x) => x !== val) : [...maintPrefs.off, val]);
  else if (set === "mainthost") setMaintHost(val, !maintPrefs.hosts.includes(val));
  else if (set.startsWith("plugin:")) { toggleProviderPlugin(set.slice("plugin:".length), val === "1"); return; }
  else if (set === "fetch:on") host.setAutoFetchPrefs({ ...autoFetchPrefs, enabled: val === "1" });
  else if (set === "fetch:every") host.setAutoFetchPrefs({ ...autoFetchPrefs, everyMs: +val });
  else if (set === "perf:vitals") host.setVitalsPrefs({ ...vitalsPrefs, enabled: val === "1" });
  else if (set === "perf:every") host.setVitalsPrefs({ ...vitalsPrefs, everyMs: +val });
  else if (set === "perf:scroll") host.setScrollback(+val);
  else if (set === "priv:fda") { void host.openPrivacyPane("fulldisk").catch((e) => toast(String(e))); return; }
  else if (set === "priv:reset") { resetPrompts(); return; }
  else if (set === "priv:scan") { scanAsks(); return; }
  else if (set === "perf:reload") { void host.reloadUi(); return; }
  else if (set === "perf:compositor") { host.resetCompositor(); return; }
  else if (set === "perf:devtools") { host.openDevtools(); return; }
  else if (set === "about:repo") { openUrl(REPO_URL).catch((e) => toast(`Couldn't open the link: ${e}`)); return; }
  else if (set === "untrust") untrustProject(val);
  else if (set === "unstop") clearStopRule(val);
  renderSettings();
}

// ---------- what an agent may propose (./setreg; docs/settings.md § Agents) ----------
// A panel's own switch is the one value of it an agent may set, flipped by the panel's own verb.
const PANEL_SWITCH: Record<string, { on: () => boolean; flip: () => void }> = {
  peek: { on: () => peekPrefs.enabled, flip: () => applyPeekSetting("toggle") },
  attn: { on: () => attnPrefs.highlight, flip: () => applyAttnSetting("highlight") },
  title: { on: () => titlePrefs.scrub, flip: () => applyTitleSetting("toggle") },
  revive: { on: () => revivePrefs.enabled, flip: () => applyReviveSetting("toggle") },
  sound: { on: () => soundPrefs.enabled, flip: () => applySoundSetting("toggle") },
  keys: { on: () => keyPrefs.enabled, flip: () => applyKeySetting("toggle") },
};
const PANEL_ON = Object.fromEntries(Object.entries(PANEL_SWITCH).map(([k, p]) => [k, p.on]));

/** Every setting an agent may propose, read from SET_TABS as it stands now. */
export function settingRegistry(): SetEntry[] { return registryOf(tabsShown(), PANEL_ON); }

// Through the row's own setter, as a click would; several only toggle, hence the compare first.
function changeSetting(key: string, value: unknown): SetOutcome {
  const r = checkSet(settingRegistry(), key, value);
  if (!r.ok) return r;
  const e = r.entry;
  const from = e.read();
  if (from !== r.value) {
    if (e.panel) PANEL_SWITCH[e.panel]?.flip();
    else applySetting(e.key, e.kind === "switch" ? (r.value === "on" ? "1" : "0") : r.value);
  }
  const to = e.read();
  return to === r.value ? { ok: true, entry: e, from, to } : { ok: false, miss: false, reason: `${e.label} did not change; Settings › ${e.tabLabel} says why.` };
}

/** A change the user accepted (an Ask Episko card, the Fleet agent's question), with Undo on its toast. */
export function applySettingChange(key: string, value: unknown): SetOutcome {
  const r = changeSetting(key, value);
  if (!r.ok || r.from === r.to) return r;
  const e = r.entry;
  actToast(`${e.label}: ${valueLabel(e, r.from)} → ${valueLabel(e, r.to)}`, [{ label: "Undo", run: () => {
    const u = changeSetting(key, r.from);
    toast(u.ok ? `${e.label}: back to ${valueLabel(e, u.to)}` : u.reason);
  } }]);
  return r;
}
// The switch and Clear. Both repaint: neither owns a live node.
function applyTitleSetting(cmd: string) {
  if (cmd === "toggle") { host.setTitlePrefs({ ...titlePrefs, scrub: !titlePrefs.scrub }); return; }
  // Names the field it clears rather than spreading TITLE_DEFAULTS, like peek's Reset
  // below: it says Clear next to the text field and must not also flip the switch.
  if (cmd === "reset") host.setTitlePrefs({ ...titlePrefs, extra: "" });
}

// A keystroke in the extra-characters field. Commits live, but patches only the readout:
// `renderSettings()` here would replace the <input> mid-word.
function applyTitleExtra(el: HTMLInputElement) {
  const next = { ...titlePrefs, extra: el.value };
  host.setTitlePrefs(next, false);
  const box = el.closest(".titlebox");
  const parsed = box?.querySelector("#titleParsed");
  if (parsed) parsed.innerHTML = titleChips(titlePrefs.extra);
  const prev = box?.querySelector("#titlePrev");
  if (prev) {
    const { raw, ctx } = titleSample(titlePrefs);
    prev.outerHTML = titlePreviewHtml(raw, cleanTitle(raw, ctx, titlePrefs));
  }
  // Clear is the one control whose enabled state depends on the field.
  const clear = box?.querySelector<HTMLButtonElement>("[data-settitle='reset']");
  if (clear) clear.disabled = !titlePrefs.extra;
}

// Everything routes through the host's clamping setter; the buttons disable at the bounds.
function applyPeekSetting(cmd: string) {
  // Reset restores the two timings only: it sits in the stepper row and must not flip the
  // exemption switch (spreading PEEK_DEFAULTS did exactly that).
  if (cmd === "reset") {
    host.setPeekPrefs({ ...peekPrefs, openMs: PEEK_DEFAULTS.openMs, closeMs: PEEK_DEFAULTS.closeMs });
    return;
  }
  if (cmd === "toggle") {
    const enabled = !peekPrefs.enabled;
    host.setPeekPrefs({ ...peekPrefs, enabled });
    // Off means the preview shows the rows open, so a demo mid-hover would fight it.
    peekDemoReset();
    return;
  }
  // Same as the switch: the demo groups change, so a running hover has nothing to open.
  if (cmd === "live") { host.setPeekPrefs({ ...peekPrefs, pinLive: !peekPrefs.pinLive }); peekDemoReset(); return; }
  const [which, delta] = cmd.split(":");
  if (which === "open") host.setPeekPrefs({ ...peekPrefs, openMs: peekPrefs.openMs + +delta });
  else if (which === "close") host.setPeekPrefs({ ...peekPrefs, closeMs: peekPrefs.closeMs + +delta });
}

// All through host.setSoundPrefs (clamps, persists, repaints). Switching an event off and
// Reset do not play on purpose: a burst of ten tones is the wrong answer to "quieter".
function applySoundSetting(cmd: string) {
  const p = soundPrefs;
  const set = (next: SoundPrefs) => host.setSoundPrefs(next);
  const withEvent = (id: SoundEvent, patch: Partial<SoundPrefs["events"][SoundEvent]>) =>
    set({ ...p, events: { ...p.events, [id]: { ...p.events[id], ...patch } } });

  if (cmd === "reset") { soundPick = null; set(soundDefaults()); return; }
  if (cmd === "toggle") {
    const enabled = !p.enabled;
    set({ ...p, enabled });
    // Play on switching on: a click just landed, so the autoplay gate is known to be open.
    if (enabled) previewEvent("done");
    return;
  }
  const [verb, a, b] = cmd.split(":");
  if (verb === "vol") {
    set({ ...p, volume: p.volume + Number(a) });
    previewTone(soundPrefs.events.done.tone); // the NEW volume — soundPrefs is live
    return;
  }
  if (verb === "when") { set({ ...p, when: a === "away" ? "away" : "always" }); return; }
  if (verb === "ev") {
    const id = a as SoundEvent;
    const on = !p.events[id].on;
    withEvent(id, { on });
    if (on) previewEvent(id);
    return;
  }
  if (verb === "pick") { soundPick = soundPick === a ? null : (a as SoundEvent); renderSettings(); return; }
  if (verb === "tone") {
    const id = a as SoundEvent;
    withEvent(id, { tone: b as ToneId });
    previewTone(b as ToneId);
    return;
  }
  if (verb === "play") previewEvent(a as SoundEvent);
}

// ---------- the preview's own peek driver ----------
// Same reducer as the sidebar's, own state; reads `peekPrefs` at event time so a stepper
// press is felt on the next hover. renderSettings() rebuilds #setBody under it, hence the reset.
let demoPeek: PeekState = PEEK_IDLE;
let demoTimer: number | null = null;
let demoHover: string | null = null;

// Mirrors ./sidebar's applyPeek, hairline included: the countdown is half the setting.
function demoApply() {
  for (const el of document.querySelectorAll<HTMLElement>("#peekDemo .pgroup")) {
    el.classList.toggle("peek", el.dataset.peekdemo === demoPeek.open);
    const arming = !!demoPeek.arming && el.dataset.peekdemo === demoPeek.arming.path;
    if (arming) {
      const elapsed = Math.max(0, peekPrefs.openMs - (demoPeek.arming!.at - Date.now()));
      el.classList.remove("arming");
      void el.offsetWidth;
      el.style.setProperty("--peek-open", `${peekPrefs.openMs}ms`);
      el.style.setProperty("--peek-arm-delay", `${-elapsed}ms`);
    }
    el.classList.toggle("arming", arming);
  }
}
// Both fields decide the repaint: entering a group changes `arming` alone (see ./sidebar's peekAdvance).
function demoAdvance(next: PeekState) {
  const was = demoPeek.open + "|" + (demoPeek.arming?.path ?? "");
  demoPeek = next;
  if (demoPeek.open + "|" + (demoPeek.arming?.path ?? "") !== was) demoApply();
  if (demoTimer !== null) { clearTimeout(demoTimer); demoTimer = null; }
  const at = peekNextDeadline(demoPeek);
  if (at === null) return;
  demoTimer = window.setTimeout(() => {
    demoTimer = null;
    demoAdvance(peekTick(demoPeek, Date.now()));
  }, Math.max(0, at - Date.now()));
}
function peekDemoReset() { demoHover = null; demoAdvance(PEEK_IDLE); }

// Read fresh each render: a chapter finished while this window is open must not still offer to start.
function renderGuideControl(): string {
  const st = parseTourState(localStorage.getItem(TOUR_KEY));
  const setup = `<div class="gd-row"><span class="gd-main"><span class="gd-nm">Setup</span>
      <span class="gd-sb">Agent, permissions, Maintenance and sorting, asked again. Nothing changes until its last page</span></span>
    <button class="tact" data-setguide="setup">Open</button></div>`;
  return `<div class="set-stack">${setup}` + pickerChapters().map((c) => {
    const done = isDone(st, c);
    // Walked out of halfway is neither done nor untouched; ./tourui resumes it, so the button says so.
    const held = st.at?.ch === c.id && !done;
    return `<div class="gd-row">
      <span class="gd-main"><span class="gd-nm">${esc(c.name)}${done ? `<span class="tp-done">done</span>` : ""}</span>
        <span class="gd-sb">${esc(c.blurb)}</span></span>
      <span class="gd-mn">${esc(c.mins)}</span>
      <button class="tact" data-setguide="${esc(c.id)}">${held ? "Resume" : done ? "Replay" : "Start"}</button></div>`;
  }).join("") + `</div>`;
}

function setFontFromSettings(cmd: string) {
  if (cmd === "reset") { setTermFontSize(TERM_FONT_DEFAULT); host.applyFontSize(); toast(`Terminal font ${TERM_FONT_DEFAULT}px`); }
  else host.bumpFont(parseFloat(cmd));
  renderSettings();
}

// ---------- the dialog's own event wiring ----------
$("setBtn").addEventListener("click", () => settingsOpen() ? closeSettings() : openSettings());
$("setClose").addEventListener("click", closeSettings);
$("setTabs").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-settab],[data-setgo]");
  if (!b) return;
  if (b.dataset.settab) goToTab(b.dataset.settab); else openDoor(b.dataset.setgo!);
});
// The chips toggle their @ word in and out of the query; the box keeps focus so typing goes on.
function toggleFilter(f: string) {
  const words = query.split(/\s+/).filter(Boolean);
  setQuery(words.includes(f) ? words.filter((w) => w !== f).join(" ") : [...words, f].join(" "));
  renderSettings();
  $("setQ").focus();
}
$("setChips").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-setq]");
  if (b) toggleFilter(b.dataset.setq!);
});
$("setQ").addEventListener("input", (e) => { query = (e.target as HTMLInputElement).value; renderSettings(); });
$("setQ").addEventListener("keydown", (e) => {
  // Esc clears first and closes on the second press; stopped here, or main.ts closes at once.
  if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); setQuery(""); renderSettings(); }
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); moveCursor(e.key === "ArrowDown" ? 1 : -1); }
  else if (e.key === "Enter") {
    const ctl = $("setBody").querySelector<HTMLElement>(".set-row.cur .set-ctl button");
    if (ctl) { e.preventDefault(); ctl.focus(); }
  }
});
$("setQClear").addEventListener("click", () => { setQuery(""); renderSettings(); $("setQ").focus(); });
$("setBody").addEventListener("scroll", spy, { passive: true });
$("setBody").addEventListener("click", (e) => {
  const f = (e.target as HTMLElement).closest<HTMLElement>("[data-setfont]");
  if (f) { setFontFromSettings(f.dataset.setfont!); return; }
  const ti = (e.target as HTMLElement).closest<HTMLElement>("[data-settitle]");
  if (ti) { applyTitleSetting(ti.dataset.settitle!); return; }
  const pk = (e.target as HTMLElement).closest<HTMLElement>("[data-setpeek]");
  if (pk) { applyPeekSetting(pk.dataset.setpeek!); return; }
  const at = (e.target as HTMLElement).closest<HTMLElement>("[data-setattn]");
  if (at) { applyAttnSetting(at.dataset.setattn!); return; }
  // Starting a chapter closes this window: every anchor the tour lights is behind it.
  const gd = (e.target as HTMLElement).closest<HTMLElement>("[data-setguide]");
  if (gd) { closeSettings(); if (gd.dataset.setguide === "setup") host.openSetup(); else host.startTour(gd.dataset.setguide!); return; }
  // Clicking a preview row is the third way to replay it; it changes no setting.
  const ad = (e.target as HTMLElement).closest<HTMLElement>("#attnDemo .srow");
  if (ad) { attnDemoReplay(ad); return; }
  const pj = (e.target as HTMLElement).closest<HTMLElement>("[data-setproj]");
  if (pj) { host.openProjectSettings(pj.dataset.setproj!); return; }
  const sy = (e.target as HTMLElement).closest<HTMLElement>("[data-setsync]");
  if (sy) { applySyncSetting(sy.dataset.setsync!); return; }
  const ac = (e.target as HTMLElement).closest<HTMLElement>("[data-setacct]");
  if (ac) { applyAcctSetting(ac.dataset.setacct!); return; }
  const tk = (e.target as HTMLElement).closest<HTMLElement>("[data-settok]");
  if (tk) { applyTokSetting(tk.dataset.settok!); return; }
  const ek = (e.target as HTMLElement).closest<HTMLElement>("[data-setesk]");
  if (ek) { applyEskSetting(ek.dataset.setesk!); return; }
  const fg = (e.target as HTMLElement).closest<HTMLElement>("[data-setforge]");
  if (fg) { applyForgeSetting(fg.dataset.setforge!); return; }
  const nt = (e.target as HTMLElement).closest<HTMLElement>("[data-setnet]");
  if (nt) { applyNetSetting(nt.dataset.setnet!); return; }
  const rv = (e.target as HTMLElement).closest<HTMLElement>("[data-setrevive]");
  if (rv) { applyReviveSetting(rv.dataset.setrevive!); return; }
  const sd = (e.target as HTMLElement).closest<HTMLElement>("[data-setsound]");
  if (sd) { applySoundSetting(sd.dataset.setsound!); return; }
  const kb = (e.target as HTMLElement).closest<HTMLElement>("[data-setkey]");
  if (kb) { applyKeySetting(kb.dataset.setkey!); return; }
  const wy = (e.target as HTMLElement).closest<HTMLElement>("[data-setwhy]");
  if (wy) { const id = wy.dataset.setwhy!; openWhy.has(id) ? openWhy.delete(id) : openWhy.add(id); renderSettings(); return; }
  const fo = (e.target as HTMLElement).closest<HTMLElement>("[data-setfold]");
  if (fo) { const id = fo.dataset.setfold!; openPanels.has(id) ? openPanels.delete(id) : openPanels.add(id); renderSettings(); return; }
  const rs = (e.target as HTMLElement).closest<HTMLElement>("[data-setreset]");
  if (rs) { findControl(rs.dataset.setreset!)?.reset?.(); renderSettings(); return; }
  const go = (e.target as HTMLElement).closest<HTMLElement>("[data-setgo]");
  if (go) { openDoor(go.dataset.setgo!); return; }
  const qc = (e.target as HTMLElement).closest<HTMLElement>("[data-setq]");
  if (qc) { toggleFilter(qc.dataset.setq!); return; }
  const o = (e.target as HTMLElement).closest<HTMLElement>("[data-set]");
  if (o) applySetting(o.dataset.set!, o.dataset.val!);
});
// The one text field in this window, delegated on #setBody like every handler here so it
// survives a tab change's renderSettings().
$("setBody").addEventListener("input", (e) => {
  const f = (e.target as HTMLElement).closest<HTMLInputElement>("[data-titleextra]");
  if (f) applyTitleExtra(f);
  const sf = (e.target as HTMLElement).closest<HTMLInputElement>("[data-syncfield]");
  if (sf) syncDraft[sf.dataset.syncfield as keyof SyncDraft] = sf.value;
  const af = (e.target as HTMLElement).closest<HTMLInputElement>("[data-acctfield]");
  if (af) acctDraft[af.dataset.acctfield as "name" | "token"] = af.value;
  const tf = (e.target as HTMLElement).closest<HTMLInputElement>("[data-tokfield]");
  const def = tf && tokenKinds().find((t) => t.id === tf.dataset.tokkind);
  if (tf && def) tokDraftOf(def)[tf.dataset.tokfield === "host" ? "host" : "token"] = tf.value;
  const ef = (e.target as HTMLElement).closest<HTMLInputElement>("[data-eskfield]");
  const en = ef?.dataset.eskfield;
  if (ef && (en === "name" || en === "baseUrl" || en === "quick" || en === "strong" || en === "context" || en === "key")) apiDraft[en] = ef.value;
  if (ef && (en === "cxquick" || en === "cxstrong")) cxDraft[en === "cxquick" ? "quick" : "strong"] = ef.value;
  const ff = (e.target as HTMLElement).closest<HTMLInputElement>("[data-forgefield]");
  if (ff) forgeDraft[ff.dataset.forgefield as keyof ForgeDraft] = ff.value;
  const nf = (e.target as HTMLElement).closest<HTMLInputElement>("[data-netfield]");
  if (nf) netDraft = { ...netFields(), [nf.dataset.netfield as "url" | "bypass"]: nf.value };
});

// Delegated on the persistent #setBody: renderSettings() replaces the demo DOM on every press.
$("setBody").addEventListener("mouseover", (e) => {
  // The attention preview replays under the pointer. `attnHover` is the guard ./sidebar's
  // peek needs too: mouseover fires for every child crossed, and each replay restarts the fade.
  const row = (e.target as HTMLElement).closest<HTMLElement>("#attnDemo .srow");
  if (row !== attnHover) { attnHover = row; if (row) attnDemoReplay(row); }
  if (row) return;
  const g = (e.target as HTMLElement).closest<HTMLElement>("#peekDemo .pgroup");
  const path = g?.dataset.peekdemo;
  if (!path || path === demoHover) return;
  demoHover = path;
  demoAdvance(peekEnter(demoPeek, path, Date.now(), peekPrefs));
});
$("setBody").addEventListener("mouseout", (e) => {
  const g = (e.target as HTMLElement).closest<HTMLElement>("#peekDemo .pgroup");
  const path = g?.dataset.peekdemo;
  if (!path) return;
  const to = e.relatedTarget as Node | null;
  if (to && g!.contains(to)) return;
  if (demoHover === path) demoHover = null;
  demoAdvance(peekLeave(demoPeek, path, Date.now(), peekPrefs));
});
// The pointer can leave through the gap between demo groups, where no group mouseout fires.
$("setBody").addEventListener("mouseout", (e) => {
  const demo = (e.target as HTMLElement).closest<HTMLElement>("#peekDemo");
  if (!demo) return;
  const to = e.relatedTarget as Node | null;
  if (to && demo.contains(to)) return;
  demoHover = null;
  demoAdvance(peekLeaveAll(demoPeek, Date.now(), peekPrefs));
});

$("setBody").addEventListener("mouseleave", () => {
  // No mouseover fires on leaving, so forget the row or a return to it would not replay.
  attnHover = null;
});
