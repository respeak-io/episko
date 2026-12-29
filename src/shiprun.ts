// Carries a finished session's work as far as its project allows: checks, push, pull request, CI,
// merge, deploy, shelf. Every step reads the rule again and refuses rather than repairs. The
// decisions are ./ship's; docs/mcp.md § When everything is green.

import { invoke } from "@tauri-apps/api/core";
import { dlog } from "./debug";
import { toast } from "./dom";
import type { PrReview } from "./review";
import { ciSays, deployTasks, gateTasks, intoOf, mergeMethod, type FinishArgs } from "./ship";
import { reaches, type ShipLevel } from "./shiplevel";
import { ghAccountFor, sessions, shipRuleFor } from "./state";
import { discoverTasks } from "./tasks";
import { canShelve, midWork, type Runnable, type Sess } from "./types";

export interface RunResult { ok: boolean; why: string; output: string }
/** What ./mcp and the pane layer lend it. */
export interface ShipHost {
  run: (r: Runnable, x: Sess, dir: string) => Promise<RunResult>;
  trunk: (colorKey: string) => Promise<string>;
  asking: (x: Sess) => string | null;
  shelve: (id: string) => boolean;
  refreshGit: () => void;
}
interface LandState { branch: string; head: string; dirty: number; ahead: number; behind: number }
interface LandPr { number: number; url: string; existed: boolean }

const CI_EVERY_MS = 20_000;
const CI_MAX_MS = 90 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const going = new Set<string>();
export const finishing = (id: string): boolean => going.has(id);
const merging = new Map<string, Promise<unknown>>(); // one merge and deploy per repository at a time

class Stop extends Error {}
const tail = (t: string) => t.trim().split("\n").slice(-25).join("\n").slice(-2_500);

/** Runs to the end or to the first refusal; the text says what was done and why it went no further. */
export async function finishSession(x: Sess, a: FinishArgs, host: ShipHost): Promise<{ text: string; ok: boolean }> {
  if (going.has(x.id)) return { ok: false, text: "This session is being finished already; its outcome comes as a notice." };
  going.add(x.id);
  const done: string[] = [];
  const name = x.title || x.branch || "session";
  try {
    await carry(x, a, host, done);
    dlog("info", `finish ${x.id.slice(0, 8)} · ${done.length} steps`);
    return { ok: true, text: [`"${name}" went as far as this project allows:`, ...done.map((d) => `- ${d}`)].join("\n") };
  } catch (e) {
    const why = e instanceof Stop ? e.message : `Episko or git failed: ${e}`;
    dlog("warn", `finish ${x.id.slice(0, 8)} stopped · ${why.split("\n")[0]}`);
    return { ok: false, text: [`"${name}" was not finished: ${why}`, ...(done.length ? ["Done before that:", ...done.map((d) => `- ${d}`)] : [])].join("\n") };
  } finally { going.delete(x.id); }
}

async function carry(x: Sess, a: FinishArgs, host: ShipHost, done: string[]) {
  const root = x.colorKey, account = ghAccountFor(root);
  // Asked anew before each step, so switching it off stops work that is already under way.
  const may = (l: ShipLevel) => reaches(shipRuleFor(root).level, l);
  const still = (l: ShipLevel) => { if (!may(l)) throw new Stop("the user has since switched the next step off for this project"); };
  const into = intoOf(shipRuleFor(root), await host.trunk(root));
  if (!into) throw new Stop("this project has no branch to merge into; the user can name one in its project settings");
  const read = () => invoke<LandState>("land_state", { workdir: x.workdir, into, account });
  const at = await read();
  const idle = () => {
    if (sessions.get(x.id) !== x) throw new Stop("the session was closed meanwhile");
    if (midWork(x) || host.asking(x)) throw new Stop("the session is working or waiting for the user; finish it once its turn is over");
  };
  idle();
  if (!at.branch || at.branch === into) throw new Stop(`it works on ${at.branch || "no branch"}, not on a branch of its own`);
  if (at.dirty) throw new Stop(`${at.dirty} file${at.dirty === 1 ? " is" : "s are"} not committed; have the session commit or drop them`);
  if (!at.ahead) throw new Stop(`${at.branch} has no commit that ${into} lacks`);

  const checks = gateTasks(await discoverTasks(x.workdir, root));
  await prove(checks, x, host);
  const now = await read();
  idle();
  if (now.head !== at.head || now.dirty) throw new Stop("the checkout changed while its checks ran; finish it again");
  done.push(checks.length ? `checks passed here on ${at.head.slice(0, 9)}: ${checks.map((c) => c.id).join(", ")}` : "this project declares no test or check task, so nothing was checked here");
  if (!may("pr")) return;

  await invoke<string>("land_push", { workdir: x.workdir, into, head: at.head, account });
  done.push(`pushed ${at.branch}`);
  const pr = await invoke<LandPr>("land_pr", { root, branch: at.branch, into, title: a.title, body: a.body, account });
  done.push(`${pr.existed ? "pull request already open" : "opened pull request"} #${pr.number} into ${into}: ${pr.url}`);
  const opened = Date.now();
  if (!may("merge")) { await tidy("pr"); host.refreshGit(); return; }

  const green = () => waitForCi(root, pr.number, at.head, checks.length, opened, account, () => still("merge"));
  await green();
  // Asked again once it is this one's turn: the merge before it may have put it behind or in conflict.
  const line = (merging.get(root) ?? Promise.resolve()).then(async () => {
    const seen = await green();
    still("merge");
    done.push(await invoke<string>("pr_merge", { root, number: pr.number, method: mergeMethod(seen.merge_methods), headOid: at.head, deleteBranch: false, account }));
    toast(`Merged #${pr.number} into ${into}`);
    if (may("deploy")) await deploy(x, root, into, host, done);
  });
  merging.set(root, line.catch(() => {}));
  await line;
  await tidy("merge");
  host.refreshGit();

  async function tidy(after: "pr" | "merge") {
    const t = shipRuleFor(root).tidy;
    if (t === "never" || (t === "merge" && after === "pr")) return;
    // One that was given something new since, or holds work nobody pushed, keeps its pane.
    const end = await read().catch(() => null);
    if (end?.head !== at.head || end.dirty || sessions.get(x.id) !== x || midWork(x) || host.asking(x) || !canShelve(x)) { done.push("left the session open: it is in use, or has work that was not pushed"); return; }
    x.owes = false; // this answer is the report
    if (host.shelve(x.id)) done.push("shelved the session; its row in the sidebar brings it back");
  }
}

