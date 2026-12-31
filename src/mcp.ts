// The frontend half of the Episko MCP server: answers each `mcp-call` the backend holds open,
// launching a task through the same path ▶ Run takes and following its pane to the exit.
// What the answers say is ./mcptools'; docs/mcp.md.

import { invoke } from "@tauri-apps/api/core";
import { dlog } from "./debug";
import { toast } from "./dom";
import { ask } from "./confirm";
import { closeSession, fleetModeFor, launch, launchPermission, refreshGitViews, shelveSession } from "./panes";
import { settledText, lineageOf, messageArgs, messageText, parentOf } from "./fleetauto";
import { report as reportTo, sendTo, standOn } from "./notices";
import { finishArgs, shipBrief, shipLine } from "./ship";
import { finishing, finishSession, type RunResult, type ShipHost } from "./shiprun";
import { rowLabel } from "./sidebarview";
import { offerShow } from "./atlasui";
import { briefClis, cmpBase, dormants, effectiveAgent, episkoCodex, FAVORITES, fleetAutoFor, fleetDir, fleetFlagAnywhere, looseDir, sessions, shipRuleFor, spawnPrefs, worktreesByRepo } from "./state";
import { providerAdapter } from "./providers";
import { inLoose } from "./loose";
import { forgetDormant } from "./mirror";
import { closePlan } from "./closepreview";
import { planShort, type PlannedProc } from "./closeplan";
import { removeWorktreeAt } from "./worktree";
import { cleanupItem, openCleanup, sheetOpen, type SheetRow } from "./cleanupui";
import { askCheck, maintStatus, openMaintSheet, readCheck, readMaintRows, startMaintRows, type Said } from "./maintmcp";
import { maintItems } from "./maintagent";
import { applySettingChange, settingRegistry } from "./settings";
import { allowedText, checkSet, valueLabel } from "./setreg";
import {
  askArgs, askKey, cleanupArgs, closesText, fleetText, STOPS_TURN, inFleet, outcomeText, pathKey, repoMatches, type CleanupItem, type FleetCheckout, type FleetRepo, type FleetSess,
} from "./fleetagent";
import { canShelve, CLAUDE_CLI, hasConversation, isClaude, midWork, phaseText, type AgentCli, type DiffStat, type Restorable } from "./types";
import type { BranchInfo, WtInfo } from "./branches";
import {
  childAgent, freeBranch, mayStart, sessionsText, type LateStart, settled, startArgs, startedText, statusText, type SessFacts, type StartArgs,
} from "./spawn";
import { currentStacks, pollServers, portsOf, refreshStacksNow } from "./serversui";
import type { Stack } from "./stack";
import type { Runnable, Sess, WtHead } from "./types";
import { discoverTasks, execCmd, launchWithDeps, rememberedInput, taskPrefs, type TaskLaunchOpts } from "./tasks";
import { runLine, takeTurn } from "./taskrun";
import type { Turn } from "./runline";
import {
  appendOutput, fillInputs, missingText, otherRunsText, queuedText, refuseRun, reportText, runnablesText, runsOn, stacksText, upText, waitSeconds,
} from "./mcptools";

interface McpCall { id: string; sessionId: string; tool: string; args: Record<string, unknown> }

interface Watch {
  caller: string; taskId: string; cmd: string; startedAt: number;
  output: string; cut: boolean; exit: number | null; endedAt: number;
  waiters: Set<() => void>;
  turn?: Turn; // its place in the line; still waiting while `startedAt` is 0
  pane?: string; // its pane once it started; the handle may be the call's id, given out while it waited
  failed?: string; // it never started, and why
  upKey?: string; // a server or app: the stack key its "up" is judged on, so task_status asks the same
}

// Task pane id → what its caller is told. Kept after the exit so a late task_status still answers.
const runs = new Map<string, Watch>();
const KEEP_MS = 60 * 60_000;
// Call tag → the launch in flight, so output that beats launchTask's return is not lost. Keyed
// per call, not per task: fifty agents may run the same task at once, and each gets its own.
const launching = new Map<string, Watch>();

function answer(id: string, text: string, isError = false) {
  invoke("resolve_mcp", { id, text, isError }).catch((e) => dlog("warn", `mcp answer ${id}: ${e}`));
}

function prune(now = Date.now()) {
  for (const [id, w] of runs) if ((w.exit != null || w.failed) && now - w.endedAt > KEEP_MS) runs.delete(id);
}

function watchFor(paneId: string): Watch | undefined {
  const known = runs.get(paneId);
  if (known) return known;
  const tag = sessions.get(paneId)?.run?.tag;
  const w = tag ? launching.get(tag) : undefined;
  if (w) runs.set(paneId, w);
  return w;
}

/** main.ts's pty-output listener, for every task pane. */
export function mcpOutput(paneId: string, text: string) {
  const w = watchFor(paneId);
  if (!w) return;
  const next = appendOutput(w.output, text);
  w.output = next.text;
  w.cut ||= next.cut;
}

/** main.ts's pty-exit listener, before its early return like the dependsOn waiters. */
export function mcpExit(paneId: string, code: number) {
  const w = runs.get(paneId);
  if (!w || w.exit != null) return;
  w.exit = code;
  w.endedAt = Date.now();
  for (const wake of w.waiters) wake();
}

// The stack a run belongs to: its run group when it launched one, else its own pane.
const stackOf = (key: string, paneId: string): Stack | undefined =>
  currentStacks().find((st) => st.key === key || st.members.some((m) => m.sid === paneId));

// A server or app: wait until its stack says ready or failed, or the time runs out. Polled,
// since "up" is a judgement over ports, output and containers rather than one event.
async function reportUp(call: McpCall, handle: string, key: string, w: Watch, secs: number) {
  const until = Date.now() + secs * 1000;
  let st = stackOf(key, handle);
  while (Date.now() < until && w.exit == null && st?.state !== "ready" && st?.state !== "failed") {
    await new Promise((r) => setTimeout(r, 750));
    st = stackOf(key, handle);
  }
  if (w.exit != null && !st) return report(call, handle, w, 0); // it exited: a plain report says how
  answer(call.id, upText(w.taskId, w.cmd, handle, Date.now() - w.startedAt, st, w.output, portsOf(handle)), st?.state === "failed");
}

