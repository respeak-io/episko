// What the sidebar shows and in what order; pure over ./state, no DOM. `syncAttn` is the one
// function here that writes to a session. See test/grouping.test.ts.

import { basename } from "./format";
import { checkoutDir, sameCheckout, sameDir } from "./gitwatch";
import {
  bgWaiting, hasSessionState, isAgent, isExited, paneDir, providerSessionKey, ptyGone, statusKey,
  type ExtSession, type LiveSess, type Phase, type Restorable, type Sess, type WtHead,
} from "./types";
import { attnCleared, attnOrder } from "./attn";
import { inFleet } from "./fleetagent";
import { inLoose, LOOSE_LABEL } from "./loose";
import { groupOf, groupToken, type GroupDef } from "./projgroups";
import {
  accentFor, activeId, attnPrefs, backendLive, dormants, externals, FAVORITES, fleetDir, folderDirty, handoffs, looseDir, loosePlace,
  openReviews, projGroups, projOrder, railHold, removingWt, sessions, sortMode, wtGroup, worktreesByRepo,
} from "./state";
import type { OpenReview } from "./review";
import { taskPrefs } from "./tasks";
import { handoffBusy } from "./handoff";

// Dormants hang off the group, not a cluster: no live checkout to cluster by. `repoRoot` is set
// only on the groups `splitByWorktree` mints; the project is `repoRoot ?? path`, the folder `path`.
// `loose`: the "No project" group (./loose), which has no dashboard, menu, git or tasks.
export interface ProjGroup { name: string; path: string; accent: string; sessions: Sess[]; externals: ExtSession[]; dormants: Restorable[]; wtBranch?: string; repoRoot?: string; loose?: boolean }
// One project's sessions sharing a checkout dir, in first-appearance order of the sorted list.
export interface WtCluster { key: string; branch: string; isMain: boolean; sessions: Sess[]; externals: ExtSession[] }
// The checkout a pane belongs to. A shell inherits the stage's cwd, so any dir inside a known
// checkout resolves to it; an unplaceable folder stays its own key.
export function checkoutOf(s: Sess, fallback: string): string {
  const dir = paneDir(s) || fallback;
  return checkoutDir(dir, worktreesByRepo.get(s.colorKey) ?? []);
}

// The checkout a split shell runs in when it is not its anchor's, for the row to name: the rail
// files it under the anchor, and a command typed there still lands in this folder.
export function shellElsewhere(shell: Sess, anchor: Sess): WtCluster | null {
  const key = checkoutOf(shell, anchor.workdir);
  if (sameDir(key, checkoutOf(anchor, anchor.workdir))) return null;
  const head = worktreesByRepo.get(shell.colorKey)?.find((w) => sameDir(w.path, key));
  const isMain = sameDir(key, shell.colorKey);
  // The roster read HEAD; it beats a label cached at launch.
  const branch = head?.branch || shell.branch || (isMain ? "main" : basename(key));
  return { key, branch, isMain, sessions: [], externals: [] };
}

// `withEmpty` adds the roster's session-less checkouts, after the session-bearing ones. Sidebar
// body only: `splitByWorktree` must not promote an empty checkout to a project group.
export function clusterByWorktree(p: ProjGroup, withEmpty = false): WtCluster[] {
  const by = new Map<string, WtCluster>();
  const order: WtCluster[] = [];
  const bucket = (key: string, branch: string): WtCluster => {
    let c = by.get(key);
    if (!c) { c = { key, branch, isMain: key === p.path, sessions: [], externals: [] }; by.set(key, c); order.push(c); }
    else if (!c.branch && branch) c.branch = branch;
    return c;
  };
  // A split shell sits with its anchor, as on stage: drift re-points the session (`adoptCheckout`)
  // and nothing may `cd` the shell, so their folders can part. `shellElsewhere` names the gap.
  const byId = new Map(p.sessions.map((s) => [s.id, s]));
  for (const s of p.sessions) {
    const owner = (s.splitOf && byId.get(s.splitOf)) || s;
    bucket(checkoutOf(owner, p.path), owner.branch || owner.worktree || "").sessions.push(s);
  }
  // Through the roster like the sessions above: a terminal opened in a subfolder of a
  // checkout belongs to that checkout, not to a cluster of its own.
  for (const e of p.externals) {
    const roster = worktreesByRepo.get(e.repo_root || p.path) ?? [];
    bucket(checkoutDir(e.cwd || p.path, roster), e.branch || "").externals.push(e);
  }
  if (withEmpty) {
    const roster = worktreesByRepo.get(p.path) ?? [];
    // Main checkout only: a project pinned at a linked worktree must not sprout its siblings' rows.
    if (roster.some((w) => w.is_main && w.path === p.path)) {
      for (const w of roster) {
        if (!w.exists) continue; // deleted checkouts are the ⑃ dialog's business
        const c = bucket(w.path, w.branch);
        c.branch = w.branch || c.branch; // the roster read HEAD; it beats a session's cached label
      }
    }
  }
  for (const c of order) if (!c.branch) c.branch = c.isMain ? "main" : basename(c.key);
  return holdOrder(order, (c) => `c:${c.key}`);
}
// A removal closes the checkout's sessions BEFORE git touches anything, so a row filtered on
// liveness alone vanishes the instant you confirm it — no spinner, no sign, and the project
// reflows under the pointer. A pending removal keeps its row until the roster says it is gone.
export const clusterIsLive = (c: WtCluster): boolean =>
  c.sessions.length + c.externals.length > 0 || removingWt.has(c.key);
