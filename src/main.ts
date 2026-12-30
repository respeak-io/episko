// First, before anything reads a `cc-` key: a preview build keeps its settings apart (./channel).
import "./channelhook";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { homeDir } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import { hasSessionState, isAgent, isClaude, isExited, liveFanout, statusKey, type AgentCli, type Sess } from "./types";
import { applyAgentEventToFleet, type ProviderEvent } from "./agents";
import { providerAdapter } from "./providers";
import { setProtocolLogger } from "./providers/protocol";
import { queuePermission } from "./permissions";
import { $, actToast, chord, IS_MAC, IS_TAURI, IS_WIN, navHeld, setStageHome, setStageMoved, setTipCard, stageHeadPath, takeStage, toast, wireTips } from "./dom";
import { menuOpenFrom, openMenu, wireMenu, type MenuSpec } from "./menu";
import { projMoreSpec, stageMoreSpec, topMoreSpec } from "./moremenus";
import { ask } from "./confirm";
import { updateTray } from "./tray";
import {
  closeAttnPop, closeCostPop, closeEnginePop, closeFootMenus, closeIoPop, closeShortPop,
  closeUsagePop,
  renderAttn, renderFoot, renderTelemetry, setEngine, setFooterCloseColorPop,
  setFooterMenuHost, setFooterSetActive,
} from "./footer";
import { atlasRunEnded, atlasTurnEnded, capturedCommits, hasAtlas, openHistory as openAtlasHistory, openShows, paintShown, setAtlasHost, setupAtlas, wireAtlas } from "./atlasui";
import { closePalette, onAskText, openPalette, renderKbar, setPaletteHost } from "./palui";
import { dropSheetOf, setSheetHook } from "./cleanupui";
import {
  closeColorPop, closeCtxMenu, ctxMenuOpen, openAgentPicker, openColorPopover, openGhPicker, openNewGroup, setProjMenuHost,
} from "./projmenu";
import {
  clickCardFold, holdCardsForTour, jumpToPrompt, renderInspector, setCtxMode, setInspMenuHost, tickDwell, tickProcs, tickTask,
  toggleFileGroup, toggleOutlineAll, toggleOutlineGroup, togglePlanAll, wireInspMenu, wireOutlineHover, wireTaskActs,
} from "./inspector";
import {
  callSheetOpen, closeCallSheet, copySelectedCall, openCallSheet, renderCallSheet, selectCall,
} from "./callsheet";
import { closeQuestions, openQuestions, questionsOpen, renderQuestions } from "./questions";
import { closeMdReader, mdReaderOpen, openFileOrRead } from "./mdreader";
import { closeImgViewer, imgViewerOpen, setImgPrefsSaver } from "./imgviewer";
import { applyFontSize, bumpFont, isCopyChord, markPrompt, refit, trimScrollback } from "./terminal";
import { setPrLinkOpener } from "./weblink";
import {
  addProject, addProjectPath, collapseAllProjGroups, cycleSort, openProjectFolder,
  followSessionDrift, openTouchedFile, removeFavorite, resolvePermission, revealActiveFolder,
  revealTouchedFile,
  copyPath, copyText, foldEveryCard, foldInspCard, seedFreshLook, toggleFootSegUndoable, toggleInspCard, openTerminalIn, setActionsRenderAll, resetBar, toggleBarButton, setAttnPrefs, setAutoFetchPrefs, setDefaultAgent, setKeyPrefs,
  setPeekPrefs, setPermMode, setProjectAgent, setProjectGhAccount, setProjectShareMode, moveWorkLogToServer, setGhReload, refreshGhAccounts,
  setProjectPerm, setProjectFetch, setProjectTools, setAgentTools, setSpawnPrefs, setFleetAuto, setProjectFleet, setProjectShip,
  setRevivePrefs, setTitlePrefs,
  setFootSeg, setRowPrefs, setFx, applyFx, setWindowFocused, setSort, setSoundPrefs, setWtGroup,
  setCmpBase, shelveSessionAsked, closeSessionAsked, tickRevive,
  setVitalsPrefs, setOutlinePrefs, setMdPrefs, setScrollback, setTermSplit, setDriftAuto, setPrLinks, setShelvedTree, setLoosePlace, setCopyChord, setCloseAskIdle,
  setPaneLow, syncPanePriority, setQuitKills, syncQuitKills, setPaneKill, syncPaneKill, setClosePreview, setProcWatch, setCpuPerCore,
  openDevtools, onProposeStep, openTeamFile, proposeDeploy, proposeDeploys, stopDeploys, stopProposal, proposeMaint, proposeStack, saveMaintSetup, maintSwitchOff, setMaintSwitched, hideMaintPromo, setProjectAtlas, setProjectMaint, setMaintGlobal, reloadUi, applyHandoffEv, applyHandoffCaps, saveHandoffs, stopForTranscript,
  toggleInsp, togglePastOpen, toggleProjGroup, toggleRail,
  onLimitHit, syncShownAccount, launchTogether,
  loadForgeHosts, saveForgeHost, checkForgeHost, forgetForgeHost, setForgeReload, loadProxy, saveProxy, testProxy,
  saveClaudeAccts, listClaudeTokens, checkClaudeAcct, addClaudeToken, setupClaudeToken, removeClaudeAcct,
  listMaintTokens, addMaintToken, checkMaintToken, removeMaintToken,
  setEpiskoModel, setEpiskoCodex, probeClaude, listApiKeys, saveEpiskoApi, testEpiskoApi, removeEpiskoApi,
  checkLogin, recheckLogins, setOnSignedIn,
} from "./actions";
import { playSound, setSoundLogger } from "./chime";
import { endBg, foldPages, joinWraps, liveServers, type ProcWatch } from "./servers";
import {
  closeServersPop, killProc, paneClosing, paneEnded, type PaneEndedEv, pollServers, portsOf, renderServers, setServersCloseMenus,
  setServersCloseSession, setServersConfirmEnds,
  setServersRepaint, setServersSetActive,
} from "./serversui";
import { exitSound, hookSound, limitCrossed, soundSnap } from "./sound";
import {
  activeCwd, activeProjectCtx, closeRunGroup, closeSession, focusInGroup, handToTerminal,
  adoptOrphans, launch, launchShell, launchTask, launchWorktree, newFleetAgent, noteDrift, openFleetAgent,
  noteGitCommand, openPlainTerminal, openRunGroup, openShellFor, pollIo, refreshGitViews,
  refreshPaneCaps, refreshSessionStats, renderHeader, requestLaunch, rerunRunGroup, runGit, tickAutoFetch,
  scheduleDismiss, setActive, setPanesOnClose, setPanesRenderAll, shelveSession,
  stageMoreIn, syncStageButtons, toggleRunGroup, prefillFresh,
} from "./panes";
import {
  maybeRunOnStop, setTaskRunCloseSession, setTaskRunLaunchTask, setTaskRunListens, setTaskRunSetActive,
} from "./taskrun";
import {
  flushRoster, forgetDormant, jumpExternal, leaveMirror, loadDormants, openDormant, openExternal,
  queueRosterSave, refreshDirtyStates, refreshExternals,
  renderExtHeader, renderExtInspector, renderPastHeader, renderPastInspector,
  resumeDormant, setMirrorLaunch, setMirrorRenderAll, setMirrorSetActive,
} from "./mirror";
import { askingOf, mcpExit, mcpOutput, noticeStatus, onMcpCall } from "./mcp";
import { rowLabel } from "./sidebarview";
import { sessionClosed, setNoticeHost, tickNotices, userSpoke } from "./notices";
import { resumeAfterUpdate, switchChannel } from "./update"; // also owns its footer chip, listeners and launch check
import { probeIcon, setIconRepaint } from "./icons";
import {
  applyLoads, closePeek, initFileDrop, initProjectDnD, initRailHold, initSidebarPeek, renderMini, renderSidebar,
  reorderGuardUntil, sessCard, setReorderGuard, setSidebarRenderAll, setSidebarSetSort,
} from "./sidebar";
import { closeBranchPop } from "./bpop";
import {
  closeWt, openSessionBranchPop, setWtCloseSession, setWtHandToTerminal, switchCheckout,
  setWtLaunch, setWtOnBranchSwitched, setWtRefreshGit, setWtRenderAll,
  setWtSaveCmpBase, setWtSetActive,
} from "./worktree";
import {
  dbgLog, dbgSnapshot, dlog, flushDebug, renderDbgBadge, renderDbgPanel, telem,
  toggleDbg, currentDrift, tickVitals,
} from "./debug";
import { basename, nfcPath, setHome } from "./format";
import { keyCap } from "./svgicons";
import { account, rl, setRlLogger } from "./rl";
import { closeCafPop, initCaf, reconcileCaf, setCafHost } from "./caffeinate";
import { closeSignoffPop, openSignoffPop, setSignoffHost, signoffPopOpen } from "./signoff";
import { syncBars, wireBars } from "./barsui";
import { headTabs, pickHeadTab, tabMenuSpec, wireHeadTabs } from "./headtabs";
import { confirmEnds, setClosePreviewOff } from "./closepreview";
import { closeDiff, diffOpen, openDiff, setDiffCloseFootMenus, setDiffHost } from "./diffview";
import { closeExplorer, explorerOpen, openExplorer, setExplorerCloseFootMenus } from "./explorer";
import { closeGraph, graphEscape, graphOpen, openGraph as openGraphFor, setGraphHost } from "./graphview";
import { changelogOpen, closeChangelog, initChangelog, openChangelog, versionUnread } from "./changelogui";
import { initCompositorReset, resetCompositor } from "./compositorresetui";
import { BACKEND_AGENTS } from "./providers/signin";
import { initSetup, openSetup, setupExit, setupFocus, setupOutput } from "./setupui";
import { initTour, seed, setTourHost, spotlight, startChapter, startPlan, tourTick } from "./tourui";
import {
  closeDashboard, dashBranchSwitched, dashEscape, dashKey, dashLaunchHint, dashPlace, dashToday, openDashboard,
  atlasTabChanged, openDashboardAt, openDashboardAtlas, openDashboardMaint, refreshDashWorkset, releaseClaimFor, resumeSummaries, setDashSummaries, reloadDashGh, renderDash, renderDashHeader,
  reloadDashForge,
  setDashHost, wireDashboard,
  dashPlaceLive,
  dashMaintSwitched, dashMaintUp,
} from "./dashboard";
import {
  closeFleet, fleetEscape, fleetMaintSwitched, fleetPlace, fleetPlaceLive, maintOnBoot, openFleet, openFleetAt, renderFleet, renderFleetHeader, tickFleetLoad,
  setFleetHost, showFleetMaint, wireFleet,
} from "./fleetui";
import { MAINT_SUBS, tabName, type MaintSub } from "./maintview";
import { maintAny, setMaintRender } from "./maintscan";
import { closeMaintPop, maintPopOpen, openMaintPop, renderMaintBadge, setMaintPopHost, wireMaintPop } from "./maintpop";
import { closeMaintGuide, maintGuideOpen } from "./maintui";
import { closeMaintSetup, maintSetupOpen, openMaintSetup, setMaintSetupHost } from "./maintsetupui";
import {
  closePrReview, closeReviewRow, openPrLink, openPrReview, prReviewEscape, renderReviewHeader, setReviewHost, wireReview,
} from "./reviewui";
import {
  askTrust, closeInputPrompt, closeRunPicker, closeTaskManager, mgrEdit, openRunPicker,
  renderMgr, runDefaultTask, setMgrEdit, setTaskUiHost,
} from "./taskui";
import {
  applySettingChange, closeSettings, keyRecording, openSettings, openSettingsOn, refreshProviderPlugins, setSettingsHost, settingRegistry,
  settingsIndex, settingsOpen,
  openForgeSettings,
  type PrivacyAsk,
} from "./settings";
import { closeUsage, openUsage, refreshTokens, renderUsage, usageOpen } from "./usagedlg";
import { closeProjectSettings, openProjectSettings, projSettingsOpen, renderProjSettings, setProjSetHost } from "./projsettings";
import { closeHistory, histOpen, initHistoryEvents, openHistory } from "./historyui";
import {
  applyHook, applyStatusline, permCmd, riskLevel, setOnPrompt, setOnSessionTouched, setOnTurnEnd,
  setPhase, stopFailureLine, turnOpen,
} from "./phase";
import {
  activeId, ALL_ENGINES, availEngines, dashMirror, dirtyStale, dormants, externals, extMirrorId,
  claudeAccts, copyChord, FAVORITES, fleetMirror, reviewMirror, keyPrefs, markWorkdirStale, mirror, pastMirrorId, sessions, setAvailAgents, setAvailEngines,
  setBgLogHealth, setDormants, setFleetDir, setLooseDir, setTelemetryUp, setTermEngine, setTermFontSize, sortMode, SORT_META, SORT_MODES, projGroups, stageGroup, TERM_FONT_DEFAULT, termEngine, driftAuto,
  vitalsPrefs, removingWt, openReviews, fleetDir, looseDir, type BgLogHealthEvent,
  proxyStatus,
  closedPanes, episkoBackend, installedAgents,
} from "./state";
import { inLoose } from "./loose";
import { inFleet } from "./fleetagent";
import { driftRepair } from "./gitwatch";
import { activeBind, comboMatches, comboText, digitOf, matchAction, type KeyAction } from "./keys";
import { emptyNav, navTip, peek, step, visit, type Loc, type NavDir, type Place } from "./nav";
import { groupKey, orderedSessions, stageMembers, syncAttn } from "./grouping";
import { flushIo, flushUsageDetail } from "./usage";
import { openReview, refreshReview, setReviewReload } from "./syncreview";
import {
  beatPresence, forgetSync, hookStorage, onSyncEvent, pairSync, pathsOfId, projectIdOf, reconnectSync, setSyncHeaders, setSyncHost, startSync,
  setHandoffSink,
  syncMemory, tickSync, type SyncOut,
} from "./synclink";
import { renderSync } from "./syncui";
import { closeHandoff, dismissHanded, handoffOpen, onHandoffEvent, openIncoming, openSend, setHandoffHost, settleDue, takeBack } from "./handoffui";
import {
  exitWaiters, setTaskLauncher, setTaskLogger, setTaskRepaint, setTaskToast,
} from "./tasks";