async function report(call: McpCall, handle: string, w: Watch, secs: number) {
  if (w.exit == null && !w.failed && secs > 0) {
    await new Promise<void>((resolve) => {
      const wake = () => { clearTimeout(timer); w.waiters.delete(wake); resolve(); };
      const timer = setTimeout(wake, secs * 1000);
      w.waiters.add(wake);
    });
  }
  if (w.failed) return answer(call.id, w.failed, true);
  if (w.turn && !w.startedAt) {
    return answer(call.id, queuedText(w.taskId, handle, runLine.ahead(w.turn), runLine.running().map((t) => t.label), taskPrefs.atOnce));
  }
  if (w.exit == null) await pollServers(); // a fresh port reading: the address of whatever it started
  answer(call.id, reportText({
    id: w.taskId, cmd: w.cmd, handle, exit: w.exit, output: w.output, cut: w.cut, ports: portsOf(w.pane ?? handle),
    elapsedMs: (w.exit == null ? Date.now() : w.endedAt) - w.startedAt,
  }), w.exit != null && w.exit !== 0);
}

// Where a call runs. Subagents share their parent's MCP connection, so a worktree-isolated one
// names its checkout in `cwd`; only a checkout of this repo is accepted (docs/mcp.md).
async function placeOf(s: Sess, cwd: unknown): Promise<{ dir: string; worktree: string | null; branch: string } | string> {
  if (typeof cwd !== "string" || !cwd.trim()) return { dir: s.workdir, worktree: s.worktree, branch: s.branch };
  const want = pathKey(cwd.trim());
  const heads = await invoke<WtHead[]>("worktree_heads", { dir: s.workdir }).catch(() => [] as WtHead[]);
  const inside = (root: string) => want === root || want.startsWith(root + "/");
  const h = heads.filter((x) => x.exists && inside(pathKey(x.path))).sort((a, b) => b.path.length - a.path.length)[0];
  if (!h) return `${cwd} is not a checkout of this session's repository, so Episko will not run tasks there.`;
  return { dir: h.path, worktree: h.is_main ? null : h.branch, branch: h.branch };
}

async function runTask(call: McpCall) {
  const s = sessions.get(call.sessionId)!;
  const taskId = typeof call.args.id === "string" ? call.args.id : "";
  const place = await placeOf(s, call.args.cwd);
  if (typeof place === "string") return answer(call.id, place, true);
  const all = await discoverTasks(place.dir, s.colorKey, true);
  const spec = all.find((r) => r.id === taskId);
  if (!spec) return answer(call.id, `No task "${taskId}" in ${place.dir}.\n\n${runnablesText(all)}`, true);
  const why = refuseRun(spec);
  if (why) return answer(call.id, why, true);
  const filled = fillInputs(spec, call.args.inputs, (inp) => rememberedInput(s.project, spec.id, inp));
  if ("missing" in filled) return answer(call.id, missingText(spec, filled.missing), true);

  prune();
  const tag = call.id; // unique per tools/call, minted by the backend
  const long = runsOn(spec);
  // A server already up in this checkout is reported, not started twice; `again` starts another.
  const live = long && call.args.again !== true
    ? [...sessions.values()].find((x) => x.kind === "task" && (x.run?.id === spec.id || x.run?.groupRoot === spec.id) && x.run.root === place.dir && x.run.exitCode == null)
    : undefined;
  if (live) {
    const st = stackOf(live.run!.groupId ?? live.id, live.id);
    return answer(call.id, `${spec.id} is already running in this checkout (handle "${live.id}"); it was not started again. Pass again: true to start another.\n\n${upText(spec.id, live.run!.cmd, live.id, Date.now() - live.run!.startedAt, st, "")}`);
  }
  const w: Watch = {
    caller: s.id, taskId: spec.id, cmd: execCmd(filled.ready), startedAt: long ? Date.now() : 0,
    output: "", cut: false, exit: null, endedAt: 0, waiters: new Set(),
  };
  launching.set(tag, w);
  dlog("info", `mcp run_task ${spec.id} · for ${s.id.slice(0, 8)}`);
  const opts: TaskLaunchOpts = {
    colorKey: s.colorKey, worktree: place.worktree, branch: place.branch,
    discoveredIn: place.dir, forSession: s.id, tag, focus: false, ...(spec.compound ? { groupId: tag } : {}),
  };
  if (!long) {
    const until = Date.now() + waitSeconds(call.args.wait_seconds) * 1000;
    const going = startInTurn(w, tag, filled.ready, s, opts);
    if (w.startedAt) await going; // a place was free: its own pane is the handle, as ever
    return report(call, w.pane ?? tag, w, Math.max(0, (until - Date.now()) / 1000));
  }
  try {
    // A compound's panes are its dependencies; minting the group id is how its stack is found.
    const res = await launchWithDeps(filled.ready, s.project, opts);
    if (!res.ok || (!res.id && !spec.compound)) {
      return answer(call.id, notStarted(spec), true);
    }
    const handle = res.id ?? tag;
    w.upKey = spec.compound ? tag : handle;
    runs.set(handle, w);
    await reportUp(call, handle, w.upKey, w, waitSeconds(call.args.wait_seconds, true));
  } finally {
    launching.delete(tag);
  }
}

const notStarted = (r: Runnable) => `${r.id} did not start${r.dependsOn.length ? " (a dependency failed; its pane says why)" : ""}.`;

// A check, test or build takes its place in the line first. Until it has a pane the call's own id is
// its handle, and it stays one afterwards. Runs to `startedAt` synchronously when a place is free.
async function startInTurn(w: Watch, tag: string, ready: Runnable, s: Sess, opts: TaskLaunchOpts): Promise<void> {
  const turn = w.turn = runLine.enter(ready.id);
  const fail = (why: string) => { w.failed = why; w.endedAt = Date.now(); for (const wake of w.waiters) wake(); };
  runs.set(tag, w);
  try {
    if (!runLine.admit(turn) && !(await takeTurn(turn, () => sessions.has(s.id)))) return fail(`${ready.id} was dropped: the session that asked for it closed.`);
    w.startedAt = Date.now();
    const res = await launchWithDeps(ready, s.project, opts);
    if (!res.ok || !res.id) return fail(notStarted(ready));
    turn.pane = w.pane = res.id;
    runs.set(res.id, w);
    // A pane that could not spawn, or was done before this line, sends no exit after it.
    const code = sessions.get(res.id)?.run?.exitCode;
    if (code != null) mcpExit(res.id, code);
  } catch (e) {
    fail(`${ready.id} did not start: ${e}`);
  } finally {
    if (!turn.pane) runLine.leave(turn);
    launching.delete(tag);
  }
}