// Settings › Sidebar's "under their checkout": each shelved row joins the cluster its workdir
// resolves to; one whose checkout is no longer listed stays in `rest`, below the project.
export function placeDormants(p: ProjGroup, cl: WtCluster[]): { by: Map<string, Restorable[]>; rest: Restorable[] } {
  const keys = new Set(cl.map((c) => c.key));
  const roster = worktreesByRepo.get(p.path) ?? [];
  const by = new Map<string, Restorable[]>();
  const rest: Restorable[] = [];
  for (const d of p.dormants) {
    const k = checkoutDir(d.workdir || p.path, roster);
    if (keys.has(k)) by.set(k, [...(by.get(k) ?? []), d]);
    else rest.push(d);
  }
  return { by, rest };
}
// A project's shelved rows below its live ones: the newest stays, and from two earlier ones on the
// rest fold into one "N earlier sessions" row. `keep` (the row on stage) is never folded away.
export function foldPast<T extends { id: string; lastActivity: number }>(list: readonly T[], open: boolean, keep: string | null):
  { shown: T[]; hidden: number; earlier: number } {
  const earlier = list.length - 1;
  if (earlier < 2) return { shown: [...list], hidden: 0, earlier: 0 };
  if (open) return { shown: [...list], hidden: 0, earlier };
  const newest = list.reduce((a, b) => (b.lastActivity > a.lastActivity ? b : a));
  const shown = list.filter((d) => d === newest || d.id === keep);
  return { shown, hidden: list.length - shown.length, earlier };
}
// An open review's checkout: the one on its head branch, as `checkoutDir` in ./reviewui finds it.
// A fork's head names a branch of another repo, so a same-named local one is not it.
export function reviewCheckout(r: OpenReview): string | null {
  if (!r.head || !r.sameRepo) return null;
  return (worktreesByRepo.get(r.root) ?? []).find((w) => w.exists && w.branch === r.head)?.path ?? null;
}
// The open reviews whose rows go in `p`. In toplevel mode a worktree's own group takes its
// branch's review and the repo's root group every other; `list` is the groups on screen.
export function groupReviews(p: ProjGroup, list: readonly ProjGroup[]): OpenReview[] {
  const root = p.repoRoot ?? p.path;
  return openReviews.filter((r) => {
    if (r.root !== root) return false;
    const at = reviewCheckout(r);
    if (p.repoRoot) return at === p.path;
    return !at || !list.some((g) => g.repoRoot === root && g.path === at);
  });
}
// Like `placeDormants`: each review under its checkout's cluster, the rest below the project.
export function placeReviews(revs: OpenReview[], cl: WtCluster[]): { by: Map<string, OpenReview[]>; rest: OpenReview[] } {
  const keys = new Set(cl.map((c) => c.key));
  const by = new Map<string, OpenReview[]>();
  const rest: OpenReview[] = [];
  for (const r of revs) {
    const k = reviewCheckout(r);
    if (k && keys.has(k)) by.set(k, [...(by.get(k) ?? []), r]);
    else rest.push(r);
  }
  return { by, rest };
}
// toplevel mode: one group per worktree; the root checkout keeps the project's identity.
export function splitByWorktree(list: ProjGroup[], keep: readonly string[] = []): ProjGroup[] {
  const out: ProjGroup[] = [];
  for (const p of list) {
    const cl = clusterByWorktree(p);
    const wts = cl.filter((c) => !c.isMain);
    if (!wts.length) { out.push(p); continue; }
    const root = cl.find((c) => c.isMain);
    // Keep the root group only when it carries rows or is a favourite (a launch target).
    if (root || FAVORITES.some((f) => f.path === p.path) || handedFrom(p.path) || keep.includes(p.path)) out.push({ ...p, sessions: root?.sessions ?? [], externals: root?.externals ?? [] });
    // `repoRoot` is what the group was split out of; without it nothing downstream reaches the project.
    for (const c of wts) out.push({ name: p.name, path: c.key, accent: p.accent, sessions: c.sessions, externals: c.externals, dormants: [], wtBranch: c.branch, repoRoot: p.path });
  }
  return out;
}
// Every project known, unsorted and unsplit; the sidebar and the launch palette must both use it.
// The fleet session is no project: the header's search field is its door (docs/mcp.md § Fleet).
// Sessions in the home folder go to one "No project" group, at one end, while it holds any (./loose).
// It is matched by folder before name, so neither a project called that nor home's basename joins it.
export function allProjects(): ProjGroup[] {
  const isLoose = (dir: string) => inLoose(dir, looseDir);
  const list: ProjGroup[] = FAVORITES.filter((f) => !isLoose(f.path)).map((f) => ({ name: f.name, path: f.path, accent: accentFor(f.path), sessions: [], externals: [], dormants: [] }));
  const byName = new Map(list.map((p) => [p.name, p]));
  const byPath = new Map(list.map((p) => [p.path, p]));
  const fleet = (dir: string) => inFleet(dir, fleetDir);
  const loose: ProjGroup = { name: LOOSE_LABEL, path: looseDir, accent: accentFor(looseDir), sessions: [], externals: [], dormants: [], loose: true };
  for (const s of sessions.values()) {
    if (fleet(s.colorKey) && s.kind === "agent") continue;
    // A terminal opened beside the Fleet agent has no project either, and no other row.
    if (fleet(s.colorKey) || isLoose(s.workdir)) { loose.sessions.push(s); continue; }
    let p = byName.get(s.project) || byPath.get(s.colorKey);
    if (!p) { p = { name: s.project, path: s.colorKey, accent: accentFor(s.colorKey), sessions: [], externals: [], dormants: [] }; list.push(p); byName.set(s.project, p); byPath.set(s.colorKey, p); }
    p.sessions.push(s);
  }
  for (const e of externals) {
    const key = e.repo_root || e.cwd; // main worktree first, so all of a repo's worktrees land under it
    if (fleet(key)) continue;
    if (isLoose(e.cwd)) { loose.externals.push(e); continue; }
    let p = byPath.get(key);
    if (!p) { p = { name: basename(key), path: key, accent: accentFor(key), sessions: [], externals: [], dormants: [] }; list.push(p); byPath.set(key, p); byName.set(p.name, p); }
    p.externals.push(e);
  }
  for (const d of dormants) {
    if (fleet(d.colorKey)) continue;
    if (isLoose(d.workdir)) { loose.dormants.push(d); continue; }
    let p = byName.get(d.project) || byPath.get(d.colorKey);
    if (!p) { p = { name: d.project, path: d.colorKey, accent: accentFor(d.colorKey), sessions: [], externals: [], dormants: [] }; list.push(p); byName.set(d.project, p); byPath.set(d.colorKey, p); }
    p.dormants.push(d);
  }
  // A project whose only sessions were in the checkout being removed would otherwise leave
  // the rail mid-removal and come back when it finished, which reads as the app collapsing.
  for (const repo of removingWt.values()) {
    if (byPath.has(repo)) continue;
    const p = { name: basename(repo), path: repo, accent: accentFor(repo), sessions: [], externals: [], dormants: [] };
    list.push(p); byPath.set(repo, p); byName.set(p.name, p);
  }
  const out = list.filter((p) => !fleet(p.path));
  if (loose.sessions.length + loose.externals.length + loose.dormants.length) out.push(loose);
  return out;
}
/** The projects proper: what the fleet dashboard, Maintenance and the palette's Launch rows list. */
export const realProjects = (): ProjGroup[] => allProjects().filter((p) => !p.loose);
// At one end whatever the sort, since it is no project to rank: the last, or the first if Settings says so.
function looseAtEnd<T>(list: T[], isLoose: (t: T) => boolean): T[] {
  const loose = list.filter(isLoose), rest = list.filter((t) => !isLoose(t));
  return loosePlace === "top" ? [...loose, ...rest] : [...rest, ...loose];
}
/** What the rail draws: "No project" is left out when Settings hides it, except while a session in it asks you something. */
export const railProjects = (list: ProjGroup[]): ProjGroup[] =>
  loosePlace === "hidden" ? list.filter((p) => !p.loose || p.sessions.some((s) => s.attention)) : list;
