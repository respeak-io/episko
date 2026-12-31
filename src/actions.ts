// The app-level verbs several surfaces trigger and none owns. One shape throughout:
// mutate the persisted preference, write it, then repaint. state.ts's setters only
// assign; the persistence and the repaint are this layer's.

import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { $, actToast, dashFolds, foldDashNext, holdNav, IS_MAC, toast } from "./dom";
import { ask, askOpt } from "./confirm";
import { closePlan, closePreviewOff, oneAtATime, planLines, PREVIEW_OPT_OUT, PREVIEW_OPT_OUT_MERGED } from "./closepreview";
import type { PaneKill } from "./closeplan";
import type { ProcWatch } from "./servers";
import { basename, nfcPath } from "./format";
import { probeIcon } from "./icons";
import { applyScrollback, refit } from "./terminal";
import { activeCwd, closeSession, launch, launchAccount, launchShell, prefillFresh, prefillShell, refreshGitViews, shelveSession, tickAutoFetch } from "./panes";
import { closePeek, rearmRailHold, releaseRailHold, renderSidebar } from "./sidebar";
import { refreshAccess, renderSettings, settingsOpen } from "./settings";
import { discoverTasks, waitForExit } from "./tasks";
import { checkProposal, proposalText, stackSummary, type StackCfg, type StackProposal } from "./stack";
import { checkRun, describePrompt, runSummaryText, taskCmd, type RunInfo } from "./runinfo";
import {
  checkDeploy, checkMaintCfg, deployPrompt, deployText, isEmptyDeploy, maintCfgLosses, maintCfgText, maintPrompt, narrowDeploy,
  isEmptyMaintCfg, narrowMaintCfg, NO_FILE, type DeployCfg, type DeployProposal, type MaintCfgProposal,
} from "./deploy";
import { coverRows, SESSION_EXTERNAL, sessionDone, type SessionLaunch, type SessionsStarted } from "./maint";
import { queueRosterSave } from "./mirror";
import { filedAfterFollow, sameCheckout } from "./gitwatch";
import {
  activeId, attnPrefs, autoFetchPrefs, barPrefs, rowPrefs, setBarPrefs as setBarPrefsState, dashMirror, FAVORITES, fleetMirror, reviewMirror, footPrefs, keyPrefs,
  markWorkdirStale, worktreesByRepo,
  setAutoFetchPrefs as setAutoFetchPrefsState,
  peekPrefs, permissionModes, spawnPrefs, fleetAuto, briefClis, shipRuleFor,
  projGroups, projOrder, saveProjOrder, setProjOrder,
  saveFavorites, saveProjGroups, sessions, termEngine,
  setAttnPrefs as setAttnPrefsState,
  setFavorites, setFootPrefs, setRowPrefs as setRowPrefsState, setKeyPrefs as setKeyPrefsState,
  agentByProject, agentDef, defaultAgent, effectiveAgent,
  ghAccountByProject, setGhLogins, setGhOutdated, setProjectGhAccount as setProjectGhAccountState,
  setDefaultAgent as setDefaultAgentState, setProjectAgent as setProjectAgentState,
  setPeekPrefs as setPeekPrefsState, setProviderPermissionMode as setPermissionModeState,
  setProjGroups, setSortMode, SORT_META, SORT_MODES,
  soundPrefs, setSoundPrefs as setSoundPrefsState,
  revivePrefs, setRevivePrefs as setRevivePrefsState,
  vitalsPrefs, setVitalsPrefs as setVitalsPrefsState,
  setTermSplit as setTermSplitState, setDriftAuto as setDriftAutoState, setAgentTools as setAgentToolsState, setSpawnPrefs as setSpawnPrefsState, setFleetAuto as setFleetAutoState, setPrLinksInApp as setPrLinksInAppState,
  setShelvedInTree as setShelvedInTreeState, pastOpen, setPastOpen,
  setCopyChord as setCopyChordState,
  closeAskIdle, setCloseAskIdle as setCloseAskIdleState,
  paneLow, setPaneLow as setPaneLowState, quitKills, setQuitKills as setQuitKillsState,
  paneKill, setPaneKill as setPaneKillState, setClosePreview as setClosePreviewState,
  setProcWatch as setProcWatchState, setCpuPerCore as setCpuPerCoreState,
  outlinePrefs, setOutlinePrefs as setOutlinePrefsState, inspCards, setInspCards as setInspCardsState,
  mdPrefs, setMdPrefs as setMdPrefsState,
  termScrollback, setTermScrollback as setTermScrollbackState,
  setLoosePlace as setLoosePlaceState, type LoosePlace,
  sortMode, setWtGroup as setWtGroupState, wtGroup,
  cmpBase, setCmpBase as setCmpBaseState,
  motionPrefs, setMotionPrefs as setMotionPrefsState, winFocused, setWinFocused as setWinFocusedState,
  titlePrefs, setTitlePrefs as setTitlePrefsState,
  shareByProject, setShareMode, shareModeOf, type ShareMode,
  handoffs, setHandoffs,
  projPrefs, setProjPrefs, permissionModeFor,
  claudeAccts, setClaudeAccts, acctChecks, foundTokens, setFoundTokens,
  maintTokens, setMaintTokens, maintTokenChecks, type MaintToken,
  episkoModel, setEpiskoModel as setEpiskoModelState, episkoApis, episkoBackend, setEpiskoApis, episkoCodex, setEpiskoCodex as setEpiskoCodexState, apiKeys, setApiKeys, apiTests, setClaudeFound, type ApiTest,
  proposals, whereAnswering, whereQueued, looseDir,
  setForgeHosts, forgeHostsErr, setForgeHostsErr, proxyStatus, setProxyStatus,
  type SortMode, type WtGroup,
  type Login, logins, noModelNow, signedOut,
} from "./state";
import { inLoose } from "./loose";
import { addStep, startProposing, stepOf, type ProposeKind } from "./proposing";
import { API_PREFIX, backendLabel, entryProblem, MAX_APIS, sameServer, specOf, TEST_PROMPT, type ApiEntry, type ApiWindow, type CodexModels, type ModelChoice } from "./eskmodel";
import { addAcct, hitUntil, quotaHit, tokenFromLines, validLabel, type ClaudeAcct } from "./accounts";
import { acctReading, applyAccountReadings, limitHits, loginAcct, rlAccts, saveAccts, showAccount, TOKEN_ID, tokenAccount } from "./rl";
import {
  barHidden, barHiddenToast, barPrefsJson, barShown, FRESH_BARS, toggleBarItem, type BarId, type BarItem, type BarPrefs,
} from "./barprefs";
import { FOOT_SEGS, footPrefsJson, footShown, FRESH_FOOT, toggleFootSeg, type FootSeg } from "./footprefs";
import {
  cardLabel, cardShown, foldEvery, hiddenToast, inspCardsJson, toggleCardFold, toggleCardShown, type CardId, type InspCards,
} from "./inspcards";
import { withCtx, rowPrefsJson, type RowPrefs } from "./rowprefs";
import type { GhAccount, GhAccounts } from "./ghwork";
import type { HostInfo, ProxyProbe, ProxyStatus } from "./forge";
import { ALL_FX_CLASSES, motionPrefsJson, rootFxClasses, toggleFx, type VisualFx } from "./motion";
import { vitalsPrefsJson, type VitalsPrefs } from "./perf";
import type { AutoFetchPrefs } from "./autofetch";
import { withAtlas, withFetch, withFleetFlag, withShip, type ShipPatch, withMaint, withPerm, withTools } from "./projprefs";
import type { OutlinePrefs } from "./outline";
import {
  assignGroup, cleanGroupName, collapseAll, createGroup, deleteGroup, groupById,
  renameGroup, setCollapsed, moveGroup, canMoveGroup, groupLabel, groupToken, type GroupStore,
} from "./projgroups";
import { isDefaultKeyPrefs, serializeKeyPrefs, type KeyPrefs } from "./keys";
import type { AttnPrefs } from "./attn";
import type { PeekPrefs } from "./peek";
import { cleanTitle, type TitlePrefs } from "./format";
import type { SoundPrefs } from "./sound";
import { canMove, canShelve, CLAUDE_CLI, filedAt, isAgent, midWork, phaseText, type Sess } from "./types";
import { resolveProviderPermission } from "./providers/control";
import { removePermission } from "./permissions";
import { providerAdapter, providerPermissionMode } from "./providers";
import { reviveGap, reviveStep, type RevivePrefs } from "./revive";
import { playSound } from "./chime";
import { dlog } from "./debug";
import { openFileOrRead, renderMdReader } from "./mdreader";
import type { MdPrefs } from "./markdown";
import { childAgent, type SpawnPrefs } from "./spawn";
import { shipBrief } from "./ship";
import { lineageIn, lineageOf, type FleetAuto, type FleetFlag } from "./fleetauto";
import { projectIdOf, publishDigest, publishShare, reconnectSync, serverHandoff, status as syncStatus } from "./synclink";
import { onCaps, reduce, type HandoffEv, type HandoffRec } from "./handoff";
import { forgetMaint, forgetTokenReads, maintInput, maintOf, maintOn, maintPrefs, maintProjectList, scanProject, setMaintPrefs } from "./maintscan";
import { applySetup, switchOff, type SetupChoice } from "./maintsetup";

let renderAll: () => void = () => {};
export function setActionsRenderAll(fn: typeof renderAll) { renderAll = fn; }

// Re-read a project's GitHub half if the dashboard is open on it. ./dashboard sits
// above this layer and owns the fetch, so it arrives as a hook rather than an import.
let ghReload: (root: string) => void = () => {};
export function setGhReload(fn: typeof ghReload) { ghReload = fn; }
let forgeReload: () => Promise<void> = async () => {};
export function setForgeReload(fn: typeof forgeReload) { forgeReload = fn; }

