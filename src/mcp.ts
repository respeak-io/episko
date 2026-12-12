// The frontend half of the Episko MCP server: answers each `mcp-call` the backend holds open,
// launching a task through the same path ▶ Run takes and following its pane to the exit.
// What the answers say is ./mcptools'; docs/mcp.md.

import { invoke } from "@tauri-apps/api/core";
import { dlog } from "./debug";
import { toast } from "./dom";
import { ask } from "./confirm";
import { launch } from "./panes";
import { rowLabel } from "./sidebarview";
import { sessions, spawnPrefs, worktreesByRepo } from "./state";
import { CLAUDE_CLI, phaseText, type DiffStat } from "./types";
import type { BranchInfo } from "./branches";
import {
  freeBranch, mayStart, sessionsText, type LateStart, settled, startArgs, startedText, statusText, type SessFacts, type StartArgs,
} from "./spawn";
import { currentStacks, pollServers, portsOf, refreshStacksNow } from "./serversui";
import type { Stack } from "./stack";
import type { Sess, WtHead } from "./types";
import { discoverTasks, execCmd, launchWithDeps, rememberedInput } from "./tasks";
import {
  appendOutput, fillInputs, missingText, otherRunsText, refuseRun, reportText, runnablesText, runsOn, stacksText, upText, waitSeconds,
} from "./mcptools";

interface McpCall { id: string; sessionId: string; tool: string; args: Record<string, unknown> }

interface Watch {
  caller: string; taskId: string; cmd: string; startedAt: number;
  output: string; cut: boolean; exit: number | null; endedAt: number;
  waiters: Set<() => void>;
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
  for (const [id, w] of runs) if (w.exit != null && now - w.endedAt > KEEP_MS) runs.delete(id);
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
  if (w.exit == null && secs > 0) {
    await new Promise<void>((resolve) => {
      const wake = () => { clearTimeout(timer); w.waiters.delete(wake); resolve(); };
      const timer = setTimeout(wake, secs * 1000);
      w.waiters.add(wake);
    });
  }
  if (w.exit == null) await pollServers(); // a fresh port reading: the address of whatever it started
  answer(call.id, reportText({
    id: w.taskId, cmd: w.cmd, handle, exit: w.exit, output: w.output, cut: w.cut, ports: portsOf(handle),
    elapsedMs: (w.exit == null ? Date.now() : w.endedAt) - w.startedAt,
  }), w.exit != null && w.exit !== 0);
}