/** A Fleet pane whose process is gone holds nothing: the next Fleet launch puts it away (./panes). */
export const fleetOver = (s: Sess): boolean => s.kind === "agent" && ptyGone(s) && inFleet(s.workdir, fleetDir);
// A live session must not be offered for restore: a second resume interleaves into its transcript.
// Three sources: our panes, `backendLive` (PTYs the backend held across a webview reload, #47,
// invisible as externals), and the externals.
export function dormantBusy(d: Restorable): boolean {
  for (const s of sessions.values()) {
    if (fleetOver(s)) continue;
    if (s.provider === d.provider && (s.resumeId === d.resumeId || s.id === d.id)) return true;
  }
  if (backendLive.has(providerSessionKey(d.provider, d.id))) return true;
  if (d.provider === "claude" && handoffBusy(handoffs, d.resumeId)) return true; // another machine owns it
  return d.provider === "claude" && externals.some((e) => e.session_id === d.resumeId);
}
// Backend PTYs to rebuild a pane for after a webview reload (#47). Agent panes only: a task's `run`
// did not survive and a shell is cheap to reopen. Runs before `loadDormants`, hence takes the roster.
export function orphanAdoptions(back: LiveSess[], roster: Restorable[]): { id: string; workdir: string; provider: string; meta: Restorable | null }[] {
  return back
    .filter((b) => b.kind === "agent" && !!b.provider && !sessions.has(b.id))
    .map((b) => ({ id: b.id, workdir: b.workdir, provider: b.provider!, meta: roster.find((r) => r?.id === b.id) ?? null }));
}
// The roster entry is the identity the pane was launched under and wins outright. Without one,
// `heads` places a worktree under its repo; a folder no repo claims stays its own project (fail closed).
export function adoptIdentity(workdir: string, meta: Restorable | null, heads: readonly WtHead[]): {
  project: string; colorKey: string; worktree: string | null; branch: string;
} {
  if (meta?.colorKey) {
    return {
      project: meta.project || basename(meta.colorKey) || "session",
      colorKey: meta.colorKey, worktree: meta.worktree, branch: meta.branch || "",
    };
  }
  // The pane's checkout, not its raw workdir; an unplaceable folder comes back untouched.
  const checkout = checkoutDir(workdir, heads);
  const root = heads.find((w) => w.is_main)?.path ?? checkout;
  const own = heads.find((w) => sameDir(w.path, checkout));
  return {
    project: basename(root) || "session",
    colorKey: root,
    // As `launchWorktree` (./panes) records it: null for the repo's own checkout, else the branch.
    worktree: sameDir(root, checkout) ? null : own?.branch || basename(checkout),
    branch: own?.branch || "",
  };
}
// A settled send keeps its "handed to" row after the shelved row that held its project went.
const handedFrom = (path: string) => handoffs.some((r) => r.dir === "out" && r.state === "done" && r.settled && r.colorKey === path);
/** `keep`: checkouts that hold a row nothing else here knows of, like an offer handed to this machine. */
export function projectList(keep: readonly string[] = []): ProjGroup[] {
  const list = allProjects();
  const extra = [...handoffs.filter((r) => r.colorKey && handedFrom(r.colorKey)).map((r) => r.colorKey!), ...keep];
  for (const key of extra) {
    // Home is the No project group or nothing: never a project row of its own.
    if (inLoose(key, looseDir) || list.some((p) => p.path === key)) continue;
    list.push({ name: basename(key), path: key, accent: accentFor(key), sessions: [], externals: [], dormants: [] });
  }
  // Sort sessions first so each split group inherits the order, then order the groups.
  const sessCmp = sortMode === "active" ? (a: Sess, b: Sess) => b.lastActivity - a.lastActivity
    : sortMode === "attention" ? (a: Sess, b: Sess) => urgencyRank(a) - urgencyRank(b) || a.phaseSince - b.phaseSince
    : null;
  if (sessCmp) for (const p of list) p.sessions.sort(sessCmp);
  if (railHold) for (const p of list) p.sessions = holdOrder(p.sessions, (s) => `s:${s.id}`);
  const groups = wtGroup === "toplevel" ? splitByWorktree(list, keep) : list;
  if (sortMode === "active") {
    groups.sort((a, b) => projActivity(b) - projActivity(a));
  } else if (sortMode === "attention") {
    groups.sort((a, b) => projUrgency(a) - projUrgency(b) || projWaitSince(a) - projWaitSince(b));
  } else {
    const rank = (path: string) => { const i = projOrder.indexOf(path); return i === -1 ? Number.MAX_SAFE_INTEGER : i; };
    groups.sort((a, b) => rank(a.path) - rank(b.path));
  }
  return looseAtEnd(holdOrder(groups, (p) => `p:${p.path}`), (p) => !!p.loose);
}