// Before anything writes: every localStorage write passes ./synclink's watch (docs/sync.md).
hookStorage();

// The fleet session's folder; an empty answer still releases the launches waiting on it.
void invoke<string>("fleet_dir").then(setFleetDir, (e) => { dlog("warn", `fleet folder: ${e}`); setFleetDir(""); });
// The home folder, where sessions without a project run (docs/sessions.md); the same release on failure.
void invoke<string>("loose_dir").then((d) => setLooseDir(nfcPath(d)), (e) => { dlog("warn", `home folder: ${e}`); setLooseDir(""); });

// One-time import of the pre-rename (io.respeak.cclauncher) localStorage: macOS keys a
// WKWebView store to its bundle id, so the renamed app booted empty. Fill-absent only,
// so an install with its own data is never clobbered; a reload re-enters with it present.
void (async () => {
  const DONE = "cc-legacy-import-done";
  if (localStorage.getItem(DONE)) return;
  try {
    const legacy = await invoke<Record<string, string>>("read_legacy_localstorage");
    let imported = 0;
    for (const k in legacy) {
      if (k.startsWith("cc-") && localStorage.getItem(k) === null) {
        localStorage.setItem(k, legacy[k]);
        imported++;
      }
    }
    localStorage.setItem(DONE, new Date().toISOString());
    if (imported > 0) location.reload();
  } catch {
    // Non-macOS or read failed: the flag stays unset so a later launch can retry.
  }
})();

// The header is the title bar (lib.rs's window block); CSS needs the platform class
// before first paint. Never stamped in a browser: in dev this HTML opens in a plain tab,
// where the Windows controls could only throw.
if (IS_TAURI) document.documentElement.classList.add(IS_MAC ? "mac" : IS_WIN ? "win" : "linux");
applyFx(); // before first paint, or every infinite animation starts and is then cancelled

// index.html hard-codes the mac glyphs; everything rendered from TS goes through MOD/chord.
document.querySelectorAll("kbd").forEach((k) => { if (k.textContent === "⌘") k.innerHTML = IS_MAC ? keyCap("⌘") : "Ctrl"; });
if (!IS_MAC) {
  document.querySelectorAll<HTMLElement>("[title]").forEach((el) => { if (el.title.includes("⌘")) el.title = el.title.replace(/⌘/g, "Ctrl+"); });
  const fk = document.querySelector(".fseg.fk");
  if (fk) fk.textContent = `${chord("K")} · ${chord("1")}–9 switch · ${chord("B")} sidebar · ${chord("I")} inspector · ${chord("±")} font`;
}
if (!ALL_ENGINES.some((e) => e.id === termEngine)) setTermEngine("embedded");

