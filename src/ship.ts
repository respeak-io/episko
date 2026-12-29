// How far finished work may go once its checks are green, and each decision on the way
// (docs/mcp.md § When everything is green). Pure; ./shiprun carries it out.

import { checkTally, type PrReview } from "./review";
import { runsOn } from "./mcptools";
import { execCmd } from "./tasks";
import type { ShipLevel, ShipRule } from "./shiplevel";
import type { Runnable } from "./types";

/** `origin/dev` and `dev` are the same target; blank follows the project's trunk. */
export const intoOf = (rule: Pick<ShipRule, "into">, trunk: string): string => rule.into || trunk.replace(/^(?:refs\/remotes\/)?(?:origin|upstream)\//, "");

/** What the Fleet agent reads about a project in fleet_status; empty where nothing may go on by itself. */
export function shipLine(r: ShipRule, trunk: string): string {
  const into = intoOf(r, trunk) || "the trunk";
  const how: Record<ShipLevel, string> = {
    none: "", commit: "finish_session checks it and leaves it committed on its branch",
    pr: `finish_session may open a pull request into ${into}`, merge: `finish_session may merge into ${into}`,
    deploy: r.deploy ? `finish_session may merge into ${into} and then deploy with ${r.deploy}` : `finish_session may merge into ${into}; no deploy task is picked`,
  };
  return [how[r.level] && `When green: ${how[r.level]}.`, r.note && `What a release means here, in the user's words: ${r.note.replace(/\s+/g, " ")}`].filter(Boolean).join(" ");
}

/** What a session started for such a project is told besides its brief. */
export function shipBrief(r: ShipRule): string {
  if (r.level === "none") return "";
  return `\n\n---\nWhen the work is done and this project's checks pass, commit all of it on this branch. Do not push, merge or deploy: Episko does that itself, as far as the user allows.${r.note ? `\nWhat the user says a release means in this project: ${r.note}` : ""}`;
}

/** The checks Episko runs itself: every test and check the project declares that ends by itself and asks nothing. */
export function gateTasks(all: readonly Runnable[]): Runnable[] {
  const seen = new Set<string>();
  return all.filter((r) => {
    if (r.blocked || runsOn(r) || r.dependsOn.length || !["test", "check"].includes(r.group ?? "")) return false;
    if (r.kind === "watch" || r.inputs.some((i) => i.default == null || i.default === "")) return false;
    const cmd = `${r.cwd}\n${execCmd(r)}`;
    return !seen.has(cmd) && !!seen.add(cmd);
  });
}

/** The tasks a project's settings offer for the deploy: whatever runs, ends by itself and is no test or check. */
export const deployTasks = (all: readonly Runnable[]): Runnable[] =>
  all.filter((r) => !r.blocked && !runsOn(r) && r.kind !== "watch" && !["test", "check"].includes(r.group ?? ""));

export type CiSays = { is: "green" | "wait" } | { is: "no"; why: string };
/**
 * Whether the pull request may be merged now. `head` is the commit that was checked here, `quietMs`
 * how long it has been open: a CI registers its checks late, and none yet is not none at all.
 */
export function ciSays(pr: Pick<PrReview, "state" | "draft" | "head_oid" | "mergeable" | "merge_state" | "checks" | "checks_error">, head: string, local: number, quietMs: number): CiSays {
  const no = (why: string): CiSays => ({ is: "no", why });
  if (pr.state.toUpperCase() !== "OPEN") return no(`the pull request is ${pr.state.toLowerCase()}`);
  if (pr.head_oid !== head) return no("somebody pushed to it since the checks ran");
  if (pr.draft) return no("the pull request is a draft");
  if (pr.mergeable.toUpperCase() === "CONFLICTING" || pr.merge_state === "DIRTY") return no("it conflicts with the branch it goes into");
  if (pr.checks_error) return { is: "wait" }; // unread is not the same as none
  const t = checkTally(pr.checks);
  if (t.fail) return no(`the CI failed: ${pr.checks.filter((c) => c.state === "fail").slice(0, 5).map((c) => c.name).join(", ")}`);
  if (t.pending || (!t.total && quietMs < CI_QUIET_MS)) return { is: "wait" };
  if (!t.pass && !local) return no("no check ran on it, neither here nor in a CI");
  if (pr.merge_state === "BEHIND") return no("it is behind the branch it goes into");
  if (pr.merge_state === "BLOCKED") return no("the branch's own rules are not met yet, such as a review");
  return pr.mergeable.toUpperCase() === "MERGEABLE" ? { is: "green" } : { is: "wait" };
}
export const CI_QUIET_MS = 90_000;

/** The review page's default: squash where the repository allows it. */
export const mergeMethod = (methods: readonly string[]): string => (methods.includes("squash") ? "squash" : methods[0] ?? "merge");

export interface FinishArgs { id: string; title: string; body: string }
export function finishArgs(a: Record<string, unknown>): FinishArgs | string {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const id = s(a.id), title = s(a.title).replace(/\s+/g, " ");
  if (!id || !title) return "finish_session needs the `id` of a session you started and a `title`.";
  if (title.length > 200) return "The title is longer than 200 characters.";
  return { id, title, body: s(a.body).slice(0, 20_000) };
}
