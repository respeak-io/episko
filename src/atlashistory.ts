// What a commit or a branch did to the screens: `atlas capture --since … --to …`, started from the commit graph
// (docs/atlas.md § Earlier commits). What is offered for a commit, with which arguments, and what came out of it;
// ./atlasui runs it and shows the result.

import { isCommitDir, type AtlasCapture, type AtlasList } from "./atlas";
import { refChips, type GraphCommit } from "./graph";
import type { MenuGroup, MenuItem } from "./menu";
import type { Runnable } from "./types";

/** One comparison to capture. `shows`: the folder the later state lands in, `.out` for the checkout itself.
 *  Only a guess for a branch, which may have moved on by the time the command reads it. */
export interface HistoryRun { id: string; label: string; sub: string; args: string[]; shows: string }

const REFS_MAX = 3;
const outOf = (sha: string) => `.out-${sha.slice(0, 8)}`;
/** Goes into a command line, and with a `tasks.toml` task into a shell's: nothing but plain names. */
export const plainRef = (r: string): boolean => /^[\p{L}\p{N}][\p{L}\p{N}_./#@+-]*$/u.test(r);

/** `base`: the main checkout's branch, null when it holds `c` already. `here`: the checkout the capture runs in, by its label. */
export function historyRuns(c: GraphCommit, base: string | null, here: string): HistoryRun[] {
  const out: HistoryRun[] = [];
  const from = base && plainRef(base) ? base : null;
  if (from) {
    const refs = refChips(c.refs, 99).filter((r) => r.kind !== "tag" && r.label !== "HEAD" && (r.kind === "remote" ? r.label.replace(/^[^/]+\//, "") : r.label) !== from);
    for (const r of refs.slice(0, REFS_MAX)) out.push({
      id: `ref:${r.label}`, label: `What ${r.label} changed`, sub: `Since it left ${from}, with the commit of each change`,
      args: ["--since", from, "--to", plainRef(r.label) ? r.label : c.sha, "--commits"], shows: outOf(c.sha),
    });
  }
  if (c.parents.length) out.push({
    id: "commit", label: "What this commit changed", sub: c.parents.length > 1 ? "Everything it merged, against the line it was merged into" : "Against the commit before it",
    args: ["--since", c.parents[0], "--to", c.sha], shows: outOf(c.sha),
  });
  out.push({
    id: "since", label: "Everything since this commit", sub: `Up to ${here} as it is now, with the commit of each change`,
    args: ["--since", c.sha, "--commits"], shows: ".out",
  });
  return out;
}

/** Why the project's `atlas` task cannot be given a commit, or null. What it runs has to end in `capture`. */
export function noHistory(t: Runnable | null): string | null {
  if (!t) return "This checkout has no task named atlas";
  if (t.blocked) return `Its task atlas cannot run: ${t.blocked}`;
  const line = t.source === "npm" ? t.detail ?? "" : t.exec.mode === "shell" ? t.exec.line : "";
  return /\bcapture\b[^&|;\n]*$/.test(line) ? null : "The task atlas has to be a script that ends in “atlas capture”, or a commit cannot be handed to it";
}

export function historyMenu(runs: HistoryRun[], why: string | null): MenuGroup[] {
  const items = runs.map((r): MenuItem => ({ id: r.id, label: r.label, sub: r.sub, icon: r.id === "since" ? "history" : r.id === "commit" ? "gitCommitHorizontal" : "gitBranch", disabled: !!why }));
  return [{ label: "See in the atlas", items, ...(why ? { warn: why } : { note: "Both states are captured in a pane, commits in a copy of the repository, so your files stay as they are. It takes minutes, and longer to find the commit of each change." }) }];
}

/** The capture a comparison was made with, while it is still there. */
export const against = (l: AtlasList, c: AtlasCapture): AtlasCapture | undefined =>
  c.compared ? l.captures.find((x) => x.checkout === c.checkout && !x.error && x.capturedAt === c.compared!.with) : undefined;

/** What a run that began at `startedAt` left: its exit code does not say, since a broken journey is one too. */
export function historyMade(l: AtlasList, checkout: string, shows: string, startedAt: number): { c: AtlasCapture; before: AtlasCapture } | null {
  let made: { c: AtlasCapture; before: AtlasCapture } | null = null;
  for (const c of l.captures) {
    if (c.checkout !== checkout || c.error || !(shows === ".out" ? c.name === shows : isCommitDir(c.name))) continue;
    if (!c.compared || c.compared.at < Math.max(startedAt, made?.c.compared?.at ?? 0)) continue;
    const before = against(l, c);
    if (before) made = { c, before };
  }
  return made;
}