async function taskStatus(call: McpCall) {
  const handle = typeof call.args.handle === "string" ? call.args.handle : "";
  const w = runs.get(handle);
  if (!w || w.caller !== call.sessionId) return answer(call.id, `No run with handle "${handle}" for this session.`, true);
  if (w.upKey) await reportUp(call, handle, w.upKey, w, waitSeconds(call.args.wait_seconds, true));
  else await report(call, handle, w, waitSeconds(call.args.wait_seconds));
}

// ---------- sessions an agent starts (start_session; docs/mcp.md § Sessions) ----------

const ASK_HOLD_MS = 40_000;
const baseOf = new Map<string, string>(); // a child's new branch → what it was cut from
const late: LateStart[] = []; // starts whose call was answered before the user decided
let placing: Promise<unknown> = Promise.resolve(); // one new worktree at a time: see placeFor

// What a child is asking its user, if anything: a held permission, or a notice while no turn runs.
// Claude's "permission needed" notice outlives the prompt it named, so it only counts once work stops.
export function askingOf(x: Sess): string | null {
  const perm = x.pendingPermissions[0];
  if (perm) return `${perm.tool}${perm.command ? `: ${perm.command}` : ""}`;
  const running = x.phase === "working" || x.phase === "thinking";
  return x.attention && !(isClaude(x) && running) ? x.attention : null;
}

async function commitsOf(x: Sess): Promise<SessFacts["commits"]> {
  const base = baseOf.get(x.id);
  if (!base || !x.branch) return null;
  const list = await invoke<BranchInfo[]>("git_branch_list", { repoDir: x.colorKey, base }).catch(() => [] as BranchInfo[]);
  const b = list.find((i) => i.name === x.branch && !i.remote);
  return b && b.base ? { n: b.t_ahead, base: b.base } : null; // the base git measured, named as it did
}

async function factsOf(x: Sess, fresh = false): Promise<SessFacts> {
  const parent = x.spawnedBy ? sessions.get(x.spawnedBy) : undefined;
  const asks = x.prompts.filter((p) => !p.compact);
  const last = asks[asks.length - 1];
  const git = fresh ? await invoke<DiffStat | null>("git_diffstat", { workdir: x.workdir }).catch(() => x.git) : x.git;
  return {
    id: x.id, title: rowLabel(x), branch: x.branch, folder: x.workdir,
    phase: x.phase, state: phaseText(x), asking: askingOf(x),
    parent: x.spawnedBy ?? null, parentTitle: parent ? rowLabel(parent) : null,
    started: asks.length > 0, question: last?.text ?? null, answer: last?.answer ?? null,
    changed: git ? { files: git.files + git.untracked, added: git.added, removed: git.removed } : null,
    commits: fresh ? await commitsOf(x) : null,
    costUsd: x.cost,
  };
}

type Place = { dir: string; worktree: string | null; branch: string; made: boolean; base: string };

// Where a started session works: its own new worktree, the caller's folder, or a checkout named.
// New worktrees are made one at a time: two parallel calls would otherwise read the branch list
// before either branch exists, pick the same free name, and the second would land in the first's folder.
function placeFor(s: Sess, a: StartArgs): Promise<Place | string> {
  if (a.where === "here") return Promise.resolve({ dir: s.workdir, worktree: s.worktree, branch: s.branch, made: false, base: "" });
  if (a.where !== "new") {
    return placeOf(s, a.where).then((p) => typeof p === "string" ? p.replace("run tasks", "start a session") : { ...p, made: false, base: "" });
  }
  const next = placing.then(() => newWorktree(s, a));
  placing = next.catch(() => undefined);
  return next;
}

async function newWorktree(s: Sess, a: StartArgs): Promise<Place | string> {
  const known = await invoke<BranchInfo[]>("git_branch_list", { repoDir: s.colorKey, base: null }).catch(() => [] as BranchInfo[]);
  const mine = known.find((b) => b.name === a.branch && !b.remote);
  // A branch the caller named is the one it gets: an existing one is checked out, never renamed.
  if (a.named && mine?.checked_out) {
    return `Branch ${a.branch} is already checked out in another folder. Pass that folder's path as \`where\` to work there, or name a new branch.`;
  }
  const name = a.named ? a.branch : freeBranch(a.branch, new Set(known.filter((b) => !b.remote).map((b) => b.name)));
  const from = mine && a.named ? "" : a.base || (s.branch && s.branch !== "(detached)" ? s.branch : "");
  const dir = await invoke<string>("create_worktree", { repoDir: s.colorKey, branch: name, base: from || null });
  return { dir, worktree: name, branch: name, made: true, base: from };
}

/** A session in the fleet folder: its tools reach every project, and it has none of its own. */
export const isFleet = (s: Pick<Sess, "workdir">): boolean => inFleet(s.workdir, fleetDir);

/** The repositories Episko knows: every roster it keeps, and every project a session ran in. */
function knownRepos(): string[] {
  const keys = new Set<string>([...worktreesByRepo.keys(), ...FAVORITES.map((f) => f.path)]);
  for (const x of sessions.values()) if (x.kind === "agent" && x.colorKey) keys.add(x.colorKey);
  for (const d of dormants) if (d.colorKey) keys.add(d.colorKey);
  // Home is no repository: fleet_status would run git over all of it.
  return [...keys].filter((k) => !isFleet({ workdir: k }) && !inLoose(k, looseDir));
}
const projectName = (key: string): string =>
  [...sessions.values()].find((x) => x.colorKey === key)?.project ?? dormants.find((d) => d.colorKey === key)?.project
    ?? FAVORITES.find((f) => f.path === key)?.name ?? key.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? key;

// The fleet session starts work in a project, never in its own folder: `where` is a checkout
// fleet_status listed, or `new` with `repo`. Answers the project as the caller to place from.
function fleetCaller(s: Sess, a: StartArgs, repoArg: unknown): Sess | string {
  const repos = knownRepos();
  if (a.where === "here") return "The fleet folder holds no project. Pass a checkout's path as `where`, or `new` with `repo`.";
  const at = (key: string, dir?: string): Sess => {
    const heads = worktreesByRepo.get(key) ?? [];
    const h = (dir ? heads.find((x) => pathKey(dir) === pathKey(x.path) || pathKey(dir).startsWith(pathKey(x.path) + "/")) : undefined) ?? heads.find((x) => x.is_main);
    return { ...s, project: projectName(key), colorKey: key, workdir: h?.path ?? key, worktree: h && !h.is_main ? h.branch : null, branch: h?.branch ?? "" };
  };
  if (a.where !== "new") {
    const want = pathKey(a.where);
    const key = repos.find((k) => (worktreesByRepo.get(k) ?? []).some((h) => want === pathKey(h.path) || want.startsWith(pathKey(h.path) + "/")));
    return key ? at(key, a.where) : `${a.where} is not a checkout fleet_status lists.`;
  }
  const q = typeof repoArg === "string" ? repoArg.trim() : "";
  const hits = repos.filter((k) => pathKey(k) === pathKey(q)).concat(q ? repos.filter((k) => pathKey(k) !== pathKey(q) && repoMatches({ name: projectName(k), path: k }, q)) : []);
  if (!q || !hits.length) return "A new worktree needs `repo`: a project's path or name as fleet_status gives it.";
  if (hits.length > 1 && pathKey(hits[0]) !== pathKey(q)) return `"${q}" matches ${hits.length} projects; pass the path.`;
  return at(hits[0]);
}