// ---------- config ----------
homeDir().then((h) => { setHome(h.replace(/[/\\]+$/, "")); }).catch(() => {});
// Seam wiring: leaf modules reach this layer through setters that default to a no-op,
// so each stands alone in a test (the settable-hook rule in src/CLAUDE.md).
setRlLogger(dlog);
setOnTurnEnd((s) => { void maybeRunOnStop(s); atlasTurnEnded(s); });
// The outline's anchor has to be taken now: the marker records where the pane's buffer was
// when the question was asked, and a line number found later would have moved.
setOnPrompt((s, p) => { userSpoke(s, p); markPrompt(s, p.id); });
// Nothing watches the filesystem: a settled tool call is the only sign that a session
// changed its checkout, so it queues the working-set re-read and pokes the git views.
setOnSessionTouched((s, tool, data) => {
  markWorkdirStale(s, tool); noteGitCommand(data?.tool_input?.command); noteDrift(s, tool, data);
  repairDrift(s);
});
function repairDrift(s: Sess) {
  const repair = driftRepair(s.drift, driftAuto, s.driftSeen ?? null, !!liveFanout(s));
  if (repair) void followSessionDrift(s.id, repair);
}
setTaskLauncher(launchTask);
setTaskLogger(dlog);
setTaskToast(toast);
setTaskRepaint(renderAll);
// Every surface that draws a project icon; `renderFleet` is a no-op unless it is on stage.
setIconRepaint(() => { renderSidebar(); renderMini(); renderFleet(); });
setSidebarSetSort(setSort);
setSidebarRenderAll(renderAll);
setFooterCloseColorPop(closeColorPop);
setFooterSetActive(setActive);
setServersCloseMenus(closeFootMenus);
setServersSetActive(setActive);
setServersRepaint(renderAll);
setServersCloseSession(closeSession);
setServersConfirmEnds(confirmEnds);
// ⌘P: the explorer on whatever owns the stage, via activeCwd() so a worktree session
// explores its own checkout rather than the repo it groups under.
function openProjectFiles() {
  const wd = activeCwd();
  if (!wd) { toast("No project on screen"); return; }
  void openExplorer(wd, basename(wd));
}
// Switched off, Settings › Maintenance; else the fleet's board (⌘K and the top bar's ⋯).
function openMaintView(sub: "overview" | "security") {
  if (!maintAny()) { openSettingsOn("maint"); return; }
  showFleetMaint(sub); if (!fleetMirror()) openFleet();
}
setPaletteHost({
  setActive, resolvePermission, openPlainTerminal, closeSession: closeSessionAsked, shelveSession: shelveSessionAsked, addProject,
  cycleSort, toggleInsp, toggleRail, requestLaunch,
  revealActiveFolder, openProjectFolder, openProjectFiles, openUsage, openFleet, openFleetAgent: (prompt) => { void openFleetAgent(prompt); }, newFleetAgent: () => { void newFleetAgent(); },
  setupAtlas: () => {
    const at = activeProjectCtx();
    if (!at || inLoose(at.path, looseDir) || inFleet(at.path, fleetDir)) { toast("Open the project first, then set up its atlas"); return; }
    void setupAtlas(at.project, at.path);
  },
  openMaint: openMaintView,
  settingsItems: () => settingsIndex().map((s) => ({ key: `${s.tab}/${s.row}`, label: s.label, sub: s.sub, tabLabel: s.tabLabel, hint: s.hint, run: () => openSettingsOn(s.tab, s.row) })),
  openSettings: (tab, row) => { if (tab) openSettingsOn(tab, row); else openSettings(); },
  setEntries: settingRegistry,
  applySetting: (key, value) => { const r = applySettingChange(key, value); if (!r.ok) toast(r.reason); },
  spotlight,
});
setProjMenuHost({
  renderAll, requestLaunch, launchWorktree, launchShell, setProjectAgent, openProjectFolder,
  addProjectPath, removeFavorite, setGhAccount: setProjectGhAccount, openShellFor, closeSession: closeSessionAsked,
  setShareMode: setProjectShareMode, openProjectSettings,
});
const offerAtlas = (root: string, on: boolean) => { setProjectAtlas(root, on); atlasTabChanged(); };
setProjSetHost({
  setAgent: setProjectAgent, setPerm: setProjectPerm, setFetch: setProjectFetch, setTools: setProjectTools, setFleet: setProjectFleet, setShip: setProjectShip, setMaint: setProjectMaint, setAtlas: offerAtlas, setGh: setProjectGhAccount,
  setShare: setProjectShareMode, moveLog: moveWorkLogToServer, refreshGh: refreshGhAccounts,
  hasDigest: (root) => invoke<boolean>("has_digest", { root }).catch(() => false),
  setupStack: (root) => void proposeStack(root), openStackFile: (root) => void openFileOrRead(`${root}/.episko/episko.toml`),
  openTeamFile: (root) => void openTeamFile(root), setupDeploy: proposeDeploy, setupMaint: proposeMaint, stopPropose: stopProposal,
  trust: (root) => void askTrust(root, basename(root), "just", renderProjSettings),
});
// ./signoff must not import ./panes: that would close a cycle through ./footer.
setSignoffHost({ closeFootMenus, renderAll, shelveSession, closeSession });
setClosePreviewOff(() => {
  setClosePreview(false);
  toast("Closing no longer lists what it ends · Settings › Launching brings the list back");
});
setTaskRunSetActive(setActive);
setTaskRunCloseSession(closeSession);
setTaskRunLaunchTask(launchTask);
setTaskRunListens((id) => portsOf(id).length > 0);
setPanesRenderAll(renderAll);
setSheetHook(renderAll); // the header's dot turns pink while a proposal waits
setPanesOnClose((id, s) => { paneClosing(id); dropSheetOf(id); sessionClosed(s); }); // a proposal outlives no proposer
setActionsRenderAll(renderAll);
setMirrorSetActive(setActive);
setMirrorLaunch(launch);
setMirrorRenderAll(renderAll);
setSettingsHost({
  setSort, setEngine, bumpFont, applyFontSize,
  setWtGroup, setPermMode, setDefaultAgent, setPeekPrefs, setTitlePrefs, setSoundPrefs, setKeyPrefs, setAttnPrefs, setAutoFetchPrefs, setAgentTools, setSpawnPrefs, setFleetAuto,
  setMaintOn: setMaintGlobal, openMaintSetup,
  setRevivePrefs,
  startTour: startChapter, openSetup, setDashSummaries,
  setFootSeg, setBarButton: toggleBarButton, resetBar, setRowPrefs, setFx, setInspCard: toggleInspCard,
  setVitalsPrefs, setOutlinePrefs, setMdPrefs, setScrollback, setTermSplit, setDriftAuto, setPrLinks, setShelvedTree, setLoosePlace, setCopyChord, setCloseAskIdle,
  setPaneLow,
  setQuitKills, setPaneKill, setClosePreview,
  setProcWatch: (w: ProcWatch) => { setProcWatch(w); void pollServers(); },
  setCpuPerCore: (on: boolean) => { setCpuPerCore(on); void pollServers(); },
  openDevtools, reloadUi, resetCompositor: () => { void resetCompositor(); },
  setUpdateChannel: switchChannel,
  refreshAgents: () => refreshAgents(false),
  vitalsDrift: currentDrift,
  // The rail's doors, and whether a release intro has been read (`@new`).
  openUsage, openWhatsNew: () => openChangelog(), versionUnread,
  // macOS access: a probe, a pane we can only point at, and what the system log kept.
  fullDiskAccess: () => invoke<boolean>("full_disk_access"),
  openPrivacyPane: (pane) => invoke("open_privacy_pane", { pane }),
  resetAppDataPrompts: () => invoke("reset_app_data_prompts"),
  privacyAsks: () => invoke<PrivacyAsk[]>("privacy_asks"),
  syncPair: pairSync, syncForget: forgetSync, syncReconnect: reconnectSync, syncSetHeaders: setSyncHeaders,
  syncReview: openReview,
  // One dialog at a time at this depth: the project's panel replaces Settings rather than stacking on it.
  openProjectSettings: (k) => { closeSettings(); openProjectSettings(k); },
  saveClaudeAccts, listClaudeTokens, checkClaudeAcct, addClaudeToken, setupClaudeToken, removeClaudeAcct,
  listMaintTokens, addMaintToken, checkMaintToken, removeMaintToken,
  setEpiskoModel, setEpiskoCodex, listApiKeys, saveEpiskoApi, testEpiskoApi, removeEpiskoApi,
  loadForges: loadForgeHosts, saveForge: saveForgeHost, checkForge: checkForgeHost, forgetForge: forgetForgeHost,
  loadProxy, saveProxy, testProxy,
  openLink: (url) => { openUrl(url).catch((e) => toast("Couldn't open the link: " + e)); },
});
setInspMenuHost({
  toggle: toggleInspCard, fold: foldInspCard, foldAll: foldEveryCard,
  settings: () => openSettingsOn("inspector", "cards"), copy: (text) => { void copyText(text); },
});
setFooterMenuHost({ toggle: toggleFootSegUndoable, settings: () => openSettingsOn("statusbar") });
setTourHost({
  pasteToActive: (text) => {
    const s = activeId ? sessions.get(activeId) : null;
    if (!s) return;
    // No PTY of ours behind an external engine: say so rather than fail silently.
    if (s.external) { toast("This session runs in your terminal — type it there"); return; }
    void invoke("write_pty", { sessionId: s.id, data: text }).catch(() => {});
  },
  openSettingsAt: openSettingsOn,
  // Toggle rather than set the class, so the button state stays ./actions' problem.
  ensure: (need) => {
    const app = $("app");
    if (need === "rail" && app.classList.contains("rail-mini")) toggleRail();
    if (need === "inspector" && app.classList.contains("insp-off")) toggleInsp();
    if (need === "today") dashToday();
    if (need === "cards") holdCardsForTour(true);
  },
  release: () => holdCardsForTour(false),
  renderAll,
});
wireTips();
setTipCard(sessCard);
wireMenu();
wireInspMenu();
setSoundLogger(dlog);
// ./menu dismisses on pointerdown, which has already passed by the time a click reaches here,
// so unlike #ctxMenu these need no deferral.
const chipAt = (sel: string) => document.querySelector<HTMLElement>(sel) ?? $("dashHere");
setDashHost({
  openMaintSetup, setMaint: setProjectMaint,
  launch: (project, workdir, opts) => launch(project, workdir, opts),
  requestLaunch: (project, path, known) => { requestLaunch(project, path, known); },
  openTerminal: (dir) => { openTerminalIn(dashMirror()?.name ?? basename(dir), dir); },
  switchBranch: (project, dir, branch, base) => switchCheckout(project, dir, branch, base),
  // colorKey is the repo root, so the shell nests under its project rather than becoming one.
  handToTerminal: (project, dir, cmd) => {
    void handToTerminal(project, dir, cmd, { colorKey: dashMirror()?.root ?? dir });
  },
  openRun: () => { void openRunPicker(); },
  openGraph: (root, mark) => { void openGraphFor(root, dashMirror()?.name ?? basename(root), mark ?? null); },
  openDiff: (workdir, title, focus) => { void openDiff(workdir, title, focus); },
  refreshGit: () => refreshGitViews(),
  openReview: (project, root, number) => { openPrReview(project, root, number); },
  saveTrunk: (repoDir, ref) => { setCmpBase(repoDir, ref); },
  setGhAccount: (root, login) => { setProjectGhAccount(root, login); },
  openFleetMaint: (sub, root) => { showFleetMaint(sub, root); openFleet(); },
  proposeDeploy: (root) => { void proposeDeploy(root); },
  proposeMaint: (root) => { void proposeMaint(root); },
  stopPropose: (root) => { stopProposal(root); },
  openConfig: (root) => { void openTeamFile(root); },
  openSettings: openSettingsOn,
  openHistory: () => { void openHistory(true); },
  openFolder: (dir) => { void openProjectFolder(dir); },
  copyPath: (dir) => { void copyPath(dir); },
  copyText: (text, said) => { void copyText(text, said); },
  // Anchored to the ＋ tile's corner: the menu is the sidebar's, so it takes a point, and the
  // dashboard has no row to hang it off.
  openAgentPicker: (root) => openAgentPicker(chipAt('#dashHere [data-dashact="agent"]'), root),
  openGhPicker: (root) => openGhPicker(chipAt('#dashHere [data-dashact="ghpick"]'), root),
  openProjectSettings,
  setupForge: openForgeSettings,
  setActive,
  renderAll,
});
wireDashboard();
setAtlasHost({
  launch: (project, workdir, opts) => launch(project, workdir, { ...opts, embedded: true }), // a brief is typed in after
  prefill: prefillFresh, setActive, goNav, closeMenus: () => closeFootMenus(),
  openTab: openDashboardAtlas, openGraph: (dir, project) => { void openGraphFor(dir, project); }, offer: offerAtlas, tabChanged: atlasTabChanged, render: renderAll,
});
wireAtlas();
setGraphHost({ hasAtlas, captured: capturedCommits, atlas: (from, dir, project, c, range) => { void openAtlasHistory(from, dir, project, c, range); } });
// The fleet pane's own host, for the same reason: ./fleetui imports neither main.ts nor ./panes.
setFleetHost({
  openMaintSetup,
  setActive, closeSession: closeSessionAsked, openDashboard, renderAll, openFleetAgent: () => { void openFleetAgent(); },
  openUsage, openHistory: () => { void openHistory(true); },
  refreshUsage: () => { void refreshTokens().then(renderAll); },
  // Typed, never sent: the two places Episko presses Enter stay two (CLAUDE.md).
  prefill: (project, path, text) => {
    void launch(project, path, { colorKey: path }).then((sid) => {
      if (typeof sid !== "string") return; // a failed launch already toasted
      prefillFresh(sid, text);
      toast("Started and prefilled. Read it, then press Enter");
    });
  },
  session: (label, rows, notes) => launchTogether(label, rows, notes),
  terminal: (project, path, cmd) => { void handToTerminal(project, path, cmd, { colorKey: path }); },
  openSettings: openSettingsOn,
  pickAccount: (at, root, then) => openGhPicker(at, root, then),
  findDeploys: (roots) => { if (roots) proposeDeploys(roots); else stopDeploys(); },
});
wireFleet();
setMaintRender(renderAll); // coalesced: a sweep's answers land in bursts
// The header's Maintenance chip: a project's tab, or the board itself, which every exit already knows.
setMaintPopHost({
  openProject: (name, root, sub, board) => openDashboardMaint(name, root, sub, board),
  openBoard: () => { showFleetMaint("overview"); if (!fleetMirror()) openFleet(); },
  closeMenus: () => closeFootMenus(),
  openSetup: () => { closeMaintPop(); openMaintSetup(); },
  hidePromo: hideMaintPromo,
});
wireMaintPop();
setMaintSwitched((on) => { fleetMaintSwitched(on.length > 0); dashMaintSwitched(on); });
// Switched on, the board is where it lands: looking at it is the first ask (docs/maintenance.md).
setMaintSetupHost({
  save: saveMaintSetup, off: maintSwitchOff,
  after: () => { if (dashMaintUp()) return; showFleetMaint("overview"); if (!fleetMirror()) openFleet(); },
});
// The review stage's host: the same one-object seam, so ./reviewui imports neither main.ts nor ./panes.
setImgPrefsSaver(setMdPrefs);
setPrLinkOpener(openPrLink);
setReviewHost({
  launch: (project, workdir, opts) => launch(project, workdir, opts),
  setActive, openDashboard, renderAll, refreshGit: () => refreshGitViews(),
});
wireReview();
// The stage's home: whatever steps off it lands here, so "no sessions running" is not a
// screen the app has any more. Wired before anything can close a pane.
setStageHome(() => openFleet());
setStageMoved(renderAll); // the pass after a handover is where ./nav records it
setGhReload(reloadDashGh);
setForgeReload(reloadDashForge);
void loadForgeHosts(); // or a pull request link on one of them would go to the browser
void loadProxy().then(() => {
  if (!proxyStatus?.error) return;
  actToast("The proxy setting cannot be read, so nothing connects", [{ label: "Open Network settings", run: () => openSettingsOn("network", "proxy") }], 60_000);
});
void refreshGhAccounts(); // once at startup; no answer means no account picker
syncShownAccount(); // the meters open on the account a new session would take (docs/accounts.md)
if (claudeAccts.length) void listClaudeTokens(); // a token deleted by hand is skipped rather than failing a launch
setCafHost({ closeFootMenus, renderFoot, renderAll });
setDiffCloseFootMenus(closeFootMenus);
// The overlay writes (commit, stash, discard): re-poll the folder at once rather than on the
// next sweep, hand a refusal's command to a shell, and say whether an agent is mid-turn there.
setDiffHost({
  changed: (dir) => {
    dirtyStale.add(dir);
    refreshDashWorkset(true);
    void refreshDirtyStates().then(() => {
      const s = activeId ? sessions.get(activeId) : null;
      if (s && !mirror) void refreshSessionStats(s);
      renderAll();
    });
  },
  handToTerminal: (dir, cmd) => {
    const s = [...sessions.values()].find((x) => x.workdir === dir);
    void handToTerminal(s?.project ?? basename(dir), dir, cmd, { colorKey: s?.colorKey ?? dir, from: s?.id });
  },
  liveAgents: (dir) => [...sessions.values()]
    .filter((s) => isAgent(s) && s.workdir === dir && (s.phase === "working" || s.phase === "thinking")).length,
});
setExplorerCloseFootMenus(closeFootMenus);
setTaskUiHost({
  launchTask, handToTerminal, activeProjectCtx, activeCwd,
  setActive, renderAll, closePalette,
  setupStack: (root) => void proposeStack(root),
});
setWtLaunch(launch);
setWtCloseSession(closeSession);
setWtSetActive(setActive);
setWtRenderAll(renderAll);
setWtHandToTerminal(handToTerminal);
setWtRefreshGit(refreshGitViews);
setWtSaveCmpBase(setCmpBase);
// A root HEAD move invalidates that project's dashboard outright; nothing re-reads it on a schedule.
setWtOnBranchSwitched(dashBranchSwitched);

