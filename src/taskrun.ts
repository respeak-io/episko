// Run on stop: the Stop hook runs the project's rule (./tasks) after every turn, plus the
// task inspector's actions. Three rules: never two runs at once, never twice per turn,
// never anything that would need a person (stopRuleBlocked, then prefillInputs).

import { invoke } from "@tauri-apps/api/core";
import { holdNav, toast } from "./dom";
import { dlog } from "./debug";
import { hasSessionState, type Runnable, type Sess } from "./types";
import { sessions, stageGroup } from "./state";
import { openInputPrompt } from "./taskui";
import {
  discoverTasks, runnableIn, launchWithDeps, prefillInputs, resolveRunInputs, stopRuleBlocked,
  stopRules, taskPrefs, type TaskLaunchOpts,
} from "./tasks";
import { RunLine, takesPlace, type Turn } from "./runline";

// Unattended runs share one line, so agents' and after-turn runs never pile up past the limit.
export const runLine = new RunLine(
  () => taskPrefs.atOnce,
  (pane) => takesPlace(sessions.get(pane)?.run, listensOn(pane), Date.now()),
);
// Wired by main.ts: the port readings live in ./serversui.
let listensOn: (pane: string) => boolean = () => false;
export function setTaskRunListens(fn: typeof listensOn) { listensOn = fn; }
const TURN_POLL_MS = 500;
/** Waits for `t`'s place; false once `wanted` says nobody waits for the run any more. */
export async function takeTurn(t: Turn, wanted: () => boolean): Promise<boolean> {
  while (wanted()) {
    if (runLine.admit(t)) return true;
    await new Promise((r) => setTimeout(r, TURN_POLL_MS));
  }
  runLine.leave(t);
  return false;
}

let setActive: (id: string) => void = () => {};
export function setTaskRunSetActive(fn: typeof setActive) { setActive = fn; }
let closeSession: (id: string) => void = () => {};
export function setTaskRunCloseSession(fn: typeof closeSession) { closeSession = fn; }
let launchTask: (r: Runnable, project: string, opts?: TaskLaunchOpts) => Promise<string | null> =
  async () => null;
export function setTaskRunLaunchTask(fn: typeof launchTask) { launchTask = fn; }

const stopRunAt = new Map<string, number>();
const STOP_RUN_FLOOR = 5000; // swallows a double-fired Stop; not a ration
// A rule with `dependsOn` has no pane of its own until its deps have run, so the pane
// scan in maybeRunOnStop cannot see a chain that is still starting; this marks it.
const stopInFlight = new Set<string>();

export async function maybeRunOnStop(s: Sess) {
  const rule = stopRules[s.colorKey];
  if (!rule || !hasSessionState(s)) return;
  if (Date.now() - (stopRunAt.get(s.colorKey) ?? 0) < STOP_RUN_FLOOR) return;
  if (stopInFlight.has(s.colorKey)) {
    dlog("info", `run-on-stop ${rule.id} skipped: a chain is already starting`);
    return;
  }
  if ([...sessions.values()].some((x) => x.kind === "task" && x.colorKey === s.colorKey && x.run?.id === rule.id && x.run.exitCode == null)) {
    dlog("info", `run-on-stop ${rule.id} skipped: still running`);
    return;
  }
  // Both claimed before the first await, or two Stops in one tick both get past.
  stopRunAt.set(s.colorKey, Date.now());
  stopInFlight.add(s.colorKey);
  let turn: Turn | null = null;
  try {
    // The session's own workdir, so the run verifies the worktree the agent edited;
    // hidden tasks count, since hiding is about the picker.
    const spec = (await discoverTasks(s.workdir, s.colorKey, true)).find((r) => r.id === rule.id);
    if (!spec) {
      dlog("warn", `run-on-stop ${rule.id} gone from ${s.project}`);
      toast(`Run after a turn: “${rule.label}” isn’t in ${s.project} any more`);
      return;
    }
    const why = stopRuleBlocked(spec);
    if (why) { dlog("warn", `run-on-stop ${rule.id} skipped: ${why}`); return; }
    const ready = prefillInputs(spec, s.project);
    if (!ready) { dlog("warn", `run-on-stop ${rule.id} skipped: an input has no value`); return; }
    dlog("info", `run-on-stop ${rule.id} · ${s.project} · ${s.id.slice(0, 8)} finished a turn`);
    turn = runLine.enter(spec.id);
    if (!(await takeTurn(turn, () => sessions.has(s.id)))) return;
    const res = await launchWithDeps(ready, s.project, {
      colorKey: s.colorKey, worktree: s.worktree, branch: s.branch,
      discoveredIn: s.workdir, forSession: s.id, focus: false,
    });
    turn.pane = res.id;
  } finally {
    if (turn && !turn.pane) runLine.leave(turn);
    stopInFlight.delete(s.colorKey);
  }
}

// A fresh pane replaces this one even when it is running, on stage or grouped (launchTask's own
// `replacedRuns` spares all three). It keeps the group and `root` (a pane that forgot where it was
// discovered answers ▶ Run with an empty picker). Only this step runs — its dependencies are not repeated.
export async function rerunTask(s: Sess, withParams = false) {
  const r = s.run; if (!r) return;
  const spec = runnableIn(r.root, r.id);
  if (!spec) { toast("Task definition is gone. Rescan"); return; }
  const grp = { ownCwd: r.ownCwd, args: r.args, shows: r.shows, groupId: r.groupId, groupLabel: r.groupLabel, groupRoot: r.groupRoot, groupRun: r.groupRun };
  // Reuses the last values silently; ⋯ Parameters is how you change them.
  const ready = resolveRunInputs(spec, s.project, withParams);
  if (!ready) { openInputPrompt(spec, s.project, { colorKey: s.colorKey, worktree: s.worktree, branch: s.branch, discoveredIn: r.root, ...grp }); return; }
  const project = s.project, colorKey = s.colorKey, worktree = s.worktree, branch = s.branch;
  const release = holdNav(); // the close's neighbour is a hop, not a place (./nav)
  try {
    closeSession(s.id);
    const id = await launchTask(ready, project, { colorKey, worktree, branch, discoveredIn: r.root, ...grp });
    // launchTask stages a group member only while that mosaic is already up; a re-run you
    // clicked is one you want to watch, so the fresh pane still takes the stage otherwise.
    if (id && grp.groupId && stageGroup !== grp.groupId) setActive(id);
  } finally {
    release();
  }
}

// No trailing newline: Episko prefills, the human presses Enter (same contract as handToTerminal).
export function sendOutputToSession(task: Sess, targetId: string) {
  const t = sessions.get(targetId);
  if (!t?.term) { toast("That session is gone"); return; }
  const r = task.run!;
  const tail = r.tail.join("\n").trim();
  const msg = `\`${r.cmd}\` failed with exit ${r.exitCode}:\n\n${tail}\n\nPlease fix it.`;
  setActive(targetId);
  invoke("write_pty", { sessionId: targetId, data: msg.replace(/\n/g, "\r") })
    .then(() => toast("Pasted into the session. Press Enter to send"))
    .catch((e) => toast("send failed: " + e));
}

// `root` is the directory discovery ran in, so the repo-relative `sourceFile` resolves.
export function revealSource(root: string, sourceFile: string) {
  invoke("reveal_path", { dir: root, rel: sourceFile }).catch((e) => toast("reveal failed: " + e));
}