// While the pointer is on the rail, every row keeps the rank it was painted at: a re-sort there
// moves the row about to be clicked, and closing a session re-sorts its own checkout. Stable, so
// a row the hold never saw keeps its natural order, after the ones it did.
export function holdOrder<T>(list: T[], key: (t: T) => string, held: ReadonlyMap<string, number> | null = railHold): T[] {
  if (!held) return list;
  const rank = (t: T) => held.get(key(t)) ?? Number.MAX_SAFE_INTEGER;
  return [...list].sort((a, b) => rank(a) - rank(b));
}
// The hold for `list` as painted, taken with none in force. Prefixed, because one path can be a
// project row and a checkout row at once.
export function railRanks(list: ProjGroup[]): Map<string, number> {
  const ranks = new Map<string, number>();
  const put = (k: string) => { if (!ranks.has(k)) ranks.set(k, ranks.size); };
  for (const p of list) {
    put(`p:${p.path}`);
    for (const c of clusterByWorktree(p, true)) put(`c:${c.key}`);
    for (const s of p.sessions) put(`s:${s.id}`);
  }
  return ranks;
}

// Which rows the open dashboard (`root`) belongs to. In toplevel mode several rows open the same
// dashboard: the root row alone wears the mark, all checkouts only when no root row exists.
export function dashHeads(list: ProjGroup[], root: string | null): Set<string> {
  if (!root) return new Set();
  const own = list.filter((p) => (p.repoRoot ?? p.path) === root);
  const rootRow = own.find((p) => !p.repoRoot);
  return new Set((rootRow ? [rootRow] : own).map((p) => p.path));
}