// "a, b and c", for the quit guard.
function listPhrase(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// ---------- rendering ----------
// Coalesced: renderAll() only marks a pass due; one flush per frame paints whatever
// every event in that frame left behind. The 250ms timeout is not a backup: rAF never
// fires while the window is hidden, and the tray this pass repaints is read exactly then.
let renderPending = false;
let renderFallback = 0;
export function renderAll() { // exported for measurement only; nothing may import main.ts
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(flushRender);
  renderFallback = window.setTimeout(flushRender, 250);
}
function flushRender() {
  if (!renderPending) return;
  renderPending = false;
  clearTimeout(renderFallback);
  renderAllNow();
}
function renderAllNow() {
  telem.renders++; // the coalescing is invisible unless the 🐞 console can count it
  syncAttn(); // first, before anything paints: the one place attnAt is stamped
  if (!navHeld()) nav = visit(nav, here()); // the one place history records; a back/forward step already moved its cursor
  renderNav();
  renderSidebar(); renderMini(); renderFoot(); renderAttn(); renderKbar(); renderTelemetry(); renderSync(); renderMaintBadge(); renderServers(); paintShown(activeId ? sessions.get(activeId) ?? null : null);
  refreshPaneCaps(); // panes sit outside the sweep; no-op unless a group is tiled
  // A mirror owns the stage while activeId is null: paint it, not the "no session" state.
  if (fleetMirror()) {
    renderFleetHeader(); renderFleet();
  } else if (reviewMirror()) {
    renderReviewHeader();
  } else if (dashMirror()) {
    renderDashHeader(); renderDash();
  } else if (pastMirrorId()) {
    const d = dormants.find((x) => x.id === pastMirrorId());
    if (d) { renderPastHeader(d); renderPastInspector(d); }
  } else if (extMirrorId()) {
    const e = externals.find((x) => x.session_id === extMirrorId());
    if (e) { renderExtHeader(e); renderExtInspector(e); }
  } else {
    const s = activeId ? sessions.get(activeId) ?? null : null;
    renderInspector(s); renderHeader(s);
  }
  syncStageButtons(); syncBars(); // after the header: ⋯ and the path line read the folder it just set (setHeadPath)
  renderCallSheet(); // no-op when closed; guarded inside against reassigning a selection
  renderQuestions(); // likewise
  renderProjSettings(); // likewise: its rows carry a proposal while one is out
  updateTray();
  reconcileCaf(); // agent-aware mode follows the fleet's phases; no-op otherwise
  tourTick(); // last: it re-measures the anchor the renderers above just replaced
}

// ---------- back / forward (./nav) ----------
// A pass sees where the stage settled within a frame. A hop across an await is recorded
// unless the flow holds history (`holdNav` in ./dom), as a move or a task re-run does.
let nav = emptyNav();
function here(): Loc | null {
  if (activeId) {
    const group = stageGroup && !sessions.has(stageGroup) ? stageGroup : undefined; // a run group, not a split
    return group ? { kind: "session", id: activeId, group } : { kind: "session", id: activeId };
  }
  if (!mirror) return null;
  // The tab a screen is on rides on the entry, never on `mirror` (docs/maintenance.md).
  if (mirror.kind === "fleet") return { kind: "fleet", at: fleetPlace() };
  if (mirror.kind === "dash") return { ...mirror, at: dashPlace() };
  return { ...mirror };
}
// The sources ./grouping's allProjects lists a project from, plus the open reviews that keep one on
// the rail, so every header the sidebar draws is alive.
const knownRoot = (root: string) => FAVORITES.some((f) => f.path === root)
  || [...sessions.values()].some((s) => s.colorKey === root) || dormants.some((d) => d.colorKey === root)
  || externals.some((e) => (e.repo_root || e.cwd) === root) || [...removingWt.values()].includes(root)
  || openReviews.some((r) => r.root === root);
function navAlive(l: Loc): boolean {
  switch (l.kind) {
    case "session": return l.group ? [...sessions.values()].some((s) => groupKey(s) === l.group) : sessions.has(l.id);
    case "ext": return externals.some((e) => e.pid === l.pid);
    case "past": return dormants.some((d) => d.id === l.id);
    case "fleet": return fleetPlaceLive(l.at);
    case "dash": return knownRoot(l.root) && dashPlaceLive(l.root, l.at);
    case "review": return knownRoot(l.root);
  }
}
// A place as its tab strip spells it; Today and an absent place say nothing.
function placeName(at?: Place): string {
  if (at?.tab === "activity") return "Overview";
  if (at?.tab === "atlas") return "Atlas";
  if (at?.tab !== "maint") return "";
  const sub = at.sub && at.sub !== "overview" && MAINT_SUBS.includes(at.sub as MaintSub) ? ` › ${tabName(at.sub as MaintSub)}` : "";
  return `Maintenance${sub}${at.only ? ` · ${basename(at.only)}` : ""}`;
}
function navName(l: Loc): string {
  const cap = (t: string) => (t.length > 48 ? `${t.slice(0, 47)}…` : t);
  switch (l.kind) {
    case "session": {
      const tiles = l.group ? stageMembers(l.group) : [];
      if (tiles[0]?.group) return cap(`${tiles[0].group.label} · ${tiles.length} pane${tiles.length === 1 ? "" : "s"}`);
      const s = sessions.get(l.id);
      const t = s && !l.group ? (s.kind === "task" ? s.run?.label : s.title) : "";
      return s ? cap(t ? `${s.project}: ${t}` : s.project) : "";
    }
    case "ext": return cap(externals.find((e) => e.pid === l.pid)?.name ?? "");
    case "past": { const d = dormants.find((x) => x.id === l.id); return d ? cap(d.title ? `${d.project}: ${d.title}` : d.project) : ""; }
    case "fleet": return placeName(l.at);
    case "dash": { const p = placeName(l.at); return p ? `${l.name} · ${p}` : l.name; }
    case "review": return l.name;
  }
}
// Every location reopens through the verb a click on it would use; none touches the stage itself.
function openLoc(l: Loc) {
  switch (l.kind) {
    case "session": if (l.group) openRunGroup(l.group); else setActive(l.id); break;
    case "ext": { const e = externals.find((x) => x.pid === l.pid); if (e) openExternal(e.session_id); break; }
    case "past": openDormant(l.id); break;
    case "dash": openDashboardAt(l.name, l.root, l.at); break;
    case "fleet": openFleetAt(l.at); break;
    case "review": openPrReview(l.name, l.root, l.number); break;
  }
}
function goNav(dir: NavDir) {
  const r = step(nav, dir, navAlive);
  if (!r) return;
  nav = r.nav;
  openLoc(r.to);
  renderAll();
}
function renderNav() {
  for (const dir of ["back", "forward"] as const) {
    const to = peek(nav, dir, navAlive);
    const b = $(dir === "back" ? "navBack" : "navFwd") as HTMLButtonElement;
    b.disabled = !to;
    b.title = navTip(dir, to, to ? navName(to) : "", comboText(activeBind(keyPrefs, dir === "back" ? "navBack" : "navForward"), IS_MAC));
  }
}
// The mouse's back/forward buttons, in the capture phase so xterm's mouse reporting never sees
// them; every phase is cancelled, or the webview would run a history of its own.
for (const type of ["mousedown", "mouseup", "auxclick"] as const) {
  window.addEventListener(type, (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    e.stopPropagation();
    if (type === "mouseup") goNav(e.button === 3 ? "back" : "forward");
  }, true);
}

// ---------- events ----------
listen<{ sessionId: string; data: string; seq: number }>("pty-output", (e) => {
  const s = sessions.get(e.payload.sessionId);
  const bytes = Uint8Array.from(atob(e.payload.data), (c) => c.charCodeAt(0));
  if (!s?.term) { setupOutput(e.payload.sessionId, bytes); return; }
  // Mid-adoption, queue: the scrollback snapshot must land first, and seq decides
  // whether this chunk is already inside it when adoptSession flushes (#47).
  if (s.adopt) { s.adopt.pending.push({ seq: e.payload.seq, bytes }); return; }
  s.term.write(bytes);
  // A task keeps a bounded tail so a failure can be handed to an agent: a hint, not a transcript.
  if (s.run) {
    const raw = joinWraps(new TextDecoder().decode(bytes));
    mcpOutput(s.id, raw); // an agent's run_task gets the whole output, not this tail
    const text = raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) s.run.tail.push(line.trimEnd());
    }
    if (s.run.tail.length > 40) s.run.tail.splice(0, s.run.tail.length - 40);
    // Latched here as it streams: the 40-line tail forgets a server's banner within seconds.
    const whole = ((s.run.partial ?? "") + text).split(/\r?\n/);
    s.run.partial = whole.pop()!.slice(-1024);
    // The description's ready text, latched once: a stack waits on it, MCP reports on it.
    if (s.run.ready && !s.run.readyAt && whole.some((l) => l.includes(s.run!.ready!))) { s.run.readyAt = Date.now(); renderAll(); }
    const was = s.run.pages ?? [];
    const now = whole.reduce(foldPages, was);
    if (now !== was) { // foldPages hands back the same array when a chunk announced nothing
      s.run.pages = now;
      s.run.url = now[0]?.url;
      renderAll(); // the pill, the task's card and its stack all name them
    }
  }
});
listen<{ sessionId: string; code: number }>("pty-exit", (e) => {
  dlog("info", `pty-exit ${e.payload.sessionId.slice(0, 8)} · code ${e.payload.code}`);
  // Before the early return: a dependency chain must never deadlock on a vanished session.
  const waiter = exitWaiters.get(e.payload.sessionId);
  if (waiter) { exitWaiters.delete(e.payload.sessionId); waiter(e.payload.code); }
  mcpExit(e.payload.sessionId, e.payload.code);
  releaseClaimFor(e.payload.sessionId); // also before the early return: no dead claims linger
  const s = sessions.get(e.payload.sessionId); if (!s) { setupExit(e.payload.sessionId); return; }
  if (isClaude(s)) void syncMemory(); // a session's last memories are written by now
  const code = e.payload.code;
  s.attention = null;
  s.ptyExited = true;
  delete s.procs; // the tree is gone; the next poll would say so up to 4s late
  if (s.kind === "task") {
    // The exit code is the phase: that is what gives tasks glyphs, badge and tray for free.
    s.run!.exitCode = code;
    s.run!.endedAt = Date.now(); // frozen here, or every repaint keeps the elapsed time climbing
    setPhase(s, code === 0 ? "done" : "error");
    s.term?.writeln(code === 0
      ? `\r\n\x1b[32m✓ ${s.run!.label} · exit 0\x1b[0m`
      : `\r\n\x1b[31m✕ ${s.run!.label} · exit ${code}\x1b[0m`);
    if (code === 0) scheduleDismiss(s);
    // A run-on-stop task has no pane on screen; the badge alone would be the only sign.
    else if (s.run!.forSession) toast(`${s.run!.label} failed after that turn · exit ${code}`);
    dlog(code === 0 ? "info" : "warn", `task ${s.run!.id} exit ${code}`);
    atlasRunEnded(s);
  } else {
    s.phase = "ended";
    const what = s.kind === "shell" ? "shell" : isAgent(s) ? (s.provider ?? "agent") : "task";
    s.term?.writeln(`\r\n\x1b[90m[${what} exited: code ${code}]\x1b[0m`);
    // The process is gone, so end every shell it backgrounded here (few write the exit
    // sentinel). Ended with exit: null, never cleared, so rows that already failed keep their pill.
    for (const b of liveServers(s.servers)) endBg(b, Date.now(), "session", null);
    // Reclaim scrollback unless on stage (setActive trims on the way off); see trimScrollback.
    if (hasSessionState(s) && activeId !== s.id) trimScrollback(s);
  }
  playSound(exitSound(s.kind, code)); // after the branches: a task needs its exitCode first
  renderAll();
});