const underFleet = (s: Sess): boolean => isFleet(s) || !!s.underFleet;
/** Whether what `me` starts in this project tells it by itself how it went (./notices). */
const reportsTo = (me: Sess, colorKey: string): boolean => isClaude(me) && underFleet(me) && fleetAutoFor("notify", colorKey);
// Where any project lets the Fleet agent start unasked, Claude's own prompt for the call is gone, so
// a project that says no has to be asked about here.
const startAsks = (me: Sess, colorKey: string): boolean =>
  !(underFleet(me) && fleetAutoFor("unasked", colorKey)) && (spawnPrefs.ask || (isFleet(me) && fleetFlagAnywhere("unasked")));

async function startSession(call: McpCall) {
  const me = sessions.get(call.sessionId)!;
  // The grant was decided at launch (and mcp.rs refuses these calls without it); the switch is
  // read again here so turning it off stops a running fleet as well.
  if (!mayStart(spawnPrefs, me.spawnDepth ?? 0)) {
    return answer(call.id, "Starting sessions is switched off for this session (Settings › Launching).", true);
  }
  const a = startArgs(call.args);
  if (typeof a === "string") return answer(call.id, a, true);
  // `s` is where the work is placed from: the caller, or for the fleet session the project it named.
  const s = isFleet(me) ? fleetCaller(me, a, call.args.repo) : me;
  if (typeof s === "string") return answer(call.id, s, true);
  // Before the question and any worktree: an agent that is not there cannot start.
  const agent = childAgent(a.agent, effectiveAgent(s.colorKey), briefClis());
  if (typeof agent === "string") return answer(call.id, agent, true);
  // A call is cut off at ~60s, and the user, git or the agent's start may take longer: past ASK_HOLD_MS
  // the caller is told it waits, and from then on list_sessions carries the outcome instead of this call.
  let held: LateStart | null = null;
  let waits = startAsks(me, s.colorKey) ? "waiting for the user to approve it" : "waiting for its worktree and agent";
  const hold = setTimeout(() => {
    held = { caller: me.id, title: a.title, note: waits };
    late.push(held);
    answer(call.id, `"${a.title}" is ${waits}. list_sessions shows it once it starts, or says why it did not; do not ask again.`);
  }, ASK_HOLD_MS);
  const reply = (text: string, isError = false) => {
    clearTimeout(hold);
    if (!held) return answer(call.id, text, isError);
    if (isError) held.note = text;
    else late.splice(late.indexOf(held), 1); // started: list_sessions shows the session itself
  };
  try {
    await startPlaced(call, me, s, a, agent, reply, () => {
      waits = "waiting for its worktree and agent";
      if (held) held.note = waits;
    });
  } catch (e) {
    dlog("error", `mcp start_session failed: ${e}`);
    reply(`Episko failed: ${e}`, true);
  }
}

async function startPlaced(call: McpCall, me: Sess, s: Sess, a: StartArgs, agent: AgentCli, reply: (text: string, isError?: boolean) => void, approved: () => void) {
  if (startAsks(me, s.colorKey)) {
    const at = a.where === "new" ? `a new worktree on branch \`${a.branch}\`` : a.where === "here" ? "this session's own folder" : `\`${a.where}\``;
    const mode = launchPermission(agent, s.colorKey, false, fleetModeFor(agent.id, s.colorKey, underFleet(me))).label;
    const yes = await ask(`${rowLabel(me)} wants to start a ${agent.label} session in ${s.project}, ${at}${mode ? `. Its permission mode is ${mode}` : ""}. This is its brief:`, {
      title: `Start "${a.title}"?`, kind: "info", okLabel: "Start it", cancelLabel: "Refuse", unasked: true, quote: a.prompt,
    });
    if (!yes) return reply("The user refused to start this session.", true);
    if (!sessions.has(call.sessionId)) return reply("This session closed before the user answered.", true);
    approved();
  }
  let place: Place | string;
  try {
    place = await placeFor(s, a);
  } catch (e) {
    return reply(`Episko could not make the worktree: ${e}`, true);
  }
  if (typeof place === "string") return reply(place, true);
  const id = await launch(s.project, place.dir, {
    colorKey: s.colorKey, worktree: place.worktree, branch: place.branch, agent: agent.id,
    prompt: a.prompt + (underFleet(me) && place.worktree ? shipBrief(shipRuleFor(s.colorKey)) : ""), focus: false, lineage: lineageOf(me, isFleet(me)), title: a.title,
  });
  if (!id) {
    const left = place.made ? ` The worktree it was given stays at ${place.dir}.` : "";
    return reply(`The session did not start; its pane says why.${left}`, true);
  }
  if (place.base) baseOf.set(id, place.base);
  dlog("info", `mcp start_session ${id.slice(0, 8)} · ${agent.id} · for ${me.id.slice(0, 8)} · ${place.branch || place.dir}`);
  toast(`${rowLabel(me)} started "${a.title}"`);
  reply(startedText(id, a.title, place.dir, place.branch, place.made, reportsTo(me, s.colorKey)));
}

async function sessionStatus(call: McpCall) {
  const me = sessions.get(call.sessionId)!;
  const id = typeof call.args.id === "string" ? call.args.id.trim() : "";
  const until = Date.now() + waitSeconds(call.args.wait_seconds) * 1000;
  let x = sessions.get(id);
  // This repository only, as list_sessions: another project's conversation is not this agent's to read.
  if (!x || x.kind !== "agent" || (x.colorKey !== me.colorKey && !isFleet(me))) return answer(call.id, `No agent session with id "${id}" is open for this repository.`, true);
  // While this call stands on it, its end is answered here and not told a second time.
  const leave = standOn(id);
  try {
    while (Date.now() < until && sessions.get(id) === x && !settled(await factsOf(x))) await new Promise((r) => setTimeout(r, 750));
  } finally { leave(); }
  x = sessions.get(id);
  if (!x) return answer(call.id, `Session "${id}" was closed while you waited.`, true);
  const f = await factsOf(x, true);
  if (settled(f) && !f.asking && x.spawnedBy && parentOf(x, sessions.values()) === me) x.owes = false;
  answer(call.id, statusText(f, !settled(f)));
}