// One pane per row, tiled as one group, each prefilled and never sent: Enter stays the person's.
// `by`: the Fleet agent starts them unasked, so each gets its brief as start_session gives one.
// Roots run in parallel and one root's rows in turn, since git holds a repo's worktree lock.
export async function launchTogether(label: string, rows: readonly SessionLaunch[], notes: readonly string[] = [], by?: Sess): Promise<SessionsStarted> {
  if (termEngine !== "embedded") { toast(SESSION_EXTERNAL); return { started: [], failed: rows.map((_, n) => ({ n, why: SESSION_EXTERNAL })) }; }
  const id = crypto.randomUUID(), failed: SessionsStarted["failed"] = [], started: SessionsStarted["started"] = [];
  const one = async (row: SessionLaunch, n: number) => {
    const w = row.where;
    try {
      const agent = by && childAgent("", effectiveAgent(row.root), briefClis());
      if (typeof agent === "string") { failed.push({ n, why: `${row.project}: ${agent}` }); return; }
      const dir = w.kind === "here" ? row.root : w.kind === "wt" ? w.path
        : await invoke<string>("create_worktree", { repoDir: row.root, branch: w.branch, base: w.base || null });
      const sid = await launch(row.project, dir, {
        colorKey: row.root, worktree: dir === row.root ? null : row.branch, branch: row.branch ?? undefined,
        group: { id, label, what: row.what, n },
        ...(by && agent ? { agent: agent.id, prompt: row.text + (w.kind === "here" ? "" : shipBrief(shipRuleFor(row.root))), focus: false, title: row.what.slice(0, 80), lineage: lineageOf(by, true) } : {}),
      });
      if (typeof sid !== "string") {
        failed.push({ n, why: `${row.project}: it did not start${w.kind === "new" ? `; its worktree stays at ${dir}` : ""}` });
        return;
      }
      started.push({ n, sid });
      if (!by) prefillFresh(sid, row.text, true);
    } catch (e) { failed.push({ n, why: `${row.project}: worktree: ${e}` }); }
  };
  const byRoot = new Map<string, number[]>();
  rows.forEach((r, n) => byRoot.set(r.root, [...(byRoot.get(r.root) ?? []), n]));
  await Promise.all([...byRoot.values()].map(async (ns) => { for (const n of ns) await one(rows[n], n); }));
  void refreshGitViews();
  const said = sessionDone(started.length, rows.length, failed.map((f) => f.why), notes);
  // What failed or was left out names somewhere to go and look, so it outlives the plain toast's two seconds.
  if (started.length < rows.length || notes.length) actToast(said); else toast(said);
  return { started, failed };
}

export function openTerminalIn(project: string, dir: string) {
  if (termEngine !== "embedded") { invoke("open_terminal_here", { workdir: dir, engine: termEngine }).catch((e) => toast("terminal: " + e)); return; }
  void launchShell(project, dir, { colorKey: dir });
}
// Tauri's clipboard plugin, never navigator.clipboard: that raises an OS permission prompt.
export async function copyText(text: string, said = "Copied") {
  try { await writeText(text); toast(said); }
  catch { toast(text); } // clipboard denied — at least show what it was
}
export const copyPath = (dir: string) => copyText(dir, "Path copied");

export async function openProjectFolder(key: string) {
  try { await invoke("open_folder", { dir: key }); }
  catch (e) { toast(String(e)); }
}

// The Context card's rows. Both surface the backend's error: an agent's file set outlives
// the files in it (a removed worktree, a deleted temp file), and "no such file" is the truth.
export async function openTouchedFile(path: string) {
  await openFileOrRead(path);
}
export async function revealTouchedFile(path: string) {
  try { await invoke("reveal_file", { path }); }
  catch (e) { toast(String(e)); }
}

// ⌘⏎: the active selection's folder, keyed off activeCwd() so it lands where ⌘T would.
export function revealActiveFolder() {
  const wd = activeCwd();
  if (!wd) { toast("No active session"); return; }
  void openProjectFolder(wd);
}

export async function addProject() {
  const dir = await open({ directory: true, multiple: false, title: "Add a project folder" });
  if (!dir || typeof dir !== "string") return;
  addProjectPath(dir);
}
export function addProjectPath(picked: string) {
  const dir = nfcPath(picked); // the folder dialog's spelling is not Claude's (./format)
  if (inLoose(dir, looseDir)) { toast("Your home folder is where sessions without a project run, so it can't be a project"); return; }
  if (FAVORITES.some((f) => f.path === dir)) { toast("Already a project"); return; }
  FAVORITES.push({ name: basename(dir), path: dir });
  saveFavorites();
  renderAll();
  probeIcon(dir); // scour the repo for a favicon/logo to use as the project glyph
  toast(`Added ${basename(dir)}`);
}
// The header's hover ✕ removes in one click, so the way back is on screen, at its old place.
export function removeFavorite(path: string) {
  const at = FAVORITES.findIndex((f) => f.path === path);
  if (at < 0) return;
  const fav = FAVORITES[at];
  setFavorites(FAVORITES.filter((f) => f.path !== path));
  saveFavorites();
  renderAll();
  actToast(`Removed ${fav.name} from the sidebar`, [{ label: "Undo", run: () => {
    if (FAVORITES.some((f) => f.path === path)) return;
    setFavorites([...FAVORITES.slice(0, at), fav, ...FAVORITES.slice(at)]);
    saveFavorites();
    renderAll();
  } }]);
}
// Shelve one session, asking first if it is mid-turn or would end more than the agent. The
// sign-off sheet calls `shelveSession` directly, having already asked about the whole fleet.
export function shelveSessionAsked(id: string) { return oneAtATime(id, () => shelveAsked(id)); }
async function shelveAsked(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  const plan = canShelve(s) ? await closePlan([id]) : null; // a refusal asks nothing
  if (!sessions.has(id)) return;
  const working = canShelve(s) && midWork(s);
  if (working || plan) {
    const list = plan ? planLines(plan, "Shelving it also ends") : "";
    const msg = working
      ? `${s.title || s.project} is still going — ${phaseText(s)}\n\nShelving stops it now. The conversation is kept and comes back from the sidebar, but the turn it is in the middle of will not finish.${list ? `\n\n${list}` : ""}`
      : list;
    const a = await askOpt(msg, {
      title: working ? "Shelve a working session?" : "Shelve this session?", kind: "warning", okLabel: "Shelve it",
      cancelLabel: working ? "Leave it running" : "Keep it",
      optOut: plan ? (working ? PREVIEW_OPT_OUT_MERGED : PREVIEW_OPT_OUT) : undefined,
    });
    if (!a.ok) return;
    if (a.optOut) closePreviewOff();
  }
  if (shelveSession(id)) toast("Shelved · resume it from the sidebar");
}
const CLOSE_IDLE_OPT_OUT = "Don't ask again for a session that isn't working";
// The sidebar's and header's ✕ sit one misclick from a live agent; ending one is only
// undone through History, so ask. Mid-turn always asks; a finished one only while `closeAskIdle`.
// What the close would end beyond the pane joins that question, never a second one.
export function closeSessionAsked(id: string) { return oneAtATime(id, () => closeAsked(id)); }
async function closeAsked(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  const plan = await closePlan([id]);
  if (!sessions.has(id)) return;
  const busy = midWork(s);
  const asks = isAgent(s) && !s.external && s.phase !== "ended" && (busy || closeAskIdle);
  if (asks || plan) {
    const list = plan ? planLines(plan, "Closing it also ends") : "";
    let msg = list, optOut: string | undefined = PREVIEW_OPT_OUT;
    if (asks) {
      const name = s.title || s.project;
      const lead = busy ? `${name} is still going — ${phaseText(s)}. The turn it is in will not finish.` : `The agent behind ${name} is still open (${phaseText(s)}).`;
      const alt = canShelve(s) ? "\n\nTo stop it but keep its row, shelve it instead." : "";
      msg = `${lead}\n\nClosing ends the agent; the conversation comes back only from History.${alt}${list ? `\n\n${list}` : ""}`;
      optOut = !busy ? CLOSE_IDLE_OPT_OUT : plan ? PREVIEW_OPT_OUT_MERGED : undefined; // one tick only
    }
    const a = await askOpt(msg, { title: "Close this session?", kind: "warning", okLabel: "Close it", cancelLabel: "Keep it", optOut });
    if (!a.ok) return;
    if (a.optOut && optOut === CLOSE_IDLE_OPT_OUT) {
      setCloseAskIdle(false);
      toast("A finished session now closes without asking · Settings › Launching brings the question back");
    } else if (a.optOut) closePreviewOff();
  }
  closeSession(id);
}

export function resolvePermission(id: string, behavior: string) {
  const owner = [...sessions.values()].find((s) => s.pendingPermId === id
    || s.pendingPermissions.some((pending) => pending.id === id));
  if (owner) {
    // The card goes either way (an answer must never look stuck), so a refusal has no other
    // surface left: say it, or the agent sits at a prompt nobody knows is still open.
    resolveProviderPermission(owner, id, behavior).catch((e) => {
      dlog("warn", `permission ${behavior} failed: ${e}`);
      toast(`the ${behavior} didn't reach the agent: ${e}`);
    });
  } else {
    // An unrouted Claude hook may still be held open in the backend; release it directly.
    invoke("resolve_permission", { id, behavior }).catch((e) => dlog("warn", `resolve_permission: ${e}`));
  }
  if (owner) removePermission(owner, id);
  // The repaint destroys the button you just clicked, so focus falls to <body> and the pane
  // goes deaf — Esc included, with `terminal` handing the question to a TUI nobody can type at.
  // Before the flush, so the button is not the focused node when it goes.
  if (owner && owner.id === activeId) owner.term?.focus();
  renderAll();
}

// Settings › Sidebar owns this now (`data-set="wtgroup"`); the console stopgap that stood
// in for it before that window shipped is gone.
export function setWtGroup(m: WtGroup) {
  setWtGroupState(m);
  localStorage.setItem("cc-worktree-group", wtGroup);
  renderAll();
}

// No repaint: the only reader is the ⑃ dialog, which re-reads git itself afterwards.
export function setCmpBase(repoDir: string, ref: string) {
  setCmpBaseState(repoDir, ref);
  localStorage.setItem("cc-cmp-base", JSON.stringify(cmpBase));
}

// renderSidebar rather than renderAll: nothing outside the sidebar shows peek state.
export function setPeekPrefs(p: PeekPrefs) {
  setPeekPrefsState(p);
  localStorage.setItem("cc-peek", JSON.stringify(peekPrefs));
  // Drop what is expanded first, or a stale open path re-applies when peek comes back on.
  closePeek();
  renderSidebar();
  renderSettings(); // the live preview in the Worktrees tab reads these values
}

// `Sess.title` is the *cleaned* string, so re-derive it from `rawTitle` or an idle or
// ended pane keeps wearing the old rule, which reads as the switch not working.
export function setTitlePrefs(p: TitlePrefs, repaintSettings = true) {
  setTitlePrefsState(p);
  localStorage.setItem("cc-title", JSON.stringify(titlePrefs));
  for (const s of sessions.values()) {
    if (s.rawTitle === undefined) continue; // a shell or task pane never had an OSC
    s.title = cleanTitle(s.rawTitle, s, titlePrefs);
  }
  renderAll();
  // Off for the keystroke path only: a repaint under a live <input> takes the caret with it.
  if (repaintSettings) renderSettings();
}