// The hook server died or came back (serve_telemetry). The badge goes up at once; the
// toast waits 3s, since a re-bind usually lands within a second and a blip nobody saw
// is not worth two interruptions.
let telemDownAt = 0;
let telemToast: number | undefined;
listen<{ up: boolean; port: number; moved?: boolean }>("telemetry-health", (e) => {
  const { up, port, moved } = e.payload;
  setTelemetryUp(up);
  clearTimeout(telemToast);
  if (!up) {
    telemDownAt = Date.now();
    telem.outages++;
    dlog("error", `telemetry server on :${port} died — every session is blind until it re-binds`);
    telemToast = window.setTimeout(() => {
      toast("Telemetry server down — session readings are frozen");
    }, 3000);
  } else {
    const downMs = telemDownAt ? Date.now() - telemDownAt : 0;
    dlog(moved ? "error" : "info",
      moved
        ? `telemetry server could not reclaim its port and is now on :${port} — sessions launched earlier stay silent until relaunched`
        : `telemetry server back on :${port} after ${Math.round(downMs / 1000)}s`);
    // A moved port recovers nothing already running: always announced.
    if (moved) toast("Telemetry moved port — relaunch running sessions to restore their readings");
    else if (downMs >= 3000) toast(`Telemetry server back after ${Math.round(downMs / 1000)}s`);
  }
  renderAll();
});

// Where the backend finds an agent's background-shell logs, on transition only. `moved`
// means the probe fell through to a later candidate: the feature still works, so the
// app warns before the fallback stops matching too. No toast (the telemetry-health
// precedent); dlog tees into episko.log, so the line itself names the directory.
// Sync (docs/sync.md). Connecting waits for this listener: a replay emitted before it exists is lost.
setSyncHost({
  render: renderAll, log: dlog,
  // A teammate chose this project's channel: every checkout of it here follows.
  share: (pid, mode, by) => { for (const p of pathsOfId(pid)) setProjectShareMode(p, mode, by); },
  review: () => { refreshReview(); openReview(); },
});
setHandoffSink({ ev: (ev) => { applyHandoffEv(ev); onHandoffEvent(ev); }, caps: applyHandoffCaps });
setHandoffHost({
  stopForTranscript, shelve: shelveSession, forgetDormant, saveHandoffs, renderAll, resumeDormant,
  insertDormant: (r) => { setDormants([r, ...dormants.filter((d) => d.id !== r.id)]); flushRoster(); },
});
applyHandoffCaps(); // no server heard yet: a persisted open offer starts locked
setReviewReload(reloadUi);
void listen<SyncOut>("sync-event", (e) => onSyncEvent(e.payload)).then(() => startSync());

listen<BgLogHealthEvent>("bglog-health", (e) => {
  const h = e.payload;
  setBgLogHealth(h);
  dlog(h.state === "blind" ? "error" : h.state === "moved" ? "warn" : "info",
    h.state === "blind"
      ? `bg-log: blind — no background-shell log root under any of ${h.tried.length} candidate(s): ${h.tried.join(", ")}`
      : `bg-log: ${h.state} — logs under ${h.root} (${h.discovered ? "found by scanning" : `candidate ${h.rank}`})`);
  renderAll();
});

listen<{ kind: string; data: any }>("telemetry", (e) => {
  const { kind, data } = e.payload; if (!data) return;
  telem.rx++;
  const sid: string | undefined = data.session_id?.toLowerCase?.();
  const s = sid ? sessions.get(sid) : undefined;
  if (!s && sid && closedPanes.has(sid)) { dlog("info", `${kind} from a session just closed (${sid.slice(0, 8)}): ignored`); return; }
  if (!s) { telem.dropped++; dlog("warn", `${kind} telemetry for unrouted session ${sid ? sid.slice(0, 8) : "?"}: dropped`); return; }
  telem.routed++;
  // Claude's own id (preserved by the server before ours was forced on) rotates on
  // /clear, /compact and /resume; it, not s.id, is what a later --resume targets.
  const rt: string | undefined = data.claude_session_id?.toLowerCase?.();
  if (rt && rt !== s.resumeId) {
    dlog("info", `session ${s.id.slice(0, 8)} rotated id → ${rt.slice(0, 8)} (restore now targets it)`);
    s.resumeId = rt;
    flushRoster(); // rare and load-bearing — never let a debounce lose this one
  }
  // Sounds read ./phase's verdict, not the payload: snapshot, apply, compare, so there
  // is no second copy of the done/error decision here to drift.
  const before = soundSnap(s);
  const rlBefore = { h5: rl.h5, d7: rl.d7, acct: account?.id };
  if (kind === "statusline") { applyStatusline(s, data); syncShownAccount(); }
  else {
    const failed = data.hook_event_name === "StopFailure", errBefore = s.apiErr;
    dlog("info", `hook ${data.hook_event_name ?? "?"} · ${sid!.slice(0, 8)}`
      + (failed ? ` · ${stopFailureLine(data, s.phase, turnOpen(s))}` : ""));
    applyHook(s, data);
    // Only a failure that ended a turn: one between turns left apiErr as it was.
    if (failed && s.apiErr !== errBefore && s.apiErr?.kind === "rate_limit") onLimitHit(s);
  }
  const ev = hookSound(before, soundSnap(s));
  if (ev) playSound(ev);
  // Account-wide, so outside the per-session branch: one crossing, one chime.
  // A `/login` restoring another account's 90% is a switch, not a crossing.
  if (rlBefore.acct === account?.id && (limitCrossed(rlBefore.h5, rl.h5) !== null || limitCrossed(rlBefore.d7, rl.d7) !== null)) playSound("limit");
  queueRosterSave();
  renderAll();
});
setProtocolLogger((msg) => dlog("warn", msg));
// Integrated providers: one raw transport event through the adapter, then the shared model.
listen<ProviderEvent>("agent-event", (e) => {
  const raw = e.payload;
  const s = sessions.get(raw.sessionId);
  if (!s && closedPanes.has(raw.sessionId)) return;
  if (!s || s.provider !== raw.provider) {
    telem.dropped++;
    dlog("warn", `${raw.provider} event for unrouted session ${raw.sessionId?.slice(0, 8) || "?"}: dropped`);
    return;
  }
  const adapter = providerAdapter(raw.provider)?.events;
  if (!adapter) { dlog("warn", `no event adapter for provider ${raw.provider}`); return; }
  const events = adapter(raw);
  // Logs whether an item was mapped or ignored, never its command, path or payload.
  if (raw.method === "item/started" || raw.method === "item/completed") {
    const item = raw.params?.item;
    const itemType = typeof item?.type === "string" ? item.type : "unknown";
    const mapped = events.map((event) => event.type).join(", ");
    dlog(events.length ? "info" : "warn", `${raw.provider} ${raw.method} · ${itemType}${mapped ? ` → ${mapped}` : " ignored"}`);
  }
  if (!events.length) return;
  telem.rx++; telem.routed++;
  const before = soundSnap(s);
  const limitsBefore = s.rateLimits.map((x) => ({ ...x }));
  const resumeBefore = s.resumeId;
  for (const event of events) applyAgentEventToFleet(s, event, sessions.values());
  if (s.resumeId !== resumeBefore) {
    dlog("info", `${s.provider} session ${s.id.slice(0, 8)} thread → ${s.resumeId.slice(0, 8)}`);
    flushRoster();
  } else queueRosterSave();
  // A failed call need not change the phase (an adapter with no start hook), but it still rings.
  const toolFail = s.phase !== "error" && events.some((ev) => ev.type === "activity-completed" && ev.failed);
  const sound = hookSound(before, soundSnap(s)) ?? (toolFail ? "toolFail" : null);
  if (sound) playSound(sound);
  if (s.rateLimits.some((w) => limitCrossed(
    limitsBefore.find((b) => b.windowMins === w.windowMins)?.usedPercent ?? null,
    w.usedPercent,
  ) !== null)) playSound("limit");
  renderAll();
});
void invoke("drop_mcp_calls").catch((e) => dlog("warn", `held agent calls: ${e}`));
listen<Parameters<typeof onMcpCall>[0]>("mcp-call", (e) => void onMcpCall(e.payload));
listen<PaneEndedEv>("pane-ended", (e) => paneEnded(e.payload));
listen<Parameters<typeof onProposeStep>[0]>("propose-step", (e) => onProposeStep(e.payload));
listen<Parameters<typeof onAskText>[0]>("ask-text", (e) => onAskText(e.payload));
listen<string>("tray-select", (e) => { const id = e.payload; if (sessions.has(id)) setActive(id); });
// Blocking permission request: Claude waits until resolve_permission answers.
listen<{ id: string; data: any }>("permission", (e) => {
  const { id, data } = e.payload; if (!data) return;
  const sid: string | undefined = data.session_id?.toLowerCase?.();
  const s = sid ? sessions.get(sid) : undefined;
  if (!s) { dlog("warn", `permission for unrouted session ${sid ? sid.slice(0, 8) : "?"}: auto-deferred to terminal`); invoke("resolve_permission", { id, behavior: "terminal" }).catch(() => {}); return; }
  queuePermission(s, {
    id, tool: data.tool_name || "", command: permCmd(data),
    risk: riskLevel(data.tool_name, data.tool_input),
  });
  playSound("permission"); // the PermissionRequest hook rings too; SOUND_REPEAT_MS pairs them
  renderAll();
});