async function messageSession(call: McpCall) {
  const me = sessions.get(call.sessionId)!;
  const a = messageArgs(call.args);
  if (typeof a === "string") return answer(call.id, a, true);
  const x = sessions.get(a.id);
  // Only down the tree: a session the user started is theirs to direct, and ask_session can still read it.
  if (!x || x.kind !== "agent" || parentOf(x, sessions.values()) !== me) return answer(call.id, `"${a.id}" is not an open session you started, so you cannot send it anything.`, true);
  if (!fleetAutoFor("notify", x.colorKey)) return answer(call.id, `The user has switched messages between sessions off for ${x.project} (Settings › Fleet agent).`, true);
  if (x.phase === "ended") return answer(call.id, `"${rowLabel(x)}" has ended; start a new session for the rest.`, true);
  if (!(await sendTo(x, messageText(rowLabel(me), a.message)))) return answer(call.id, `"${rowLabel(x)}" cannot be reached: ${isClaude(x) ? "it was started before messages were switched on" : "only a Claude session can be sent a message"}.`, true);
  dlog("info", `mcp message_session ${me.id.slice(0, 8)} → ${x.id.slice(0, 8)} · ${a.message.length} characters`);
  const asking = askingOf(x);
  answer(call.id, `Sent to "${rowLabel(x)}".${asking ? ` It is waiting for the user to answer a permission prompt first: ${asking}` : ""} Episko tells you when it is done.`);
}

const RUN_MAX_MS = 60 * 60_000; // a check that hangs must not hold its session for ever
// One of the project's own tasks, run for finish_session as run_task would run it: in the line, in a pane, watched.
async function runFor(r: Runnable, x: Sess, dir: string): Promise<RunResult> {
  const filled = fillInputs(r, {}, (inp) => rememberedInput(x.project, r.id, inp));
  if ("missing" in filled) return { ok: false, why: missingText(r, filled.missing), output: "" };
  const tag = `finish-${crypto.randomUUID()}`;
  const w: Watch = { caller: x.id, taskId: r.id, cmd: execCmd(filled.ready), startedAt: 0, output: "", cut: false, exit: null, endedAt: 0, waiters: new Set() };
  launching.set(tag, w);
  await startInTurn(w, tag, filled.ready, x, { colorKey: x.colorKey, worktree: dir === x.workdir ? x.worktree : null, branch: dir === x.workdir ? x.branch : undefined, discoveredIn: dir, forSession: x.id, tag, focus: false });
  if (w.exit == null && !w.failed) await new Promise<void>((done) => { w.waiters.add(done); setTimeout(done, RUN_MAX_MS); });
  if (w.exit == null && !w.failed) return { ok: false, why: "still running after an hour; its pane was left open", output: w.output };
  return w.failed ? { ok: false, why: w.failed, output: "" } : { ok: w.exit === 0, why: `exit code ${w.exit}`, output: w.output };
}
const shipHost: ShipHost = {
  run: runFor, asking: askingOf, shelve: shelveSession, refreshGit: () => void refreshGitViews(),
  trunk: async (key) => (await invoke<BranchInfo[]>("git_branch_list", { repoDir: key, base: cmpBase[key] ?? null })).find((b) => !b.remote && b.base)?.base ?? "",
};

async function finishCall(call: McpCall) {
  const me = sessions.get(call.sessionId)!;
  const a = finishArgs(call.args);
  if (typeof a === "string") return answer(call.id, a, true);
  const x = sessions.get(a.id);
  if (!x || x.kind !== "agent" || !x.underFleet || parentOf(x, sessions.values()) !== me) return answer(call.id, `"${a.id}" is not an open session you started, so it is not yours to finish.`, true);
  if (shipRuleFor(x.colorKey).level === "none") return answer(call.id, `The user has not allowed finished work to go anywhere in ${x.project} (Settings › Fleet agent). Report to them instead.`, true);
  if (finishing(x.id)) return answer(call.id, "This session is being finished already; its outcome comes as a notice, or with fleet_status.", true);
  const work = finishSession(x, a, shipHost).then((r): Said => ({ text: r.text, isError: !r.ok }));
  await hold(call, work, ASK_HOLD_MS, "finish_session", () => "It is under way: the project's checks, then as far as this project allows. The outcome comes as a notice, or with fleet_status; do not ask again.");
}

/** What a notice quotes about a session: session_status's own words. */
export const noticeStatus = async (x: Sess): Promise<string> => statusText(await factsOf(x, true), false);

function listSessions(call: McpCall) {
  const s = sessions.get(call.sessionId)!;
  const mine = [...sessions.values()].filter((x) => x.kind === "agent" && (isFleet(s) || x.colorKey === s.colorKey));
  return Promise.all(mine.map((x) => factsOf(x))).then((list) => {
    answer(call.id, sessionsText(list, s.id, late));
    // An outcome is said once; a start still waiting stays listed until it has one.
    for (let i = late.length - 1; i >= 0; i--) if (late[i].caller === s.id && !late[i].note.startsWith("waiting")) late.splice(i, 1);
  });
}

// ---------- the fleet session's tools (docs/mcp.md § Fleet) ----------

const lateSaid = new Map<string, string[]>(); // caller → what came of a proposal its call stopped waiting for
const lateSets = new Map<string, string[]>();   // caller → setting changes decided after its call stopped waiting

function fleetSess(x: Sess): FleetSess {
  const asks = x.prompts.filter((p) => !p.compact);
  const parent = x.spawnedBy ? sessions.get(x.spawnedBy) : undefined;
  return {
    id: x.id, title: rowLabel(x), state: phaseText(x), open: true, lastActivity: x.lastActivity,
    answer: asks[asks.length - 1]?.answer ?? null, startedBy: parent ? rowLabel(parent) : null,
  };
}
const shelvedSess = (d: Restorable): FleetSess => ({
  id: d.id, title: d.title || d.branch || "session", state: "shelved", open: false, lastActivity: d.lastActivity, answer: null, startedBy: null,
});