// renderAll rather than renderInspector: the card is on renderAll's path like every other.
export function setOutlinePrefs(p: OutlinePrefs) {
  setOutlinePrefsState(p);
  localStorage.setItem("cc-outline", JSON.stringify(outlinePrefs));
  renderAll();
  renderSettings();
}

// No renderAll: nothing but the reader and Settings reads these.
export function setMdPrefs(p: MdPrefs) {
  setMdPrefsState(p);
  localStorage.setItem("cc-markdown", JSON.stringify(mdPrefs));
  renderMdReader();
  renderSettings();
}

// Full renderAll: the badge, the tray title, group glyphs and rail highlights all read these.
export function setAttnPrefs(p: AttnPrefs) {
  setAttnPrefsState(p);
  localStorage.setItem("cc-attn", JSON.stringify(attnPrefs));
  renderAll();
  renderSettings(); // the preview row in Settings › Attention replays at the new timing
}

// renderSettings only: nothing outside the Sounds tab shows this; ./chime reads soundPrefs live.
export function setSoundPrefs(p: SoundPrefs) {
  setSoundPrefsState(p);
  localStorage.setItem("cc-sound", JSON.stringify(soundPrefs));
  renderSettings();
}

// renderAll: switching it off must take "retrying in 2m" off the inspector at once. No
// schedule is cancelled explicitly; `reviveStep` returns `off` and each `Sess.revive` goes inert.
export function setRevivePrefs(p: RevivePrefs) {
  setRevivePrefsState(p);
  localStorage.setItem("cc-revive", JSON.stringify(revivePrefs));
  renderAll();
  renderSettings(); // the ladder preview redraws at the new timings
}

// The tick reads these live, so nothing is rescheduled; the kick is so that switching it
// on answers now rather than at the next tick, which is what makes the switch feel real.
export function setAutoFetchPrefs(p: AutoFetchPrefs) {
  setAutoFetchPrefsState(p);
  localStorage.setItem("cc-autofetch", JSON.stringify(autoFetchPrefs));
  renderSettings();
  void tickAutoFetch();
}

// Read at the next launch; a running session keeps the tools it started with.
export function setAgentTools(on: boolean) {
  setAgentToolsState(on);
  localStorage.setItem("cc-agent-tools", on ? "1" : "0");
  renderSettings();
}

// Read at the next launch, like the tools: a running session keeps the grant it started with.
export function setSpawnPrefs(p: SpawnPrefs) {
  setSpawnPrefsState(p);
  localStorage.setItem("cc-agent-spawn", JSON.stringify(spawnPrefs));
  renderSettings();
}

// Read at each start and at every notice; what a pane was launched with stays until its next launch.
export function setFleetAuto(p: FleetAuto) {
  setFleetAutoState(p);
  localStorage.setItem("cc-fleet-auto", JSON.stringify(fleetAuto));
  renderSettings();
}

// Read at the next ⌘T; nothing on stage moves.
export function setTermSplit(on: boolean) {
  setTermSplitState(on);
  localStorage.setItem("cc-term-split", on ? "1" : "0");
  renderSettings();
}

// Read at the next ✕; a session mid-turn asks whatever this says.
// Windows moves the panes already running at once; macOS lowers only what starts next.
export function setPaneLow(on: boolean) {
  setPaneLowState(on);
  localStorage.setItem("cc-pane-priority", on ? "1" : "0");
  syncPanePriority();
  renderSettings();
}

/** The backend boots lowered; boot and every change tell it what the setting says. */
export function syncPanePriority() {
  invoke("set_pane_priority", { low: paneLow }).catch((e) => dlog("warn", `pane priority: ${e}`));
}

export function setQuitKills(on: boolean) {
  setQuitKillsState(on);
  localStorage.setItem("cc-quit-kills", on ? "1" : "0");
  syncQuitKills();
  renderSettings();
}

/** The backend boots killing on quit; boot and every change tell it what the setting says. */
export function syncQuitKills() {
  invoke("set_quit_kills", { on: quitKills }).catch((e) => dlog("warn", `quit kills: ${e}`));
}

export function setPaneKill(m: PaneKill) {
  setPaneKillState(m);
  localStorage.setItem("cc-pane-kill", m);
  syncPaneKill();
  renderSettings();
}

/** The backend boots safe; boot and every change tell it what the setting says. */
export function syncPaneKill() {
  invoke("set_pane_kill", { mode: paneKill }).catch((e) => dlog("warn", `pane kill: ${e}`));
}

/** The caller polls at once (./main's host): the next 4s tick would leave old figures standing. */
export function setProcWatch(m: ProcWatch) {
  setProcWatchState(m);
  localStorage.setItem("cc-proc-watch", m);
  renderAll();
  renderSettings();
}

/** Like `setProcWatch`, the caller polls at once: the divisor is applied as the poll lands. */
export function setCpuPerCore(on: boolean) {
  setCpuPerCoreState(on);
  localStorage.setItem("cc-cpu-core", on ? "1" : "0");
  renderSettings();
}

export function setClosePreview(on: boolean) {
  setClosePreviewState(on);
  localStorage.setItem("cc-close-preview", on ? "1" : "0");
  renderSettings();
}

export function setCloseAskIdle(on: boolean) {
  setCloseAskIdleState(on);
  localStorage.setItem("cc-close-ask", on ? "1" : "0");
  renderSettings();
}

// Applies to the next drift; a card already showing stays until answered.
export function setDriftAuto(on: boolean) {
  setDriftAutoState(on);
  localStorage.setItem("cc-drift-auto", on ? "1" : "0");
  renderSettings();
}

// Read at click time by ./terminal's link handler; nothing on screen depends on it.
export function setPrLinks(on: boolean) {
  setPrLinksInAppState(on);
  localStorage.setItem("cc-pr-links", on ? "1" : "0");
  renderSettings();
}

export function setLoosePlace(m: LoosePlace) {
  setLoosePlaceState(m);
  localStorage.setItem("cc-loose-place", m);
  renderSettings();
  renderAll();
}

/** The "N earlier sessions" row: unfolds a project's older shelved rows in place, remembered per project. */
export function togglePastOpen(path: string) {
  const next = new Set(pastOpen);
  if (!next.delete(path)) next.add(path);
  setPastOpen(next);
  localStorage.setItem("cc-past-open", JSON.stringify([...next].slice(-200)));
  renderAll();
}
export function setShelvedTree(on: boolean) {
  setShelvedInTreeState(on);
  localStorage.setItem("cc-shelved-tree", on ? "1" : "0");
  renderSettings();
  renderAll();
}

// Read live by every pane's key handler and main.ts's window listener.
export function setCopyChord(on: boolean) {
  setCopyChordState(on);
  localStorage.setItem("cc-copy-chord", on ? "1" : "0");
  renderSettings();
}

// renderSettings only: ./debug reads vitalsPrefs live on its tick, so no interval is rebuilt.
export function setVitalsPrefs(p: VitalsPrefs) {
  setVitalsPrefsState(p);
  localStorage.setItem("cc-vitals", vitalsPrefsJson(vitalsPrefs));
  renderSettings();
}

// Pushed onto every open pane as well as stored; xterm redraws itself, so renderSettings only.
export function setScrollback(lines: number) {
  setTermScrollbackState(lines);
  localStorage.setItem("cc-scrollback", String(termScrollback));
  applyScrollback(sessions.values(), termScrollback);
  renderSettings();
}

export function openDevtools() {
  void invoke("open_devtools").catch((e) => { dlog("warn", `devtools open failed: ${e}`); toast("Could not open the inspector"); });
}

// Reload the webview, keeping every session: the backend owns the PTYs and `adoptOrphans`
// re-adopts each pane with its scrollback. Asked first because a keystroke mid-prompt
// would be lost while the panes rebuild.
export async function reloadUi() {
  const ok = await ask(
    "Reload the interface?\n\nEvery session keeps running — the terminals are held by Episko itself and each pane is re-adopted with its scrollback.\n\nThis clears whatever the interface has accumulated, which is what makes it responsive again.",
    { title: "Reload interface", kind: "info", okLabel: "Reload", cancelLabel: "Cancel" },
  );
  if (!ok) return;
  dlog("info", "reloading the webview by request (Settings › Diagnostics)");
  location.reload();
}

// ---------- the revive watchdog ----------
// The timer half of ./revive, which holds every rule. Polled on a fixed interval rather
// than scheduled to a deadline: the network coming back is not an event anything fires.

// `navigator.onLine` only says an interface is up, which is the right test for "did the
// Wi-Fi nap": a false positive costs one attempt, a false negative none (see `reviveStep`).
const online = () => (typeof navigator === "undefined" ? true : navigator.onLine !== false);

// The two skip reasons worth a debug line; the rest fire every tick for every healthy session.
const LOUD_SKIPS = new Set(["offline", "exhausted"]);
const lastSkip = new Map<string, string>(); // last skip per session, so a repeat is logged once

/** One pass over the fleet. `reviveStep` decides everything; this only logs, sounds and repaints. */
export function tickRevive() {
  const now = Date.now(), net = online();
  let changed = false;
  for (const s of sessions.values()) {
    const act = reviveStep(s, revivePrefs, now, net);
    if (act.do === "none") {
      if (LOUD_SKIPS.has(act.why) && lastSkip.get(s.id) !== act.why) {
        lastSkip.set(s.id, act.why);
        dlog("info", `revive ${s.id.slice(0, 8)} · ${act.why === "offline" ? "network is down — holding the attempt" : "gave up; waiting for you"}`);
      }
      continue;
    }
    lastSkip.delete(s.id);
    s.revive = act.state;
    changed = true;
    if (act.do === "schedule") {
      dlog("info", `revive ${s.id.slice(0, 8)} · ${s.apiErr?.kind ?? "?"} · try ${act.state.attempts + 1}/${revivePrefs.attempts} in ${reviveGap(act.state.dueAt - now)}`);
      continue;
    }
    if (act.do === "giveup") {
      // The one moment this feature may make a noise: every retry before it was Episko's to handle.
      dlog("warn", `revive ${s.id.slice(0, 8)} · gave up after ${act.state.attempts} tries`);
      playSound("error");
      continue;
    }
    // The ONE place in the app that presses Enter for you (CLAUDE.md): the premise here
    // is that no human is awake to press it.
    dlog("info", `revive ${s.id.slice(0, 8)} · sending continue ${act.state.attempts}/${revivePrefs.attempts}`);
    const sid = s.id;
    void invoke("write_pty", { sessionId: sid, data: act.prompt })
      .then(() => invoke("write_pty", { sessionId: sid, data: "\r" }))
      .catch((e) => dlog("error", `revive ${sid.slice(0, 8)} · write failed: ${e}`));
  }
  // Closed panes leave a key behind and this runs forever; keep the map from growing.
  if (lastSkip.size > sessions.size) for (const id of lastSkip.keys()) if (!sessions.has(id)) lastSkip.delete(id);
  if (changed) renderAll();
}

