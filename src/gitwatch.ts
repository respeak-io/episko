// What a session's tool activity implies about git: re-read now (`gitMutates`), and which
// checkout its work lands in (drift). A trigger, not an authority, so `VERBS` leans inclusive.

import type { Drift, DriftSeen, Home, Restorable } from "./types";

const VERBS ="checkout|switch|worktree|branch|merge|rebase|reset|pull|stash";

// Matched anywhere; the bounded gap lets `git -C path checkout` through without running on.
const GIT_MUTATES = new RegExp(
  `\\bgit\\b[\\s\\S]{0,80}?\\b(${VERBS})\\b` +
  `|\\bgh\\b[\\s\\S]{0,40}?\\bpr\\s+checkout\\b`,
);

export function gitMutates(cmd: unknown): boolean {
  return typeof cmd === "string" && GIT_MUTATES.test(cmd);
}

// ---------- drift: the agent is working in a checkout it wasn't launched in ----------
// Two signals (docs/worktrees.md): `cwd` follows EnterWorktree and a `cd` into a folder Claude
// may work in, and may only SET a drift; a write (or a shell-only agent's `cd`) catches the
// worktree Claude pins cwd away from, and LATCHES, since the agent keeps reading its old checkout.
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

// Levels the raw side (`cwd`, `file_path`, `workdir`) against Rust's `norm_path`. Case is
// folded too: `norm_path` upper-cases a drive letter Claude may send lower-case. Symlinks
// cannot be resolved here, which is what `checkoutDrift` failing closed is for.
function norm(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
function under(dir: string, path: string): boolean {
  const d = norm(dir), p = norm(path);
  return d !== "" && (p === d || p.startsWith(d + "/"));
}
export function sameDir(a: string, b: string): boolean {
  return norm(a) !== "" && norm(a) === norm(b);
}

type Checkout = { path: string; branch: string; exists: boolean };

// Longest match wins: a worktree may sit inside its own repo (`repo/wt/feature`).
function checkoutOf(path: string, roster: readonly Checkout[]): Checkout | null {
  let best: Checkout | null = null;
  for (const w of roster) {
    if (!w.exists || !under(w.path, path)) continue;
    if (!best || w.path.length > best.path.length) best = w;
  }
  return best;
}

export function sameCheckout(a: string, b: string, roster: readonly Checkout[]): boolean {
  const ca = checkoutOf(a, roster);
  return !!ca && ca.path === checkoutOf(b, roster)?.path;
}

// Which checkout a pane's directory is in, for ./grouping. An exact match keeps the caller's
// spelling, or a session key stops matching the project path it is compared against.
export function checkoutDir(path: string, roster: readonly Checkout[]): string {
  const home = checkoutOf(path, roster);
  return home && norm(home.path) !== norm(path) ? home.path : path;
}

// Only a checkout the roster knows counts: a false positive here offers to move a live
// session. Both sides resolve to a checkout first, so a session started in a subfolder has
// not drifted within its own; a home that cannot be placed fails closed to no drift.
function checkoutDrift(workdir: string, path: unknown, roster: readonly Checkout[]) {
  if (typeof path !== "string" || !path.trim()) return null;
  const home = checkoutOf(workdir, roster);
  if (!home) return null;
  const target = checkoutOf(path, roster);
  if (!target || target.path === home.path) return null;
  return { dir: target.path, branch: target.branch };
}

// ---------- the Bash arm: an agent that calls no write tool at all ----------
// A shell-first agent's cwd is pinned and WRITE_TOOLS never fires, so its `cd` stands in
// for a write, bounded to a write-shaped command that names exactly one placeable directory.

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function field(input: unknown, key: "file_path" | "command"): string | null {
  if (!input || typeof input !== "object") return null;
  return str((input as Record<string, unknown>)[key]);
}

// Keywords, not a parser, and shy where `VERBS` is loose: a false match shows a wrong branch.
const BASH_WRITES = [
  // Whitespace before `>` (else `=>` and `2>&1` match) and a `.` or `/` in the target
  // (else `x > 12` inside a heredoc body does); `/dev/null` is nobody's file.
  /(^|\s)>{1,2}\s*(?!&)(?!\/dev\/null\b)[^\s;&|<>]*[.\/][^\s;&|<>]*/,
  // Python `open(p,"w")` / `.write(`; stdout/stderr prints are not writes.
  /open\([^)]*['"][wax]|(?<!stdout)(?<!stderr)\.write(_text|_bytes)?\(/,
  /\b(sed|perl)\s+(-[A-Za-z]+\s+)*-[A-Za-z]*i\b/, // in-place: `sed -i`, `perl -pi -e`
];

const CD_TARGET = /(?:^|[\n;&|(])\s*cd\s+(?:"([^"]*)"|'([^']*)'|([^\s;&|<>]+))/g;

function isAbs(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);
}

function collapse(p: string): string {
  const segs: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "." || (seg === "" && segs.length)) continue;   // a leading "" is the root
    if (seg === "..") { if (segs.length > 1) segs.pop(); continue; }
    segs.push(seg);
  }
  const out = segs.join("/");
  return out === "" && segs.length === 1 ? "/" : out;   // a rooted path collapsed to the root
}