// Each failure gets one more run with nothing else of this gate beside it: a loaded machine fails tests too.
async function prove(checks: readonly Runnable[], x: Sess, host: ShipHost) {
  const first = await Promise.all(checks.map(async (r) => ({ r, got: await host.run(r, x, x.workdir) })));
  for (const { r, got } of first) {
    if (got.ok) continue;
    const again = await host.run(r, x, x.workdir);
    if (!again.ok) throw new Stop(`${r.id} failed twice, the second time on its own (${again.why}). The end of its output:\n${tail(again.output)}`);
  }
}

async function waitForCi(root: string, number: number, head: string, local: number, opened: number, account: string | null, still: () => void): Promise<PrReview> {
  let misses = 0;
  while (Date.now() - opened < CI_MAX_MS) {
    still();
    const pr = await invoke<PrReview>("pr_review", { root, number, account });
    if (pr.available && !pr.checks_error) {
      misses = 0;
      const says = ciSays(pr, head, local, Date.now() - opened);
      if (says.is === "green") return pr;
      if (says.is === "no") throw new Stop(`pull request #${number} was not merged: ${says.why}`);
    } else if (++misses >= 5) throw new Stop(`pull request #${number} could not be read: ${pr.reason ?? pr.checks_error ?? "no answer"}`);
    await sleep(CI_EVERY_MS);
  }
  throw new Stop(`pull request #${number} was not merged: its CI took longer than ${CI_MAX_MS / 60_000} minutes`);
}

// In the main checkout, brought to what was merged. Run once: a deploy is never tried a second time.
async function deploy(x: Sess, root: string, into: string, host: ShipHost, done: string[]) {
  const id = shipRuleFor(root).deploy;
  const stop = (why: string) => new Stop(`it is merged, but not deployed: ${why}`);
  if (!id) { done.push("not deployed: the user has picked no deploy task for this project"); return; }
  const at = await invoke<LandState>("land_state", { workdir: root, into, account: ghAccountFor(root) });
  if (at.branch !== into) throw stop(`the main checkout is on ${at.branch || "no branch"}, not on ${into}`);
  if (at.dirty) throw stop("the main checkout has uncommitted files");
  if (at.ahead) throw stop(`the main checkout has commits ${into} lacks on the remote`);
  if (at.behind) {
    const pulled = await invoke<{ ok: boolean; summary: string }>("git_action", { workdir: root, op: "pull" });
    if (!pulled.ok) throw stop(`the main checkout could not be updated: ${pulled.summary}`);
  }
  const task = (await discoverTasks(root, root)).find((r) => r.id === id);
  if (!task || !deployTasks([task]).length) throw stop(task ? `${id} cannot run here${task.blocked ? `: ${task.blocked}` : ""}` : `there is no task ${id}`);
  const got = await host.run(task, x, root);
  if (!got.ok) throw new Stop(`it is merged, but the deploy task ${id} failed (${got.why}). It was not tried again. The end of its output:\n${tail(got.output)}`);
  done.push(`deployed with ${id}`);
}