// ---------- the user's named groups, folded into that list ----------
// ./projgroups owns the store and its rules; this is the one place that turns it into rows.

// `projects` is every project anywhere under the group, in display order (the summary and
// ⌘1–9 read it); `slots` is what is drawn directly inside it.
export type SidebarSlot =
  | { kind: "project"; project: ProjGroup }
  | { kind: "group"; group: GroupDef; slots: SidebarSlot[]; projects: ProjGroup[] };
type GroupSlot = Extract<SidebarSlot, { kind: "group" }>;

// `repoRoot` fallback: the user filed the repo, so every checkout of it answers with its group.
function foldIdOf(p: ProjGroup): string | null {
  if (p.loose) return null;
  return groupOf(projGroups, p.path) ?? (p.repoRoot ? groupOf(projGroups, p.repoRoot) : null);
}

// A group sits where its first member (at any depth) does under the active sort; no group order
// is persisted. An empty group stays, after its siblings: it is the drop target that refills it.
export function groupedProjects(list: ProjGroup[] = projectList()): SidebarSlot[] {
  const store = projGroups;
  if (!store.groups.length) return list.map((project) => ({ kind: "project" as const, project }));
  const top: SidebarSlot[] = [];
  const open = new Map<string, GroupSlot>();
  // Opens the group and, first, every group above it, so a parent lands before its child.
  const ensure = (g: GroupDef): GroupSlot => {
    const have = open.get(g.id);
    if (have) return have;
    const parent = g.parent ? store.groups.find((x) => x.id === g.parent) : undefined;
    const into = parent ? ensure(parent).slots : top;
    const slot: GroupSlot = { kind: "group", group: g, slots: [], projects: [] };
    open.set(g.id, slot);
    into.push(slot);
    return slot;
  };
  for (const project of list) {
    const gid = foldIdOf(project);
    const group = gid ? store.groups.find((g) => g.id === gid) : undefined;
    (group ? ensure(group).slots : top).push({ kind: "project", project });
  }
  for (const group of store.groups) ensure(group);
  const fill = (slot: GroupSlot): ProjGroup[] =>
    (slot.projects = slot.slots.flatMap((s) => (s.kind === "project" ? [s.project] : fill(s))));
  for (const s of top) if (s.kind === "group") fill(s);
  if (sortMode === "manual") placeByHand(top);
  return looseAtEnd(top, (s) => s.kind === "project" && !!s.project.loose);
}