// Full renderAll: sidebar titles, the footer popover and the palette hints all spell chords.
// Only the overrides persist, so a default improved later still reaches every install.
export function setKeyPrefs(p: KeyPrefs) {
  setKeyPrefsState(p);
  // Nothing stored while everything is standard, so a reset install equals a fresh one.
  if (isDefaultKeyPrefs(keyPrefs, IS_MAC)) localStorage.removeItem("cc-keys");
  else localStorage.setItem("cc-keys", JSON.stringify(serializeKeyPrefs(keyPrefs, IS_MAC)));
  renderAll();
  renderSettings();
}

// ---------- the user's named groups of projects ----------
// ./projgroups computes, this persists and repaints. A mutator returns the store it was
// handed when there is nothing to do, so a no-op costs no write and no sidebar repaint.
// renderSidebar rather than renderAll: nothing else in the app shows a group.
function commitProjGroups(next: GroupStore) {
  if (next === projGroups) return;
  setProjGroups(next);
  saveProjGroups();
  renderSidebar();
}
export function setProjectGroup(path: string, gid: string | null) {
  const to = gid ? groupById(projGroups, gid) : null;
  commitProjGroups(assignGroup(projGroups, path, gid));
  toast(to ? `Moved to ${groupLabel(projGroups.groups, to.id)}` : "Removed from group");
}
/** A new group, holding `path` if one is given, under `parent` or at the top level. */
export function newProjectGroup(name: string, path: string | null, parent: string | null = null) {
  const clean = cleanGroupName(name);
  if (!clean) { toast("Give the group a name first"); return; }
  const next = createGroup(projGroups, clean, path ? [path] : [], parent);
  if (next === projGroups) { toast("No room for another group there"); return; }
  commitProjGroups(next);
  toast(path ? `Grouped under ${clean}` : `Made ${groupLabel(next.groups, next.groups[next.groups.length - 1].id)}. Drag projects onto it`);
}
export function moveProjectGroup(gid: string, parent: string | null) {
  if (!canMoveGroup(projGroups, gid, parent)) { toast("That would nest it too deep"); return; }
  const next = moveGroup(projGroups, gid, parent);
  commitProjGroups(next);
  const g = groupById(next, gid);
  if (g && next !== projGroups) toast(parent ? `Moved into ${groupLabel(next.groups, parent)}` : `${g.name} is at the top level`);
}
export function renameProjectGroup(gid: string, name: string) {
  const clean = cleanGroupName(name);
  if (!clean) { toast("A group needs a name"); return; }
  commitProjGroups(renameGroup(projGroups, gid, clean));
}
export function deleteProjectGroup(gid: string) {
  const g = groupById(projGroups, gid);
  if (!g) return;
  const up = g.parent ? groupById(projGroups, g.parent)?.name : null;
  // Its place in the manual order goes with it; a stale token would only be skipped, but never cleared.
  if (projOrder.includes(groupToken(gid))) { setProjOrder(projOrder.filter((e) => e !== groupToken(gid))); saveProjOrder(); }
  commitProjGroups(deleteGroup(projGroups, gid));
  toast(`Ungrouped ${g.name}. What it held moved ${up ? `up into ${up}` : "to the top level"}`);
}
export function toggleProjGroup(gid: string) {
  const g = groupById(projGroups, gid);
  if (g) commitProjGroups(setCollapsed(projGroups, gid, !g.collapsed));
}
export function collapseAllProjGroups(collapsed: boolean) { commitProjGroups(collapseAll(projGroups, collapsed)); }

// The toast does real work: this is the one preference that can turn the cockpit off.
/** `quiet`: the setup stores several at once and says so itself. */
export function setDefaultAgent(id: string, quiet = false) {
  setDefaultAgentState(id);
  localStorage.setItem("cc-agent", defaultAgent);
  const a = agentDef(defaultAgent);
  if (!quiet) toast(a
    ? `New sessions run ${a.label}${a.capabilities.includes("session-state") ? " — inspector connected" : " — terminal only"}`
    : "New sessions use the available default agent");
  renderSettings();
}
// `null` clears the override ("follow the global setting") rather than being a third state.
export function setProjectAgent(colorKey: string, id: string | null) {
  setProjectAgentState(colorKey, id);
  localStorage.setItem("cc-agent-by-project", JSON.stringify(agentByProject));
  const a = effectiveAgent(colorKey);
  toast(id ? `${basename(colorKey)} runs ${a.label}` : `${basename(colorKey)} follows the default (${a.label})`);
  renderAll();
}

// Which account this project's `gh` calls run as; `null` follows gh's active account. It
// must also forget what the previous identity answered: `gh_threads`, the day's activity
// and the merged-PR evidence are cached per repo, hence `gh_invalidate` — and the
// dependency reads are a cache of their own, which the same switch has to drop too, as are
// Maintenance's (maint.rs keys by account; ./maintscan does not, so it forgets the project).
export function setProjectShareMode(colorKey: string, m: ShareMode, by?: string) {
  if (by !== undefined && shareModeOf(colorKey) === "off") return;
  if (by !== undefined && shareModeOf(colorKey) === m) return;
  setShareMode(colorKey, m);
  localStorage.setItem("cc-episko-share", JSON.stringify(shareByProject));
  const pid = projectIdOf(colorKey);
  // Git or server is the team's choice and is published; Nowhere is yours; `by` is one arriving.
  if (by === undefined && m !== "off" && pid) publishShare(pid, m);
  const who = by ? `${by} switched ` : "";
  toast(m === "git" ? `${who}${basename(colorKey)} shares through git`
    : m === "server" ? `${who}${basename(colorKey)} shares through the sync server; nothing goes in the repo`
    : `${basename(colorKey)} shares nothing`);
  renderAll();
}

/** Server mode's clean-up: every committed work-log line goes to the server, then the file goes. */
export async function moveWorkLogToServer(colorKey: string): Promise<void> {
  const pid = projectIdOf(colorKey);
  if (!pid || !syncStatus.connected) { toast("Connect to the sync server first"); return; }
  const lines = await invoke<Record<string, string>>("read_digest", { root: colorKey }).catch(() => ({} as Record<string, string>));
  const n = Object.keys(lines).length;
  const ok = await ask(`${n ? `${n} day${n === 1 ? "" : "s"} of .episko/digest.md go to the sync server, then the` : "The"} file is deleted `
    + "and the deletion committed on the branch this checkout is on.\n\n"
    + "Only that file goes into the commit: anything you have staged stays staged. Push it when you are ready.",
    { title: `Move ${basename(colorKey)}'s work log to the server?`, kind: "warning", okLabel: "Move and commit", cancelLabel: "Keep the file" });
  if (!ok) return;
  for (const [day, line] of Object.entries(lines)) if (line) publishDigest(pid, day, line, null);
  if (shareModeOf(colorKey) !== "server") setProjectShareMode(colorKey, "server");
  try {
    const committed = await invoke<boolean>("commit_digest_removal", { root: colorKey });
    toast(committed ? "Work log moved; the deletion is committed, push when ready" : "Work log moved; git never tracked the file");
  } catch (e) { toast(`The work log moved, but the commit failed: ${e}`); }
  renderAll();
}

export function setProjectGhAccount(colorKey: string, login: string | null) {
  setProjectGhAccountState(colorKey, login);
  localStorage.setItem("cc-gh-account", JSON.stringify(ghAccountByProject));
  void invoke("gh_invalidate", { root: colorKey }).catch(() => {});
  void invoke("dep_invalidate", { root: colorKey }).catch(() => {});
  void invoke("maint_invalidate", { root: colorKey }).catch(() => {});
  forgetMaint(colorKey);
  toast(login
    ? `${basename(colorKey)} reads GitHub as ${login}`
    : `${basename(colorKey)} follows gh's active account`);
  ghReload(colorKey);
  renderAll();
}

// Asked at startup and before any account picker is built, so `gh auth login` shows up
// without a restart. Cheap: the backend caches the answer for 60s.
export async function refreshGhAccounts(): Promise<GhAccount[]> {
  const a = await invoke<GhAccounts>("gh_accounts")
    .catch((): GhAccounts => ({ accounts: [], outdated: null }));
  setGhLogins(a.accounts);
  setGhOutdated(a.outdated);
  return a.accounts;
}

// Announced because a pane started in Bypass never raises a permission card, so there is
// no later moment the choice becomes visible. Only new launches move.
export function setPermMode(provider: string, requested: string, quiet = false) {
  const mode = providerPermissionMode(provider, requested);
  if (!mode) return;
  setPermissionModeState(provider, mode.id);
  localStorage.setItem("cc-perm-modes", JSON.stringify(permissionModes));
  // The old Claude key stays for a downgrade and local tooling; nothing new reads it for another provider.
  if (provider === CLAUDE_CLI.id) localStorage.setItem("cc-perm-mode", mode.id);
  const label = providerAdapter(provider)?.label || provider;
  if (!quiet) toast(mode.id === "default"
    ? `New ${label} sessions follow ${mode.label}`
    : `New ${label} sessions start in ${mode.label} mode`);
  renderSettings(); // keep the settings picker in sync if it's open
}

// A project's own permission mode; `null` follows Settings again. Announced for the reason
// setPermMode is: a pane started in Bypass never raises a card that would show the choice.
export function setProjectPerm(colorKey: string, provider: string, requested: string | null) {
  const mode = requested ? providerPermissionMode(provider, requested) : null;
  if (requested && !mode) return;
  setProjPrefs(withPerm(projPrefs, colorKey, provider, mode?.id ?? null));
  localStorage.setItem("cc-proj-prefs", JSON.stringify(projPrefs));
  const now = providerPermissionMode(provider, permissionModeFor(provider, colorKey));
  toast(mode
    ? `New sessions in ${basename(colorKey)} start in ${mode.label} mode`
    : `${basename(colorKey)} follows Settings again (${now?.label ?? "default"})`);
  renderSettings();
  renderAll();
}

// Either half of auto-fetch for one project; a `null` half follows Settings again.
export function setProjectFetch(colorKey: string, patch: { fetch?: boolean | null; fetchEvery?: number | null }) {
  setProjPrefs(withFetch(projPrefs, colorKey, patch));
  localStorage.setItem("cc-proj-prefs", JSON.stringify(projPrefs));
  renderSettings();
  renderAll();
  void tickAutoFetch();
}

export function setProjectTools(colorKey: string, on: boolean | null) {
  setProjPrefs(withTools(projPrefs, colorKey, on));
  localStorage.setItem("cc-proj-prefs", JSON.stringify(projPrefs));
  renderSettings();
  renderAll();
}