// delegated clicks (sidebar / mini / inspector buttons)
document.addEventListener("click", (e) => {
  // A reorder just ended: eat the click a pointerup may have synthesised (see initProjectDnD).
  if (performance.now() < reorderGuardUntil) { setReorderGuard(0); return; }
  const t = e.target as HTMLElement;
  if (t.closest("#tourCard")) return; // the tour card is not an outside-click for the closers below
  if (!t.closest("#colorPop, #ctxMenu, .pdot, .rm-dot")) closeColorPop();
  if (!t.closest("#ctxMenu, #colorPop")) closeCtxMenu();
  if (!t.closest("#enginePop, #fEngineSeg")) closeEnginePop();
  if (!t.closest("#cafPop, #caf")) closeCafPop();
  if (!t.closest("#soPop")) closeSignoffPop();
  if (!t.closest("#usagePop, #fUsageSeg")) closeUsagePop();
  if (!t.closest("#costPop, #fCostSeg")) closeCostPop();
  if (!t.closest("#ioPop, #fIoSeg")) closeIoPop();
  if (!t.closest("#attnPop, #attnBadge")) closeAttnPop();
  // Answering a ✕'s confirm is not leaving: the open tree stays for the next kill.
  if (!t.closest("#svrPop, #svrBadge, #cfmDlg, #cfmScrim")) closeServersPop();
  if (!t.closest("#mtPop, #mtBadge, #mtGuide")) closeMaintPop(); // the chip's guide opens over it
  if (!t.closest("#mtGuide, [data-mthelp]")) closeMaintGuide();
  if (!t.closest("#shortPop, #fShortSeg")) closeShortPop();
  // Every anchor that opens this popover must be listed, or its own click closes it again.
  if (!t.closest("#bPop, [data-wtpick], [data-dashbrtrunk], [data-dashswitch], [data-brswitch]")) closeBranchPop(false);
  const dot = t.closest<HTMLElement>(".pdot, .rm-dot");
  if (dot) { const owner = dot.closest<HTMLElement>("[data-key]"); if (owner?.dataset.key) { openColorPopover(owner.dataset.key, e.clientX, e.clientY + 6); return; } }
  // One selector decides what `el` is: an inner target beats its row only if its attribute
  // is listed here (data-forget inside data-past). test/dispatch.test.ts checks the join.
  const el = t.closest<HTMLElement>("[data-perm],[data-atlasshow],[data-driftfollow],[data-drifttrack],[data-driftback],[data-brswitch],[data-git],[data-diff],[data-close],[data-remove],[data-add],[data-jump],[data-resume],[data-forget],[data-ext],[data-past],[data-pastfold],[data-rgtoggle],[data-gtoggle],[data-closerun],[data-runagain],[data-rungroup],[data-revclose],[data-review],[data-sel],[data-wtadd],[data-launch],[data-dash],[data-fleet],[data-pal],[data-rail],[data-toast],[data-freveal],[data-fopen],[data-fgroup],[data-fmode],[data-tlrow],[data-callsel],[data-callcopy],[data-oljump],[data-olmore],[data-olgrp],[data-olopen],[data-extlink],[data-fgo],[data-handsend],[data-handout],[data-handrecall],[data-handin],[data-nav],[data-pkill],[data-planmore],[data-cardfold]");
  if (!el) return;
  if (el.dataset.perm) resolvePermission(el.dataset.permid || "", el.dataset.perm);
  else if (el.dataset.atlasshow) openShows(el.dataset.atlasshow);
  else if (el.dataset.pkill) void killProc(el.dataset.pkill);
  else if (el.dataset.driftfollow) void followSessionDrift(el.dataset.driftfollow);
  else if (el.dataset.drifttrack) void followSessionDrift(el.dataset.drifttrack, "track");
  else if (el.dataset.driftback) void followSessionDrift(el.dataset.driftback, "back");
  else if (el.dataset.brswitch) openSessionBranchPop(el, el.dataset.brswitch);
  else if (el.dataset.git) runGit(el.dataset.gitsid || "", el.dataset.git);
  else if (el.dataset.diff) openDiff(el.dataset.diff, el.dataset.difftitle || "", el.dataset.difffocus, el.dataset.difftab);
  else if (el.dataset.close) void closeSessionAsked(el.dataset.close);
  else if (el.dataset.remove) removeFavorite(el.dataset.remove);
  else if (el.dataset.add) addProject();
  else if (el.dataset.jump) jumpExternal(+el.dataset.jump);
  // Before data-past: these sit inside a shelved row or its mirror card.
  else if (el.dataset.handrecall) takeBack(el.dataset.handrecall);
  else if (el.dataset.handsend) openSend(el.dataset.handsend);
  else if (el.dataset.handout) dismissHanded(el.dataset.handout);
  else if (el.dataset.handin) openIncoming(el.dataset.handin);
  else if (el.dataset.resume) void resumeDormant(el.dataset.resume);
  else if (el.dataset.forget) forgetDormant(el.dataset.forget);
  else if (el.dataset.ext) openExternal(el.dataset.ext);
  else if (el.dataset.past) openDormant(el.dataset.past);
  else if (el.dataset.pastfold) togglePastOpen(el.dataset.pastfold);
  // The twisty sits inside the row, so it must be tested before data-rungroup.
  else if (el.dataset.rgtoggle) toggleRunGroup(el.dataset.rgtoggle);
  else if (el.dataset.closerun) void closeRunGroup(el.dataset.closerun);
  else if (el.dataset.runagain) void rerunRunGroup(el.dataset.runagain);
  else if (el.dataset.rungroup) { openRunGroup(el.dataset.rungroup); closeAttnPop(); }
  // The ✕ sits inside the review's row, so it must be tested before data-review.
  else if (el.dataset.revclose) closeReviewRow(el.dataset.revroot || "", +el.dataset.revclose);
  else if (el.dataset.review) openPrReview(el.dataset.proj || basename(el.dataset.revroot || ""), el.dataset.revroot || "", +el.dataset.review);
  // Two popovers emit data-sel rows; both close behind the stage change.
  else if (el.dataset.sel) { setActive(el.dataset.sel); closeAttnPop(); closeCostPop(); }
  else if (el.dataset.gtoggle) toggleProjGroup(el.dataset.gtoggle);
  else if (el.dataset.dash) { openDashboard(el.dataset.proj || basename(el.dataset.dash), el.dataset.dash); closeAttnPop(); }
  else if (el.dataset.fleet) { openFleet(true); closeAttnPop(); }
  // colorKey stays the repo root (data-root), so the new session joins its project.
  // closePeek first: the row clicked is about to reappear as a session row above it.
  else if (el.dataset.wtadd) { closePeek(); launchWorktree(el.dataset.proj || basename(el.dataset.wtadd), el.dataset.root || el.dataset.wtadd, el.dataset.wtadd, el.dataset.branch || ""); }
  else if (el.dataset.launch) requestLaunch(el.dataset.proj || basename(el.dataset.launch), el.dataset.launch);
  else if (el.dataset.pal) openPalette();
  else if (el.dataset.rail) toggleRail();
  // freveal before fopen: the ⌂ button sits inside the file row, so the inner target must win.
  else if (el.dataset.freveal) void revealTouchedFile(el.dataset.freveal);
  else if (el.dataset.fopen) void openTouchedFile(el.dataset.fopen);
  else if (el.dataset.fgroup) toggleFileGroup(el.dataset.fgroup);
  else if (el.dataset.fmode) setCtxMode(el.dataset.fmode);
  // tlsid rather than activeId: markup outlives the state that produced it.
  else if (el.dataset.tlrow) openCallSheet(el.dataset.tlsid || activeId || "", el.dataset.tlrow);
  // olsid rather than activeId, for the same reason as tlsid above.
  else if (el.dataset.oljump) jumpToPrompt(el.dataset.olsid || activeId || "", el.dataset.oljump);
  else if (el.dataset.olmore) toggleOutlineAll();
  else if (el.dataset.olgrp) toggleOutlineGroup(el.dataset.olgrp);
  else if (el.dataset.olopen) openQuestions(el.dataset.olopen);
  else if (el.dataset.planmore) togglePlanAll();
  // Last of the inspector's: ↗ and Files|Tools sit beside the title button, never inside it.
  else if (el.dataset.cardfold) clickCardFold(el.dataset.cardfold, e.altKey);
  else if (el.dataset.extlink) { if (/^https:\/\//.test(el.dataset.extlink)) openUrl(el.dataset.extlink).catch((e) => toast("Couldn't open the link: " + e)); }
  else if (el.dataset.callsel) selectCall(el.dataset.callsel);
  else if (el.dataset.callcopy) copySelectedCall(el.dataset.callcopy);
  else if (el.dataset.toast) toast(el.dataset.toast);
  else if (el.dataset.fgo) openFootTarget(el.dataset.fgo);
  else if (el.dataset.nav) goNav(el.dataset.nav === "forward" ? "forward" : "back");
});

// A footer popover's quick open. The menu it came from goes first — the panel it opens
// covers the bar, and a menu left standing under a dialog outlives the click that closes it.
// "usage" is the one window of its own; every other value is a Settings tab id.
function openFootTarget(go: string) {
  closeFootMenus();
  if (go === "usage") openUsage(); else openSettingsOn(go);
}

$("kbar").addEventListener("click", openPalette);

// Window controls (Windows only; macOS's traffic lights are real). Close goes through
// the OS close request so it lands in the quit-requested confirm below. Maximize is
// only asked for: onResized answers it, and also catches a snap or macOS fullscreen.
if (IS_TAURI && (IS_MAC || IS_WIN)) {
  const win = getCurrentWindow();
  const syncWin = async () => {
    if (IS_WIN) $("winCtl").classList.toggle("maxed", await win.isMaximized());
    else document.documentElement.classList.toggle("fs", await win.isFullscreen());
  };
  if (IS_WIN) {
    $("winMin").addEventListener("click", () => { void win.minimize(); });
    $("winMax").addEventListener("click", () => { void win.toggleMaximize(); });
    $("winClose").addEventListener("click", () => { void win.close(); });
  }
  void win.onResized(() => { void syncWin(); });
  void syncWin();
}

// Focus pauses every infinite animation (./motion). Tauri's onFocusChanged, because the
// DOM's focus/blur also fire for the webview's internal moves; the DOM pair is only the
// browser fallback. visibilitychange is a third source: minimised can still be "focused".
if (IS_TAURI) {
  void getCurrentWindow().onFocusChanged(({ payload }) => { setWindowFocused(payload); if (payload) { void syncMemory(); recheckLogins(); setupFocus(); } });
} else {
  window.addEventListener("focus", () => setWindowFocused(true));
  window.addEventListener("blur", () => setWindowFocused(false));
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) setWindowFocused(false); // only ever loses focus: visible is not focused
});
$("railCollapse").addEventListener("click", toggleRail);
$("inspBtn").addEventListener("click", toggleInsp);