// Manual sort only: a group dragged into place (its token in `projOrder`) stays there. The
// other sorts keep it floating with its members, so a group whose project needs you rises.
function placeByHand(slots: SidebarSlot[]) {
  const at = new Map<string, number>();
  projOrder.forEach((e, i) => { if (!at.has(e)) at.set(e, i); });
  const NONE = Number.MAX_SAFE_INTEGER;
  const rankOf = (p: ProjGroup) => at.get(p.path) ?? NONE;
  // Unplaced, a group still sits where its first member does, so a store from before reads the same.
  const rank = (s: SidebarSlot): number => s.kind === "project" ? rankOf(s.project)
    : at.get(groupToken(s.group.id)) ?? s.projects.reduce((m, p) => Math.min(m, rankOf(p)), NONE);
  const sortIn = (list: SidebarSlot[]) => {
    const keyed = list.map((s, i) => ({ s, i, k: rank(s) }));
    keyed.sort((a, b) => a.k - b.k || a.i - b.i);
    keyed.forEach(({ s }, i) => { list[i] = s; if (s.kind === "group") sortIn(s.slots); });
  };
  sortIn(slots);
  const refill = (slot: GroupSlot): ProjGroup[] =>
    (slot.projects = slot.slots.flatMap((s) => (s.kind === "project" ? [s.project] : refill(s))));
  for (const s of slots) if (s.kind === "group") refill(s);
}

// `dirty`/`urgent` are for the collapsed state: folding a group must not hide that something waits.
export interface GroupSummary { count: number; dirty: boolean; urgent: Sess | null }
export function groupSummary(projects: ProjGroup[]): GroupSummary {
  let count = 0, dirty = false, urgent: Sess | null = null;
  for (const p of projects) {
    count += p.sessions.length + p.externals.length;
    if (!dirty) dirty = p.sessions.some((s) => folderDirty(s.workdir)) || p.externals.some((e) => folderDirty(e.cwd));
    for (const s of p.sessions) {
      // `attnPending`, not `needsYou`: a fold must not go on flagging a turn you already read.
      if (!attnPending(s)) continue;
      if (!urgent || urgencyRank(s) < urgencyRank(urgent) || (urgencyRank(s) === urgencyRank(urgent) && s.phaseSince < urgent.phaseSince)) urgent = s;
    }
  }
  return { count, dirty, urgent };
}
// ---------- the stage's groups: run chains, agent groups and split shells ----------
// A `dependsOn` chain is one pane per step; folding them is presentational only. A maintenance
// session's panes (`Sess.group`) tile the same way and are never folded: they sit under their own
// projects. A session's split shells (⌘T, `Sess.splitOf`) share its stage, keyed by its own id.

// A chain or an agent group, never a split: a split's anchor is the member of nothing.
export const groupKey = (s: Sess): string | undefined => s.run?.groupId ?? s.group?.id;
// The group a pane is a member of, if any: that one, or the session it was split beside.
export const stageKeyOf = (s: Sess): string | undefined => groupKey(s) ?? s.splitOf;
export const inStageGroup = (s: Sess, gid: string): boolean => s.id === gid || stageKeyOf(s) === gid;
// In insertion order, which is launch order and the order the tiles stack in.
export function splitShells(anchorId: string, all: Iterable<Sess> = sessions.values()): Sess[] {
  const out: Sess[] = [];
  for (const s of all) if (s.splitOf === anchorId) out.push(s);
  return out;
}
// Tile order: launch order for a chain, ticked order for a session however its worktrees finish.
export function stageMembers(gid: string, all: Iterable<Sess> = sessions.values()): Sess[] {
  const rank = (s: Sess) => s.run?.startedAt ?? s.group?.n ?? 0;
  return [...all].filter((s) => groupKey(s) === gid).sort((a, b) => rank(a) - rank(b));
}
// A chain shows its failure, else its newest step. A session keeps the tile being read, so a
// late member never pulls the keyboard off it.
export function groupFocus(members: readonly Sess[], active: string | null): Sess | null {
  if (!members.length) return null;
  if (!members[0].run) return members.find((m) => m.id === active) ?? members[0];
  return members.find((m) => m.phase === "error")
    ?? members.reduce((a, b) => ((b.run?.startedAt ?? 0) > (a.run?.startedAt ?? 0) ? b : a));
}
// The first member takes the stage. A later one re-tiles only while a session holds it: leaving for
// a mirror keeps `stageGroup`, and a tile landing a moment later must never pull you back.
export const memberTakesStage = (first: boolean, gid: string, onStage: string | null, active: string | null): boolean =>
  first || (active !== null && onStage === gid);