export function setProjectFleet(colorKey: string, f: FleetFlag, on: boolean | null) {
  setProjPrefs(withFleetFlag(projPrefs, colorKey, f, on));
  localStorage.setItem("cc-proj-prefs", JSON.stringify(projPrefs));
  renderSettings();
  renderAll();
}

export function setProjectShip(colorKey: string, patch: ShipPatch) {
  setProjPrefs(withShip(projPrefs, colorKey, patch));
  localStorage.setItem("cc-proj-prefs", JSON.stringify(projPrefs));
  renderSettings();
}

/** The Atlas tab's offer to a project that has no atlas (docs/atlas.md). */
export function setProjectAtlas(colorKey: string, offered: boolean) {
  setProjPrefs(withAtlas(projPrefs, colorKey, offered));
  localStorage.setItem("cc-proj-prefs", JSON.stringify(projPrefs));
  renderAll();
}

// Maintenance's switch (docs/maintenance.md § Switching it on): this machine's answer and each
// project's own, written together so the board, its tabs and the header chip agree on the next paint.
// A pane that stood on the offer has its first look when its project is switched on, wherever that was done.
let maintSwitched: (on: string[]) => void = () => {};
export function setMaintSwitched(f: (on: string[]) => void) { maintSwitched = f; }
function saveMaint(r: { prefs: typeof maintPrefs; proj: typeof projPrefs }) {
  const were = maintProjectList().map((p) => p.root).filter((x) => !maintOn(x));
  setProjPrefs(r.proj);
  localStorage.setItem("cc-proj-prefs", JSON.stringify(projPrefs));
  setMaintPrefs(r.prefs);
  maintSwitched(were.filter(maintOn));
  renderSettings();
  renderAll();
}
export function saveMaintSetup(c: SetupChoice, quiet = false) {
  saveMaint(applySetup(maintPrefs, projPrefs, maintProjectList(), c));
  const n = maintProjectList().filter((p) => c.scope === "all" || c.projects.includes(p.root)).length;
  if (!quiet) toast(c.scope === "all" ? "Maintenance reads every project" : `Maintenance reads ${n} project${n === 1 ? "" : "s"}`);
}
export function maintSwitchOff(quiet = false) {
  saveMaint(switchOff(maintPrefs, projPrefs));
  if (!quiet) toast("Maintenance is off. Nothing is read; Settings › Maintenance switches it back on");
}
/** Settings' switch: the global half only, so a project's own answer outlives it (as it does for tools). */
export function setMaintGlobal(on: boolean) {
  saveMaint({ prefs: { ...maintPrefs, on }, proj: projPrefs });
}
export function hideMaintPromo() {
  setMaintPrefs({ ...maintPrefs, promoHidden: true });
  toast("Hidden. Settings › Maintenance can switch it on whenever you like");
}
/** One project's own answer; `null` follows Settings again. */
export function setProjectMaint(colorKey: string, on: boolean | null) {
  saveMaint({ prefs: maintPrefs.on === null && on ? { ...maintPrefs, on: false } : maintPrefs, proj: withMaint(projPrefs, colorKey, on) });
  if (on === null) return;
  toast(on ? `Maintenance reads ${basename(colorKey)}` : `Maintenance skips ${basename(colorKey)}`);
}
export function setSort(m: SortMode, announce = true) {
  setSortMode(m);
  localStorage.setItem("cc-sort", m);
  if (announce) toast(SORT_META[m].label);
  rearmRailHold(); // the sort button and ⋯ sit on the rail, so a held order would swallow the pick
  renderAll();
}
export function cycleSort() { setSort(SORT_MODES[(SORT_MODES.indexOf(sortMode) + 1) % SORT_MODES.length]); }
export function setFootSeg(id: FootSeg) {
  setFootPrefs(toggleFootSeg(footPrefs, id));
  localStorage.setItem("cc-foot", footPrefsJson(footPrefs));
  renderAll();
  renderSettings();
}
// The status bar menu's untick: nothing asks, the toast says where it comes back.
export function toggleFootSegUndoable(id: FootSeg) {
  setFootSeg(id);
  if (footShown(footPrefs, id)) return;
  const label = FOOT_SEGS.find((s) => s.id === id)?.label ?? id;
  actToast(`${label} hidden. Right-click the status bar or Settings › Status bar brings it back.`,
    [{ label: "Undo", run: () => { if (!footShown(footPrefs, id)) setFootSeg(id); } }]);
}
function saveBarPrefs(p: BarPrefs) {
  setBarPrefsState(p);
  localStorage.setItem("cc-bars", barPrefsJson(p));
  renderAll();
  renderSettings();
}
/** Every route that hides a header button (its bar's menu, Settings) comes here: no question, an Undo. */
export function toggleBarButton(id: BarItem) {
  saveBarPrefs(toggleBarItem(barPrefs, id));
  if (barShown(barPrefs, id)) return;
  actToast(barHiddenToast(id), [{ label: "Undo", run: () => { if (!barShown(barPrefs, id)) saveBarPrefs(toggleBarItem(barPrefs, id)); } }]);
}
/** One bar back to everything shown, in one write and without a toast per button. */
export function resetBar(bar: BarId) { saveBarPrefs({ hidden: barPrefs.hidden.filter((x) => !barHidden(barPrefs, bar).includes(x)) }); }
/** A fresh install starts tidy; a stored key is a choice already made, and an update never comes here. */
export function seedFreshLook() {
  const fresh = (key: string) => localStorage.getItem(key) === null;
  if (fresh("cc-foot")) {
    setFootPrefs({ hidden: [...FRESH_FOOT.hidden] });
    localStorage.setItem("cc-foot", footPrefsJson(footPrefs));
  }
  if (fresh("cc-bars")) {
    setBarPrefsState({ hidden: [...FRESH_BARS.hidden] });
    localStorage.setItem("cc-bars", barPrefsJson(barPrefs));
  }
  if (fresh("cc-row-tags")) {
    setRowPrefsState(withCtx(rowPrefs, "hover"));
    localStorage.setItem("cc-row-tags", rowPrefsJson(rowPrefs));
  }
}

// ---- inspector cards (./inspcards) ----
// cc-outline.enabled is written in step for one release, so an older build agrees on Your questions.
function saveInspCards(p: InspCards) {
  setInspCardsState(p);
  localStorage.setItem("cc-insp-cards", inspCardsJson(inspCards));
  const on = cardShown(inspCards, "questions");
  if (outlinePrefs.enabled !== on) {
    setOutlinePrefsState({ ...outlinePrefs, enabled: on });
    localStorage.setItem("cc-outline", JSON.stringify(outlinePrefs));
  }
  renderAll();
  renderSettings();
}
/** Every route that hides a card (menu, Settings, ⌘K) comes here: no question, an Undo instead. */
export function toggleInspCard(id: CardId) {
  saveInspCards(toggleCardShown(inspCards, id));
  if (cardShown(inspCards, id)) return;
  actToast(hiddenToast(cardLabel(id)), [{ label: "Undo", run: () => { if (!cardShown(inspCards, id)) saveInspCards(toggleCardShown(inspCards, id)); } }]);
}
export function foldInspCard(id: CardId) { saveInspCards(toggleCardFold(inspCards, id)); }
export function foldEveryCard(fold: boolean) { saveInspCards(foldEvery(inspCards, fold)); }
export function setRowPrefs(p: RowPrefs) {
  setRowPrefsState(p);
  localStorage.setItem("cc-row-tags", rowPrefsJson(p));
  renderAll();
}

export function setFx(id: VisualFx) {
  setMotionPrefsState(toggleFx(motionPrefs, id));
  localStorage.setItem("cc-motion", motionPrefsJson(motionPrefs));
  applyFx();
}

// Remove every ./motion class before adding the current set: the prefs and the window
// focus change independently, so no caller could toggle a single class correctly.
export function applyFx() {
  const root = document.documentElement;
  root.classList.remove(...ALL_FX_CLASSES);
  root.classList.add(...rootFxClasses(motionPrefs, winFocused));
}

export function setWindowFocused(v: boolean) {
  if (v === winFocused) return;
  setWinFocusedState(v);
  applyFx();
  // A pointer parked on the rail while you work elsewhere must not freeze its order (or the tray's).
  if (!v) releaseRailHold();
  // Coming back from System Settings is the one way the access probe goes stale.
  if (v && settingsOpen()) refreshAccess();
}
export function toggleRail() { $("app").classList.toggle("rail-mini"); }
// ⌘I / ◨. On a session this hides the inspector; on the dashboard there is no inspector
// to hide, so it folds the Next column away and leaves the two that carry the project.
// The fleet has neither: CSS already hides that column, so flipping `insp-off` there
// changes nothing on screen and only shows up on the session you go back to.
export function toggleInsp() {
  if (fleetMirror() || reviewMirror() || (dashMirror() && !dashFolds())) return;
  const app = $("app");
  if (dashMirror()) {
    const folded = foldDashNext();
    $("inspBtn").classList.toggle("on", !folded);
  } else {
    app.classList.toggle("insp-off");
    $("inspBtn").classList.toggle("on", !app.classList.contains("insp-off"));
  }
  refit();
}

// ---------- following a session to the checkout its agent moved to ----------
// Three repairs (docs/worktrees.md). via "cwd": Claude already runs there, so adopt the
// folder in place. "track": show the new checkout while the process stays put (Sess.home).
// via "write": `claude --resume` finds a transcript only under its cwd, so kill, wait for
// `pty-exit`, move, relaunch, in that order.
const KILL_WAIT_MS = 5000; // a wedged process must not strand the pane; past this the move is tried anyway

// Re-point what the pane shows; nothing is killed, moved or written.
function adoptCheckout(s: Sess, dir: string, branch: string) {
  s.workdir = dir;
  s.branch = branch;
  s.worktree = dir === s.colorKey ? null : branch;
  s.drift = null;
  s.git = null;                  // the old checkout's working set is not this one's
  markWorkdirStale(s, "Write");  // re-read the new folder on the next sweep
  queueRosterSave();             // restore must target the folder the transcript is in
  renderAll();
}

// Wait for `pty-exit`, not for `kill_session` (which only sends the signal): a transcript read
// or renamed while open fails on Windows and corrupts on POSIX. Waiter before the kill, or a
// fast exit resolves nothing; `closeSession` after this, since it settles waiters.
export async function stopForTranscript(id: string): Promise<void> {
  const dead = waitForExit(id);
  await invoke("kill_session", { sessionId: id }).catch(() => {});
  await Promise.race([dead, new Promise((r) => setTimeout(r, KILL_WAIT_MS))]);
}