// Relative against the hook's cwd: `cd ../tour` is how the sibling layout escapes the pin.
// A target only a shell can expand (`~/x`, `$WT`, `cd ~`) is refused rather than joined onto
// that cwd: the join lands it INSIDE the session's own checkout, where it reads as a write
// home and clears a live drift. Refusing one target refuses the whole command (`bashWroteIn`).
function resolveDir(target: string, cwd: string | null): string | null {
  if (target.startsWith("~") || target.includes("$")) return null;
  if (isAbs(target)) return collapse(norm(target));
  if (!cwd || !isAbs(cwd)) return null;      // nothing to resolve against
  return collapse(`${norm(cwd)}/${norm(target)}`);
}

function bashWroteIn(cmd: string | null, cwd: string | null): string | null {
  if (!cmd || !BASH_WRITES.some((re) => re.test(cmd))) return null;
  const dirs = new Set<string>();
  for (const m of cmd.matchAll(CD_TARGET)) {
    const d = m[1] ?? m[2] ?? m[3];
    if (!d) continue;
    const abs = resolveDir(d, cwd);
    if (!abs) return null;   // unplaceable: may well be a second directory
    dirs.add(abs);
  }
  return dirs.size === 1 ? [...dirs][0] : null;   // two `cd`s have no one answer
}

function writeSite(tool: string, input: unknown, cwd: string | null): string | null {
  if (WRITE_TOOLS.has(tool)) return field(input, "file_path");
  return tool === "Bash" ? bashWroteIn(field(input, "command"), cwd) : null;
}

// How long a drift seen during a fan-out must hold before it is shown without asking.
export const DRIFT_SETTLE_MS = 10_000;

// `fleet`: the live fan-out's `since`, or null. Its second move makes the drift `mixed`.
export function driftMoved(prev: DriftSeen | null | undefined, fleet: number | null, now: number): DriftSeen {
  return { at: now, fleet, mixed: fleet !== null && prev?.fleet === fleet };
}

// What a drift gets without asking (Settings › On its own): a cwd drift is followed, a write
// drift is shown in place; a move restarts the agent, so it never is. A fan-out's hooks arrive
// under the parent's id, so then only a settled write drift qualifies, and never a mixed one.
export function driftRepair(
  d: Drift | null, auto: boolean, seen: DriftSeen | null = null, fleetUp = false, now = Date.now(),
): "follow" | "track" | null {
  if (!auto || !d || seen?.mixed) return null;
  if (fleetUp && (d.via === "cwd" || !seen || now - seen.at < DRIFT_SETTLE_MS)) return null;
  return d.via === "cwd" ? "follow" : "track";
}

// The folder name Claude files a conversation under: usage.rs's `transcript_slug`, per code point.
export function transcriptSlug(path: string): string {
  return path.normalize("NFC").replace(/[^A-Za-z0-9]/gu, "-");
}
const slugDir = (transcriptPath: string) =>
  transcriptPath.replace(/\\/g, "/").split("/").slice(-2, -1)[0]?.toLowerCase() ?? "";

// Following a cwd drift moves the pane; whether the conversation went too is the transcript's to
// say. Kept where it was filed unless transcript_path now sits under `dir`, or `dir` is that folder.
export function filedAfterFollow(filed: Home, dir: string, transcriptPath?: string): Home | null {
  const slug = transcriptSlug(dir).toLowerCase();
  if (transcriptPath && slugDir(transcriptPath) === slug) return null;
  return transcriptSlug(filed.workdir).toLowerCase() === slug ? null : filed;
}

// A roster row moved back to the folder its transcript is filed in (locate_transcripts). The
// branch was the other checkout's, so it is left for the launch to read; the main one is no worktree.
export function refiled(r: Restorable, at: { workdir: string; title: string; last_active: number }): Restorable {
  if (sameDir(r.workdir, at.workdir)) return { ...r, title: at.title || r.title };
  return {
    ...r, workdir: at.workdir, branch: "",
    worktree: sameDir(at.workdir, r.colorKey) ? null : at.workdir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || null,
    title: at.title || r.title,
    lastActivity: at.last_active ? at.last_active * 1000 : r.lastActivity,
  };
}

export function driftTarget(
  workdir: string, tool: string, input: unknown, cwd: unknown, roster: readonly Checkout[],
): Drift | null {
  const site = writeSite(tool, input, str(cwd));
  const d = site && checkoutDrift(workdir, site, roster);
  return d ? { ...d, via: "write" } : null;
}

// `cwd` first: Claude stating where the session's shell now stands (its transcript: filedAfterFollow).
// `runsIn` is the process's own folder on a tracked pane (Sess.home): a cwd there is no news.
export function driftUpdate(
  prev: Drift | null, workdir: string, tool: string, input: unknown, cwd: unknown,
  roster: readonly Checkout[], runsIn: string | null = null,
): Drift | null {
  const atHome = !!runsIn && typeof cwd === "string" && sameCheckout(runsIn, cwd, roster);
  const byCwd = !atHome && checkoutDrift(workdir, cwd, roster);
  if (byCwd) return { ...byCwd, via: "cwd" };
  // At home, `cwd` retires only a drift it reported; one naming no checkout says nothing.
  if (prev?.via === "cwd" && typeof cwd === "string" && checkoutOf(cwd, roster)) return null;

  const site = writeSite(tool, input, str(cwd));   // what sets a drift retires it, Bash arm too
  const byWrite = site && checkoutDrift(workdir, site, roster);
  if (byWrite) return { ...byWrite, via: "write" };
  if (!site) return prev;
  const home = checkoutOf(workdir, roster);
  const wrote = checkoutOf(site, roster);
  return home && wrote && wrote.path === home.path ? null : prev;   // a write home clears it
}