// A tile's caption. A group's members need their project and their line: five panes all called
// "Claude Code" say nothing, and a REPL titles itself that until a first prompt gives it more.
export function paneCapName(s: Sess): string {
  if (s.run) return s.run.label;
  if (s.group) return `${s.project} · ${s.prompts.length && s.title ? s.title : s.group.what}`;
  return s.title || (s.kind === "shell" ? "shell" : s.provider ?? "pane");
}
// Whether an agent is at work in the checkout holding `path`, pane or external, over a repo's `heads`.
export function checkoutBusy(path: string, heads: readonly WtHead[], all: Iterable<Sess> = sessions.values(),
  exts: readonly ExtSession[] = externals): boolean {
  const here = (dir: string) => sameDir(dir, path) || sameCheckout(dir, path, heads);
  for (const s of all) if (isAgent(s) && !isExited(s) && !ptyGone(s) && here(paneDir(s))) return true;
  return exts.some((e) => here(e.cwd));
}
// Where ⌘T from `s` opens: beside it, or beside the session `s` itself is split from. A task
// is never an anchor (its pane is a run's output, not a workspace), nor an external pane (none).
export function splitAnchorFor(s: Sess | null | undefined): string | null {
  if (!s || s.external || s.kind === "task") return null;
  return s.splitOf ?? s.id;
}

export type RunItem =
  | { kind: "one"; s: Sess }
  | { kind: "group"; id: string; label: string; members: Sess[]; phase: Phase }
  | { kind: "split"; s: Sess; shells: Sess[] };

// In place: a group takes its first member's position, so `projectList`'s sort still decides;
// a split shell moves under its anchor. One whose anchor is not in this list stays a plain row.
export function foldRunGroups(list: Sess[]): RunItem[] {
  const here = new Set(list.map((s) => s.id));
  const shellsOf = new Map<string, Sess[]>();
  for (const s of list) {
    if (!s.splitOf || !here.has(s.splitOf)) continue;
    const l = shellsOf.get(s.splitOf) ?? [];
    l.push(s);
    shellsOf.set(s.splitOf, l);
  }
  const out: RunItem[] = [];
  const at = new Map<string, number>();   // groupId → index in `out`
  for (const s of list) {
    if (s.splitOf && here.has(s.splitOf)) continue;
    const shells = shellsOf.get(s.id);
    if (shells) { out.push({ kind: "split", s, shells }); continue; }
    const gid = s.kind === "task" ? s.run?.groupId : undefined;
    if (!gid) { out.push({ kind: "one", s }); continue; }
    const i = at.get(gid);
    if (i === undefined) {
      at.set(gid, out.length);
      out.push({ kind: "group", id: gid, label: s.run?.groupLabel || s.run?.label || "run", members: [s], phase: "idle" });
    } else {
      (out[i] as { members: Sess[] }).members.push(s);
    }
  }
  return out.map((it) => {
    if (it.kind !== "group") return it;
    if (it.members.length === 1) return { kind: "one" as const, s: it.members[0] };
    return { ...it, phase: groupPhase(it.members) };
  });
}

// Unlike `nextAfterClose`, this stays inside the run; next before previous because the grid reflows
// into the gap, so the tile that follows is the one to look at.
export function nextInGroup(members: Sess[], closingId: string): Sess | null {
  const i = members.findIndex((m) => m.id === closingId);
  if (i < 0) return null;
  return members[i + 1] ?? members[i - 1] ?? null;
}

// Worst-of, so one row answers "did my chain pass?" without expanding it.
export function groupPhase(members: Sess[]): Phase {
  const has = (p: Phase) => members.some((m) => m.phase === p);
  if (has("error")) return "error";
  if (has("working") || has("thinking")) return "working";
  if (has("idle")) return "working";      // queued behind a sequential dependency
  if (members.every((m) => m.phase === "ended")) return "ended";
  return "done";
}

