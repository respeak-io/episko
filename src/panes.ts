// Panes: the four spawners (claude, shell, task, agent) and the life of a pane once it is
// on stage, plus the stage's own chrome (renderHeader, syncStageButtons) and the two
// "…here" context resolvers (activeProjectCtx, activeCwd). The xterm plumbing is ./terminal.

import { invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { $, clearStageBadges, dashFolds, IS_MAC, setHeadPath, stageHeadPath, takeStage, toast } from "./dom";
import { activeBind, comboText, type KeyAction } from "./keys";
import { stageMoreShown, type StageMoreIn } from "./moremenus";
import { ask } from "./confirm";
import { playSound } from "./chime";
import { dlog } from "./debug";
import { basename, cleanTitle, esc, typable } from "./format";
import { icon } from "./svgicons";
import {
  canShelve, CLAUDE_CLI, filedAt, hasAgentCapability, hasConversation, hasSessionState, isAgent, isExited,
  isClaude, liveFanout, midWork, phaseText, pickAgent, ptyGone, providerCapabilities, providerSessionKey, resumeAgent,
  statusKey, taskStateText, type AgentCli, type DiffStat, type GitActionResult,
  type InstallFile, type Lineage, type LiveSess, type Restorable, type Runnable, type Sess,
  type WtHead,
} from "./types";
import { readList } from "./store";
import { seedPrompts } from "./outline";
import { providerAdapter, readProviderAsked } from "./providers";
import { confirmInterrupt, setPhase } from "./phase";
import { driftMoved, driftUpdate, gitMutates } from "./gitwatch";
import { fetchDue, noteFetch } from "./autofetch";
import {
  attachWebgl, claudeInput, claudeKeys, clipboardKeys, detachWebgl, fitSession, MONO,
  shellKeys, trimScrollback, wireLinks,
} from "./terminal";
import { gitBusy, setGitBusy } from "./inspectorview";
import { GCLASS } from "./sidebarview";
import { renderInspector } from "./inspector";
import { renderMini, renderSidebar, revealProjGroup } from "./sidebar";
import { renderAttn, renderFoot } from "./footer";
import { updateTray } from "./tray";
import { closeExternalView, flushRoster, queueRosterSave, refreshDirtyStates, resumeDormant, rosterEntry, rosterLoaded, rosterReady } from "./mirror";
import { closePlan, planLines } from "./closepreview";
import { openWt, refreshWtDialog } from "./worktree";
import { adoptIdentity, fleetDormant, fleetSession, groupFocus, groupKey, inStageGroup, memberTakesStage, nextAfterClose, nextInGroup, orphanAdoptions, paneCapName, splitAnchorFor, splitShells, stageMembers } from "./grouping";
import { probeIcon } from "./icons";
import { addIo, ioCreditBps, ioExcludedMb } from "./usage";
import { execCmd, exitWaiters, replacedRuns, runnableIn, taskPrefs, withArgs, type TaskLaunchOpts } from "./tasks";
import { runRunnable } from "./taskui";
import { mayStart, takesBrief } from "./spawn";
import { lineageIn } from "./fleetauto";
import { fleetRunsAuto } from "./projprefs";
import { sheetOpen } from "./cleanupui";
import { FLEET_NEEDS, fleetAsideText, fleetCli, inFleet } from "./fleetagent";
import { inLoose, LOOSE_LABEL, looseAgent, startMode } from "./loose";
import {
  accentFor, acctChecks, activeId, agentDef, briefClis, installedAgents, agentToolsFor, agentDiscoveryReady, claudeAccts, autoFetchFor, availAgents, backendLive, collapsedRuns, dashMirror, reviewMirror, dirtyByFolder, dirtyStale, dormants, fleetMirror, foundTokens,
  fetchedByRepo,
  defaultAgent, effectiveAgent, engineDef, episkoBackend, looseDir, looseDirReady,
  externals, extMirrorId, FAVORITES, ioAll, openReviews, pastMirrorId, permissionModeFor,
  fleetAuto, fleetAutoFor, fleetFlagAnywhere, shipsAnywhere, fleetDir, fleetDirReady, projPrefs, sessions, setActiveId, setBackendLive, setDormants, setStageGroup, spawnPrefs, stageGroup, termEngine,
  keyPrefs, termFontSize, termScrollback, termSplit, titlePrefs, worktreesByRepo, wtSig,
  closedPanes,
} from "./state";
import { providerAskMode, providerPermissionMode } from "./providers";
import { CODEX_ID } from "./providers/ids";
import { acctReady, pickAcct } from "./accounts";
import { acctReading, TOKEN_ID } from "./rl";

// The app-wide repaint belongs to main.ts, which wires this at startup.
let renderAll: () => void = () => {};
export function setPanesRenderAll(fn: typeof renderAll) { renderAll = fn; }
// Told before a pane is killed, while the last poll still knows what ran under it (./serversui).
let onPaneClose: (id: string, s: Sess) => void = () => {};
export function setPanesOnClose(fn: typeof onPaneClose) { onPaneClose = fn; }

// Without a project it always asks, past the global and any project setting (./loose).
// `auto`: the Fleet agent or something it started, under Settings › Fleet agent.
export function launchPermission(agent: AgentCli, colorKey: string, loose: boolean, auto = false) {
  if (!agent.capabilities.includes("launch-permissions")) return { mode: null, label: "" };
  const def = providerPermissionMode(agent.id, auto && providerAdapter(agent.id)?.permissionModes?.some((m) => m.id === "auto") ? "auto" : permissionModeFor(agent.id, colorKey));
  const mode = startMode(def?.id ?? null, loose, providerAskMode(agent.id));
  return { mode, label: loose ? "asks (no project)" : def?.label ?? "" };
}

/** Whether this launch runs in auto mode because of the Fleet agent's settings. */
export const fleetModeFor = (agent: string, colorKey: string, underFleet: boolean): boolean => underFleet && fleetRunsAuto(fleetAuto.autoMode, projPrefs, colorKey, agent);
// The roster row a resume picks up still knows who started it; read before the launch drops the row.
const lineageFor = (o: LaunchOpts): Partial<Lineage> => o.lineage ?? lineageIn(dormants.find((d) => o.resume && d.resumeId === o.resume) ?? {});

// One pane per session, with the caption the tiled stage shows (CSS-hidden otherwise) above the
// terminal's own host; data-close → closeSession. Open the terminal in `termHost`, never the pane.
function newPane(id: string): HTMLElement {
  const pane = document.createElement("div");
  pane.className = "term-pane";
  const cap = document.createElement("div");
  cap.className = "pane-cap";
  cap.innerHTML = `<span class="pc-name"></span><span class="pc-state"></span>`
    + `<span class="pc-x" data-close="${id}" title="Close this pane">${icon("x", "solo")}</span>`;
  const host = document.createElement("div");
  host.className = "term-host";
  pane.append(cap, host);
  $("terminals").appendChild(pane);
  return pane;
}
// FitAddon sizes rows from the parent's border-box height, so the parent must hold nothing but
// the terminal: the pane's padding and caption made it too tall, and the pane scrolled to the cursor.
function termHost(pane: HTMLElement): HTMLElement {
  return pane.querySelector<HTMLElement>(".term-host") ?? pane;
}

// Shared by a fresh launch and reload adoption, so key wiring cannot drift between them.
function newClaudeTerm(id: string, pane: HTMLElement): { term: Terminal; fit: FitAddon } {
  const term = new Terminal({
    fontFamily: MONO, fontSize: termFontSize, cursorBlink: true, scrollback: termScrollback,
    theme: { background: "#0c0b11", foreground: "#dcd8e6", cursor: "#c3b6f0", selectionBackground: "#3a3350" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // No WebGL here: setActive attaches a pooled context once the pane is on stage (attachWebgl).
  term.open(termHost(pane));
  wireLinks(id, term);
  term.onData(claudeInput(id)); // ^C interrupts; it never exits the session
  claudeKeys(id, term, pane);
  return { term, fit };
}

// A pane's OSC title landed, for both agent spawners. `rawTitle` is kept even when the
// cleaned title is unchanged, so Settings can re-clean a pane that has since gone quiet.
function applyOscTitle(s: Sess, t: string) {
  const prev = s.rawTitle;
  s.rawTitle = t;
  // Before the early return: "◐ x" → "✳ x" cleans to the same title.
  if (confirmInterrupt(s, prev)) renderAll();
  const c = cleanTitle(t, s, titlePrefs);
  if (c === s.title) return;
  s.title = c;
  // The tray reads the title too, and this path bypasses renderAll.
  renderSidebar();
  updateTray();
  if (activeId === s.id) renderHeader(s);
}

// Agent TUIs own their chords, so clipboardKeys only, never shellKeys; shared by launch and adoption.
function newAgentTerm(id: string, pane: HTMLElement): { term: Terminal; fit: FitAddon } {
  const term = new Terminal({
    fontFamily: MONO, fontSize: termFontSize, cursorBlink: true, scrollback: termScrollback,
    theme: { background: "#0c0b11", foreground: "#dcd8e6", cursor: "#c3b6f0", selectionBackground: "#3a3350" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit); term.open(termHost(pane));
  wireLinks(id, term);
  term.onData((d) => invoke("write_pty", { sessionId: id, data: d }));
  term.attachCustomKeyEventHandler(clipboardKeys(term));
  return { term, fit };
}

// ---------- launch ----------
// Returns the session id, or null when the spawn failed; the dashboard's dispatch depends on it.
// One line of text into a fresh agent prompt, as a person would type it. Claude Code reads a
// burst as a paste: under 1KB it collapses to "[Pasted text]", which nobody can read before
// Enter, and past 1KB it drops the first 1024-byte read outright. Small beats arrive whole.
export async function typeInto(sid: string, text: string, size = 240, gapMs = 50): Promise<void> {
  const chars = Array.from(typable(text)); // by code point: never split an emoji
  for (let i = 0; i < chars.length; i += size) {
    await invoke("write_pty", { sessionId: sid, data: chars.slice(i, i + size).join("") });
    await new Promise((r) => setTimeout(r, gapMs));
  }
}

// A fresh Claude REPL draws its prompt, then remounts its input (raw mode off and on) ~0.5s later;
// text typed across that remount is lost, and a fixed 1.4s raced it. Its first statusLine (`durMs`)
// lands after the remount, so wait for that. Other providers keep the plain delay.
// Codex names its thread once the TUI has one. False when no such sign came: `untilReady` waits out a
// folder-trust dialog, which typed keys would answer.
const PREFILL_MIN_MS = 1400, PREFILL_SETTLE_MS = 300, PREFILL_CAP_MS = 15000, PREFILL_TRUST_MS = 600_000;
const atPrompt = (s: Sess): boolean => s.adopt !== undefined || (isClaude(s) ? s.durMs != null : s.provider !== CODEX_ID || !!s.threaded);
export async function freshReady(sid: string, untilReady = false): Promise<boolean> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await wait(PREFILL_MIN_MS);
  const s = sessions.get(sid);
  if (!s || (!isClaude(s) && s.provider !== CODEX_ID)) return true;
  const cap = untilReady ? PREFILL_TRUST_MS : PREFILL_CAP_MS;
  for (let t = PREFILL_MIN_MS; t < cap && sessions.get(sid) === s && !isExited(s) && !ptyGone(s) && !atPrompt(s); t += 100) await wait(100);
  await wait(PREFILL_SETTLE_MS);
  return atPrompt(s) && !ptyGone(s);
}
// Typed once the REPL can take it, never sent. A failure is logged: a prefill that silently vanished is this bug's history.
export function prefillFresh(sid: string, text: string, untilReady = false): void {
  void freshReady(sid, untilReady).then((ok) => {
    if (ok || !untilReady) return typeInto(sid, text);
    if (sessions.has(sid)) toast("Your text wasn't typed: the session never reached its prompt");
  }).catch((e) => dlog("warn", `prefill ${sid.slice(0, 8)} failed: ${e}`));
}

// A group's pane puts its GROUP on stage, not itself: activating each member as it spawned left
// the stage on the last to start and untiled it on the way. An unfocused pane stays 24×80 until tiled.
function stageNew(s: Sess) {
  const gid = groupKey(s);
  if (!gid) { setActive(s.id); return; }
  const first = ![...sessions.values()].some((x) => x.id !== s.id && groupKey(x) === gid);
  if (memberTakesStage(first, gid, stageGroup, activeId)) openRunGroup(gid);
}

/** The setup-token account a new embedded Claude session takes, or null for the login (docs/accounts.md). */
export function launchAccount(skip?: string): string | null {
  if (termEngine !== "embedded") return null; // an external terminal gets no token: it would land in its scrollback
  return pickAcct(claudeAccts, (l) => acctReading(TOKEN_ID + l), Date.now(), skip, (l) => acctReady(l, acctChecks[l], foundTokens))?.label ?? null;
}

// `account`: a label to launch on whatever the pick says (a resume on the next account), null for the login.
// `prompt`: the first message, passed at spawn (an agent's start_session); embedded, on an agent that `takesBrief`.
// `embedded`: whatever the engine, for text typed in after the spawn (an external pane has no PTY to write to).
export interface LaunchOpts {
  colorKey?: string; worktree?: string | null; branch?: string; resume?: string; resumeProvider?: string; agent?: string; account?: string | null;
  prompt?: string; embedded?: boolean; focus?: boolean; lineage?: Partial<Lineage>; title?: string; group?: Sess["group"];
}
/** Every session starts here. In the fleet folder it takes the running Fleet agent's place, whichever
 *  door it came through: the old one goes once the new one is up, so a failed start costs nothing. */
export async function launch(project: string, workdir: string, opts: LaunchOpts = {}): Promise<string | null> {
  await fleetDirReady;
  if (!inFleet(workdir, fleetDir)) return start(project, workdir, opts);
  await rosterLoaded; // until then a reload's running one is an orphan nobody here can see
  const turn = fleetTurn.then(() => launchFleet(project, workdir, opts));
  fleetTurn = turn.catch(() => null);
  return turn;
}
let fleetTurn: Promise<unknown> = Promise.resolve(); // one Fleet launch at a time, or two would replace the same pane
async function launchFleet(project: string, workdir: string, opts: LaunchOpts): Promise<string | null> {
  fleetAside(ptyGone); // before the start, or a resume's own dead pane would get a second row afterwards
  const old = fleetSession();
  if (old) {
    const same = opts.resume ? opts.resume === old.resumeId : old.blank && (!opts.agent || opts.agent === old.provider);
    if (same) { setActive(old.id); return old.id; }
    const plan = await closePlan([old.id]);
    const loses = fleetAsideText(midWork(old) ? phaseText(old) : old.attention ? "waiting for your answer" : "", sheetOpen(),
      plan ? planLines(plan, "Putting it aside also ends") : "");
    if (loses && !(await ask(loses, { title: "Put the running Fleet conversation aside?", kind: "warning", okLabel: "Put it aside", cancelLabel: "Keep it running" }))) return null;
  }
  const id = await start(project, workdir, opts);
  if (id) fleetAside((s) => s.id !== id);
  return id;
}
// Onto the shelf, or closed where a row would hold nothing new: an empty conversation, one that cannot
// be resumed, or a failed resume whose row is still there.
function fleetAside(which: (s: Sess) => boolean) {
  for (const s of [...sessions.values()].filter((x) => x.kind === "agent" && inFleet(x.workdir, fleetDir) && which(x))) {
    const kept = dormants.some((d) => d.provider === s.provider && d.resumeId === s.resumeId);
    if (s.blank || kept || !canShelve(s)) closeSession(s.id); else shelveSession(s.id);
  }
}
/** Both Fleet doors start here: nothing is decided before the roster is read and a launch under way is done. */
async function fleetDoor(): Promise<boolean> {
  await fleetDirReady;
  if (!fleetDir) { toast("The fleet folder could not be made; see the debug console"); return false; }
  if (!rosterReady) toast("The Fleet agent opens as soon as your sessions are back");
  await Promise.all([rosterLoaded, agentDiscoveryReady]);
  await fleetTurn;
  fleetAside(ptyGone); // what ended or never started: the door picks its conversation up again
  return true;
}
async function start(project: string, workdir: string, opts: LaunchOpts): Promise<string | null> {
  await agentDiscoveryReady;
  await looseDirReady;
  const id = crypto.randomUUID();
  // The fleet session and one without a project are told apart by the folder alone, so a
  // restore, a resume or a History row is one too.
  const fleet = inFleet(workdir, fleetDir);
  const loose = !fleet && inLoose(workdir, looseDir);
  const colorKey = loose ? looseDir : opts.colorKey ?? workdir;
  if (loose) project = LOOSE_LABEL;
  // The provider first: a resume carries its own, an explicit opts.agent overrides the
  // project preference (the fleet's is its own pick), and only Claude uses the hook-backed spawner below.
  const agent = opts.resume
    ? resumeAgent(opts.resumeProvider, availAgents)
    : agentDef(opts.agent ?? "") ?? (fleet ? fleetCli(episkoBackend(), briefClis()) ?? undefined : undefined) ?? effectiveAgent(colorKey);
  // A restore row's provider is identity, not a preference: refuse before any pane,
  // session or roster mutation rather than open the conversation under Claude.
  if (!agent) {
    const provider = opts.resumeProvider || "unknown";
    dlog("warn", `resume refused for unsupported provider ${provider} · ${opts.resume}`);
    toast(`Can't resume: ${provider} isn't supported by this build`);
    return null;
  }
  // The fleet's tools are its whole job, and a brief must not be dropped.
  if (fleet && !takesBrief(agent)) { toast(FLEET_NEEDS); return null; }
  if (opts.prompt && !takesBrief(agent)) {
    dlog("warn", `launch with a prompt refused for ${agent.id}: it takes none at spawn`);
    return null;
  }
  if (agent.id !== CLAUDE_CLI.id) {
    return launchAgent(agent, project, workdir, {
      colorKey, worktree: opts.worktree, branch: opts.branch, resume: opts.resume, group: opts.group,
      prompt: opts.prompt, focus: opts.focus, lineage: opts.lineage, title: opts.title,
    });
  }
  const accent = accentFor(colorKey);
  probeIcon(colorKey);
  // A started-with-a-prompt pane is embedded whatever the engine: an external one's argv goes through a shell.
  // The fleet's tools ride on the embedded pane; a session without a project opens in the stage.
  const engine = opts.prompt || opts.embedded || fleet || loose ? "embedded" : termEngine;
  const external = engine !== "embedded";
  const account = external ? null : opts.account !== undefined ? opts.account : launchAccount();
  const eng = engineDef(engine);
  const pane = newPane(id);

  let term: Terminal | undefined;
  let fit: FitAddon | undefined;
  if (external) {
    pane.innerHTML = `<div class="ext-pane"><div class="ext-logo"></div><h2>Running in ${esc(eng.label)}</h2><p>${esc(project)}${opts.worktree ? " · " + esc(opts.worktree) : ""}. The terminal is in your ${esc(eng.label)} window.<br>Episko still tracks its status, cost &amp; context here.</p></div>`;
  } else {
    ({ term, fit } = newClaudeTerm(id, pane));
  }

  const s: Sess = {
    id, project, accent, workdir, colorKey, resumeId: opts.resume ?? id,
    branch: opts.branch ?? "", worktree: opts.worktree ?? null, title: opts.title ?? "",
    phase: "idle", phaseSince: Date.now(), attnAt: 0, seenAt: Date.now(), lastActivity: Date.now(), attention: null, pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null, revive: null, drift: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null, git: null,
    lastEvent: "", activity: [], prompts: [],
    files: [], tally: {}, servers: [], kind: "agent", provider: "claude",
    capabilities: [...CLAUDE_CLI.capabilities], external, term, fit, pane, blank: !opts.resume && !opts.prompt, ...(account ? { account } : {}), ...(opts.group ? { group: opts.group } : {}),
    ...lineageFor(opts),
  };
  sessions.set(id, s);
  term?.onTitleChange((t) => applyOscTitle(s, t));
  if (opts.focus !== false) stageNew(s);
  queueRosterSave();
  // "default" is Claude's own ask-me mode, i.e. no flag, so it goes over the wire as null.
  // Read here rather than passed as an opt: it is a preference, like termEngine.
  const permission = launchPermission(agent, colorKey, loose, fleet ? fleetAuto.unasked : fleetModeFor(agent.id, colorKey, !!s.underFleet));
  const mode = permission.mode;
  dlog("info", `${opts.resume ? "resume" : "launch"} ${project} · ${id.slice(0, 8)} · ${engine}${s.spawnedBy ? ` · started by ${s.spawnedBy.slice(0, 8)}` : ""}${mode ? ` · ${permission.label}` : ""}${opts.worktree ? " · worktree" : ""}${opts.resume ? ` · from ${opts.resume.slice(0, 8)}` : ""}${account ? ` · on ${account}` : ""}`);

  let spawned = true;
  try {
    if (engine === "ghostty") await invoke("spawn_ghostty", { sessionId: id, workdir, accent, title: project, resume: opts.resume ?? null, mode });
    else if (external) await invoke("spawn_external_terminal", { sessionId: id, workdir, engine, title: project, resume: opts.resume ?? null, mode });
    else {
      // No tools without a project: start_session would cut a worktree of the home folder.
      const tools = fleet || (!loose && agentToolsFor(colorKey));
      const spawn = tools && mayStart(spawnPrefs, s.spawnDepth ?? 0);
      await invoke("spawn_claude", { sessionId: id, workdir, project: colorKey, rows: term!.rows || 24, cols: term!.cols || 80, resume: opts.resume ?? null, mode, tools, spawn, fleet,
        wake: fleet ? fleetFlagAnywhere("notify") : !!s.underFleet && fleetAutoFor("notify", colorKey), allowTools: fleet && fleetFlagAnywhere("unasked"), land: fleet && shipsAnywhere(),
        prompt: opts.prompt ?? null, account });
    }
  } catch (e) {
    spawned = false;
    s.ptyExited = true; // no PTY behind this pane: nothing to type into (`ptyGone`)
    dlog("error", `launch failed (${project} · ${id.slice(0, 8)}): ${e}`);
    toast("launch failed: " + e);
    if (term) term.writeln(`\r\n\x1b[31m[launch error] ${e}\x1b[0m`);
    else pane.innerHTML = `<div class="ext-pane"><h2>Couldn't launch ${esc(eng.label)}</h2><p>${esc(String(e))}</p></div>`;
  }
  // Only a spawn that worked: the failure already toasts, and a chirp under it reads as success.
  if (spawned) playSound("launched");
  // A restored session replaces its dormant row, or the sidebar lists the conversation
  // twice — after the spawn, or a resume that failed has thrown its restorable row away.
  if (spawned && opts.resume) setDormants(dormants.filter((d) => d.resumeId !== opts.resume));
  if (spawned && opts.resume) void seedOutline(s, opts.resume);
  if (!loose) invoke<string | null>("git_branch", { workdir }).then((b) => {
    if (b && !s.branch) { s.branch = b; renderSidebar(); if (activeId === id) renderHeader(s); }
  });
  renderAll();
  return spawned ? id : null;
}

/** A launch whose first prompt is typed text: in argv when spawn_claude takes it, else typed into
 *  the prompt once it is up and never sent (an npm shim, a single word, another provider). */
export async function launchWithText(project: string, workdir: string, opts: LaunchOpts, text: string): Promise<string | null> {
  await agentDiscoveryReady;
  const agent = agentDef(opts.agent ?? "") ?? effectiveAgent(opts.colorKey ?? workdir);
  const t = text.trim();
  const argv = !!t && agent.id === CLAUDE_CLI.id && await invoke<boolean>("claude_takes_prompt", { prompt: t }).catch(() => false);
  const typed = !!t && !argv;
  const id = await launch(project, workdir, { ...opts, agent: agent.id, prompt: argv ? t : undefined, embedded: typed || opts.embedded });
  // Home is never a trusted folder, so its trust dialog is the likely first screen (RELEASE.md).
  if (id && typed) prefillFresh(id, t, inLoose(workdir, looseDir));
  return id;
}

/** A session without a project (docs/sessions.md): in the home folder, on Episko's model if it is
 *  a CLI, else the default agent if it can be told to ask, else Claude; it always asks. */
export async function launchLoose(text = ""): Promise<string | null> {
  await Promise.all([agentDiscoveryReady, looseDirReady]);
  if (!looseDir) { toast("The home folder could not be found; see the debug console"); return null; }
  const agent = looseAgent(episkoBackend(), pickAgent("", defaultAgent, {}, availAgents), providerAskMode,
    (id) => installedAgents().find((x) => x.id === id));
  return launchWithText(LOOSE_LABEL, looseDir, { colorKey: looseDir, agent: agent.id }, text);
}

// A resumed pane starts blind: its questions are in the provider's transcript, not in the
// hooks it is about to receive. The questions alone and from the whole file, since a tail read
// of a day's work holds none of them (docs/sessions.md); ./outline refuses a second seeding.
const SEED_READ = 200; // what the outline would keep anyway (PROMPT_CAP)
/** The fleet session (docs/mcp.md § Fleet): the one already open, else its last conversation picked
 *  back up, else a new one in Episko's folder. `prompt` is typed into its prompt and never sent. */
export async function openFleetAgent(prompt?: string): Promise<void> {
  if (!await fleetDoor()) return;
  const open = fleetSession();
  if (open) {
    setActive(open.id);
    if (!prompt) return;
    // Still starting, maybe behind a folder-trust dialog, which typed keys would answer too.
    if (!atPrompt(open)) { prefillFresh(open.id, prompt, true); return; }
    // Keys typed into a permission prompt would answer it.
    if (open.attention || open.phase === "ended") { toast(open.attention ? "The Fleet agent is waiting on your answer first" : "The Fleet agent has ended"); return; }
    void typeInto(open.id, prompt).catch((e) => dlog("warn", `fleet prefill failed: ${e}`));
    return;
  }
  // Never a prompt at spawn: a resume takes none, and an npm shim refuses any (prompt_arg_safe).
  const last = fleetDormant();
  const cli = last ? null : fleetCli(episkoBackend(), briefClis());
  if (!last && !cli) { toast(`${FLEET_NEEDS}; Settings › Model shows what Episko can use`); return; }
  const id = last ? await resumeDormant(last.id) : await launch("Fleet", fleetDir, { colorKey: fleetDir, agent: cli!.id, title: "Fleet" });
  if (id && prompt) prefillFresh(id, prompt, true);
}

/** An empty Fleet conversation; `launch` puts the running one on the shelf, or shows it when it is still empty. */
export async function newFleetAgent(): Promise<void> {
  if (!await fleetDoor()) return;
  const cli = fleetCli(episkoBackend(), briefClis());
  if (!cli) { toast(`${FLEET_NEEDS}; Settings › Model shows what Episko can use`); return; }
  await launch("Fleet", fleetDir, { colorKey: fleetDir, agent: cli.id, title: "Fleet" });
}

async function seedOutline(s: Sess, resumeId: string) {
  if (!s.provider || !providerAdapter(s.provider)?.history) return;
  try {
    const msgs = await readProviderAsked(s.provider, resumeId, filedAt(s).workdir, SEED_READ);
    if (sessions.get(s.id) !== s) return; // closed while we read
    if (seedPrompts(s.prompts, msgs).length) renderAll();
  } catch (e) {
    dlog("info", `outline: no transcript to restore for ${resumeId.slice(0, 8)} (${e})`);
  }
}

// Offer a worktree when launching into a repo that already has a session. Synchronous on
// purpose: nothing may be awaited before the dialog is up (a git_branch IPC queues behind
// the pollers and "+ Session" feels dead). A caller that knows better (the dashboard) passes `known`.
export function requestLaunch(project: string, path: string, known?: { branch: string } | null) {
  if (inLoose(path, looseDir)) { void launchLoose(); return; } // no project, so no worktree dialog
  if (inFleet(path, fleetDir)) { void newFleetAgent(); return; }
  if (known) { openWt(project, path, known.branch); return; }
  // Externals live in their own array and count as "already running here" too.
  const sess = [...sessions.values()].find((s) => s.colorKey === path);
  const ext = externals.find((e) => (e.repo_root || e.cwd) === path);
  if (sess || ext) {
    const branch = sess?.branch || ext?.branch || "";
    // Only a repo gets the worktree dialog; otherwise a plain launch is the honest answer.
    if (branch || dirtyByFolder.get(path) != null) { openWt(project, path, branch); return; }
  }
  launch(project, path, { colorKey: path });
}

// The sidebar's per-worktree ＋: never opens the worktree dialog, since the cluster header
// is that dialog's answer. `root` is the repo root, the colorKey the project groups by.
export function launchWorktree(project: string, root: string, dir: string, branch: string) {
  launch(project, dir, { colorKey: root, worktree: dir === root ? null : branch, branch });
}

// ---------- adoption: panes for the PTYs a webview reload orphaned (#47) ----------
// One Sess per orphan, the backend's scrollback replayed into a fresh term; identity comes
// from the roster (a roster-less orphan adopts under its workdir's name). Runs once at
// startup, BEFORE loadDormants, so the roster reconcile skips the ids that are live again.
export async function adoptOrphans(): Promise<number> {
  let back: LiveSess[] = [];
  try { back = await invoke<LiveSess[]>("live_sessions"); } catch { return 0; }
  const roster = readList<Restorable>("cc-restore");
  const orphans = orphanAdoptions(back, roster);
  for (const o of orphans) await adoptSession(o);
  if (orphans.length) {
    dlog("warn", `adopted ${orphans.length} orphaned pane${orphans.length === 1 ? "" : "s"} after a webview reload`);
    toast(`Reattached ${orphans.length} running session${orphans.length === 1 ? "" : "s"} after a reload`);
    // Give the stage to the freshest orphan, unless the user has already picked something.
    if (!activeId && !pastMirrorId() && !extMirrorId() && !dashMirror() && !fleetMirror() && !reviewMirror()) {
      const front = [...sessions.values()].sort((a, b) => b.lastActivity - a.lastActivity)[0];
      if (front) setActive(front.id);
    }
    renderAll();
  }
  return orphans.length;
}

async function adoptSession(o: { id: string; workdir: string; provider: string; meta: Restorable | null }) {
  const m = o.meta;
  const provider = o.provider || m?.provider || "claude";
  const providerDef = provider === "claude" ? CLAUDE_CLI : agentDef(provider);
  const capabilities = providerDef?.capabilities ?? providerCapabilities(provider);
  // Roster-less only: lets a worktree pane adopt under its repo, not its branch folder (adoptIdentity).
  await looseDirReady;
  const loose = inLoose(o.workdir, looseDir);
  const heads = m || loose ? [] : await invoke<WtHead[]>("worktree_heads", { dir: o.workdir }).catch(() => [] as WtHead[]);
  const ident = adoptIdentity(o.workdir, m, heads);
  // By folder, as launch() names it: a roster-less orphan in home would take home's basename.
  const { project, colorKey, worktree, branch } = loose ? { ...ident, project: LOOSE_LABEL, colorKey: looseDir } : ident;
  probeIcon(colorKey);
  const pane = newPane(o.id);
  const { term, fit } = provider === "claude" ? newClaudeTerm(o.id, pane) : newAgentTerm(o.id, pane);
  const s: Sess = {
    id: o.id, project, accent: accentFor(colorKey), workdir: o.workdir, colorKey,
    resumeId: m?.resumeId ?? o.id, branch, worktree,
    title: m?.title ?? providerDef?.label ?? provider,
    phase: "idle", phaseSince: Date.now(), attnAt: 0, seenAt: Date.now(), lastActivity: m?.lastActivity ?? Date.now(),
    attention: null, pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null,
    queuedPrompt: false, apiErr: null, revive: null, drift: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null, git: null,
    lastEvent: "", activity: [], prompts: [],
    files: [], tally: {}, servers: [], kind: "agent", provider,
    capabilities: [...capabilities], external: false, term, fit, pane,
    adopt: { pending: [] }, ...lineageIn(m ?? {}),
  };
  // From here the pty-output listener queues chunks into s.adopt until the snapshot lands.
  sessions.set(o.id, s);
  // The backend observer survived the reload; ask it to replay once the Sess can receive events.
  if (capabilities.includes("session-state") && provider !== "claude") {
    invoke("refresh_agent_state", { sessionId: o.id }).catch((e) => {
      dlog("warn", `provider state refresh failed for ${o.id.slice(0, 8)}: ${e}`);
    });
  }
  term.onTitleChange((t) => applyOscTitle(s, t));
  try {
    const snap = await invoke<{ data: string; seq: number }>("read_scrollback", { sessionId: o.id });
    term.write(Uint8Array.from(atob(snap.data), (c) => c.charCodeAt(0)));
    for (const c of s.adopt!.pending) if (c.seq > snap.seq) term.write(c.bytes);
  } catch (e) {
    // Most likely the process exited since the listing; no pty-exit reaches a pane that did not exist yet.
    const gone = String(e).includes("no such session");
    if (gone) {
      s.ptyExited = true;
      setPhase(s, "ended");   // never bare: `phaseSince` is what every "for how long" reads
      term.writeln("\x1b[90m[this session ended while the pane was being reattached]\x1b[0m");
    } else {
      // Degraded: no history, but the live stream still flows from here on.
      for (const c of s.adopt!.pending) term.write(c.bytes);
      dlog("warn", `scrollback replay failed for ${o.id.slice(0, 8)}: ${e}`);
    }
  }
  s.adopt = null;
  dlog("info", `adopted ${project} · ${o.id.slice(0, 8)}${m ? "" : " · no roster entry"}`);
  if (!loose) invoke<string | null>("git_branch", { workdir: o.workdir }).then((b) => {
    if (b && !s.branch) { s.branch = b; renderSidebar(); if (activeId === o.id) renderHeader(s); }
  });
  queueRosterSave();
}

// A plain login shell; returns the id so a caller can write into it (handToTerminal). `beside`
// splits it onto that session's stage (splitBeside decides; this only obeys).
export async function launchShell(project: string, workdir: string, opts: { colorKey?: string; worktree?: string | null; branch?: string; beside?: string | null } = {}): Promise<string> {
  const id = crypto.randomUUID();
  const anchor = opts.beside ? sessions.get(opts.beside) : undefined;
  // Key on the repo root so a shell opened in a worktree nests under its repo.
  const colorKey = opts.colorKey ?? workdir;
  const pane = newPane(id);
  const term = new Terminal({
    fontFamily: MONO, fontSize: termFontSize, cursorBlink: true, scrollback: termScrollback,
    theme: { background: "#0c0b11", foreground: "#dcd8e6", cursor: "#c3b6f0", selectionBackground: "#3a3350" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(termHost(pane));
  wireLinks(id, term);
  term.onData((d) => invoke("write_pty", { sessionId: id, data: d }));
  // One handler, both rules: Terminal.app-style ⌥/⌘ nav and Ctrl+Shift+C/V.
  term.attachCustomKeyEventHandler(shellKeys(id, term));
  const s: Sess = {
    // resumeId is inert for a shell — it has no transcript and saveRoster skips it.
    id, project, accent: accentFor(colorKey), workdir, colorKey, resumeId: id,
    branch: opts.branch ?? "", worktree: opts.worktree ?? null, title: "shell",
    phase: "idle", phaseSince: Date.now(), attnAt: 0, seenAt: Date.now(), lastActivity: Date.now(), attention: null, pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null, revive: null, drift: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null, git: null,
    lastEvent: "", activity: [], prompts: [],
    files: [], tally: {}, servers: [],
    kind: "shell", provider: null, capabilities: [], external: false, term, fit, pane, splitOf: anchor?.id,
  };
  sessions.set(id, s);
  // The anchor stays the stage's owner; the new tile gets the ring and the keyboard.
  if (anchor) { setActive(anchor.id); focusTile(s); } else setActive(id);
  dlog("info", `shell ${project} · ${id.slice(0, 8)}${anchor ? ` · beside ${anchor.id.slice(0, 8)}` : ""}`);
  try {
    await invoke("spawn_shell", { sessionId: id, workdir, rows: term.rows || 24, cols: term.cols || 80 });
  } catch (e) {
    dlog("error", `shell launch failed: ${e}`);
    toast("shell failed: " + e);
    term.writeln(`\r\n\x1b[31m[shell error] ${e}\x1b[0m`);
  }
  renderAll();
  return id;
}

// Any non-Claude agent; the AgentCli capability set serves integrated and terminal-only providers alike.
export async function launchAgent(agent: AgentCli, project: string, workdir: string, opts: Pick<LaunchOpts, "colorKey" | "worktree" | "branch" | "resume" | "group" | "prompt" | "focus" | "lineage" | "title"> = {}): Promise<string | null> {
  await fleetDirReady;
  const id = crypto.randomUUID();
  const colorKey = opts.colorKey ?? workdir;
  const pane = newPane(id);
  const { term, fit } = newAgentTerm(id, pane);
  const s: Sess = {
    id, project, accent: accentFor(colorKey), workdir, colorKey, resumeId: opts.resume ?? id,
    branch: opts.branch ?? "", worktree: opts.worktree ?? null, title: opts.title ?? agent.label,
    phase: "idle", phaseSince: Date.now(), attnAt: 0, seenAt: Date.now(), lastActivity: Date.now(), attention: null, pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null, revive: null, drift: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null, git: null,
    lastEvent: "", activity: [], prompts: [],
    files: [], tally: {}, servers: [],
    kind: "agent", provider: agent.id, capabilities: [...agent.capabilities], external: false, term, fit, pane, blank: !opts.resume && !opts.prompt, ...(opts.group ? { group: opts.group } : {}),
    ...lineageFor(opts),
  };
  sessions.set(id, s);
  if (opts.focus !== false) stageNew(s);
  const loose = inLoose(workdir, looseDir);
  const permission = launchPermission(agent, colorKey, loose, inFleet(workdir, fleetDir) ? fleetAuto.unasked : fleetModeFor(agent.id, colorKey, !!s.underFleet));
  // As for Claude: the fleet folder decides the fleet's tools, so a resumed fleet row gets them back.
  const fleet = inFleet(workdir, fleetDir);
  const tools = takesBrief(agent) && (fleet || (!loose && agentToolsFor(colorKey)));
  const spawn = tools && mayStart(spawnPrefs, s.spawnDepth ?? 0);
  dlog("info", `${opts.resume ? "resume" : "agent"} ${agent.id} · ${project} · ${id.slice(0, 8)}${permission.mode ? ` · ${permission.label}` : ""}`);
  let spawned = true;
  try {
    await invoke("spawn_agent", {
      sessionId: id, workdir, project: colorKey, agent: agent.id, rows: term.rows || 24, cols: term.cols || 80, resume: opts.resume ?? null, mode: permission.mode,
      tools, spawn, fleet, prompt: opts.prompt ?? null,
    });
    if (opts.resume) {
      setDormants(dormants.filter((d) => d.provider !== agent.id || d.resumeId !== opts.resume));
      void seedOutline(s, opts.resume);
    }
  } catch (e) {
    spawned = false;
    s.ptyExited = true; // as for Claude: nothing to type into
    dlog("error", `${agent.id} launch failed: ${e}`);
    toast(`${agent.label} failed: ${e}`);
    term.writeln(`\r\n\x1b[31m[${agent.id} error] ${e}\x1b[0m`);
  }
  renderAll();
  return spawned ? id : null;
}

// One run of a Runnable in its own pane; same PTY and xterm setup as launchShell.
export async function launchTask(r: Runnable, project: string, opts: TaskLaunchOpts = {}): Promise<string | null> {
  if (r.blocked) { toast(`${r.label}: ${r.blocked}`); return null; }
  r = withArgs(r, opts.args);
  const id = crypto.randomUUID();
  const colorKey = opts.colorKey ?? r.cwd;
  // Settings › Tasks: "root" redirects to the repo root, "session" keeps the discovering
  // folder. A task that declared its own cwd (tasks.toml, VS Code options.cwd) keeps it.
  const declaredOwnCwd = opts.ownCwd || (!!opts.discoveredIn && r.cwd !== opts.discoveredIn);
  const cwd = taskPrefs.cwd === "root" && !declaredOwnCwd ? colorKey : r.cwd;
  const pane = newPane(id);
  const term = new Terminal({
    fontFamily: MONO, fontSize: termFontSize, cursorBlink: false, scrollback: termScrollback,
    theme: { background: "#0c0b11", foreground: "#dcd8e6", cursor: "#c3b6f0", selectionBackground: "#3a3350" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(termHost(pane));
  wireLinks(id, term);
  // Tasks are interactive: a prompt, a y/N, a dev server's "r" to reload all work.
  term.onData((d) => invoke("write_pty", { sessionId: id, data: d }));
  term.attachCustomKeyEventHandler(clipboardKeys(term));

  const cmd = execCmd(r);
  const root = opts.discoveredIn ?? colorKey;
  const s: Sess = {
    id, project, accent: accentFor(colorKey), workdir: cwd, colorKey,
    branch: opts.branch ?? "", worktree: opts.worktree ?? null, title: r.label,
    phase: "working", phaseSince: Date.now(), attnAt: 0, seenAt: Date.now(), lastActivity: Date.now(), attention: null,
    pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null, revive: null, drift: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null, git: null,
    lastEvent: "", activity: [], prompts: [],
    files: [], tally: {}, servers: [],
    resumeId: id, kind: "task", provider: null, capabilities: [], external: false, term, fit, pane,
    run: { id: r.id, label: r.label, source: r.source, sourceFile: r.sourceFile, cmd, background: r.background, startedAt: Date.now(), exitCode: null, tail: [], root, forSession: opts.forSession, tag: opts.tag, kind: r.kind, ready: r.ready, describedPages: r.describedPages, stops: r.stops, groupId: opts.groupId, groupLabel: opts.groupLabel, groupRoot: opts.groupRoot, groupRun: opts.groupRun, ownCwd: opts.ownCwd, args: opts.args, shows: opts.shows },
  };
  sessions.set(id, s);
  if (opts.focus !== false) stageNew(s);
  // After the focus moved, so an old pane is spared only when this run left it on stage.
  for (const old of replacedRuns(sessions.values(), r.id, root, activeId)) closeSession(old);
  dlog("info", `task ${r.id} · ${project} · ${cmd}`);
  term.writeln(`\x1b[90m$ ${cmd}\x1b[0m\r\n`);
  try {
    await invoke("spawn_task", {
      sessionId: id,
      spec: { exec: r.exec, cwd, env: r.env },
      rows: term.rows || 24, cols: term.cols || 80,
    });
  } catch (e) {
    dlog("error", `task ${r.id} failed to start: ${e}`);
    toast("task failed: " + e);
    term.writeln(`\r\n\x1b[31m[task error] ${e}\x1b[0m`);
    s.phase = "error";
    s.run!.exitCode = -1;
    s.run!.endedAt = Date.now();
  }
  renderAll();
  return id;
}

export function closeSession(id: string) {
  const s = sessions.get(id); if (!s) return;
  // Closing a pane mid-chain counts as a failure, not a hang.
  const waiter = exitWaiters.get(id);
  if (waiter) { exitWaiters.delete(id); waiter(-1); }
  const wasActive = activeId === id;
  // Resolve the successor while the closing session is still in the map.
  const next = wasActive ? nextAfterClose(s) : null;
  // Closing one tile stays in the mosaic; `nextAfterClose` alone would hand the stage to a sidebar neighbour.
  const gid = groupKey(s);
  const groupNext = wasActive && gid && stageGroup === gid
    ? nextInGroup(stageMembers(gid), id)
    : null;
  onPaneClose(id, s);
  if (s.provider) providerAdapter(s.provider)?.forget?.(id);
  invoke("kill_session", { sessionId: id }).catch(() => {});
  // term.dispose() alone does not return the pooled GL slot (terminal.ts).
  detachWebgl(s);
  try { s.term?.dispose(); } catch { /* */ }
  s.pane.remove();
  sessions.delete(id);
  closedPanes.add(id);
  // Its shells outlive it as plain rows: a command running in one is not this close's to kill.
  for (const x of splitShells(id)) x.splitOf = undefined;
  flushRoster(); // an explicit close means done — it should not come back on restart
  // Drop an emptied group's pointer BEFORE the successor is activated, so setActive
  // paints a single-pane stage rather than a grid of empty cells. A split is empty
  // once its anchor stands alone.
  const sg = stageGroup;
  if (sg) {
    const left = [...sessions.values()].filter((x) => inStageGroup(x, sg));
    if (left.length <= (sessions.has(sg) ? 1 : 0)) { setStageGroup(null); $("terminals").classList.remove("tiled", "split"); }
  }
  if (wasActive) {
    setActiveId(null);
    // A surviving group sibling wins over the sidebar neighbour, and keeps the tiling.
    if (groupNext) { setActive(groupNext.id, true); return; }
    if (next) { setActive(next.id); return; }
    setStageGroup(null);
    $("terminals").classList.remove("tiled", "split");
    document.documentElement.style.setProperty("--accent", "#a78bfa");
    takeStage("home");
    renderAll();
    return;
  }
  // A closed tile: the grid reflowed (a split's row count with it) but #terminals did not
  // resize, so the ResizeObserver never fires. paintStage refits every pane it shows.
  if (activeId && (s.splitOf || stageGroup)) paintStage(activeId, stageGroup);
  renderAll();
}

// Shelve: stop the process, keep the row. A shelved session becomes the same restorable
// row a quit writes (rosterEntry → dormants), never a second kind. The dormant entry goes
// on the list BEFORE closeSession, whose flushRoster keeps only dormants that are not live;
// backendLive is pruned by hand because its 3s poll would paint the fresh row busy.
export function shelveSession(id: string): boolean {
  const s = sessions.get(id);
  if (!s) return false;
  if (!canShelve(s)) {
    toast(s.external ? "That session runs in your terminal — Episko can't stop it"
      : hasAgentCapability(s, "resume") && !hasConversation(s) ? "Nothing to shelve yet: this conversation starts with your first message"
      : isAgent(s) ? `${s.provider ?? "This agent"} can't resume a conversation, so shelving it would lose it`
        : "Only agent sessions can be shelved");
    return false;
  }
  setDormants([rosterEntry(s), ...dormants.filter((d) => d.id !== s.id)]);
  const key = providerSessionKey(s.provider, s.id);
  if (backendLive.has(key)) setBackendLive(new Set([...backendLive].filter((k) => k !== key)));
  dlog("info", `shelve ${s.project} · ${s.id.slice(0, 8)} · ${s.provider ?? "agent"}`);
  closeSession(id);
  return true;
}

// The ✕ on a run group's sidebar header. Asks first if anything still runs (killing a
// stack is not undoable); a finished chain closes at once. Snapshot the ids first:
// closeSession mutates the map and can re-enter setActive.
export async function closeRunGroup(gid: string) {
  const members = stageMembers(gid);
  if (!members.length) return;
  const live = members.filter((m) => m.run?.exitCode == null);
  if (live.length) {
    const names = live.slice(0, 6).map((m) => `• ${m.run?.label ?? "task"}`).join("\n");
    const more = live.length > 6 ? `\n• …and ${live.length - 6} more` : "";
    const ok = await ask(
      `${live.length} of ${members.length} ${live.length === 1 ? "task is" : "tasks are"} still running:\n\n${names}${more}\n\nClosing the group stops them.`,
      { title: `Stop ${members[0].run?.groupLabel ?? "this run"}?`, kind: "warning", okLabel: `Stop ${live.length === 1 ? "it" : "them"}`, cancelLabel: "Keep running" },
    );
    if (!ok) return;
  }
  for (const id of members.map((x) => x.id)) closeSession(id);
}

// The ⟳ beside it: the whole stack again from the chain root, which is the only way a
// half-failed run gets a clean one — a step's own ⟳ skips the setup it depended on. Stops
// first, so nothing outlives the run it belonged to.
export async function rerunRunGroup(gid: string) {
  const members = stageMembers(gid);
  const head = members[0]?.run;
  if (!head) return;
  const root = head.groupRoot ? runnableIn(head.root, head.groupRoot) : undefined;
  if (!root) { toast("Task definition is gone. Rescan"); return; }
  if (root.blocked) { toast(`${root.label}: ${root.blocked}`); return; }
  const live = members.filter((m) => m.run?.exitCode == null);
  if (live.length) {
    const ok = await ask(
      `${live.length} of ${members.length} ${live.length === 1 ? "task is" : "tasks are"} still running.\n\nStarting over stops ${live.length === 1 ? "it" : "them"} first.`,
      { title: `Run ${head.groupLabel ?? "this run"} again?`, kind: "warning", okLabel: "Stop and re-run", cancelLabel: "Keep running" },
    );
    if (!ok) return;
  }
  const { project, colorKey, worktree, branch } = members[0];
  for (const id of members.map((x) => x.id)) closeSession(id);
  // The attended door, so an ${input:…} still asks and a dependency cycle still refuses.
  runRunnable(root, project, { colorKey, worktree, branch, discoveredIn: head.root, ownCwd: head.ownCwd, ...head.groupRun });
}

// Presentational only, so it repaints the sidebar and nothing else.
export function toggleRunGroup(gid: string) {
  if (collapsedRuns.has(gid)) collapsedRuns.delete(gid);
  else collapsedRuns.add(gid);
  renderSidebar();
}


// Called from renderAll: panes sit outside the render-everything sweep, and a caption shows live state.
export function refreshPaneCaps() {
  if (!stageGroup) return;
  for (const s of sessions.values()) if (inStageGroup(s, stageGroup)) paintPaneCap(s);
}

// Only visible in the tiled view, so cheap enough to keep current unconditionally.
function paintPaneCap(s: Sess) {
  const cap = s.pane.querySelector<HTMLElement>(".pane-cap");
  if (!cap) return;
  const name = cap.querySelector<HTMLElement>(".pc-name");
  const state = cap.querySelector<HTMLElement>(".pc-state");
  if (name) name.textContent = paneCapName(s);
  // A finished run's ✕ stays on screen (dismissing it is what comes next); a running one's is hover-only.
  cap.classList.toggle("done", s.run?.exitCode != null);
  if (state) {
    state.textContent = s.kind === "task" ? taskStateText(s) : hasSessionState(s) ? phaseText(s) : "";
    state.className = "pc-state " + (s.kind === "shell" ? "" : GCLASS[statusKey(s)] || "");
  }
}

// Tile a run or agent group on `groupFocus`'s pane. Called from a click and per member as each
// starts, so it re-derives the member list every time and is safe with the group half-populated.
export function openRunGroup(gid: string) {
  const focus = groupFocus(stageMembers(gid), activeId);
  if (!focus) return;
  setStageGroup(gid);
  // keepGroup is required: setActive clears stageGroup by default, and the stage would never tile.
  setActive(focus.id, true);
}

// The ring and the keyboard move to one tile; activeId stays where it is.
function focusTile(s: Sess) {
  for (const x of sessions.values()) x.pane.classList.toggle("focused", x.id === s.id);
  s.term?.focus();
}

// Clicking a tile: keeps the mosaic (stageGroup) and moves activeId, where setActive would untile.
// A split's shells are attachments of the session on stage, so there only the ring moves.
export function focusInGroup(id: string) {
  const s = sessions.get(id);
  if (!s || !stageGroup || !inStageGroup(s, stageGroup)) return;
  if (sessions.has(stageGroup)) { focusTile(s); return; }
  if (id === activeId) return;
  setActiveId(id);
  s.seenAt = Date.now();   // reading a tile counts as looking at it, same as setActive
  for (const x of sessions.values()) x.pane.classList.toggle("focused", x.id === id);
  document.documentElement.style.setProperty("--accent", accentFor(s.colorKey));
  renderAll();
}

// The stage's layout: one pane, a run group's mosaic, or a session with its shells split beside
// it (`gid` is then that session's id). Every pane shown is fitted; a hidden one keeps 24×80.
function paintStage(id: string, gid: string | null) {
  const split = !!gid && sessions.has(gid);
  const host = $("terminals");
  host.classList.toggle("tiled", !!gid);
  host.classList.toggle("split", split);
  if (split) host.style.setProperty("--split-rows", String(splitShells(gid).length));
  for (const x of sessions.values()) {
    const on = gid ? inStageGroup(x, gid) : x.id === id;
    x.pane.classList.toggle("active", on);
    x.pane.classList.toggle("focused", !!gid && x.id === id);
    x.pane.classList.toggle("anchor", split && x.id === gid);
    // A session's worktrees finish in any order: its tiles stand as ticked, whatever the DOM says.
    x.pane.style.order = x.group?.id === gid ? String(x.group!.n) : "";
    // Attach after the class flip (the addon needs a measurable pane). A live pane leaving
    // the stage keeps its context (the LRU pool bounds them; docs/architecture.md); an
    // exited one frees it now, and an ended claude pane gives up its scrollback too.
    if (on) { paintPaneCap(x); attachWebgl(x); }
    else if (isExited(x)) {
      detachWebgl(x);
      if (hasSessionState(x) && x.phase === "ended") trimScrollback(x);
    }
  }
  // Every tile needs a real size, not just the focused one.
  for (const x of sessions.values()) if (x.pane.classList.contains("active")) fitSession(x);
}

// Put one pane on the stage. keepGroup is for openRunGroup alone.
export function setActive(id: string, keepGroup = false) {
  const s = sessions.get(id);
  if (!s) return;
  // A split shell is never the stage's owner: its anchor is, with the shell's tile focused.
  const anchor = s.splitOf ? sessions.get(s.splitOf) : undefined;
  if (anchor) { setActive(anchor.id); focusTile(s); return; }
  // Drops the mirror pointer only; the takeStage below is what gives the stage to this pane.
  closeExternalView();
  setActiveId(id);
  // The seenAt stamp takes a finished session out of the badge (./attn); focusInGroup stamps it too.
  // Stamped for every kind of pane so the field never needs a kind test.
  s.seenAt = Date.now();
  // A sidebar row shows one pane, unless shells are split beside it; a group tiles through
  // openRunGroup alone (keepGroup), and a tile click is focusInGroup.
  setStageGroup(keepGroup ? stageGroup : splitShells(id).length ? id : null);
  takeStage("session");
  paintStage(id, stageGroup);
  document.documentElement.style.setProperty("--accent", accentFor(s.colorKey));
  s.term?.focus();
  // ⌘1–9, nextAfterClose and the tray can land inside a collapsed project group; unfold it.
  revealProjGroup(s.colorKey);
  // renderAttn and updateTray too: the seenAt stamp above moved the needs-you set (./attn).
  renderHeader(s); renderInspector(s); renderSidebar(); renderMini(); renderFoot();
  renderAttn(); updateTray();
  void refreshBranch(s).then((changed) => { if (changed) { renderSidebar(); if (activeId === id) renderHeader(s); } });
  void refreshSessionStats(s); // working-set diff + disk I/O
  void tickAutoFetch();        // arriving at a checkout is the moment its behind count matters
}

// One reading of the app-wide disk-I/O counters, banked. Kept apart from
// refreshSessionStats so it spawns nothing: a disk meter must not add git churn to what
// it measures. Persisting is floored inside addIo. App-wide by design (ioAll in state.ts).
export async function pollIo(): Promise<void> {
  const res = await invoke<
    { read_bps: number; write_bps: number; read_mb: number; written_mb: number; primed: boolean;
      install: InstallFile[] } | null
  >("all_sessions_resources").catch(() => null);
  if (!res) return;
  // Banked first, off the same sample the bars use: addIo decides how much of this
  // reading was a claude self-update, which every figure below is net of.
  const bank = addIo({ r: res.read_mb, w: res.written_mb }, res.install);
  // Mutated in place, not reassigned: `ioAll` is a live binding every reader imports.
  ioAll.readBps = res.read_bps; ioAll.writeBps = Math.max(0, res.write_bps - ioCreditBps(bank));
  ioAll.readMb = res.read_mb; ioAll.writtenMb = Math.max(0, res.written_mb - ioExcludedMb());
  ioAll.primed = res.primed;
}

export async function refreshSessionStats(s: Sess) {
  if (!hasSessionState(s) || s.external) return;
  // Repaint the inspector only when the displayed values change (a rebuild restarts the
  // heartbeat animation); renderFoot writes textContent only, so it runs unconditionally.
  const sig = (g: DiffStat | null) =>
    (g ? `${g.added}/${g.removed}/${g.files}/${g.untracked}/${g.dirty}/${g.ahead}/${g.behind}/${g.upstream}/${g.stash}` : "-");
  const before = sig(s.git);
  // A folder nothing has read yet would leave a new pane's git card blank until the 5s
  // dirty poll came round; asked for beside the I/O sample rather than after it, so the
  // card costs one round trip rather than two.
  const first = !!s.workdir && !dirtyByFolder.has(s.workdir);
  await Promise.all([pollIo(), first ? refreshDirtyStates() : null]);
  renderFoot();
  // Read from the dirty poll's map rather than spawning a git status every 4s.
  s.git = dirtyByFolder.get(s.workdir) ?? null;
  if (sig(s.git) !== before && activeId === s.id && !extMirrorId()) renderInspector(s);
}

// Re-read the label from live HEAD (a checkout's branch can change). True if it changed.
async function refreshBranch(s: Sess): Promise<boolean> {
  // Home is no checkout; were it a dotfiles repo, this would read it every 4s for nothing.
  if (!s.workdir || inLoose(s.workdir, looseDir)) return false;
  const info = await invoke<{ branch: string | null; short: string } | null>("git_head", { workdir: s.workdir }).catch(() => null);
  if (!info) return false; // not a git repo (or gone) — leave the label as-is
  const label = info.branch ?? `(detached @${info.short})`;
  if (label === s.branch) return false;
  s.branch = label;
  return true;
}
async function refreshBranches(): Promise<boolean> {
  // Exited panes leave the poll, or a day's dead panes out-poll the live fleet; setActive still re-reads one.
  const changed = await Promise.all([...sessions.values()].filter((s) => !isExited(s)).map(refreshBranch));
  return changed.some(Boolean);
}

// Re-read the checkouts of every repo with something running on each tick; a favourite
// with nothing running only every IDLE_WT_SWEEP_MS, since it changes on human timescales
// and reading every favourite every 4s is ~20 IPC calls to learn nothing.
const IDLE_WT_SWEEP_MS = 20_000;
let idleWtSweptAt = 0;

async function refreshWorktrees(): Promise<boolean> {
  const live = new Set<string>();
  for (const s of sessions.values()) if (isAgent(s) && s.colorKey) live.add(s.colorKey);
  for (const e of externals) if (e.repo_root) live.add(e.repo_root);
  // A favourite, a shelved-only project or an open review's project needs a roster too, or the peek
  // rows, the shelved rows' ⑃ headers and a review's row (clusterByWorktree and the review's checkout
  // read worktreesByRepo) are a feature of busy projects only.
  const idle = new Set([
    ...FAVORITES.map((f) => f.path),
    ...dormants.map((d) => d.colorKey).filter(Boolean),
    ...openReviews.map((r) => r.root),
  ]);
  const sweep = Date.now() - idleWtSweptAt >= IDLE_WT_SWEEP_MS;
  const roots = new Set(live);
  for (const p of idle) {
    if (live.has(p)) continue;
    // Never read yet: seed it now rather than up to a sweep later.
    if (sweep || !worktreesByRepo.has(p)) roots.add(p);
  }
  if (sweep) idleWtSweptAt = Date.now();
  // Keep idle rosters too, or the tick that stops reading one would drop it.
  const keep = new Set([...live, ...idle]);
  for (const k of [...worktreesByRepo.keys()]) if (!keep.has(k)) worktreesByRepo.delete(k);
  let changed = false;
  await Promise.all([...roots].filter((r) => !inLoose(r, looseDir)).map(async (root) => {
    const list = await invoke<WtHead[]>("worktree_heads", { dir: root }).catch(() => null);
    if (!list) return;                                  // not a repo, or it vanished
    const prev = worktreesByRepo.get(root);
    if (prev && wtSig(prev) === wtSig(list)) return;    // the common case: nothing moved
    // Announce only against a roster we already had; the first read is all "new".
    if (prev) announceWtDelta(root, prev, list);
    worktreesByRepo.set(root, list);
    changed = true;
  }));
  return changed;
}

// A checkout appearing or vanishing underneath you is news a terminal would have shown.
function announceWtDelta(root: string, prev: WtHead[], next: WtHead[]) {
  const was = new Set(prev.filter((w) => w.exists).map((w) => w.path));
  const now = new Set(next.filter((w) => w.exists).map((w) => w.path));
  const added = next.filter((w) => w.exists && !was.has(w.path));
  const gone = prev.filter((w) => w.exists && !now.has(w.path));
  // One toast: it shows a single message at a time, so a burst would hide all but the last.
  const parts: string[] = [];
  if (added.length === 1) parts.push(`⑃ ${added[0].branch} added`);
  else if (added.length > 1) parts.push(`⑃ ${added.length} worktrees added`);
  if (gone.length === 1) parts.push(`⑃ ${gone[0].branch} removed`);
  else if (gone.length > 1) parts.push(`⑃ ${gone.length} worktrees removed`);
  if (parts.length) toast(`${parts.join(" · ")} · ${basename(root)}`);
}

// The single place git-derived labels are re-read, so the sidebar, header chip and ⑃ dialog agree.
export async function refreshGitViews() {
  const [branchMoved, wtMoved] = await Promise.all([refreshBranches(), refreshWorktrees()]);
  if (!branchMoved && !wtMoved) return;
  renderAll();                     // sidebar, header, mini-rail, inspector, tray
  if (wtMoved) void refreshWtDialog();   // …and the ⑃ dialog, if it happens to be open
}

// An agent's Bash call is the earliest warning that HEAD moved. Coalesced: `git worktree
// add` followed by a checkout inside it is two hooks describing one change.
const GIT_POKE_MS = 250;
let gitPokeT: number | undefined;
export function noteGitCommand(cmd: unknown) {
  if (!gitMutates(cmd)) return;
  clearTimeout(gitPokeT);
  gitPokeT = window.setTimeout(() => { void refreshGitViews(); }, GIT_POKE_MS);
}

// A write says WHERE the agent works, which a HEAD re-read in the session's own folder can
// never discover. driftUpdate owns the rule; this owns the repaint (docs/worktrees.md).
export function noteDrift(s: Sess, tool: string, data: any) {
  if (typeof data?.transcript_path === "string") s.transcriptPath = data.transcript_path;
  if (!hasAgentCapability(s, "activity") || !s.workdir) return;
  const roster = worktreesByRepo.get(s.colorKey);
  if (!roster?.length) return;   // no roster yet — the 4s poll seeds it, then this works
  const next = driftUpdate(s.drift, s.workdir, tool, data?.tool_input, data?.cwd, roster, s.home?.workdir ?? null);
  // All three fields: the branch of a drifted-into checkout can be switched underneath us.
  if (next?.dir === s.drift?.dir && next?.via === s.drift?.via && next?.branch === s.drift?.branch) return;
  s.drift = next;
  s.driftSeen = driftMoved(s.driftSeen, liveFanout(s)?.since ?? null, Date.now());
  dlog("info", next ? `drift ${s.id.slice(0, 8)} → ${next.branch} (via ${next.via}${s.driftSeen.mixed ? ", mixed" : ""})` : `drift cleared ${s.id.slice(0, 8)}`);
  renderAll();
}

// Auto-close a green run: tasks are many and short-lived, and the rail would fill with ticks.
export function scheduleDismiss(s: Sess) {
  if (s.run?.background || !taskPrefs.dismissMs) return;
  window.setTimeout(() => {
    const cur = sessions.get(s.id);
    if (!cur || cur.run?.exitCode !== 0) return;   // re-run or still failing → leave it
    if (activeId === cur.id) return;               // you're reading it
    closeSession(cur.id);
  }, taskPrefs.dismissMs);
}

// "from → ⑃ to": where a drifted or tracked pane started, and where its work is.
const branchPair = (from: string, to: string) => `${esc(from)} ${icon("arrowRight")}${icon("gitBranch")}${esc(to)}`;

export function renderHeader(s: Sess | null) {
  clearStageBadges();
  // ✕ is on every stage now, and it does something different on each: every taker sets the
  // wording as well as the flag, or it inherits the last stage's and lies about what it does.
  const xb = $("btnClose") as HTMLButtonElement;
  xb.hidden = !s;
  xb.title = "Close session";
  // Reset the shared chip: the drift arm sets `title` and the other arms would not clear it.
  const hb = $("hBranch"); hb.classList.remove("ext-chip", "drifted", "tracked"); hb.title = "";
  if (!s) { $("hProj").textContent = "no session"; hb.hidden = true; $("hTitle").textContent = ""; setHeadPath(""); return; }
  $("hProj").textContent = s.project;
  if (!hasSessionState(s)) {
    hb.textContent = s.kind === "shell" ? "shell" : s.kind === "task" ? "task" : (s.title || s.provider || "agent");
    hb.hidden = false; hb.classList.add("ext-chip");
  }
  // A drifted session shows BOTH branches: the new one alone would lie about where --resume goes.
  else if (s.drift) {
    hb.innerHTML = branchPair(s.branch || basename(s.workdir), s.drift.branch);
    hb.title = `Launched in ${s.workdir}\nWriting to ${s.drift.dir}`;
    hb.hidden = false; hb.classList.add("drifted");
  }
  // Tracked: the same pair, because the agent and a resume still live where it started.
  else if (s.home) {
    hb.innerHTML = branchPair(s.home.branch || basename(s.home.workdir), s.branch || basename(s.workdir));
    hb.title = `Started in ${s.home.workdir}
Showing ${s.workdir}`;
    hb.hidden = false; hb.classList.add("tracked");
  }
  else if (s.branch) { hb.innerHTML = (s.worktree ? icon("gitBranch") : "") + esc(s.branch); hb.hidden = false; } else hb.hidden = true;
  $("hTitle").textContent = hasSessionState(s) ? (s.title || "") : (s.kind === "task" ? s.run?.label ?? "" : "");
  setHeadPath(s.drift?.dir ?? s.workdir);
}

// The active project: a session, an external, or the project a dashboard is about, so
// ＋ Session, ❯ Terminal, ▶ Run and ◷ History act on it rather than greying out.
export function activeProjectCtx(): { project: string; path: string } | null {
  // Checked first: the three mirror kinds share one pointer, and a dashboard's root is the repo key.
  const dm = dashMirror() ?? reviewMirror();
  if (dm) return { project: dm.name, path: dm.root };
  // An external's repo root, not its worktree cwd, so a launch from it groups under the repo.
  if (extMirrorId()) { const e = externals.find((x) => x.session_id === extMirrorId()); if (e) { const root = e.repo_root || e.cwd; return { project: basename(root), path: root }; } }
  if (pastMirrorId()) { const d = dormants.find((x) => x.id === pastMirrorId()); if (d) return { project: d.project, path: d.colorKey }; }
  const s = activeId ? sessions.get(activeId) : null;
  return s ? { project: s.project, path: s.colorKey } : null;
}
// The actual cwd (a worktree's dir, not the grouping key), for opening a terminal there.
export function activeCwd(): string | null {
  const dm = dashMirror() ?? reviewMirror();
  if (dm) return dm.root;
  if (extMirrorId()) { const e = externals.find((x) => x.session_id === extMirrorId()); return e ? e.cwd : null; }
  if (pastMirrorId()) { const d = dormants.find((x) => x.id === pastMirrorId()); return d ? d.workdir : null; }
  const s = activeId ? sessions.get(activeId) : null;
  return s ? s.workdir : null;
}
// Where a shell asked for from `s` goes: beside it when Settings says so, its own pane otherwise,
// and `other` is the chord that takes whichever ⌘T is not set to. Only this decides; launchShell obeys.
function splitBeside(s: Sess | null | undefined, other = false): string | null {
  return termSplit !== other ? splitAnchorFor(s) : null;
}

// A plain terminal at the active cwd: an in-app shell pane when embedded, else the external app.
export function openPlainTerminal(opts: { other?: boolean } = {}) {
  const wd = activeCwd();
  if (!wd) { toast("No active session"); return; }
  if (termEngine !== "embedded") { invoke("open_terminal_here", { workdir: wd, engine: termEngine }).catch((e) => toast("terminal: " + e)); return; }
  // Inherit the stage's repo grouping so a shell opened in a worktree nests under its repo.
  const s = activeId ? sessions.get(activeId) : null;
  const e = extMirrorId() ? externals.find((x) => x.session_id === extMirrorId()) : undefined;
  const d = pastMirrorId() ? dormants.find((x) => x.id === pastMirrorId()) : undefined;
  const dm = dashMirror();
  const colorKey = s ? s.colorKey : e ? (e.repo_root || e.cwd) : d ? d.colorKey : wd;
  const worktree = s ? s.worktree : e ? (e.repo_root && e.cwd !== e.repo_root ? (e.branch || basename(e.cwd)) : null) : d ? d.worktree : null;
  const branch = s ? s.branch : (e?.branch || d?.branch || "");
  launchShell(s ? s.project : (d?.project ?? dm?.name ?? basename(colorKey)), wd, { colorKey, worktree, branch, beside: splitBeside(s, opts.other) });
}

// The same shell for a session that is NOT on stage (the sidebar's row menu). openPlainTerminal
// reads the stage; this is handed the pane, and splitBeside still decides where it lands.
export function openShellFor(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  if (termEngine !== "embedded") { invoke("open_terminal_here", { workdir: s.workdir, engine: termEngine }).catch((e) => toast("terminal: " + e)); return; }
  void launchShell(s.project, s.workdir, { colorKey: s.colorKey, worktree: s.worktree, branch: s.branch, beside: splitBeside(s) });
}

// Prefill a command into a shell pane, or open the external terminal with it on the clipboard.
// `from` is the session the command was refused for; the shell opens beside it when ⌘T would.
/** A new embedded shell with `cmd` typed in and not entered; its session id. */
export async function prefillShell(project: string, workdir: string, cmd: string, opts: Parameters<typeof launchShell>[2] = {}): Promise<string> {
  const id = await launchShell(project, workdir, opts);
  // The login shell needs a moment before its prompt will accept input.
  setTimeout(() => { void invoke("write_pty", { sessionId: id, data: cmd }).catch(() => {}); }, 600);
  return id;
}

export async function handToTerminal(project: string, workdir: string, cmd: string, opts: { colorKey?: string; worktree?: string | null; branch?: string; from?: string } = {}) {
  if (termEngine === "embedded") {
    const { from, ...rest } = opts;
    await prefillShell(project, workdir, cmd, { ...rest, beside: splitBeside(from ? sessions.get(from) : null) });
    toast("Prefilled in a shell. Press Enter to run");
    return;
  }
  try { await writeText(cmd); } catch { /* clipboard denied — the toast still names the command */ }
  invoke("open_terminal_here", { workdir, engine: termEngine })
    .then(() => toast("Terminal opened, command copied: " + cmd))
    .catch((e) => toast("terminal: " + e));
}

// Greyed with no active project: a live button whose only answer is an error toast reads as a failed click.
export function syncStageButtons() {
  // The logo is the way home, so it says when you are already there — the one "you are here"
  // mark in the top bar, and the reason the fleet needs no button beside the sidebar's ＋.
  $("brand").classList.toggle("on", !!fleetMirror());
  const wd = activeCwd();
  const set = (id: string, enabled: string, disabled = "Start a session first; this runs in the active project") => {
    const b = $(id) as HTMLButtonElement;
    b.disabled = !wd;
    b.title = wd ? enabled : disabled;
  };
  set("btnRun", "Run a task or script from this project");
  // The project pane offers Terminal / Run / History as tiles in its own first column, and the
  // fleet has no one project, so ▶ is hidden there and ⋯ keeps only what still applies.
  ($("btnRun") as HTMLButtonElement).hidden = stageBare();
  ($("btnMore") as HTMLButtonElement).hidden = !stageMoreShown(stageMoreIn());
  // ◨ stays on every stage: on the dashboard it folds the Next column, a verb this pane has
  // and no other surface offers. The fleet, the review and the dashboard's other tabs
  // disable it, and a disabled button stays VISIBLE or its reason is a tooltip nobody reaches.
  const ib = $("inspBtn") as HTMLButtonElement;
  ib.disabled = !!fleetMirror() || !!reviewMirror() || (!!dashMirror() && !dashFolds());
  ib.title = ib.disabled ? "Nothing to fold on this screen" : "Toggle inspector (⌘I)";
  // Lit from the truth for whichever stage is up, never left over from the last one: the
  // dashboard's fold and the inspector's own switch are different classes on different
  // elements, and ./actions paints the same answer on the click that cannot wait for a pass.
  ib.classList.toggle("on", !ib.disabled && (dashMirror()
    ? !$("dashPane").classList.contains("fold-next")
    : !$("app").classList.contains("insp-off")));
}

const stageBare = () => !!dashMirror() || !!fleetMirror() || !!reviewMirror();
/** What the stage header's ⋯ can offer now; canShelve decides, so it, the palette and the shelve-all sheet agree. */
export function stageMoreIn(): StageMoreIn {
  const s = activeId ? sessions.get(activeId) : null;
  const key = (id: KeyAction) => comboText(activeBind(keyPrefs, id), IS_MAC);
  return {
    bare: stageBare(), cwd: !!activeCwd(), path: !!stageHeadPath(), shelve: !!s && canShelve(s),
    keys: { terminal: key("terminal"), history: key("history"), reveal: key("reveal") },
  };
}

// Auto-fetch (./autofetch owns the rule, Settings > Git the switch): only the checkout on
// stage, because a behind count nobody is looking at is not worth a remote. Quiet by
// design — no toast, no terminal handoff — so the failure lands in the log and in the
// chip's tooltip. Never concurrent with a button: `gitBusy` is the one lock.
export async function tickAutoFetch(): Promise<void> {
  const s = activeId ? sessions.get(activeId) : null;
  if (!s || gitBusy || !hasSessionState(s) || s.external || !s.workdir || inLoose(s.workdir, looseDir)) return;
  // Read once and found not to be a repo; an unread folder still gets its chance.
  if (dirtyByFolder.has(s.workdir) && !dirtyByFolder.get(s.workdir)) return;
  const key = s.colorKey || s.workdir;
  if (!fetchDue(fetchedByRepo.get(key), autoFetchFor(key), Date.now())) return;
  const repaint = () => { if (activeId === s.id && !extMirrorId()) renderInspector(s); };
  setGitBusy(s.id, "fetch");
  repaint();
  let ok = false;
  try {
    const r = await invoke<GitActionResult>("git_action", { workdir: s.workdir, op: "fetch" });
    ok = r.ok;
    dlog(ok ? "info" : "warn", `auto-fetch · ${s.project} · ${r.summary}`);
  } catch (e) {
    dlog("warn", `auto-fetch · ${s.project} · ${e}`);
  } finally {
    fetchedByRepo.set(key, noteFetch(fetchedByRepo.get(key), ok, Date.now()));
    setGitBusy(null);
    // Every checkout of this repo, not just this one: one fetch moved all their counts.
    for (const x of sessions.values()) if ((x.colorKey || x.workdir) === key) dirtyStale.add(x.workdir);
    await refreshDirtyStates();
    await refreshSessionStats(s);
    repaint();
  }
}

// fetch/pull/push. A refusal is not an error: the backend names the command that would
// work, and that is handed to a terminal.
export async function runGit(sessionId: string, op: string) {
  const s = sessions.get(sessionId);
  if (!s || gitBusy) return;
  setGitBusy(sessionId, op);
  // The palette can fire this at a background session, and a handoff switches the stage mid-run.
  const repaint = () => { if (activeId === s.id && !extMirrorId()) renderInspector(s); };
  repaint();
  try {
    const r = await invoke<GitActionResult>("git_action", { workdir: s.workdir, op });
    dlog(r.ok ? "info" : "warn", `git ${op} · ${s.project} · ${r.summary}`);
    if (r.ok) {
      toast(`${op}: ${r.summary}`);
    } else if (r.suggest) {
      toast(`${op}: ${r.summary} → opening a terminal`);
      await handToTerminal(s.project, s.workdir, r.suggest, { colorKey: s.colorKey, worktree: s.worktree, branch: s.branch, from: s.id });
    } else {
      toast(`${op}: ${r.summary}`);
    }
  } catch (e) {
    dlog("error", `git ${op} failed: ${e}`);
    toast(`git ${op}: ${e}`);
  } finally {
    setGitBusy(null);
    // ahead/behind moved: force the dirty poll to re-read this folder now.
    dirtyStale.add(s.workdir);
    void refreshDirtyStates().then(() => refreshSessionStats(s));
    void refreshBranch(s).then((changed) => { if (changed) renderAll(); });
    repaint();
  }
}