export async function followSessionDrift(id: string, mode: "follow" | "track" | "back" = "follow") {
  const s = sessions.get(id);
  if (!s) return;
  if (mode === "back") {
    if (!s.home) return;
    const { workdir, branch } = s.home;
    s.home = null;
    adoptCheckout(s, workdir, branch);
    return;
  }
  // A tracked pane can still be moved later: the checkout it shows is the target.
  const drift = s.drift ?? (s.home ? { dir: s.workdir, branch: s.branch, via: "write" as const } : null);
  if (!drift) return;
  const { dir, branch, via } = drift;

  if (via === "cwd") {
    // No confirm: the shell is already there and nothing is killed. The conversation may not be.
    s.filed = filedAfterFollow(filedAt(s), dir, s.transcriptPath);
    s.home = null;
    adoptCheckout(s, dir, branch);
    toast(`Now following ${branch}`);
    return;
  }
  if (s.home && sameCheckout(s.home.workdir, dir, worktreesByRepo.get(s.colorKey) ?? [])) {
    // Its writes came back to where it runs: untracking is the whole repair.
    s.home = null;
    adoptCheckout(s, dir, branch);
    toast(`Back in ${branch}`);
    return;
  }
  if (mode === "track" || !canMove(s)) {
    const home = s.home ?? { workdir: s.workdir, branch: s.branch, worktree: s.worktree };
    s.home = home;
    adoptCheckout(s, dir, branch);
    toast(`Showing ${branch}; the agent still runs in ${home.branch || basename(home.workdir)}`);
    return;
  }

  const ok = await ask(
    `Move this session to ${branch}?\n\n`
    + `A running agent can't change folders, and its conversation is filed under the folder it `
    + `started in. So Episko ends the session, moves the conversation to ${dir}, and resumes it there.\n\n`
    + `The conversation is kept. Anything the agent is doing right now is interrupted. `
    + (s.home ? "" : `To keep it running, use Just show it here instead.`),
    { title: "Move session", kind: "warning", okLabel: "Move & resume", cancelLabel: "Cancel" },
  );
  if (!ok) return;

  // Captured before the close: the fallback relaunch rebuilds the session as it was.
  const { project, colorKey, resumeId } = s, lineage = lineageIn(s);
  const { workdir, worktree: wasWt, branch: wasBranch } = filedAt(s);   // where the conversation is
  await stopForTranscript(id);
  // The neighbour the close hands the stage to is a hop, not a place you went (./nav).
  const release = holdNav();
  let moved = true;
  try {
    closeSession(id);
    try {
      await invoke("move_session_transcript", { sessionId: resumeId, fromWorkdir: workdir, toWorkdir: dir });
    } catch (e) {
      // Nothing was moved: relaunch where it was, not in a folder its conversation is not in.
      moved = false;
      toast("Couldn't move the session: " + e);
    }
    await launch(project, moved ? dir : workdir, {
      colorKey,
      // Drifting into the repo's main checkout is not a worktree; `colorKey` is the repo root.
      worktree: moved ? (dir === colorKey ? null : branch) : wasWt,
      branch: moved ? branch : wasBranch,
      resume: resumeId, resumeProvider: s.provider ?? undefined, lineage,
    });
  } finally {
    release();
  }
  if (moved) toast(`Session moved to ${branch}`);
}

// ---------- handoff records (./handoff decides, docs/handoff.md) ----------

export function saveHandoffs(list: HandoffRec[] = handoffs) {
  setHandoffs(list);
  localStorage.setItem("cc-handoff", JSON.stringify(list));
}
const sameRecs = (a: HandoffRec[], b: HandoffRec[]) => a.length === b.length && a.every((r, i) => r === b[i]);
export function applyHandoffEv(ev: HandoffEv) {
  const now = Date.now();
  const reduced = reduce(handoffs, ev, { user: syncStatus.user, device: syncStatus.device }, now);
  // A server with handoff off still lists its rows; they must not reopen what its caps returned.
  const next = serverHandoff?.enabled === false ? onCaps(reduced, serverHandoff, now) : reduced;
  if (sameRecs(next, handoffs)) return;
  saveHandoffs(next);
  renderAll();
}
// On every welcome, drop and sync tick: the caps decide whether an open offer is locked or back.
export function applyHandoffCaps() {
  const next = onCaps(handoffs, serverHandoff, Date.now());
  if (sameRecs(next, handoffs)) return;
  saveHandoffs(next);
  renderAll();
}

// ---------- the dev stack proposal ----------

// One headless read per project, on screen while it runs (./proposing): the card or row that
// started it draws its steps and a Stop. Cleared before the review dialog, which is no longer a read.
async function watchProposal<T>(root: string, kind: ProposeKind, said: string, read: () => Promise<T>): Promise<T | null> {
  // Every door to a headless read and an `.episko` write: home holds no project to describe.
  if (inLoose(root, looseDir)) { toast("Your home folder is no project, so there is nothing to describe"); return null; }
  if (!episkoBackend()) { toast(noModelNow()); return null; }
  if (proposals.has(root)) { toast("Already reading this project"); return null; }
  proposals.set(root, startProposing(kind, Date.now()));
  renderAll();
  if (said) toast(said);
  try {
    return await read();
  } finally {
    proposals.delete(root);
    renderAll();
  }
}

/** deploy.rs's `propose-step`: one tool call of a read somebody is watching. */
export function onProposeStep(ev: { dir: string; tool: string; input: unknown }) {
  const p = proposals.get(ev.dir), st = p && stepOf(ev.tool, ev.input, ev.dir);
  if (!p || !st) return;
  proposals.set(ev.dir, addStep(p, st));
  renderAll();
}

export function stopProposal(root: string) {
  dequeueWhere(root);
  void invoke<boolean>("stop_propose", { dir: root }).catch(() => false);
}

/** Who reads a project: Episko's model, an API through Episko's own read-only tools (docs/headless.md). */
const reader = (): string => backendLabel(episkoBackend(), episkoApis);

// deploy.rs's STOPPED: the person ended the read, so there is nothing to report but that.
const proposeFailed = (what: string, e: unknown) => toast(String(e) === "stopped" ? "Stopped. Nothing was written" : `No ${what} proposal: ${e}`);

// Headless and read-only, like the day summary: `propose_stack` runs Episko's model in the project
// with nothing but reading and searching. Nothing is written until the dialog's Apply (docs/stack.md).
export async function proposeStack(root: string): Promise<void> {
  try {
    const got = await watchProposal(root, "stack", `${reader()} is reading the project to describe its tasks. This can take a minute or two`, async () => {
      const [cfg, before, found] = await Promise.all([
        invoke<StackCfg>("stack_config", { dir: root }).catch(() => ({}) as StackCfg),
        invoke<Record<string, RunInfo>>("run_infos", { dir: root }).catch(() => ({}) as Record<string, RunInfo>),
        discoverTasks(root, root, true),
      ]);
      const real = found.filter((r) => !r.blocked);
      const tasks = real.map((r) => ({ id: r.id, cmd: taskCmd(r), background: r.background }));
      const p = await invoke<StackProposal>("propose_stack", { dir: root, prompt: describePrompt(cfg, tasks), backend: episkoBackend() });
      return { before, real, tasks, p };
    });
    if (!got) return;
    const { before, real, tasks, p } = got;
    const checked = checkProposal(p, tasks);
    const run = checkRun(p.run ?? {}, real);
    checked.dropped.push(...run.dropped);
    if (!stackSummary(checked.stack) && !p.tasks.length && !Object.keys(run.run).length) {
      await ask(proposalText(p, checked), { title: "Nothing to describe", kind: "info", wide: true, okLabel: "OK", cancelLabel: "Close" });
      return;
    }
    const text = [runSummaryText(run.run, before), proposalText(p, checked)].filter(Boolean).join("\n\n");
    const ok = await ask(text, { title: `Tasks and dev stack of ${basename(root)}`, kind: "info", wide: true, okLabel: "Apply", cancelLabel: "Discard" });
    if (!ok) return;
    // Tasks first: `down` may name one of them, and a table pointing at nothing is worse than none.
    for (const t of p.tasks) {
      await invoke("save_episko_task", { workdir: root, id: null, task: { label: t.label, run: t.run, group: null, background: false, cwd: null } });
    }
    await invoke("write_stack", { dir: root, run: run.run, stack: { up: checked.stack.up ?? null, down: checked.stack.down ?? null, compose: checked.stack.compose ?? [], pages: checked.stack.pages ?? {} } });
    const n = Object.keys(run.run).length;
    toast(`Described ${n} task${n === 1 ? "" : "s"}${p.tasks.length ? ` and added ${p.tasks.length}` : ""}. Commit .episko/ to share it`);
  } catch (e) {
    proposeFailed("dev stack", e);
  }
}

// ---------- code hosts and the proxy (Rust owns both: docs/forges.md, docs/network.md) ----------

async function readForgeHosts() {
  try {
    setForgeHosts(await invoke<HostInfo[]>("forge_hosts"));
    setForgeHostsErr(null);
  } catch (e) {
    setForgeHostsErr(String(e));
    dlog("warn", `code hosts: ${e}`);
  }
}

/** A list repaired by hand reads again here, and the dashboard still shows what the broken one said. */
export async function loadForgeHosts() {
  const broken = forgeHostsErr !== null;
  await readForgeHosts();
  if (broken && forgeHostsErr === null) await forgeReload();
}

// Before any repaint: a PR link and an open dashboard both read the list (docs/forges.md).
async function forgesChanged() {
  await readForgeHosts();
  await forgeReload();
}

/** Null when an unencrypted address was declined; a refusal rejects with the backend's sentence. */
export async function saveForgeHost(webUrl: string, sshHosts: string[], token?: string): Promise<HostInfo | null> {
  const allowHttp = /^http:/i.test(webUrl);
  if (allowHttp && !await ask(`${webUrl} is not encrypted.\n\nAnyone on the network between you and it, a proxy included, can read your token and everything Episko reads or writes there. Use https:// if the host offers it.`,
    { title: "Connect without encryption?", kind: "warning", okLabel: "Use it anyway", cancelLabel: "Cancel" })) return null;
  const h = await invoke<HostInfo>("forge_host_save", { webUrl, sshHosts, token, allowHttp });
  await forgesChanged();
  return h;
}

export async function checkForgeHost(webUrl: string) {
  try { await invoke<HostInfo>("forge_host_check", { webUrl }); } finally { await forgesChanged(); }
}

export async function forgetForgeHost(webUrl: string): Promise<boolean> {
  if (!await ask(`Remove ${webUrl}?\n\nIts token is deleted from this machine. Projects there keep their git half; their issues and pull requests are no longer shown.`,
    { title: "Remove code host", kind: "warning", okLabel: "Remove", cancelLabel: "Cancel" })) return false;
  await invoke("forge_host_forget", { webUrl });
  await forgesChanged();
  return true;
}