// Read fresh on every call: the branch list once per repo, the working set once per checkout.
async function fleetRepo(key: string, me: string): Promise<FleetRepo> {
  const heads = (worktreesByRepo.get(key) ?? []).slice().sort((a, b) => Number(b.is_main) - Number(a.is_main));
  const branches = heads.length
    ? await invoke<BranchInfo[]>("git_branch_list", { repoDir: key, base: cmpBase[key] ?? null }).catch(() => [] as BranchInfo[])
    : [];
  const open = [...sessions.values()].filter((x) => x.kind === "agent" && x.colorKey === key && x.id !== me);
  const shelved = dormants.filter((d) => d.colorKey === key && !sessions.has(d.id));
  const placed = new Set<string>();
  // The deepest checkout first, so a session in a worktree is never filed under the main one above it.
  const owner = (dir: string) => heads.filter((h) => pathKey(dir) === pathKey(h.path) || pathKey(dir).startsWith(pathKey(h.path) + "/"))
    .sort((a, b) => b.path.length - a.path.length)[0]?.path;
  const checkouts = await Promise.all(heads.map(async (h): Promise<FleetCheckout> => {
    const ds = h.exists ? await invoke<DiffStat | null>("git_diffstat", { workdir: h.path }).catch(() => null) : null;
    const b = branches.find((x) => x.name === h.branch && !x.remote);
    const here = (dir: string) => owner(dir) === h.path;
    const sess = [
      ...open.filter((x) => here(x.workdir)).map((x) => { placed.add(x.id); return fleetSess(x); }),
      ...shelved.filter((d) => here(d.workdir)).map((d) => { placed.add(d.id); return shelvedSess(d); }),
    ];
    return {
      path: h.path, branch: h.branch, main: h.is_main, exists: h.exists, dirty: ds ? ds.dirty : null,
      upstream: b?.upstream ?? "", ahead: b?.ahead ?? 0, gone: b?.gone ?? false, merged: b?.merged ?? false,
      trunkAhead: b?.t_ahead ?? 0, sessions: sess,
    };
  }));
  const loose = [...open.filter((x) => !placed.has(x.id)).map(fleetSess), ...shelved.filter((d) => !placed.has(d.id)).map(shelvedSess)];
  const trunk = branches.find((x) => !x.remote && x.base)?.base ?? "";
  return { name: projectName(key), path: key, trunk, ship: shipLine(shipRuleFor(key), trunk), checkouts, loose };
}