// Where a call runs. Subagents share their parent's MCP connection, so a worktree-isolated one
// names its checkout in `cwd`; only a checkout of this repo is accepted (docs/mcp.md).
async function placeOf(s: Sess, cwd: unknown): Promise<{ dir: string; worktree: string | null; branch: string } | string> {
  if (typeof cwd !== "string" || !cwd.trim()) return { dir: s.workdir, worktree: s.worktree, branch: s.branch };
  const want = cwd.trim().replace(/[\\/]+$/, "");
  const heads = await invoke<WtHead[]>("worktree_heads", { dir: s.workdir }).catch(() => [] as WtHead[]);
  const inside = (root: string) => want === root || want.startsWith(root + "/") || want.startsWith(root + "\\");
  const h = heads.filter((x) => x.exists && inside(x.path)).sort((a, b) => b.path.length - a.path.length)[0];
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
    caller: s.id, taskId: spec.id, cmd: execCmd(filled.ready), startedAt: Date.now(),
    output: "", cut: false, exit: null, endedAt: 0, waiters: new Set(),
  };
  launching.set(tag, w);
  dlog("info", `mcp run_task ${spec.id} · for ${s.id.slice(0, 8)}`);
  try {
    // A compound's panes are its dependencies; minting the group id is how its stack is found.
    const res = await launchWithDeps(filled.ready, s.project, {
      colorKey: s.colorKey, worktree: place.worktree, branch: place.branch,
      discoveredIn: place.dir, forSession: s.id, tag, focus: false, ...(spec.compound ? { groupId: tag } : {}),
    });
    if (!res.ok || (!res.id && !spec.compound)) {
      return answer(call.id, `${spec.id} did not start${spec.dependsOn.length ? " (a dependency failed; its pane says why)" : ""}.`, true);
    }
    const handle = res.id ?? tag;
    if (long) w.upKey = spec.compound ? tag : handle;
    runs.set(handle, w);
    if (w.upKey) await reportUp(call, handle, w.upKey, w, waitSeconds(call.args.wait_seconds, true));
    else await report(call, handle, w, waitSeconds(call.args.wait_seconds));
  } finally {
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
// A Notification's "permission needed" outlives the prompt it named, so it only counts once work stops.
function askingOf(x: Sess): string | null {
  const perm = x.pendingPermissions[0];
  if (perm) return `${perm.tool}${perm.command ? `: ${perm.command}` : ""}`;
  return x.attention && x.phase !== "working" && x.phase !== "thinking" ? x.attention : null;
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

async function startSession(call: McpCall) {
  const s = sessions.get(call.sessionId)!;
  // The grant was decided at launch (and mcp.rs refuses these calls without it); the switch is
  // read again here so turning it off stops a running fleet as well.
  if (!mayStart(spawnPrefs, s.spawnDepth ?? 0)) {
    return answer(call.id, "Starting sessions is switched off for this session (Settings › Launching).", true);
  }
  const a = startArgs(call.args);
  if (typeof a === "string") return answer(call.id, a, true);
  // A call is cut off at ~60s, and the user may take longer to decide: past ASK_HOLD_MS the agent
  // is told it waits, and from then on list_sessions carries the outcome instead of this call.
  let held: LateStart | null = null;
  const reply = (text: string, isError = false) => {
    if (!held) return answer(call.id, text, isError);
    if (isError) held.note = text;
    else late.splice(late.indexOf(held), 1); // started: list_sessions shows the session itself
  };
  if (spawnPrefs.ask) {
    const at = a.where === "new" ? `a new worktree on branch \`${a.branch}\`` : a.where === "here" ? "this session's own folder" : `\`${a.where}\``;
    const brief = a.prompt.length > 700 ? `${a.prompt.slice(0, 700)}…` : a.prompt;
    const hold = setTimeout(() => {
      held = { caller: s.id, title: a.title, note: "waiting for the user to approve it" };
      late.push(held);
      answer(call.id, `"${a.title}" is waiting for the user to approve it. list_sessions shows it once it starts, or says why it did not; do not ask again.`);
    }, ASK_HOLD_MS);
    const yes = await ask(`${rowLabel(s)} wants to start a session in ${at}, with this brief:\n\n${brief}`, {
      title: `Start "${a.title}"?`, kind: "info", okLabel: "Start it", cancelLabel: "Refuse",
    });
    clearTimeout(hold);
    if (!yes) return reply("The user refused to start this session.", true);
  }
  let place: Place | string;
  try {
    place = await placeFor(s, a);
  } catch (e) {
    return reply(`Episko could not make the worktree: ${e}`, true);
  }
  if (typeof place === "string") return reply(place, true);
  const id = await launch(s.project, place.dir, {
    colorKey: s.colorKey, worktree: place.worktree, branch: place.branch, agent: CLAUDE_CLI.id,
    prompt: a.prompt, focus: false, spawnedBy: s.id, title: a.title,
  });
  if (!id) {
    const left = place.made ? ` The worktree it was given stays at ${place.dir}.` : "";
    return reply(`The session did not start; its pane says why.${left}`, true);
  }
  if (place.base) baseOf.set(id, place.base);
  dlog("info", `mcp start_session ${id.slice(0, 8)} · for ${s.id.slice(0, 8)} · ${place.branch || place.dir}`);
  toast(`${rowLabel(s)} started "${a.title}"`);
  reply(startedText(id, a.title, place.dir, place.branch, place.made));
}

async function sessionStatus(call: McpCall) {
  const me = sessions.get(call.sessionId)!;
  const id = typeof call.args.id === "string" ? call.args.id.trim() : "";
  const until = Date.now() + waitSeconds(call.args.wait_seconds) * 1000;
  let x = sessions.get(id);
  // This repository only, as list_sessions: another project's conversation is not this agent's to read.
  if (!x || x.kind !== "agent" || x.colorKey !== me.colorKey) return answer(call.id, `No agent session with id "${id}" is open for this repository.`, true);
  while (Date.now() < until && sessions.get(id) === x && !settled(await factsOf(x))) {
    await new Promise((r) => setTimeout(r, 750));
  }
  x = sessions.get(id);
  if (!x) return answer(call.id, `Session "${id}" was closed while you waited.`, true);
  const f = await factsOf(x, true);
  answer(call.id, statusText(f, !settled(f)));
}

function listSessions(call: McpCall) {
  const s = sessions.get(call.sessionId)!;
  const mine = [...sessions.values()].filter((x) => x.kind === "agent" && x.colorKey === s.colorKey);
  return Promise.all(mine.map((x) => factsOf(x))).then((list) => {
    answer(call.id, sessionsText(list, s.id, late));
    // An outcome is said once; a start still waiting stays listed until it has one.
    for (let i = late.length - 1; i >= 0; i--) if (late[i].caller === s.id && !late[i].note.startsWith("waiting")) late.splice(i, 1);
  });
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
    if (call.tool === "task_status") return await taskStatus(call);
    if (call.tool === "start_session") return await startSession(call);
    if (call.tool === "session_status") return await sessionStatus(call);
    if (call.tool === "list_sessions") return await listSessions(call);
    answer(call.id, `Unknown tool "${call.tool}".`, true);
  } catch (e) {
    dlog("error", `mcp ${call.tool} failed: ${e}`);
    answer(call.id, `Episko failed: ${e}`, true);
  }
}