export async function loadProxy() {
  const p = await invoke<ProxyStatus>("proxy_status").catch(() => null);
  if (!p) return;
  const was = proxyStatus?.mode;
  setProxyStatus(p);
  if (p.mode !== was) renderMdReader(); // its web images wait for this answer
}

export async function saveProxy(d: { mode: ProxyStatus["mode"]; url: string; bypass: string }) {
  setProxyStatus(await invoke<ProxyStatus>("proxy_save", { mode: d.mode, url: d.url, bypass: d.bypass }));
  reconnectSync(); // the open socket still takes the old way
  renderMdReader();
}

export const testProxy = () => invoke<ProxyProbe[]>("proxy_check");

// ---------- Claude accounts (./accounts decides, docs/accounts.md) ----------


export function saveClaudeAccts(list: ClaudeAcct[]) {
  setClaudeAccts(list);
  localStorage.setItem("cc-claude-accounts", JSON.stringify(claudeAccts));
  syncShownAccount();
  renderSettings();
  renderAll();
}

/** The meters show the account a new session would start on. */
export function syncShownAccount() {
  const pick = launchAccount(); // null on an external engine, which launches on the login
  const target = pick ? tokenAccount(pick) : loginAcct;
  if (target) showAccount(target);
}

export async function listClaudeTokens(): Promise<string[]> {
  // A failed listing leaves the last one: an empty list would bench every account.
  const found = await invoke<string[]>("claude_tokens").catch(() => null);
  if (found) setFoundTokens(found);
  syncShownAccount();
  renderSettings();
  return found ?? foundTokens ?? [];
}

/** One cheap turn on the token: proves it, and its answer is the account's first reading. */
export async function checkClaudeAcct(label: string) {
  acctChecks[label] = { ok: acctChecks[label]?.ok ?? false, error: null, at: acctChecks[label]?.at ?? 0, busy: true };
  renderSettings();
  try {
    const c = await invoke<{ ok: boolean; error: string | null; h5: number | null; h5Reset: number | null; d7: number | null; d7Reset: number | null }>("claude_token_check", { label });
    acctChecks[label] = { ok: c.ok, error: c.error, at: Date.now() };
    if (c.ok) {
      delete limitHits[TOKEN_ID + label];
      applyAccountReadings(tokenAccount(label), {
        five_hour: c.h5 == null ? undefined : { used_percentage: c.h5, resets_at: c.h5Reset },
        seven_day: c.d7 == null ? undefined : { used_percentage: c.d7, resets_at: c.d7Reset },
      });
    }
  } catch (e) {
    acctChecks[label] = { ok: false, error: String(e), at: Date.now() };
  }
  syncShownAccount(); // a failed check takes it out of the pick
  renderSettings();
  renderAll();
}

/** A pasted token: stored first, then listed and checked. */
export async function addClaudeToken(label: string, token: string): Promise<boolean> {
  try {
    await invoke("claude_token_save", { label, token });
  } catch (e) {
    toast(String(e));
    return false;
  }
  saveClaudeAccts(addAcct(claudeAccts, label));
  void listClaudeTokens();
  void checkClaudeAcct(label);
  return true;
}

export async function removeClaudeAcct(label: string) {
  const ok = await ask(`Remove ${label}?\n\nIts token is deleted from this machine's keychain too. Sessions running on it keep running.`,
    { title: "Remove account", kind: "warning", okLabel: "Remove", cancelLabel: "Cancel" });
  if (!ok) return;
  await invoke("claude_token_forget", { label }).catch((e) => toast(String(e)));
  delete acctChecks[label];
  saveClaudeAccts(claudeAccts.filter((a) => a.label !== label)); // first: the meters move off it
  delete rlAccts[TOKEN_ID + label]; // or its last figures linger under the limits' other accounts
  saveAccts();
  void listClaudeTokens();
}

// ---------- Maintenance's service tokens (docs/accounts.md): sealed in Rust, never read back here ----------

/** Every kind and host a token is saved for. A failed listing keeps the last one. */
export async function listMaintTokens(): Promise<MaintToken[]> {
  const found = await invoke<MaintToken[]>("maint_tokens").catch(() => null);
  if (found) setMaintTokens(found);
  renderSettings();
  return found ?? maintTokens ?? [];
}

/** One cheap read of the host's API root as the token: whether it is known, as whom, and which scopes it lacks. */
export async function checkMaintToken(kind: string, host: string): Promise<void> {
  const k = `${kind}@${host}`, was = maintTokenChecks[k];
  maintTokenChecks[k] = { ok: was?.ok ?? false, who: was?.who ?? null, missing: was?.missing ?? [], error: null, at: was?.at ?? 0, busy: true };
  renderSettings();
  try {
    const c = await invoke<{ ok: boolean; who: string | null; missing: string[]; error: string | null }>("maint_token_check", { kind, host });
    maintTokenChecks[k] = { ok: c.ok, who: c.who, missing: c.missing, error: c.error, at: Date.now() };
  } catch (e) {
    maintTokenChecks[k] = { ok: false, who: null, missing: [], error: String(e), at: Date.now() };
  }
  renderSettings();
}

/** A pasted token: sealed under the slot Rust folds the host into, then listed and checked there. */
export async function addMaintToken(kind: string, host: string, token: string): Promise<boolean> {
  let slot: string;
  try {
    slot = await invoke<string>("maint_token_save", { kind, host, token });
  } catch (e) {
    toast(String(e));
    return false;
  }
  forgetTokenReads(kind);
  await listMaintTokens();
  void checkMaintToken(kind, slot);
  return true;
}

export async function removeMaintToken(kind: string, host: string): Promise<void> {
  const ok = await ask(`Forget the token for ${host}?\n\nIt is deleted from this machine's keychain. Maintenance stops reading what it read with it until you save another.`,
    { title: "Forget token", kind: "warning", okLabel: "Forget", cancelLabel: "Cancel" });
  if (!ok) return;
  await invoke("maint_token_forget", { kind, host }).catch((e) => toast(String(e)));
  forgetTokenReads(kind);
  delete maintTokenChecks[`${kind}@${host}`];
  void listMaintTokens();
}

// ---------- Episko's model (docs/headless.md): the choice, its APIs, their keys sealed in Rust ----------

// Read by the next job; nothing running changes.
export function setEpiskoModel(c: ModelChoice) {
  setEpiskoModelState(c);
  localStorage.setItem("cc-episko-model", episkoModel);
  renderSettings();
}

/** Codex's two model ids, blank for its own default; read by the next job. */
export function setEpiskoCodex(m: CodexModels) {
  setEpiskoCodexState(m);
  localStorage.setItem("cc-episko-codex", JSON.stringify(episkoCodex));
  renderSettings();
}

function saveEpiskoApis(list: ApiEntry[]) {
  setEpiskoApis(list);
  localStorage.setItem("cc-episko-apis", JSON.stringify(episkoApis));
  renderSettings();
}

/** Whether a claude is there for Auto to take; asked once at boot, and Settings repaints on the answer. */
export async function probeClaude(): Promise<void> {
  setClaudeFound(await invoke<boolean>("claude_found").catch(() => null));
  renderSettings();
}

let onSignedIn: (id: string) => void = () => {};
/** Told when an agent that was signed out no longer is: what waited for a model can go on. */
export function setOnSignedIn(fn: (id: string) => void) { onSignedIn = fn; }

/** Asks one CLI whether it is signed in. A failed question keeps the last answer. */
export async function checkLogin(id: string): Promise<Login | null> {
  const was = logins[id]?.state;
  const l = await invoke<Login>("login_state", { id }).catch(() => null);
  if (!l) return logins[id] ?? null;
  logins[id] = l;
  if (was === l.state) return l;
  dlog(l.state === "out" ? "warn" : "info", `${id}: ${l.state === "out" ? "not signed in" : `login ${l.state}`}`);
  renderSettings();
  renderAll();
  if (was === "out") onSignedIn(id);
  return l;
}
/** Asked again when the window comes back, and only of whoever was signed out. */
export function recheckLogins() { for (const id of signedOut()) void checkLogin(id); }

/** The entry ids with a key saved. A failed listing keeps the last one. */
export async function listApiKeys(): Promise<string[]> {
  const found = await invoke<string[]>("api_keys").catch(() => null);
  if (found) setApiKeys(found);
  renderSettings();
  return found ?? apiKeys ?? [];
}

/** Asks the entry's quick model for one word: the address, the key and the model in one go. Then
 *  what its strong model reads at once, which `api_window` loads first if it has to. */
export async function testEpiskoApi(id: string): Promise<void> {
  const entry = episkoApis.find((a) => a.id === id);
  if (!entry) return;
  const was = apiTests[id];
  apiTests[id] = { ok: was?.ok ?? false, text: was?.text ?? "", at: was?.at ?? 0, busy: true, window: was?.window };
  renderSettings();
  let test: ApiTest;
  try {
    const a = await invoke<{ text: string }>("episko_ask", { backend: specOf(entry), tier: "quick", prompt: TEST_PROMPT, schema: null });
    test = { ok: true, text: a.text, at: Date.now() };
  } catch (e) {
    test = { ok: false, text: String(e), at: Date.now() };
  }
  const window = await invoke<ApiWindow>("api_window", { backend: specOf(entry) }).catch(() => null);
  apiTests[id] = { ...test, window };
  renderSettings();
}

/** An entry added or changed: its key sealed first when one was typed (dropped when the server moved), then listed and tested. */
export async function saveEpiskoApi(entry: ApiEntry, key: string): Promise<boolean> {
  const problem = entryProblem(entry);
  if (problem) { toast(problem); return false; }
  const old = episkoApis.find((a) => a.id === entry.id);
  if (!old && episkoApis.length >= MAX_APIS) { toast("There is no room for another API: remove one first"); return false; }
  // The key is filed under the entry, so a new server would get the old one's key unasked.
  const moved = !key && !!old && !sameServer(old.baseUrl, entry.baseUrl) && (apiKeys?.includes(entry.id) ?? true);
  try {
    if (key) await invoke("api_key_save", { id: entry.id, key });
    else if (moved) await invoke("api_key_forget", { id: entry.id });
  } catch (e) {
    toast(String(e));
    return false;
  }
  saveEpiskoApis(old ? episkoApis.map((a) => (a.id === entry.id ? entry : a)) : [...episkoApis, entry]);
  delete apiTests[entry.id];
  await listApiKeys();
  if (moved) toast(`The base URL moved to another server, so ${entry.name}'s saved key was deleted: type it again to test`);
  else void testEpiskoApi(entry.id);
  return true;
}