// "+ Session": launch into the project on stage (a dashboard counts), else the palette.
$("btnNew").addEventListener("click", () => {
  const c = activeProjectCtx();
  if (c) requestLaunch(c.project, c.path, dashLaunchHint()); else openPalette();
});
// The two ⋯ menus (./moremenus). A pick that opens a popover waits a tick: this click is still
// bubbling to the document's outside-click closers, which would shut it again.
const later = (fn: () => void) => { setTimeout(fn, 0); };
// ./menu closes on pointerdown, before this click: a press on the ⋯ whose menu is open only closes it.
function menuButton(id: string, spec: (at: HTMLElement) => MenuSpec) {
  const b = $(id);
  let shut = false;
  b.addEventListener("pointerdown", () => { shut = menuOpenFrom(b); });
  b.addEventListener("click", () => {
    if (shut) { shut = false; return; }
    openMenu(b, spec(b));
  });
}
const newGroupAt = (at: HTMLElement) => { const r = at.getBoundingClientRect(); openNewGroup(r.left, r.bottom + 6); };
const shelveActive = () => { if (activeId) void shelveSessionAsked(activeId); };
const copyStagePath = () => { const abs = stageHeadPath(); if (abs) void copyPath(abs); };
// A press while its popover is up only closes it: the document's outside-click closer does that part.
wireBars({
  run: {
    "top:history": () => { void openHistory(false); },
    "top:shelveAll": (at) => { if (!signoffPopOpen()) later(() => openSignoffPop(at)); },
    "stage:path": copyStagePath, "stage:history": () => { void openHistory(true); },
    "stage:terminal": () => openPlainTerminal(), "stage:shelve": shelveActive,
    "rail:sort": cycleSort, "rail:addFolder": () => { void addProject(); },
    "rail:newGroup": (at) => { if (!ctxMenuOpen()) later(() => newGroupAt(at)); },
  },
  toggle: toggleBarButton, settings: (bar) => openSettingsOn("bars", `bars:${bar}`),
});
menuButton("moreBtn", (at) => ({
  label: "More",
  groups: topMoreSpec({ scoped: !!activeProjectCtx(), historyKey: comboText(activeBind(keyPrefs, "history"), IS_MAC) }),
  onPick: (id) => {
    if (id === "history") void openHistory(false);
    else if (id === "shelveAll") later(() => openSignoffPop(at));
    else if (id === "maint") later(() => { if (!maintAny() || !openMaintPop(at)) openMaintView("overview"); });
    else if (id === "keys") openSettingsOn("keys");
  },
}));
for (const [id, nav] of [["dashMore", "dashNav"], ["fleetMore", "fleetNav"]] as const) {
  menuButton(id, () => ({ label: "All tabs", groups: tabMenuSpec(headTabs(nav)), onPick: (tab) => pickHeadTab(nav, tab) }));
}
wireHeadTabs();
menuButton("btnMore", () => ({
  label: "More for this session",
  groups: stageMoreSpec(stageMoreIn()),
  onPick: (id) => {
    if (id === "terminal") openPlainTerminal();
    else if (id === "history") void openHistory(true);
    else if (id === "shelve") shelveActive();
    else if (id === "copyPath") copyStagePath();
    else if (id === "reveal") revealActiveFolder();
  },
}));
menuButton("railMore", (at) => ({
  label: "Projects",
  groups: projMoreSpec({
    sort: sortMode, sorts: SORT_MODES.map((m) => ({ id: m, label: SORT_META[m].label })),
    open: projGroups.groups.filter((g) => !g.collapsed).length, folded: projGroups.groups.filter((g) => g.collapsed).length,
  }),
  onPick: (id) => {
    const m = SORT_MODES.find((x) => id === `sort:${x}`);
    if (m) setSort(m);
    else if (id === "newGroup") later(() => newGroupAt(at));
    else if (id === "addFolder") void addProject();
    else if (id === "collapseAll") collapseAllProjGroups(true);
    else if (id === "expandAll") collapseAllProjGroups(false);
  },
}));
initHistoryEvents();
wireOutlineHover();
wireTaskActs();
$("btnShown").addEventListener("click", () => { if (activeId) openShows(activeId, $("btnShown")); });
$("btnRun").addEventListener("click", () => { void openRunPicker(); });
$("setClose").addEventListener("click", closeSettings);
// ✕ closes what is on the stage (a dashboard, not its project); ⋯ › Shelve this session shelves it.
$("btnClose").addEventListener("click", () => {
  if (fleetMirror()) { closeFleet(); renderAll(); return; }
  if (reviewMirror()) { closePrReview(); renderAll(); return; }
  if (dashMirror()) { closeDashboard(); renderAll(); return; }
  // Anything left on `mirror` is a read-only one (external or shelved): stepping out of it
  // is `leaveMirror`, never `closeSession` — the session it shows is not ours to close.
  if (mirror) { leaveMirror(); renderAll(); return; }
  if (activeId) void closeSessionAsked(activeId);
});

$("scrim").addEventListener("click", () => { closePalette(); closeWt(); closeDiff(); closeExplorer(); closeGraph(); closeSettings(); closeUsage(); closeRunPicker(); closeInputPrompt(); closeTaskManager(); closeHistory(); closeChangelog(); closeCallSheet(); closeQuestions(); closeImgViewer(); closeMdReader(); closeProjectSettings(); closeHandoff(); closeMaintSetup(); });
// The verb behind each bindable action; the chords live in keyPrefs (./keys). One entry
// per KeyAction, so an action without a body is a compile error, not a dead shortcut.
const KEY_ACTIONS_RUN: Record<KeyAction, (e: KeyboardEvent) => void> = {
  palette: () => { $("palette").classList.contains("show") ? closePalette() : openPalette(); },
  sessionSwitch: (e) => { const s = orderedSessions()[digitOf(e) - 1]; if (s) setActive(s.id); },
  navBack: () => goNav("back"),
  navForward: () => goNav("forward"),
  terminal: () => openPlainTerminal(),
  terminalOther: () => openPlainTerminal({ other: true }),
  history: () => { histOpen() ? closeHistory() : void openHistory(true); },
  files: () => { explorerOpen ? closeExplorer() : openProjectFiles(); },
  reveal: revealActiveFolder,
  buildTask: () => { void runDefaultTask("build"); },
  testTask: () => { void runDefaultTask("test"); },
  runTask: () => { void openRunPicker(); },
  sidebar: toggleRail,
  inspector: toggleInsp,
  settings: () => { settingsOpen() ? closeSettings() : openSettings(); },
  fontUp: () => bumpFont(0.5),
  fontDown: () => bumpFont(-0.5),
  fontReset: () => { setTermFontSize(TERM_FONT_DEFAULT); applyFontSize(); toast(`Terminal font ${TERM_FONT_DEFAULT}px`); },
};
window.addEventListener("keydown", (e) => {
  // A Settings › Keys row is armed: what the capture-phase recorder let through must not fire.
  if (keyRecording()) return;
  // reveal has its own capture-phase listener below, ahead of every dialog's Enter.
  const act = matchAction(keyPrefs, e, IS_MAC);
  if (act && act !== "reveal") { e.preventDefault(); KEY_ACTIONS_RUN[act](e); return; }
  // A dialog's own listener already spent this Esc on itself; falling through would also
  // close the pane under it (the dashboard, a mirror).
  if (e.key === "Escape" && e.defaultPrevented) return;
  // First: the image viewer opens over the reader, and the reader over whichever dialog held the link.
  if (e.key === "Escape" && imgViewerOpen()) { e.preventDefault(); closeImgViewer(); }
  else if (e.key === "Escape" && mdReaderOpen()) { e.preventDefault(); closeMdReader(); }
  // A popover over the stage goes before the stage does: Esc on the fleet would otherwise leave it.
  // The guide first, since the chip's opens over the chip's popover.
  else if (e.key === "Escape" && maintGuideOpen()) { e.preventDefault(); closeMaintGuide(); }
  else if (e.key === "Escape" && maintPopOpen()) { e.preventDefault(); closeMaintPop(); }
  else if (e.key === "Escape" && histOpen()) { e.preventDefault(); closeHistory(); }
  else if (e.key === "Escape" && handoffOpen()) { e.preventDefault(); closeHandoff(); }
  else if (e.key === "Escape" && maintSetupOpen()) { e.preventDefault(); closeMaintSetup(); }
  else if (e.key === "Escape" && ctxMenuOpen()) { e.preventDefault(); closeColorPop(); closeCtxMenu(); }
  else if (e.key === "Escape" && explorerOpen) { e.preventDefault(); closeExplorer(); }
  else if (e.key === "Escape" && diffOpen) { e.preventDefault(); closeDiff(); }
  else if (e.key === "Escape" && callSheetOpen()) { e.preventDefault(); closeCallSheet(); }
  else if (e.key === "Escape" && questionsOpen()) { e.preventDefault(); closeQuestions(); }
  // graphEscape, not closeGraph: Esc first steps out of a commit open over the panel.
  else if (e.key === "Escape" && graphOpen) { e.preventDefault(); graphEscape(); }
  else if (e.key === "Escape" && projSettingsOpen()) { e.preventDefault(); closeProjectSettings(); }
  else if (e.key === "Escape" && settingsOpen()) { e.preventDefault(); closeSettings(); }
  else if (e.key === "Escape" && usageOpen()) { e.preventDefault(); closeUsage(); }
  else if (e.key === "Escape" && changelogOpen()) { e.preventDefault(); closeChangelog(); }
  else if (e.key === "Escape" && $("mgrDlg").classList.contains("show")) { e.preventDefault(); if (mgrEdit) { setMgrEdit(null); renderMgr(); } else closeTaskManager(); }
  // fleetEscape, not closeFleet: a Maintenance tab narrowed to one project widens first.
  else if (e.key === "Escape" && fleetMirror()) { e.preventDefault(); fleetEscape(); renderAll(); }
  // prReviewEscape, not closePrReview: a comment being written goes first.
  else if (e.key === "Escape" && reviewMirror()) { e.preventDefault(); prReviewEscape(); renderAll(); }
  // dashEscape, not closeDashboard: an enlarge overlay may be up, as with graphEscape.
  else if (e.key === "Escape" && dashMirror()) { e.preventDefault(); dashEscape(); }
  // The read-only mirrors, which had no way out but a click on something else. Same verb as
  // their ✕, or the two would disagree about where leaving a mirror lands.
  else if (e.key === "Escape" && mirror) { e.preventDefault(); leaveMirror(); renderAll(); }
  else if (dashKey(e)) e.preventDefault();
});
// ⌘⇧⏎ reveal: a capture-phase listener, because the palette's Enter drops the scrim
// before a bubble listener runs, so "is a dialog up?" must be asked ahead of them. It
// stands down rather than consuming, leaving plain ⌘⏎ to the run picker's pin.
window.addEventListener("keydown", (e) => {
  if (keyRecording()) return;
  if (!comboMatches(activeBind(keyPrefs, "reveal"), e, IS_MAC)) return;
  if ($("scrim").classList.contains("show")) return;
  // The colour popover's hex box has no scrim, so also stand down in a real text field;
  // xterm's hidden textarea is not one.
  const t = e.target;
  if (t instanceof HTMLElement && t.matches("input, textarea") && !t.classList.contains("xterm-helper-textarea")) return;
  e.preventDefault();
  revealActiveFolder();
}, true);
// Ctrl+Shift+C outside a pane copies the page's selection instead of opening the inspector.
// A pane's own handler already took it (defaultPrevented); so did a bound app chord.
window.addEventListener("keydown", (e) => {
  if (!copyChord || e.defaultPrevented || keyRecording() || !isCopyChord(e)) return;
  e.preventDefault();
  const t = document.activeElement;
  const field = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ? t : null;
  const text = field ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
    : window.getSelection()?.toString() ?? "";
  if (text) void copyText(text);
});
// Debounced: every resize tick pushes a width to the PTY, and Claude's Ink renderer
// erases its last frame by line count at the old width, leaving orphaned cells.
// Only the observer is debounced; direct refit() callers stay immediate.
let refitTimer: number | undefined;
new ResizeObserver(() => {
  clearTimeout(refitTimer);
  refitTimer = window.setTimeout(refit, 120);
}).observe($("terminals"));

