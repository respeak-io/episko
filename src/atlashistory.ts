// What a commit or a branch did to the screens: `atlas capture --since … --to …`, started from the commit graph
// (docs/atlas.md § Earlier commits). What is offered for a commit, with which arguments, and what came out of it;
// ./atlasui runs it and shows the result.

import { against, countText, isCommitDir, KNOWN, type AtlasCapture, type AtlasList } from "./atlas";
import { fmtClock, fmtDayLong } from "./format";
import { capturedIn, refChips, type GraphCommit, type GraphRange } from "./graph";
import type { MenuGroup, MenuItem } from "./menu";
import type { Runnable } from "./types";

/** One comparison to capture. `shows`: the folder the later state lands in, `.out` for the checkout itself.
 *  Only a guess for a branch, which may have moved on by the time the command reads it. */
export interface HistoryRun { id: string; label: string; sub: string; args: string[]; shows: string }

const REFS_MAX = 3;
const outOf = (sha: string) => `.out-${sha.slice(0, 8)}`;
/** Goes into a command line, and with a `tasks.toml` task into a shell's: nothing but plain names. */
export const plainRef = (r: string): boolean => /^[\p{L}\p{N}][\p{L}\p{N}_./#@+-]*$/u.test(r);

/** One capture in project-atlas's history (`atlas_past`). `dirty`: it shows more than its commit. */
export interface AtlasPast { commit: string; at: string; taken: number; count: number; full: boolean; dirty: boolean }

/** What the graph says about each commit that was captured, the newest capture of each. */
export function capturedTips(past: AtlasPast[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of [...past].filter((x) => !x.dirty).sort((a, b) => a.at.localeCompare(b.at))) {
    const ms = Date.parse(p.at);
    out.set(p.commit, `Captured ${ms ? `${fmtDayLong(ms)} ${fmtClock(ms / 1000)}` : ""}: ${p.full ? countText(p.taken, "screen") : `${p.taken} of ${countText(p.count, "screen")}`}`);
  }
  return out;
}

/** Of two that lie on different lines the command compares the later one with where they parted, so the label says that. */
export const rangeRun = ({ from, to, between, line }: GraphRange): HistoryRun => ({
  id: "range", label: line ? `What changed from ${from.short} to ${to.short}` : `What ${to.short} changed since it parted from ${from.short}`, sub: `${countText(between.size, "commit")}, with the commit of each change`,
  args: ["--since", from.sha, "--to", to.sha, "--commits"], shows: outOf(to.sha),
});

/** The same comparisons from the captures there have been, where these can say something. One capture is no comparison. */
export function knownRuns(runs: HistoryRun[], c: GraphCommit, range: GraphRange | null, past: AtlasPast[]): HistoryRun[] {
  if (past.length < 2) return [];
  // Work that was captured first and committed afterwards is found by the command, and not known here.
  const within = (shas: ReadonlySet<string>, before: string | undefined) => past.filter((p) => (p.dirty ? p.commit === before || shas.has(p.commit) : shas.has(p.commit))).length;
  const n = range ? within(range.between, range.line ? range.from.sha : undefined) : within(new Set([c.sha]), c.parents[0]);
  return runs.filter((r) => n > 0 || (r.id !== "range" && r.id !== "commit")).map((r) => ({
    ...r, id: `known:${r.id}`, shows: KNOWN, args: [...r.args.filter((a) => a !== "--commits"), "--known"],
    sub: r.id === "range" ? `${countText(range!.between.size, "commit")}, ${capturedIn(range!, (s) => past.some((p) => !p.dirty && p.commit === s))}` : r.sub,
  }));
}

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

export function historyMenu(runs: HistoryRun[], why: string | null, known: HistoryRun[] = []): MenuGroup[] {
  const row = (r: HistoryRun): MenuItem => {
    const kind = r.id.replace("known:", "");
    return { id: r.id, label: r.label, sub: r.sub, icon: kind === "since" ? "history" : kind === "commit" ? "gitCommitHorizontal" : kind === "range" ? "compare" : "gitBranch", disabled: !!why };
  };
  const items = runs.map(row);
  const first: MenuGroup[] = known.length ? [{ label: "From the captures so far", items: known.map(row), note: "Takes seconds and starts nothing. Where no commit in between was captured, a change names all it may be from." }] : [];
  return [...first, { label: known.length ? "Capture both states now" : "See in the atlas", items, ...(why ? { warn: why } : { note: "Both states are captured in a pane, commits in a copy of the repository, so your files stay as they are. It takes minutes, and longer to find the commit of each change." }) }];
}

/** What a run that began at `startedAt` left: its exit code does not say, since a broken journey is one too. */
export function historyMade(l: AtlasList, checkout: string, shows: string, startedAt: number): { c: AtlasCapture; before: AtlasCapture } | null {
  let made: { c: AtlasCapture; before: AtlasCapture } | null = null;
  for (const c of l.captures) {
    if (c.checkout !== checkout || c.error || !(isCommitDir(shows) ? isCommitDir(c.name) : c.name === shows)) continue;
    if (!c.compared || c.compared.at < Math.max(startedAt, made?.c.compared?.at ?? 0)) continue;
    const before = against(l, c);
    if (before) made = { c, before };
  }
  return made;
}