export async function removeEpiskoApi(id: string): Promise<void> {
  const entry = episkoApis.find((a) => a.id === id);
  if (!entry) return;
  const chosen = episkoModel === API_PREFIX + id;
  const ok = await ask(`Remove ${entry.name}?\n\nIts key is deleted from this machine's keychain too.${chosen ? " Episko's model goes back to Auto." : ""}`,
    { title: "Remove API", kind: "warning", okLabel: "Remove", cancelLabel: "Cancel" });
  if (!ok) return;
  await invoke("api_key_forget", { id }).catch((e) => toast(String(e)));
  delete apiTests[id];
  if (chosen) setEpiskoModel("auto");
  saveEpiskoApis(episkoApis.filter((a) => a.id !== id));
  void listApiKeys();
}

// A pane's text with xterm's soft wraps joined back; a hard wrap is ./accounts' to undo.
function paneLines(s: Sess): string[] {
  const b = s.term?.buffer.active;
  const out: string[] = [];
  if (!b) return out;
  // The token is printed at the bottom of a fresh shell; this runs every second for 15 minutes.
  for (let i = Math.max(0, b.length - 200); i < b.length; i++) {
    const line = b.getLine(i);
    if (!line) continue;
    const t = line.translateToString(true);
    if (line.isWrapped && out.length) out[out.length - 1] += t; else out.push(t);
  }
  return out;
}

const SETUP_WATCH_MS = 15 * 60_000;
/**
 * `claude setup-token` prefilled in a shell; the token it prints is read off the pane, stored,
 * and the shell closed so it is not left on screen. Nobody copies a wrapped line by hand.
 */
export async function setupClaudeToken(label: string) {
  if (!validLabel(label)) { toast("A name may use letters, digits, dots, dashes and underscores"); return; }
  const home = await homeDir().catch(() => "");
  if (!home) { toast("No home folder to open the shell in"); return; }
  const id = await prefillShell("claude setup-token", home, "claude setup-token");
  toast(`Press Enter, then sign in as ${label} in the browser`);
  const until = Date.now() + SETUP_WATCH_MS;
  const t = window.setInterval(() => {
    const s = sessions.get(id);
    if (!s || Date.now() > until) { clearInterval(t); return; }
    const token = tokenFromLines(paneLines(s));
    if (!token) return;
    clearInterval(t);
    void addClaudeToken(label, token).then((ok) => {
      if (!ok) return;
      closeSession(id);
      toast(`Saved ${label}. The shell is closed so the token isn't left on screen`);
    });
  }, 1000);
}

/** A turn refused for its quota: that account sits out, and the session is offered the next one. */
export function onLimitHit(s: Sess) {
  const id = s.account ? TOKEN_ID + s.account : loginAcct?.id, now = Date.now();
  const again = !!id && (limitHits[id] ?? 0) > now; // a revive retry refused again: asked once already
  const r = id ? acctReading(id) : null;
  if (id) limitHits[id] = hitUntil(r, now, quotaHit(s.apiErr?.detail ?? "", r));
  syncShownAccount();
  if (again || s.external || !claudeAccts.length) return;
  const next = launchAccount(s.account);
  if (!next) return;
  actToast(`${s.account ?? "Your account"} is at its limit. Resume this session on ${next}?`,
    [{ label: `Resume on ${next}`, run: () => void resumeOnAccount(s.id, next) }], 30_000);
}

export async function resumeOnAccount(id: string, label: string) {
  const s = sessions.get(id);
  if (!s) return;
  const { project, colorKey, resumeId } = s, lineage = lineageIn(s);
  const { workdir, worktree, branch } = filedAt(s);
  await stopForTranscript(id);
  const release = holdNav();
  try {
    closeSession(id);
    await launch(project, workdir, { colorKey, worktree, branch, resume: resumeId, account: label, lineage });
  } finally {
    release();
  }
}

// ---------- where it runs ----------

// The repo root's file, not `root`'s: a subfolder project or a worktree shares its main checkout's.
const teamFile = (root: string) => invoke<string>("episko_toml_path", { dir: root });

/** Open the file `[deploy]` and `[maintenance]` are written to. */
export async function openTeamFile(root: string): Promise<void> {
  await openFileOrRead(await teamFile(root).catch(() => `${root}/.episko/episko.toml`));
}

// A new committable file is asked about once more: Apply answered for the table, not the file.
async function writeTable(root: string, table: string, write: (create: boolean) => Promise<unknown>): Promise<boolean> {
  try {
    await write(false);
    return true;
  } catch (e) {
    if (String(e) !== NO_FILE) throw e;
  }
  const file = await teamFile(root).catch(() => "");
  const at = file ? basename(file.replace(/[\\/]\.episko[\\/]episko\.toml$/, "")) : basename(root);
  const make = await ask(`${at} has no \`.episko/episko.toml\` yet. Create it to hold \`[${table}]\`? It is a new file to commit.`,
    { title: "Create .episko/episko.toml", kind: "info", okLabel: "Create", cancelLabel: "Cancel" });
  if (make) await write(true);
  return make;
}

// The stack describer's agent with a narrower question, read-only and headless; nothing is
// written until Apply, and nothing connects anywhere until a click (docs/maintenance.md).
export async function proposeDeploy(root: string): Promise<void> {
  if (whereAnswering.has(root)) { toast(`${basename(root)}: its proposal is waiting for your answer`); return; }
  dequeueWhere(root); // asked here, so the fleet's queue must not read it a second time
  try {
    const got = await readDeploy(root, `${reader()} is reading the project to find where it runs. This can take a minute or two`);
    if (got) await answering(root, applyDeploy(root, got));
  } catch (e) {
    proposeFailed("deploy", e);
  }
}

const dequeueWhere = (root: string) => { const i = whereQueued.indexOf(root); if (i >= 0) whereQueued.splice(i, 1); };
// A read is done but its Apply is not: the project is held until the person answers.
async function answering(root: string, apply: Promise<void>): Promise<void> {
  whereAnswering.add(root);
  renderAll();
  try { await apply; } finally { whereAnswering.delete(root); renderAll(); }
}

type DeployRead = { current: DeployCfg | null; p: DeployProposal };
const readDeploy = (root: string, said: string) => watchProposal(root, "deploy", said, async (): Promise<DeployRead> => {
  const current = await invoke<unknown>("deploy_config", { dir: root }).then(narrowDeploy, () => null);
  return { current, p: await invoke<DeployProposal>("propose_deploy", { dir: root, prompt: deployPrompt(current), backend: episkoBackend() }) };
});

async function applyDeploy(root: string, { current, p }: DeployRead): Promise<void> {
  const checked = checkDeploy(p);
  const text = deployText(p, checked, current);
  if (isEmptyDeploy(checked.deploy)) {
    await ask(text, { title: `Nowhere to point at in ${basename(root)}`, kind: "info", wide: true, okLabel: "OK", cancelLabel: "Close" });
    return;
  }
  if (!await ask(text, { title: `Where ${basename(root)} runs`, kind: "info", wide: true, okLabel: "Apply", cancelLabel: "Discard" })) return;
  const deploy = checked.deploy;
  if (!await writeTable(root, "deploy", (create) => invoke("write_deploy", { dir: root, deploy, create }))) return;
  toast(`${basename(root)}: [deploy] written. Commit .episko/ to share it`);
  // Only a project Maintenance already read: the write dropped the detection and the old probe.
  if (maintOf(root)) void scanProject(root, false);
}

// Several projects asked at once (the Servers tab's *Find where they run*): two reads at a time, each
// answered in its own Apply, which confirm.ts queues and which never holds a read's place.
const WHERE_AT_ONCE = 2;
let whereLive = 0;
export function proposeDeploys(roots: readonly string[]): void {
  if (!episkoBackend()) { toast(noModelNow()); return; }
  const fresh = roots.filter((r) => !inLoose(r, looseDir) && !whereQueued.includes(r) && !proposals.has(r) && !whereAnswering.has(r));
  if (!fresh.length) return;
  whereQueued.push(...fresh);
  toast(`${reader()} reads ${fresh.length === 1 ? "1 project" : `${fresh.length} projects`}, two at a time, to find where each runs. Each answer asks before it writes`);
  pumpWhere();
  renderAll();
}
/** Stop: nothing queued starts, and every read of where a project runs ends without writing. */
export function stopDeploys(): void {
  whereQueued.length = 0;
  for (const [r, p] of proposals) if (p.kind === "deploy") stopProposal(r);
  renderAll();
}
function pumpWhere(): void {
  while (whereLive < WHERE_AT_ONCE && whereQueued.length) {
    const root = whereQueued.shift()!;
    whereLive++;
    void readDeploy(root, "").then(
      (got) => { if (got) void answering(root, applyDeploy(root, got)).catch((e) => toast(`${basename(root)}: ${e}`)); },
      (e) => { if (String(e) !== "stopped") toast(`${basename(root)}: no [deploy] proposal: ${e}`); },
    ).finally(() => { whereLive--; pumpWhere(); renderAll(); });
  }
}

// The same reader asked about `[maintenance]`'s keys, told what Maintenance could not settle on its
// own; only those keys are written, and only after Apply (docs/maintenance.md).
export async function proposeMaint(root: string): Promise<void> {
  try {
    const got = await watchProposal(root, "maint", `${reader()} is reading the project's branches, releases and scanners. This can take a minute or two`, async () => {
      const current = await invoke<unknown>("maint_setup", { dir: root }).then(narrowMaintCfg, () => null);
      const inp = maintInput(root);
      const asks = inp ? coverRows(inp).filter((r) => r.cfg).map((r) => `${r.label}: ${r.text}`) : [];
      return { current, p: await invoke<MaintCfgProposal>("propose_maint", { dir: root, prompt: maintPrompt(current, asks), backend: episkoBackend() }) };
    });
    if (!got) return;
    const { current, p } = got;
    const checked = checkMaintCfg(p);
    const text = maintCfgText(p, checked, current);
    const maintenance = checked.maintenance;
    if (isEmptyMaintCfg(maintenance) && !maintCfgLosses(current, maintenance).length) {
      await ask(text, { title: "Nothing to set", kind: "info", wide: true, okLabel: "OK", cancelLabel: "Close" });
      return;
    }
    if (!await ask(text, { title: `Maintenance settings of ${basename(root)}`, kind: "info", wide: true, okLabel: "Apply", cancelLabel: "Discard" })) return;
    if (!await writeTable(root, "maintenance", (create) => invoke("write_maint", { dir: root, maintenance, create }))) return;
    toast("[maintenance] written. Commit .episko/ to share it");
    if (maintOf(root)) void scanProject(root, false);
  } catch (e) {
    proposeFailed("maintenance", e);
  }
}