// Clicking a tile in a tiled run group focuses it. Delegated, so no bookkeeping as panes
// come and go; capture phase, so xterm's own mousedown does not matter.
$("terminals").addEventListener("mousedown", (e) => {
  if (!stageGroup) return;
  const t = e.target as HTMLElement;
  if (t.closest(".pc-x")) return; // the caption's ✕ is a close, not a focus
  for (const s of sessions.values()) {
    if (s.pane.contains(t)) { focusInGroup(s.id); return; }
  }
}, true);

// Quit guard. macOS binds Cmd+Q to our own menu item (tauri#9198), Windows intercepts
// CloseRequested; both arrive as quit-requested. An idle Episko quits without asking.
listen("quit-requested", async () => {
  // The two floored writes; cc-usage is eager and needs no flush (./usage).
  flushIo();
  flushUsageDetail();
  // isExited, not phase !== "ended": a finished task's phase is done/error.
  const live = [...sessions.values()].filter((s) => !isExited(s));
  const agents = live.filter(hasSessionState).length;
  const terms = live.filter((s) => s.kind === "shell").length;
  const runs = live.filter((s) => s.kind === "task").length;
  // Terminal-only agent panes, counted apart from agents: quitting ends those too.
  const clis = live.filter((s) => isAgent(s) && !hasSessionState(s)).length;
  const total = agents + terms + runs + clis;
  if (total === 0) { await invoke("confirm_quit"); return; }
  const parts: string[] = [];
  if (agents) parts.push(`${agents} running ${agents === 1 ? "session" : "sessions"}`);
  if (terms) parts.push(`${terms} ${terms === 1 ? "terminal" : "terminals"}`);
  if (runs) parts.push(`${runs} ${runs === 1 ? "task" : "tasks"}`);
  if (clis) parts.push(`${clis} ${clis === 1 ? "agent" : "agents"}`);
  const ok = await ask(`${listPhrase(parts)} still running. Quitting ends ${total === 1 ? "it" : "them"}.`, {
    title: "Quit Episko?",
    kind: "warning",
    okLabel: "Quit",
    cancelLabel: "Cancel",
  });
  if (ok) await invoke("confirm_quit");
});

// ---------- debug console wiring ----------
$("dbgBtn").addEventListener("click", () => toggleDbg());
$("dbgClose").addEventListener("click", () => toggleDbg(false));
$("dbgClear").addEventListener("click", () => { dbgLog.length = 0; telem.rx = telem.routed = telem.dropped = telem.renders = 0; renderDbgBadge(); renderDbgPanel(); });
$("dbgCopy").addEventListener("click", async () => {
  try { await writeText(JSON.stringify(dbgSnapshot(), null, 2)); toast("Debug snapshot copied"); } catch { toast("copy failed"); }
});
window.addEventListener("error", (e) => dlog("error", `js error: ${e.message} @ ${(e.filename || "").split("/").pop()}:${e.lineno}`));
window.addEventListener("unhandledrejection", (e) => dlog("error", `unhandled rejection: ${String((e as PromiseRejectionEvent).reason)}`));
dlog("info", "app started");
flushDebug();
setInterval(flushDebug, 4000);
// Vitals: a fixed tick asking ./debug whether a sample is due, never an interval rebuilt
// on a cadence change (see tickVitals).
setInterval(() => tickVitals(vitalsPrefs.enabled, vitalsPrefs.everyMs), 20_000);
// Sends what the last half-minute left owed, and ages the sync badge past its window.
setInterval(() => tickSync((sid) => { const s = sessions.get(sid); return !!s && !isExited(s); }), 30_000);
setInterval(() => { void syncMemory(); }, 10 * 60_000);
setInterval(() => { if (!episkoBackend()) recheckLogins(); }, 30_000); // while nothing answers for Episko
// Presence: what this machine has open, for the team's fleet screen. Titles never go (docs/sync.md).
setInterval(() => beatPresence([...sessions.values()].filter((s) => isAgent(s) && !isExited(s)).map((s) => ({
  pid: projectIdOf(s.colorKey) ?? "", project: s.project, branch: s.branch || "", state: statusKey(s),
}))), 5_000);

FAVORITES.forEach((f) => probeIcon(f.path));

// Which terminals and agents this machine has, probed at startup and after a plugin change.
// The whole agent list, not just the hits: a picker that hides Codex cannot say why it is missing.
function refreshAgents(initial = false): Promise<void> {
  return invoke<AgentCli[]>("list_agents").then((list) => {
    setAvailAgents(list);
    if (settingsOpen()) refreshProviderPlugins(); // opened before the probe answered: its row is new
    const on = list.filter((a) => a.path !== null).map((a) => a.id);
    dlog("info", `agents on PATH: ${on.length ? on.join(", ") : "none"} (of ${list.length} known)`);
  }).catch((e) => {
    if (initial) setAvailAgents([]); // release launch/adoption even when the probe itself failed
    dlog("warn", `agent discovery failed: ${e}`);
  });
}
const agentDiscovery = refreshAgents(true);
// Auto takes Claude only when one is there; until this answers it counts as there.
void probeClaude();
// Who is signed in: asked once each, then only while somebody is not (docs/setup.md).
setOnSignedIn(resumeSummaries);
void agentDiscovery.then(() => { for (const id of BACKEND_AGENTS) if (installedAgents().some((a) => a.id === id)) void checkLogin(id); });

invoke<string[]>("available_terminals").then((ids) => {
  setAvailEngines(ALL_ENGINES.map((e) => e.id).filter((id) => id === "embedded" || ids.includes(id)));
  if (!availEngines.includes(termEngine)) { setTermEngine("embedded"); localStorage.setItem("cc-term-engine", termEngine); }
  renderFoot();
}).catch(() => {});

// Keep rate-limit countdowns fresh (and a maxed meter flipping back) without new telemetry.
setInterval(() => {
  renderUsage(); // keep the Usage window's forecast countdowns and colours current
  if (mirror) return; // a read-only mirror owns the stage — don't paint over it
  const s = activeId ? sessions.get(activeId) ?? null : null;
  renderInspector(s);
  renderFoot();
}, 30000);

// Tick the dwell/wait clock each second with a targeted textContent write, not a full
// re-render: an innerHTML replacement would restart the heartbeat animation.
setInterval(() => {
  applyLoads(); // the sidebar's process chips; never on the render path's markup
  tickFleetLoad(); // the home stage's Processes figures, likewise
  if (mirror) return;
  const s = activeId ? sessions.get(activeId) ?? null : null;
  tickProcs(s);
  tickTask(s);
  if (!s || !hasSessionState(s)) return;
  tickDwell(s);
}, 1000);

// The active session's inspector stats. Spawns nothing: the diffstat rides refreshDirtyStates.
setInterval(() => {
  if (mirror) return;
  const s = activeId ? sessions.get(activeId) ?? null : null;
  if (s) void refreshSessionStats(s);
}, 4000);

// Keep the disk-I/O rollup sampled when the 4s poll cannot run (a mirror on stage,
// nothing selected, a throttled background window): a gap loses no bytes, only which
// day they belong to. One minute matches IO_SAVE_FLOOR_MS, so the write rate cannot rise.
setInterval(() => { void pollIo(); }, 60_000);

// Re-read every running server's background log. 4s rather than the telemetry cadence:
// a file read per server, and both things it watches for can arrive a beat late.
setInterval(() => { void pollServers(); }, 4000);

// The revive watchdog (rules in ./revive, the pass in ./actions' tickRevive). A poll, not
// a timeout: the network coming back is not an event anything fires on, and ten seconds
// is only how soon after it returns an overdue rung is noticed.
setInterval(tickRevive, 10_000);

// What the Fleet agent started, reporting back to it (./notices). A poll, since "finished" is a state that has to hold.
setNoticeHost({ asking: askingOf, status: noticeStatus, label: rowLabel, show: setActive, repaint: renderAll });
setInterval(() => { void tickNotices(); }, 2_000);

const externalsIn = refreshExternals();
setInterval(refreshExternals, 3000);

// A fan-out's drift settles, and its fleet ends, with no hook to say so.
setInterval(() => { for (const s of sessions.values()) if (s.drift && !isExited(s)) repairDrift(s); }, 5000);

// Re-adopt any pane a reload orphaned (the backend still holds its PTY), and only then
// reconcile the roster: an adopted id must not also come back as a dormant row (#47).
// After the roster: an outcome heard just before the last quit removes the row it settles,
// and an update's restart resumes the rows that were running when it was installed.
const rosterIn = agentDiscovery.then(() => adoptOrphans()).finally(() => loadDormants().then(() => settleDue()));
void rosterIn.then(() => resumeAfterUpdate());
// A quit with live, quiet sessions would otherwise write no roster.
window.addEventListener("beforeunload", flushRoster);

// The uncommitted-changes dot for every project; s.git alone only covers the active session.
// The dashboard's Working set card rides the same tick (it holds its own 15s gate), since
// that pane runs nothing on a schedule of its own.
refreshDirtyStates(true);
setInterval(() => { void refreshDirtyStates(); refreshDashWorkset(); }, 5000);

// Auto-fetch. A fixed tick asking ./autofetch whether the checkout on stage is due one,
// never an interval rebuilt when the cadence changes; arriving at a pane asks as well.
setInterval(() => { void tickAutoFetch(); }, 20_000);

// Git-derived labels. The hook stream pokes the same function on a git command; this
// interval is the backstop for changes made outside Claude (an editor, your terminal).
setInterval(refreshGitViews, 4000);
void refreshGitViews(); // seed the roster so the first paint isn't a checkout short

initProjectDnD();
initSidebarPeek();
initRailHold();
// The setup goes first: on a first run it takes the window, and the release notes stay quiet.
const firstRun = initSetup({
  refreshAgents: () => refreshAgents(false),
  openProject: (name, path) => openDashboard(name, path),
  tour: startPlan, seen: seed,
}, initTour());
if (firstRun) seedFreshLook(); // a fresh install's tidy bars; renderAll below paints them
initChangelog(firstRun);
initCompositorReset();
initFileDrop();
// caffeinate starts off: the last run's assertion died with its process, and cafArmed is
// false at boot. initCaf covers a webview reload that left the backend still asserting.
initCaf();
syncPanePriority(); // before anything can launch: the backend boots lowered whatever was chosen
syncQuitKills();
syncPaneKill();
renderAll();
// Nothing restored takes the stage, so this is where the app lands: every project, not a
// card saying no sessions are running. Last, because it is the fallback for all of the above.
if (!activeId && !mirror) takeStage("home");
// Once every project source is in: a scan over the favourites alone would stamp the fleet checked.
void Promise.allSettled([rosterIn, externalsIn]).then(() => maintOnBoot());