// How much a session wants the user (lower = more urgent); shared by the attention sort and the reactor.
export function urgencyRank(s: Sess): number {
  // Neither reports a phase, so neither can be more urgent than "it is open".
  if (s.kind === "shell" || (isAgent(s) && !hasSessionState(s))) return 6;
  if (s.kind === "task") return s.phase === "error" ? 1 : 6;
  if (s.attention) return 0;         // blocking permission — Claude is waiting on you
  if (s.phase === "error") return 1;
  // A live fleet ranks with working: nothing is expected of you until its agents report back.
  if (bgWaiting(s)) return 3;
  if (s.phase === "done") return 2;  // your turn
  if (s.phase === "working" || s.phase === "thinking") return 3;
  if (s.phase === "idle") return 4;
  return 5;                          // ended
}
function projActivity(p: ProjGroup): number { return p.sessions.reduce((m, s) => Math.max(m, s.lastActivity), 0); }
function projUrgency(p: ProjGroup): number { return p.sessions.reduce((m, s) => Math.min(m, urgencyRank(s)), 99); }
function projWaitSince(p: ProjGroup): number { return p.sessions.reduce((m, s) => Math.min(m, s.phaseSince), Number.MAX_SAFE_INTEGER); }
// Flat sidebar order (⌘1–9): through `groupedProjects`, since a group moves its members.
export function orderedSessions(): Sess[] {
  return groupedProjects().flatMap((s) => (s.kind === "project" ? s.project.sessions : s.projects.flatMap((p) => p.sessions)));
}
// Sibling above, else below, else nearest in sidebar order. Call BEFORE `s` leaves the map.
export function nextAfterClose(s: Sess): Sess | null {
  const g = projectList().find((p) => p.sessions.includes(s));
  if (g) {
    const gi = g.sessions.indexOf(s);
    const sib = g.sessions[gi - 1] || g.sessions[gi + 1];
    if (sib) return sib;
  }
  const flat = orderedSessions();
  const fi = flat.indexOf(s);
  if (fi < 0) return null; // the Fleet agent has no row, so no neighbour: the home screen, not somebody's session
  return flat[fi + 1] || flat[fi - 1] || null;
}

// ---------- the "needs you" set ----------

// A failed task counts (a red build reaches you like a blocked session); a successful one does not.
export function needsYou(s: Sess): boolean {
  // With no hooks behind it nothing can say it is waiting; a guessed badge could never be cleared.
  if (s.kind === "shell" || (isAgent(s) && !hasSessionState(s))) return false;
  if (s.kind === "task") return taskPrefs.attention && s.phase === "error";
  if (s.attention) return true;
  // A background fan-out ends the turn, not the work: nothing is asked of you yet.
  if (bgWaiting(s)) return false;
  return s.phase === "done" || s.phase === "error";
}
// Stamps `Sess.attnAt` (./attn). ONE call site, at the top of `renderAllNow`: every event that
// can change the set already ends in `renderAll()`, so once per paint is complete. Idempotent.
export function syncAttn(now = Date.now()) {
  for (const s of sessions.values()) {
    const needy = needsYou(s);
    if (needy && !s.attnAt) s.attnAt = now;
    else if (!needy && s.attnAt) s.attnAt = 0;
  }
}
// The needs-you set minus what you have already been to. Must stay separate from `needsYou`,
// the raw fact `syncAttn` asks: folded in, the two would flip each other's stamp every paint.
export function attnPending(s: Sess): boolean {
  return needsYou(s) && !attnCleared(s, attnPrefs, s.id === activeId);
}
// Urgency stays the primary key over ./attn's order: the badge takes its wording from `list[0]`.
export function needsYouSessions(): Sess[] {
  const wait = attnOrder(attnPrefs);
  return [...sessions.values()].filter(attnPending).sort((a, b) => urgencyRank(a) - urgencyRank(b) || wait(a, b));
}

// ---------- the fleet session's dot on the header's search field ----------

// A pane whose PTY is gone (or never spawned) is no fleet session to focus or type into.
export const fleetSession = (): Sess | undefined => [...sessions.values()].find((x) => x.kind === "agent" && !ptyGone(x) && inFleet(x.workdir, fleetDir));
/** The fleet's newest shelved conversation (a quit shelves it), which the door picks back up before starting anew. */
export const fleetDormant = (): Restorable | undefined =>
  dormants.filter((d) => inFleet(d.workdir, fleetDir) && !dormantBusy(d)).sort((a, b) => b.lastActivity - a.lastActivity)[0];
export type FleetDot = "" | "done" | "working" | "waiting";
/** Most urgent first: a proposal or the fleet session waiting on you, the fleet session at work, then
 *  a turn anywhere that ended after `since` (the palette's last open) and that you have not been to. */
export function fleetDot(proposal: boolean, since: number, now = Date.now()): FleetDot {
  const f = fleetSession();
  if (proposal || (f && (f.attention || (f.phase === "error" && attnPending(f))))) return "waiting";
  const k = f ? statusKey(f, now) : "";
  if (k === "working" || k === "thinking" || k === "background") return "working";
  for (const s of sessions.values()) if (s.attnAt > since && attnPending(s) && reactorState(s) === "done") return "done";
  return "";
}
export function reactorState(s: Sess): "attention" | "error" | "done" { return s.attention ? "attention" : s.phase === "error" ? "error" : "done"; }
export function reactorLabel(dom: "attention" | "error" | "done", n: number): string {
  if (dom === "attention") return `${n} need${n === 1 ? "s" : ""} you`;
  if (dom === "error") return `${n} error${n === 1 ? "" : "s"}`;
  return `${n} your turn`;
}