async function fleetStatus(call: McpCall) {
  const q = typeof call.args.project === "string" ? call.args.project : "";
  const keys = knownRepos().filter((k) => repoMatches({ name: projectName(k), path: k }, q));
  const repos = (await Promise.all(keys.map((k) => fleetRepo(k, call.sessionId))))
    .filter((r) => r.checkouts.length || r.loose.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  const notes = lateSaid.get(call.sessionId) ?? [];
  const sets = lateSets.get(call.sessionId) ?? [];
  lateSaid.delete(call.sessionId);
  lateSets.delete(call.sessionId);
  answer(call.id, fleetText(repos, Date.now(), [
    ...notes,
    sets.length ? `Setting changes the user decided after your call stopped waiting:\n${sets.join("\n")}` : "",
  ].filter(Boolean).join("\n\n")));
}

// One fork per question: the same question to the same session joins the run already going.
const asks = new Map<string, { p: Promise<{ ok: boolean; text: string }>; at: number }>();
const ASK_KEEP_MS = 10 * 60_000;

async function askSession(call: McpCall) {
  const a = askArgs(call.args);
  if (typeof a === "string") return answer(call.id, a, true);
  if (a.id === call.sessionId) return answer(call.id, "That is you; ask_session is for the other sessions.", true);
  const x = sessions.get(a.id);
  const d = x ? undefined : dormants.find((r) => r.id === a.id || r.resumeId === a.id);
  // A pane that tracked its agent to another checkout keeps its transcript under the folder it started in.
  const src = x ? { provider: x.provider ?? "", workdir: x.home?.workdir ?? x.workdir, resumeId: x.resumeId, title: rowLabel(x) }
    : d ? { provider: d.provider, workdir: d.workdir, resumeId: d.resumeId, title: d.title || d.branch || "session" } : null;
  if (!src) return answer(call.id, `No session with id "${a.id}"; fleet_status lists them.`, true);
  if (!providerAdapter(src.provider)?.forkAsk) return answer(call.id, `"${src.title}" runs ${src.provider || "another agent"}; only a Claude or Codex conversation can be asked.`, true);
  if (x && !hasConversation(x)) return answer(call.id, `"${src.title}" has no conversation to ask yet.`, true);
  // A fork runs on the session's own agent; Codex names its own models (Settings › Model), blank its default.
  const model = src.provider === CLAUDE_CLI.id ? a.model : episkoCodex[a.model === "sonnet" ? "strong" : "quick"] || null;
  for (const [k, v] of asks) if (Date.now() - v.at > ASK_KEEP_MS) asks.delete(k);
  const key = `${src.resumeId}\n${askKey(a)}`; // a /clear is another conversation
  let run = asks.get(key);
  if (!run) {
    dlog("info", `mcp ask_session ${a.id.slice(0, 8)} · ${a.model}`);
    run = {
      at: Date.now(),
      p: invoke<string>("ask_fork", { workdir: src.workdir, resumeId: src.resumeId, question: a.question, model, provider: src.provider })
        .then((text) => ({ ok: true, text }), (e) => ({ ok: false, text: String(e) })),
    };
    asks.set(key, run);
  }
  const wait = waitSeconds(call.args.wait_seconds) * 1000;
  const got = await Promise.race([run.p, new Promise<null>((r) => setTimeout(() => r(null), wait))]);
  if (!got) return answer(call.id, `"${src.title}" is still answering. Call ask_session again with the same id and question to keep waiting; it is not asked twice.`);
  // Said once: the session works on, so asking again later has to mean asking again.
  if (asks.get(key) === run) asks.delete(key);
  const mins = Math.round((Date.now() - run.at) / 60_000);
  answer(call.id, got.ok ? `"${src.title}" answers${mins > 1 ? ` (asked ${mins} minutes ago)` : ""}:\n${got.text}` : `Could not ask "${src.title}": ${got.text}`, !got.ok);
}

// What an item is and how it is done, or why it cannot be; nothing here runs before the sheet's yes.
interface SheetCtx { me: string; items: readonly CleanupItem[]; ended: PlannedProc[] }
async function sheetRows(items: readonly CleanupItem[], me: string): Promise<SheetRow[]> {
  // One reading of the process table for every session named, as each would otherwise take its own.
  const ids = items.filter((it) => it.action === "close" || it.action === "shelve").map((it) => it.target);
  const ctx: SheetCtx = { me, items, ended: (await closePlan(ids))?.ended ?? [] };
  return Promise.all(items.map(async (it) => ({ ...cleanupItem(it.action), ...await readItem(it, ctx) })));
}
const sentences = (...parts: (string | undefined | false)[]): string | undefined =>
  parts.filter((p): p is string => !!p).map((p) => p[0].toUpperCase() + p.slice(1)).join(". ") || undefined;
async function readItem(it: CleanupItem, { me, items, ended }: SheetCtx): Promise<Omit<SheetRow, "act" | "tone">> {
  const no = (label: string, refused: string): Omit<SheetRow, "act" | "tone"> => ({ ...it, label, refused, apply: async () => ({ ok: false, note: refused }) });
  if (it.action === "close" || it.action === "shelve") {
    const x = sessions.get(it.target);
    if (!x) return no(it.target, "no open session has this id");
    const label = `${x.project} · ${rowLabel(x)}`;
    if (x.id === me) return no(label, "that is the fleet session itself");
    if (it.action === "shelve" && !canShelve(x)) return no(label, "this session cannot be resumed, so it cannot be shelved");
    const working = midWork(x);
    return {
      ...it, label, refused: null, stamp: working ? STOPS_TURN : "",
      warn: sentences(working && STOPS_TURN, planShort(ended.filter((p) => p.session === x.id))),
      apply: async () => {
        if (!sessions.has(x.id)) return { ok: false, note: "it was closed meanwhile" };
        if (midWork(x) && !working) return { ok: false, note: "it started working again, so it was left alone" };
        if (it.action === "shelve") return { ok: shelveSession(x.id), note: "" };
        closeSession(x.id);
        return { ok: true, note: "" };
      },
    };
  }
  if (it.action === "forget") {
    const d = dormants.find((r) => r.id === it.target || r.resumeId === it.target);
    if (!d) return no(it.target, "no shelved session has this id");
    return { ...it, label: `${d.project} · ${d.title || d.branch || "session"}`, refused: null,
      apply: async () => { forgetDormant(d.id); return { ok: !dormants.some((r) => r.id === d.id), note: "its conversation stays in History" }; } };
  }
  const want = pathKey(it.target);
  for (const key of knownRepos()) {
    const h = (worktreesByRepo.get(key) ?? []).find((w) => pathKey(w.path) === want);
    if (!h) continue;
    const label = `${projectName(key)} · ${h.branch || h.path}`;
    if (h.is_main) return no(label, "the main checkout is the repository itself");
    const ds = h.exists ? await invoke<DiffStat | null>("git_diffstat", { workdir: h.path }).catch(() => null) : null;
    if (ds && ds.dirty > 0) return no(label, `${ds.dirty} uncommitted file${ds.dirty === 1 ? "" : "s"}`);
    // The sheet's yes is the only one asked, so it must name what the removal closes with it.
    const at = () => [...sessions.values()].filter((x) => pathKey(x.workdir) === want);
    const inside = at(), ids = new Set(inside.map((x) => x.id));
    const tree = (await invoke<WtInfo[]>("list_worktrees", { repoDir: key }).catch(() => [] as WtInfo[])).find((w) => pathKey(w.path) === want);
    if (tree?.locked) return no(label, "it is locked; git worktree unlock frees it");
    const shelved = dormants.filter((d) => pathKey(d.workdir) === want).length + items.filter((o) => o.action === "shelve" && ids.has(o.target)).length;
    const closes = closesText(inside.length, inside.filter((x) => midWork(x)).length, shelved);
    const plan = await closePlan([...ids], h.path);
    return { ...it, label, refused: null, stamp: [closes, ...ids].join("\n"),
      warn: sentences(h.exists && !ds && "its uncommitted work could not be read", closes, planShort(plan?.ended ?? [])),
      apply: async () => at().some((x) => !ids.has(x.id))
        ? { ok: false, note: "a session was opened there meanwhile" }
        : removeWorktreeAt(projectName(key), key, h.path, h.branch, true) };
  }
  return no(it.target, "not a checkout of any project Episko knows");
}

let building = false; // claimed before the rows are read, or two parallel calls would both open the sheet

async function proposeCleanup(call: McpCall) {
  const items = cleanupArgs(call.args);
  if (typeof items === "string") return answer(call.id, items, true);
  const read = () => sheetRows(items, call.sessionId);
  await propose(call, "cleanup", read, async (me, rows) => {
    const r = await openCleanup(rowLabel(me), rows, { owner: me.id, again: read });
    return { text: outcomeText(r.done, r.kept) };
  });
}

// One sheet at a time across both kinds, since it is one question to one person.
async function propose<R>(call: McpCall, what: string, read: () => Promise<R[]>, open: (me: Sess, rows: R[]) => Promise<Said>) {
  if (sheetOpen() || building) return answer(call.id, "Another proposal is still waiting for the user's answer, and they see one at a time. fleet_status reports it once they decide; propose this after that.", true);
  building = true;
  // Reading the rows counts against the call's time too: git over sixty checkouts can take a while.
  const work = (async (): Promise<Said> => {
    let rows: R[];
    try { rows = await read(); } finally { building = false; }
    const me = sessions.get(call.sessionId);
    return me ? open(me, rows) : { text: "This session closed before its proposal was shown.", isError: true };
  })();
  await hold(call, work, waitSeconds(call.args.wait_seconds) * 1000, what,
    () => `The sheet is ${building ? "still being read, then shown to" : "in front of"} the user. fleet_status reports what they did once they have decided.`);
}

// Answers when `work` does, or with `meanwhile` at the hold's end; what comes after waits for the next fleet_status.
async function hold(call: McpCall, work: Promise<Said>, ms: number, what: string, meanwhile: () => string) {
  const got = await Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
  if (got) return answer(call.id, got.text, got.isError);
  answer(call.id, meanwhile());
  const said = await work.catch((e): Said => ({ text: `Episko failed: ${e}` }));
  const p = sessions.get(call.sessionId);
  if (p && !(await reportTo(p, settledText(what, said.text))) && sessions.has(p.id)) lateSaid.set(call.sessionId, [...(lateSaid.get(call.sessionId) ?? []), `Your last ${what}, settled after your call stopped waiting:\n${said.text}`]);
}

async function proposeMaintSession(call: McpCall) {
  const items = maintItems(call.args);
  if (typeof items === "string") return answer(call.id, items, true);
  if (items.length && fleetFlagAnywhere("unasked")) {
    const rows = await readMaintRows(items), go = rows.filter((r) => !r.refused);
    const me = sessions.get(call.sessionId);
    if (me && go.length && go.every((r) => fleetAutoFor("unasked", r.line!.f.root))) {
      return await hold(call, startMaintRows(me, rows), ASK_HOLD_MS, "maintenance start", () => "Their worktrees are still being made. fleet_status reports what started; do not ask again.");
    }
  }
  await propose(call, "maintenance proposal", () => readMaintRows(items), (me, rows) => openMaintSheet(rowLabel(me), me.id, items, rows));
}

const checking = new Set<string>(); // callers whose question stands: a dialog queues, so a second would pile up
async function proposeCheck(call: McpCall) {
  if (checking.has(call.sessionId)) return answer(call.id, "The user has not answered your last check yet. fleet_status reports it; do not ask again.", true);
  const c = readCheck(call.args);
  if (typeof c === "string") return answer(call.id, c, true);
  checking.add(call.sessionId);
  let running = false;
  const work = askCheck(c, () => { running = true; checking.delete(call.sessionId); }).finally(() => checking.delete(call.sessionId));
  await hold(call, work, ASK_HOLD_MS, "check", () => running
    ? "The user said yes and it is still running. maint_status has the result when it is done, an advisory's verdicts included."
    : "The user has not answered yet. fleet_status reports what became of it; do not ask again.");
}

// The user's yes applies it, through the path a click in Settings takes; a miss lists what may change.
async function setSetting(call: McpCall) {
  const reg = settingRegistry();
  const r = checkSet(reg, call.args.key, call.args.value);
  if (!r.ok) return answer(call.id, r.miss ? `${r.reason}\n\n${allowedText(reg)}` : r.reason, true);
  const e = r.entry, from = e.read();
  const change = `${e.label}: ${valueLabel(e, from)} → ${valueLabel(e, r.value)}`;
  if (from === r.value) return answer(call.id, `${e.label} is already ${valueLabel(e, from)}; nothing changed.`);
  let held = false;
  const hold = setTimeout(() => {
    held = true;
    answer(call.id, `The user has not answered yet. fleet_status reports whether they changed ${e.label}; do not ask again.`);
  }, ASK_HOLD_MS);
  const yes = await ask(`The Fleet agent wants to change ${change}\n\nSettings › ${e.tabLabel}. A toast offers Undo afterwards.`, {
    title: "Change a setting?", kind: "info", okLabel: "Change it", cancelLabel: "Keep it", unasked: true,
  });
  clearTimeout(hold);
  if (!sessions.has(call.sessionId)) return answer(call.id, "This session closed before the user answered.", true);
  const done = yes ? applySettingChange(e.key, r.value) : null;
  const text = !done ? `Declined: the user kept ${e.label} at ${valueLabel(e, from)}.`
    : done.ok ? `Applied: ${done.entry.label} is now ${valueLabel(done.entry, done.to)}. The user can undo it.` : `Refused: ${done.reason}`;
  if (!held) return answer(call.id, text, !!done && !done.ok);
  if (sessions.has(call.sessionId)) lateSets.set(call.sessionId, [...(lateSets.get(call.sessionId) ?? []), text]);
}

export async function onMcpCall(call: McpCall) {
  const s = sessions.get(call.sessionId);
  if (!s) return answer(call.id, "This session is not open in Episko any more.", true);
  try {
    if (call.tool === "list_runnables") {
      const place = await placeOf(s, call.args.cwd);
      if (typeof place === "string") return answer(call.id, place, true);
      return answer(call.id, runnablesText(await discoverTasks(place.dir, s.colorKey, true)));
    }
    if (call.tool === "run_task") return await runTask(call);
    if (call.tool === "stack_status") {
      // This repository only, across every checkout of it: what the user would see in the popover.
      const repo = new Set([s.colorKey, ...(worktreesByRepo.get(s.colorKey) ?? []).map((h) => h.path)]);
      const inRepo = (dir: string) => repo.has(dir) || dir.startsWith(s.colorKey + "/");
      const mine = (await refreshStacksNow()).filter((st) => inRepo(st.checkout));
      const shown = new Set(mine.flatMap((st) => st.members.map((m) => m.sid)));
      const others = [...sessions.values()]
        .filter((x) => x.kind === "task" && x.run && x.run.exitCode == null && !shown.has(x.id) && inRepo(x.run.root))
        .map((x) => ({ handle: x.id, id: x.run!.id, label: x.run!.label, checkout: x.run!.root, startedAt: x.run!.startedAt, ports: portsOf(x.id) }));
      const stacks = mine.length || !others.length ? stacksText(mine, s.workdir) : ""; // never "nothing runs" above a list
      return answer(call.id, [stacks, otherRunsText(others, s.workdir, Date.now())].filter(Boolean).join("\n\n"));
    }
    if (call.tool === "show_in_atlas") {
      const place = await placeOf(s, call.args.cwd);
      if (typeof place === "string") return answer(call.id, place.replace("run tasks", "look for an atlas"), true);
      const r = await offerShow(s, place.dir, call.args);
      return answer(call.id, r.text, r.isError);
    }
    if (call.tool === "task_status") return await taskStatus(call);
    if (call.tool === "start_session") return await startSession(call);
    if (call.tool === "session_status") return await sessionStatus(call);
    if (call.tool === "finish_session") return await finishCall(call);
    if (call.tool === "message_session") return await messageSession(call);
    if (call.tool === "list_sessions") return await listSessions(call);
    if (call.tool === "fleet_status") return await fleetStatus(call);
    if (call.tool === "ask_session") return await askSession(call);
    if (call.tool === "propose_cleanup") return await proposeCleanup(call);
    if (call.tool === "set_setting") return await setSetting(call);
    if (call.tool === "maint_status") {
      const r = maintStatus(call.args, isFleet(s) ? null : s.colorKey);
      return answer(call.id, r.text, r.isError);
    }
    if (call.tool === "propose_maint_session") return await proposeMaintSession(call);
    if (call.tool === "propose_check") return await proposeCheck(call);
    answer(call.id, `Unknown tool "${call.tool}".`, true);
  } catch (e) {
    dlog("error", `mcp ${call.tool} failed: ${e}`);
    answer(call.id, `Episko failed: ${e}`, true);
  }
}
