import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  canShelve, CLAUDE_CLI, isExited, midFlight, ptyGone, midWork, ORPHAN_DEAD_MS, paneDir, pickAgent, resumeAgent, type Agent,
  type AgentCli, type ExtSession, type Restorable, type Sess, type WtHead,
} from "../src/types";
import { store } from "./localstorage"; // must precede the subject imports
import {
  accentFor, colorOverrides, dirtyByFolder, sessions, setActiveId, setAttnPrefs,
  setBackendLive, setDormants, setFleetDir, setHandoffs, setLooseDir, setLoosePlace,
  setExternals, setFavorites, setOpenReviews, setProjGroups, setProjOrder, setRailHold, setSortMode, setWtGroup,
  worktreesByRepo,
} from "../src/state";
import type { OpenReview } from "../src/review";
import { ATTN_DEFAULTS } from "../src/attn";
import {
  adoptIdentity,
  allProjects, attnPending, checkoutOf, clusterByWorktree, clusterIsLive, dashHeads, dormantBusy,
  checkoutBusy, foldRunGroups, groupFocus, groupKey, holdOrder, inStageGroup, memberTakesStage, paneCapName, railProjects, railRanks, splitAnchorFor, splitShells,
  stageKeyOf, stageMembers,
  fleetDormant, fleetDot, fleetSession, groupedProjects, groupPhase, groupSummary, needsYou, needsYouSessions,
  foldPast, nextAfterClose, nextInGroup, orderedSessions, orphanAdoptions, placeDormants, placeReviews, projectList, realProjects,
  groupReviews, reactorLabel, reactorState, reviewCheckout, shellElsewhere, splitByWorktree, syncAttn, urgencyRank,
  type ProjGroup, type SidebarSlot,
} from "../src/grouping";
import { NO_GROUPS } from "../src/projgroups";
import { taskPrefs } from "../src/tasks";

const NOW_MS = 1800000000000; // 2027-01-15T08:00:00Z

// A Sess as newSession() builds one, minus the DOM/xterm handles nothing here reads.
function sess(o: Partial<Sess> = {}): Sess {
  const explicitKind = o.kind;
  return {
    id: "sid", project: "epi", accent: "#fff", workdir: "/w/epi", colorKey: "/w/epi",
    resumeId: "sid", branch: "main", worktree: null, title: "",
    phase: "idle", phaseSince: 0, attnAt: 0, seenAt: 0, lastActivity: 0, attention: null,
    pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null,
    git: null, res: null, lastEvent: "", activity: [], prompts: [], files: [], tally: {},
    kind: "agent",
    provider: explicitKind === undefined ? "claude" : explicitKind === "agent" ? "codex" : null,
    capabilities: explicitKind === undefined ? [...CLAUDE_CLI.capabilities] : [],
    external: false, ...o,
  } as Sess;
}
// A session with a background fan-out up: `total` agents launched, `done` of them landed.
// Built by hand rather than through applyHook, which this suite does not import.
const agentsUp = (n: number, orphanedAt = 0): Map<string, Agent> =>
  new Map(Array.from({ length: n }, (_, i) => [`a${i}${orphanedAt}`, { type: "Explore", since: 0, orphanedAt }]));
const fleet = (total: number, done: number): Partial<Sess> => ({
  agents: agentsUp(total - done),
  fanout: { name: "wf", detail: "", phases: [], since: 0, started: total, done, lastAt: Date.now() },
});
// Sessions reach grouping through the state map, in insertion order.
function open(...list: Sess[]): Sess[] { for (const s of list) sessions.set(s.id, s); return list; }
const ext = (o: Partial<ExtSession> = {}): ExtSession =>
  ({ pid: 1, session_id: "e1", cwd: "/w/epi", name: "epi", status: "idle", version: "2.1", ...o });
const dorm = (o: Partial<Restorable> = {}): Restorable =>
  ({ id: "d1", resumeId: "d1", provider: "claude", project: "epi", workdir: "/w/epi", colorKey: "/w/epi",
     worktree: null, branch: "main", title: "", lastActivity: 0, ...o });
// A ProjGroup as allProjects() builds one, for the two functions that take one.
const grp = (o: Partial<ProjGroup> = {}): ProjGroup =>
  ({ name: "epi", path: "/w/epi", accent: "#fff", sessions: [], externals: [], dormants: [], ...o });
const names = (l: ProjGroup[]) => l.map((p) => p.path);
const ids = (l: Sess[]) => l.map((s) => s.id);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  sessions.clear();
  setExternals([]); setDormants([]); setFavorites([]); setProjOrder([]);
  setBackendLive(new Set()); setHandoffs([]); setOpenReviews([]);
  setSortMode("manual"); setWtGroup("off"); setProjGroups(NO_GROUPS);
  setRailHold(null);
  worktreesByRepo.clear();
  dirtyByFolder.clear();
  for (const k of Object.keys(colorOverrides)) delete colorOverrides[k];
  taskPrefs.attention = true; // needsYou reads it; restore the shipped default
  setAttnPrefs(ATTN_DEFAULTS); // ditto for the reactor's queue (./attn)
  setActiveId(null);
  setFleetDir("");
  setLooseDir("");
  store.clear();
});
afterEach(() => { vi.useRealTimers(); });

describe("clusterByWorktree — one cluster per checkout dir", () => {
  it("buckets sessions by workdir, in first-appearance order", () => {
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/wt-b", branch: "b" }),
      sess({ id: "b", workdir: "/w/epi", branch: "main" }),
      sess({ id: "c", workdir: "/w/wt-b", branch: "b" }),
    ] });
    const cl = clusterByWorktree(p);
    expect(cl.map((c) => c.key)).toEqual(["/w/wt-b", "/w/epi"]); // order follows the sorted session list
    expect(ids(cl[0].sessions)).toEqual(["a", "c"]);
    expect(ids(cl[1].sessions)).toEqual(["b"]);
  });
  // A task's `workdir` is where the task runs, and VS Code tasks routinely declare a subfolder
  // (`options.cwd`); keyed on that, one chain splits into a header per subfolder and never folds.
  it("clusters a task pane by its checkout, not by the subfolder it runs in", () => {
    const wt = "/w/wt-feat";
    const p = grp({ sessions: [
      sess({ id: "agent", workdir: wt, branch: "feat" }),
      taskSess("fe", { workdir: wt + "/01_frontend", branch: "feat" }, { root: wt, groupId: "g1", groupLabel: "Dev" }),
      taskSess("be", { workdir: wt + "/02_backend", branch: "feat" }, { root: wt, groupId: "g1", groupLabel: "Dev" }),
    ] });
    const cl = clusterByWorktree(p);
    expect(cl.map((c) => c.key)).toEqual([wt]);
    expect(ids(cl[0].sessions)).toEqual(["agent", "fe", "be"]);
    // And therefore the two run panes can actually fold into one row.
    const items = foldRunGroups(cl[0].sessions);
    expect(items.map((i) => (i.kind === "group" ? "GROUP" : i.s.id))).toEqual(["agent", "GROUP"]);
  });
  it("falls back to a task pane's workdir when it has no discovery root", () => {
    const p = grp({ sessions: [taskSess("t", { workdir: "/w/other" }, { root: "" })] });
    expect(clusterByWorktree(p).map((c) => c.key)).toEqual(["/w/other"]);
  });
  // `❯ Terminal` opens a shell in `activeCwd()`, so one opened over a task pane starts in that task's
  // subfolder with no `run.root` to unwrap; only the roster can place it. Spelled as Windows delivers it:
  // the checkout in backslashes, the declared cwd's forward slashes pasted on by `${workspaceFolder}`.
  it("clusters a shell started in a subfolder by its checkout", () => {
    const repo = "E:\\w\\epi", wt = "E:\\w\\wt-feat";
    worktreesByRepo.set(repo, [
      { path: repo, branch: "main", is_main: true, exists: true },
      { path: wt, branch: "feat", is_main: false, exists: true },
    ]);
    const p = grp({ path: repo, sessions: [
      sess({ id: "agent", workdir: wt, colorKey: repo, branch: "feat" }),
      sess({ id: "sh", kind: "shell", colorKey: repo, branch: "feat",
             workdir: wt + "/00_scripts/clone_db_locally" }),
    ] });
    const cl = clusterByWorktree(p);
    expect(cl.map((c) => c.key)).toEqual([wt]);
    expect(ids(cl[0].sessions)).toEqual(["agent", "sh"]);
  });
  // Drift re-points the session and cannot move the shell, so filing each by its own folder split
  // a pair in the rail that the stage still tiled together.
  describe("a split shell whose anchor drifted to another checkout", () => {
    const repo = "/w/epi", old = "/w/wt-old", moved = "/w/wt-new";
    const agent = () => sess({ id: "agent", workdir: moved, colorKey: repo, branch: "deploy" });
    const shell = (splitOf = "agent") => sess({ id: "sh", kind: "shell", workdir: old, colorKey: repo, branch: "fix", splitOf });
    beforeEach(() => {
      worktreesByRepo.set(repo, [
        { path: repo, branch: "main", is_main: true, exists: true },
        { path: old, branch: "fix", is_main: false, exists: true },
        { path: moved, branch: "deploy", is_main: false, exists: true },
      ]);
    });
    it("stays in its anchor's cluster, and so still folds under its row", () => {
      const cl = clusterByWorktree(grp({ path: repo, sessions: [agent(), shell()] }));
      expect(cl.map((c) => c.key)).toEqual([moved]);
      expect(ids(cl[0].sessions)).toEqual(["agent", "sh"]);
      expect(foldRunGroups(cl[0].sessions).map((i) => i.kind)).toEqual(["split"]);
    });
    it("takes the cluster's label from the anchor when a sort lists the shell first", () => {
      const cl = clusterByWorktree(grp({ path: repo, sessions: [shell(), agent()] }));
      expect(cl).toHaveLength(1);
      expect(cl[0]).toMatchObject({ key: moved, branch: "deploy" });
    });
    it("leaves the checkout it runs in vacant, for the peek to offer", () => {
      const cl = clusterByWorktree(grp({ path: repo, sessions: [agent(), shell()] }), true);
      const left = cl.find((c) => c.key === old)!;
      expect(left.sessions).toEqual([]);
      expect(clusterIsLive(left)).toBe(false);
    });
    it("files itself by its own folder once no anchor is in the list", () => {
      const cl = clusterByWorktree(grp({ path: repo, sessions: [agent(), shell("gone")] }));
      expect(cl.map((c) => c.key)).toEqual([moved, old]);
    });
  });
  // `isMain` compares the key against the project path, spelled as the user picked it, while the
  // roster has been through `norm_path`; only a path inside a checkout takes the roster's spelling.
  it("keeps the group's own spelling of a checkout the roster spells differently", () => {
    const repo = "E:\\w\\epi";
    worktreesByRepo.set(repo, [{ path: "E:/w/epi", branch: "main", is_main: true, exists: true }]);
    const p = grp({ path: repo, sessions: [sess({ id: "a", workdir: repo, colorKey: repo })] });
    expect(clusterByWorktree(p)[0]).toMatchObject({ key: repo, isMain: true });
  });
  it("leaves a folder the roster cannot place as its own cluster", () => {
    worktreesByRepo.set("/w/epi", [{ path: "/w/epi", branch: "main", is_main: true, exists: true }]);
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/epi" }),
      sess({ id: "b", kind: "shell", workdir: "/tmp/scratch" }),
    ] });
    expect(clusterByWorktree(p).map((c) => c.key)).toEqual(["/w/epi", "/tmp/scratch"]);
  });
  // An external terminal is listed by its raw cwd; `❯ Terminal` in an iTerm window opened
  // over a subfolder used to mint a cluster of its own beside the checkout it is in.
  it("clusters an external started in a subfolder by its checkout too", () => {
    const repo = "/w/epi", wt = "/w/wt-feat";
    worktreesByRepo.set(repo, [
      { path: repo, branch: "main", is_main: true, exists: true },
      { path: wt, branch: "feat", is_main: false, exists: true },
    ]);
    const p = grp({ path: repo,
      sessions: [sess({ id: "agent", workdir: wt, colorKey: repo, branch: "feat" })],
      externals: [ext({ session_id: "x", cwd: wt + "/src/deep", repo_root: repo, branch: "feat" })] });
    const cl = clusterByWorktree(p);
    expect(cl.map((c) => c.key)).toEqual([wt]);
    expect(cl[0].externals).toHaveLength(1);
  });
  it("marks only the cluster at the project path as main", () => {
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/epi" }), sess({ id: "b", workdir: "/w/wt" })] });
    expect(clusterByWorktree(p).map((c) => c.isMain)).toEqual([true, false]);
  });
  it("treats a session with no workdir as the root checkout", () => {
    const p = grp({ sessions: [sess({ id: "a", workdir: "" })] });
    expect(clusterByWorktree(p)[0]).toMatchObject({ key: "/w/epi", isMain: true });
  });
  it("falls back to s.worktree when the live branch hasn't arrived yet", () => {
    // branch is filled from git after launch; worktree is what we launched with.
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/wt", branch: "", worktree: "feature" })] });
    expect(clusterByWorktree(p)[0].branch).toBe("feature");
  });
  it("backfills a cluster's branch from a later session that knows it", () => {
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/wt", branch: "", worktree: null }),
      sess({ id: "b", workdir: "/w/wt", branch: "feature" }),
    ] });
    expect(clusterByWorktree(p)[0].branch).toBe("feature");
  });
  it("does not let a later session rename a cluster that already has a branch", () => {
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/wt", branch: "feature" }),
      sess({ id: "b", workdir: "/w/wt", branch: "something-else" }),
    ] });
    expect(clusterByWorktree(p)[0].branch).toBe("feature");
  });
  it("labels an unbranded root cluster 'main' and any other by its folder", () => {
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/epi", branch: "", worktree: null }),
      sess({ id: "b", workdir: "/w/wt-x", branch: "", worktree: null }),
    ] });
    expect(clusterByWorktree(p).map((c) => c.branch)).toEqual(["main", "wt-x"]);
  });
  it("clusters externals alongside the sessions sharing their checkout", () => {
    const p = grp({
      sessions: [sess({ id: "a", workdir: "/w/wt", branch: "feature" })],
      externals: [ext({ session_id: "e1", cwd: "/w/wt" }), ext({ session_id: "e2", cwd: "/w/epi" })],
    });
    const cl = clusterByWorktree(p);
    expect(cl).toHaveLength(2);
    expect(cl[0]).toMatchObject({ key: "/w/wt" });
    expect(cl[0].externals.map((e) => e.session_id)).toEqual(["e1"]);
    expect(cl[1]).toMatchObject({ key: "/w/epi", isMain: true });
    expect(cl[1].externals.map((e) => e.session_id)).toEqual(["e2"]);
  });
  it("takes a cluster's branch from an external when no session carries one", () => {
    const p = grp({ externals: [ext({ cwd: "/w/wt", branch: "feature" })] });
    expect(clusterByWorktree(p)[0].branch).toBe("feature");
  });
});

// The line the sidebar draws: live clusters are rows, the rest are peek rows that
// only appear while the pointer rests on the project (./peek, ./sidebarview).
describe("clusterIsLive", () => {
  it("counts a checkout with an Episko session as live", () => {
    const p = grp({ sessions: [sess({ workdir: "/w/epi" })] });
    expect(clusterByWorktree(p).map(clusterIsLive)).toEqual([true]);
  });
  it("counts an EXTERNAL session as live too — a colleague's pane still holds the row", () => {
    const p = grp({ externals: [ext({ cwd: "/w/wt" })] });
    expect(clusterByWorktree(p).map(clusterIsLive)).toEqual([true]);
  });
  it("is false for a roster checkout nobody has started anything in", () => {
    worktreesByRepo.set("/w/epi", [
      { path: "/w/epi", branch: "main", is_main: true, exists: true },
      { path: "/w/wt-x", branch: "feat/x", is_main: false, exists: true },
    ]);
    const p = grp({ sessions: [sess({ workdir: "/w/epi" })] });
    const cl = clusterByWorktree(p, true);
    expect(cl.map((c) => [c.key, clusterIsLive(c)])).toEqual([["/w/epi", true], ["/w/wt-x", false]]);
  });
});

// Checkouts on disk with nothing running in them: off unless asked for, since only the sidebar
// body wants them and splitByWorktree must not get them.
describe("placeDormants — shelved rows under their checkout", () => {
  const roster = () => worktreesByRepo.set("/w/epi", [
    { path: "/w/epi", branch: "main", is_main: true, exists: true },
    { path: "/w/wt-x", branch: "feat/x", is_main: false, exists: true },
  ]);
  it("files each shelved session under the checkout its workdir is in, subfolders included", () => {
    roster();
    const p = grp({ dormants: [dorm({ id: "a", workdir: "/w/wt-x/src" }), dorm({ id: "b" })] });
    const { by, rest } = placeDormants(p, clusterByWorktree(p, true));
    expect(by.get("/w/wt-x")!.map((d) => d.id)).toEqual(["a"]);
    expect(by.get("/w/epi")!.map((d) => d.id)).toEqual(["b"]);
    expect(rest).toEqual([]);
  });
  it("keeps one whose checkout is no longer listed below the project", () => {
    roster();
    const p = grp({ dormants: [dorm({ id: "gone", workdir: "/w/wt-removed" })] });
    const { by, rest } = placeDormants(p, clusterByWorktree(p, true));
    expect(by.size).toBe(0);
    expect(rest.map((d) => d.id)).toEqual(["gone"]);
  });
});

describe("open reviews — a row under the checkout of the PR's branch", () => {
  const rev = (o: Partial<OpenReview> = {}): OpenReview => ({
    root: "/w/epi", name: "epi", number: 7, title: "t", head: "feat/x", sameRepo: true, state: "OPEN", draft: false, pending: 0, ...o,
  });
  const roster = () => worktreesByRepo.set("/w/epi", [
    { path: "/w/epi", branch: "main", is_main: true, exists: true },
    { path: "/w/wt-x", branch: "feat/x", is_main: false, exists: true },
    { path: "/w/wt-gone", branch: "feat/gone", is_main: false, exists: false },
  ]);
  beforeEach(roster);

  it("finds the checkout on the head branch, and none before the page has read it", () => {
    expect(reviewCheckout(rev())).toBe("/w/wt-x");
    expect(reviewCheckout(rev({ head: "" }))).toBeNull();
    expect(reviewCheckout(rev({ head: "feat/elsewhere" }))).toBeNull();
    expect(reviewCheckout(rev({ head: "feat/gone" }))).toBeNull(); // a deleted folder holds nothing
  });

  it("never files a fork's PR under a local branch that merely shares its name", () => {
    expect(reviewCheckout(rev({ head: "main", sameRepo: false }))).toBeNull();
  });

  it("places each under its cluster and keeps the rest below the project", () => {
    const p = grp();
    const { by, rest } = placeReviews([rev(), rev({ number: 8, head: "" })], clusterByWorktree(p, true));
    expect(by.get("/w/wt-x")!.map((r) => r.number)).toEqual([7]);
    expect(rest.map((r) => r.number)).toEqual([8]);
  });

  it("gives a group only its own repo's reviews", () => {
    setOpenReviews([rev(), rev({ root: "/w/other", number: 9 })]);
    expect(groupReviews(grp(), [grp()]).map((r) => r.number)).toEqual([7]);
  });

  it("in toplevel mode, hands a review to its worktree's own group when one is on screen", () => {
    setOpenReviews([rev(), rev({ number: 8, head: "main" })]);
    const root = grp(), wt = grp({ path: "/w/wt-x", repoRoot: "/w/epi", wtBranch: "feat/x" });
    expect(groupReviews(wt, [root, wt]).map((r) => r.number)).toEqual([7]);
    expect(groupReviews(root, [root, wt]).map((r) => r.number)).toEqual([8]);
    // No group for that worktree (nothing runs there): the root group draws it instead.
    expect(groupReviews(root, [root]).map((r) => r.number)).toEqual([7, 8]);
  });

  it("keeps a project with nothing but a review on the rail", () => {
    expect(names(projectList(["/w/epi"]))).toEqual(["/w/epi"]);
  });
});

describe("clusterByWorktree — session-less checkouts from the worktree roster", () => {
  const roster = (l: WtHead[]) => { worktreesByRepo.set("/w/epi", l); };
  const main = (o: Partial<WtHead> = {}): WtHead =>
    ({ path: "/w/epi", branch: "main", is_main: true, exists: true, ...o });
  const linked = (o: Partial<WtHead> = {}): WtHead =>
    ({ path: "/w/wt-x", branch: "feat/x", is_main: false, exists: true, ...o });

  it("ignores the roster entirely unless withEmpty is asked for", () => {
    roster([main(), linked()]);
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/epi" })] });
    expect(clusterByWorktree(p).map((c) => c.key)).toEqual(["/w/epi"]);
  });
  it("adds a checkout with no session, after the ones that have sessions", () => {
    roster([main(), linked()]);
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/epi" })] });
    const cl = clusterByWorktree(p, true);
    expect(cl.map((c) => c.key)).toEqual(["/w/epi", "/w/wt-x"]);
    expect(cl[1]).toMatchObject({ branch: "feat/x", isMain: false });
    expect(cl[1].sessions).toEqual([]);
    expect(cl[1].externals).toEqual([]);
  });
  it("does not duplicate a checkout that already has a session", () => {
    roster([main(), linked()]);
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/epi" }),
      sess({ id: "b", workdir: "/w/wt-x", branch: "feat/x" }),
    ] });
    const cl = clusterByWorktree(p, true);
    expect(cl.map((c) => c.key)).toEqual(["/w/epi", "/w/wt-x"]);
    expect(ids(cl[1].sessions)).toEqual(["b"]);
  });
  it("prefers the roster's branch over a session's cached one — it read HEAD directly", () => {
    roster([main(), linked({ branch: "renamed" })]);
    const p = grp({ sessions: [sess({ id: "b", workdir: "/w/wt-x", branch: "stale" })] });
    expect(clusterByWorktree(p, true).find((c) => c.key === "/w/wt-x")!.branch).toBe("renamed");
  });
  it("skips a registered checkout whose folder is gone — that is git bookkeeping", () => {
    roster([main(), linked({ exists: false })]);
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/epi" })] });
    expect(clusterByWorktree(p, true).map((c) => c.key)).toEqual(["/w/epi"]);
  });
  // A project pinned at a linked worktree resolves to the same repo; folding the roster in there
  // would sprout a row for the main checkout and every sibling, redefining what the group means.
  it("leaves a group alone when it is not the repo's main checkout", () => {
    worktreesByRepo.set("/w/wt-x", [main(), linked()]);
    const p = grp({ path: "/w/wt-x", sessions: [sess({ id: "b", workdir: "/w/wt-x" })] });
    expect(clusterByWorktree(p, true).map((c) => c.key)).toEqual(["/w/wt-x"]);
  });
  it("adds nothing when the repo has no roster yet", () => {
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/epi" })] });
    expect(clusterByWorktree(p, true).map((c) => c.key)).toEqual(["/w/epi"]);
  });
  it("gives a project with NOTHING running every checkout it has", () => {
    // Both checkouts are vacant here, which is what the peek exists to reveal; `refreshWorktrees`
    // must build the roster for an idle repo too, or `peekBody` gets zero clusters.
    roster([main(), linked()]);
    const cl = clusterByWorktree(grp({ sessions: [] }), true);
    expect(cl.map((c) => c.key)).toEqual(["/w/epi", "/w/wt-x"]);
    expect(cl.every((c) => !clusterIsLive(c))).toBe(true);
    // the main checkout keeps its identity so the sidebar gives it the ⌂ glyph rather than a branch's
    expect(cl[0].isMain).toBe(true);
  });
});

describe("shellElsewhere — the checkout a split shell was left in", () => {
  const repo = "/w/epi", old = "/w/wt-old", moved = "/w/wt-new";
  const agent = sess({ id: "agent", workdir: moved, colorKey: repo, branch: "deploy" });
  const shell = (workdir: string, branch = "") => sess({ id: "sh", kind: "shell", workdir, colorKey: repo, branch, splitOf: "agent" });
  beforeEach(() => {
    worktreesByRepo.set(repo, [
      { path: repo, branch: "main", is_main: true, exists: true },
      { path: old, branch: "fix", is_main: false, exists: true },
      { path: moved, branch: "deploy", is_main: false, exists: true },
    ]);
  });
  it("is null while the shell shares its anchor's checkout, subfolder included", () => {
    expect(shellElsewhere(shell(moved), agent)).toBeNull();
    expect(shellElsewhere(shell(moved + "/src/deep"), agent)).toBeNull();
  });
  it("names the checkout, the roster's branch beating the one cached at launch", () => {
    expect(shellElsewhere(shell(old, "stale"), agent)).toMatchObject({ key: old, branch: "fix", isMain: false });
  });
  it("marks the repo's own checkout as main, so the chip wears ⌂", () => {
    expect(shellElsewhere(shell(repo), agent)).toMatchObject({ key: repo, branch: "main", isMain: true });
  });
  it("falls back to the cached branch, then the folder, off the roster", () => {
    expect(shellElsewhere(shell("/tmp/scratch", "wip"), agent)?.branch).toBe("wip");
    expect(shellElsewhere(shell("/tmp/scratch"), agent)?.branch).toBe("scratch");
  });
});

describe("splitByWorktree — toplevel mode explodes a multi-checkout project", () => {
  it("keeps a drifted session and its split shell in one group", () => {
    const p = grp({ sessions: [
      sess({ id: "agent", workdir: "/w/wt", branch: "feature" }),
      sess({ id: "sh", kind: "shell", workdir: "/w/epi", branch: "main", splitOf: "agent" }),
    ] });
    const out = splitByWorktree([p]);
    expect(names(out)).toEqual(["/w/wt"]);
    expect(ids(out[0].sessions)).toEqual(["agent", "sh"]);
  });
  it("passes a single-checkout project through untouched", () => {
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/epi" })] });
    const out = splitByWorktree([p]);
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(p); // the same object, not a rebuilt copy
  });
  it("splits root and worktree into separate groups, keyed by checkout dir", () => {
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/epi", branch: "main" }),
      sess({ id: "b", workdir: "/w/wt", branch: "feature" }),
    ] });
    const out = splitByWorktree([p]);
    expect(names(out)).toEqual(["/w/epi", "/w/wt"]);
    expect(ids(out[0].sessions)).toEqual(["a"]);
    expect(ids(out[1].sessions)).toEqual(["b"]);
    expect(out[0].wtBranch).toBeUndefined();      // the root keeps the project's identity
    expect(out[1]).toMatchObject({ name: "epi", accent: "#fff", wtBranch: "feature" });
  });
  it("carries the repo root onto every worktree group, and onto no other", () => {
    // The project header opens `repoRoot ?? path`; without it a worktree's dashboard is keyed by its
    // checkout dir, where `histProject` has regrafted every history row onto the repo root instead.
    const p = grp({ sessions: [
      sess({ id: "a", workdir: "/w/epi", branch: "main" }),
      sess({ id: "b", workdir: "/w/wt", branch: "feature" }),
    ] });
    const out = splitByWorktree([p]);
    expect(out[0].repoRoot).toBeUndefined();   // the root group IS the project
    expect(out[1].repoRoot).toBe("/w/epi");
  });
  it("leaves an unsplit project without a repoRoot, so `repoRoot ?? path` is its own path", () => {
    const p = grp({ sessions: [sess({ id: "a", workdir: "/w/epi" })] });
    expect(splitByWorktree([p])[0].repoRoot).toBeUndefined();
  });
  it("drops the phantom root of a worktree-only repo", () => {
    const p = grp({ sessions: [sess({ id: "b", workdir: "/w/wt", branch: "feature" })] });
    expect(names(splitByWorktree([p]))).toEqual(["/w/wt"]);
  });
  it("keeps an empty root when the project is a favourite — it is a launch target", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    const p = grp({ sessions: [sess({ id: "b", workdir: "/w/wt", branch: "feature" })] });
    const out = splitByWorktree([p]);
    expect(names(out)).toEqual(["/w/epi", "/w/wt"]);
    expect(out[0].sessions).toEqual([]);
  });
  it("leaves dormant rows on the root group, never on a worktree group", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    const p = grp({
      sessions: [sess({ id: "b", workdir: "/w/wt", branch: "feature" })],
      dormants: [dorm({ id: "d1" })],
    });
    const out = splitByWorktree([p]);
    expect(out[0].dormants.map((d) => d.id)).toEqual(["d1"]);
    expect(out[1].dormants).toEqual([]);
  });
  it("moves each cluster's externals onto its own group", () => {
    const p = grp({
      sessions: [sess({ id: "a", workdir: "/w/epi" }), sess({ id: "b", workdir: "/w/wt", branch: "feature" })],
      externals: [ext({ session_id: "e1", cwd: "/w/wt" }), ext({ session_id: "e2", cwd: "/w/epi" })],
    });
    const out = splitByWorktree([p]);
    expect(out[0].externals.map((e) => e.session_id)).toEqual(["e2"]);
    expect(out[1].externals.map((e) => e.session_id)).toEqual(["e1"]);
  });
});

describe("dashHeads — which sidebar row the open dashboard is marked on", () => {
  const wt = (path: string, repoRoot: string) => grp({ path, repoRoot, wtBranch: "feature" });
  it("marks nothing when no dashboard holds the stage", () => {
    expect(dashHeads([grp()], null).size).toBe(0);
  });
  it("marks the row whose project the dashboard is of", () => {
    const list = [grp(), grp({ name: "other", path: "/w/other" })];
    expect([...dashHeads(list, "/w/epi")]).toEqual(["/w/epi"]);
  });
  it("marks nothing when the dashboard's project is not in the list", () => {
    // It can leave it: a project with nothing running drops off a filtered list while
    // its dashboard is still on stage. No row is better than the wrong row.
    expect(dashHeads([grp({ path: "/w/other" })], "/w/epi").size).toBe(0);
  });
  it("marks the root row alone when a repo is split across checkouts", () => {
    // Every one of these rows opens the SAME dashboard (`repoRoot ?? path`), and
    // lighting all three would say the project is on stage three times over.
    const list = [grp(), wt("/w/wt-a", "/w/epi"), wt("/w/wt-b", "/w/epi")];
    expect([...dashHeads(list, "/w/epi")]).toEqual(["/w/epi"]);
  });
  it("falls back to the checkouts when the repo has no root row", () => {
    // splitByWorktree drops the phantom root of a worktree-only repo, so no root row can carry the mark.
    const list = [wt("/w/wt-a", "/w/epi"), wt("/w/wt-b", "/w/epi")];
    expect([...dashHeads(list, "/w/epi")]).toEqual(["/w/wt-a", "/w/wt-b"]);
  });
  it("never marks another project's checkout", () => {
    const list = [grp(), wt("/w/other-wt", "/w/other")];
    expect([...dashHeads(list, "/w/other")]).toEqual(["/w/other-wt"]);
  });
});

describe("allProjects — the one set the sidebar and the launch palette share", () => {
  it("lists favourites first, in their own order, with empty buckets", () => {
    setFavorites([{ name: "b", path: "/w/b" }, { name: "a", path: "/w/a" }]);
    const l = allProjects();
    expect(names(l)).toEqual(["/w/b", "/w/a"]);
    expect(l[0]).toMatchObject({ sessions: [], externals: [], dormants: [] });
  });
  it("merges a session into the favourite of the same name", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    open(sess({ id: "a", project: "epi", colorKey: "/somewhere/else" }));
    const l = allProjects();
    expect(l).toHaveLength(1);
    expect(ids(l[0].sessions)).toEqual(["a"]);
  });
  it("merges a session into the favourite of the same path, whatever it calls itself", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    open(sess({ id: "a", project: "renamed", colorKey: "/w/epi" }));
    expect(allProjects()).toHaveLength(1);
  });
  it("discovers a project from a session that matches no favourite", () => {
    open(sess({ id: "a", project: "other", colorKey: "/w/other" }));
    expect(allProjects()[0]).toMatchObject({ name: "other", path: "/w/other" });
  });
  it("groups every worktree of one repo under its repo_root, not the raw cwd", () => {
    setExternals([
      ext({ session_id: "e1", cwd: "/w/epi", repo_root: "/w/epi" }),
      ext({ session_id: "e2", cwd: "/w/wt", repo_root: "/w/epi" }),
    ]);
    const l = allProjects();
    expect(names(l)).toEqual(["/w/epi"]);
    expect(l[0].externals.map((e) => e.session_id)).toEqual(["e1", "e2"]);
  });
  it("falls back to the cwd when the backend resolved no repo root", () => {
    setExternals([ext({ session_id: "e1", cwd: "/w/loose", repo_root: null })]);
    expect(allProjects()[0]).toMatchObject({ name: "loose", path: "/w/loose" });
  });
  it("merges an external into the favourite whose path is its repo root", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    setExternals([ext({ cwd: "/w/wt", repo_root: "/w/epi" })]);
    const l = allProjects();
    expect(l).toHaveLength(1);
    expect(l[0].externals).toHaveLength(1);
  });
  it("hangs dormant rows off their project, live or discovered", () => {
    open(sess({ id: "a", project: "epi", colorKey: "/w/epi" }));
    setDormants([dorm({ id: "d1", project: "epi", colorKey: "/w/epi" }), dorm({ id: "d2", project: "gone", colorKey: "/w/gone" })]);
    const l = allProjects();
    expect(names(l)).toEqual(["/w/epi", "/w/gone"]);
    expect(l[0].dormants.map((d) => d.id)).toEqual(["d1"]);
    expect(l[1].dormants.map((d) => d.id)).toEqual(["d2"]);
  });
  it("merges a dormant row into the favourite of the same name", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    setDormants([dorm({ id: "d1", project: "epi", colorKey: "/somewhere/else" })]);
    const l = allProjects();
    expect(l).toHaveLength(1);
    expect(l[0].dormants.map((d) => d.id)).toEqual(["d1"]);
  });
  it("merges a dormant row into the favourite of the same path", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    setDormants([dorm({ id: "d1", project: "renamed", colorKey: "/w/epi" })]);
    const l = allProjects();
    expect(l).toHaveLength(1);
    expect(l[0].dormants.map((d) => d.id)).toEqual(["d1"]);
  });
  it("colours a group from its path, honouring a hand-picked override", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }, { name: "two", path: "/w/two" }]);
    colorOverrides["/w/epi"] = "#abcdef";
    const l = allProjects();
    expect(l[0].accent).toBe("#abcdef");
    expect(l[1].accent).toBe(accentFor("/w/two")); // the rest stay on the path hash
  });
  it("leaves the fleet session out, live or shelved: the header's search field is its door", () => {
    setFleetDir("/app/fleet");
    open(sess({ id: "f", project: "Fleet", workdir: "/app/fleet", colorKey: "/app/fleet", phase: "done" }), sess({ id: "a" }));
    setDormants([dorm({ id: "d1", project: "Fleet", workdir: "/app/fleet", colorKey: "/app/fleet" })]);
    expect(names(allProjects())).toEqual(["/w/epi"]);
    expect(orderedSessions().map((s) => s.id)).toEqual(["a"]); // ⌘1-9 and the tray agree
    expect(ids(needsYouSessions())).toEqual(["f"]); // the badge still counts it
  });
  it("keeps a project of the user's that happens to be called Fleet", () => {
    setFleetDir("/app/fleet");
    setFavorites([{ name: "Fleet", path: "/w/fleet" }]);
    open(sess({ id: "f", project: "Fleet", workdir: "/app/fleet", colorKey: "/app/fleet" }));
    const l = allProjects();
    expect(names(l)).toEqual(["/w/fleet"]);
    expect(l[0].sessions).toEqual([]);
  });
  it("returns fresh arrays each call — a caller may sort them in place", () => {
    open(sess({ id: "a" }));
    const first = allProjects();
    first[0].sessions.length = 0;
    expect(allProjects()[0].sessions).toHaveLength(1);
  });
});

describe("the No project group: sessions in the home folder (./loose)", () => {
  const HOME = "/home/me";
  const home = (o: Partial<Sess> = {}) => sess({ project: "No project", workdir: HOME, colorKey: HOME, ...o });
  beforeEach(() => { setLoosePlace(null); setLooseDir(HOME); setFleetDir("/home/me/.local/share/episko/fleet"); });

  it("is there only while it holds a live, shelved or external session", () => {
    open(sess({ id: "a" }));
    expect(allProjects().some((p) => p.loose)).toBe(false);
    setDormants([dorm({ id: "d1", project: "No project", workdir: HOME, colorKey: HOME })]);
    expect(allProjects().find((p) => p.loose)?.dormants.map((d) => d.id)).toEqual(["d1"]);
    setDormants([]);
    setExternals([ext({ cwd: "/home/me/" })]);
    expect(allProjects().find((p) => p.loose)?.externals).toHaveLength(1);
    setExternals([]);
    open(home({ id: "h" }));
    const l = allProjects();
    expect(l.map((p) => [p.name, p.path, !!p.loose])).toEqual([["epi", "/w/epi", false], ["No project", HOME, true]]);
    expect(ids(l[1].sessions)).toEqual(["h"]);
  });
  it("takes home by folder, whatever name a roster-less reload gave the session", () => {
    open(home({ id: "h", project: "me" }), sess({ id: "x", project: "No project" }));
    const l = allProjects();
    expect(l.find((p) => p.loose)?.sessions.map((s) => s.id)).toEqual(["h"]);
    expect(l.find((p) => p.path === "/w/epi")?.sessions.map((s) => s.id)).toEqual(["x"]); // a project of that name stays one
  });
  it("never holds the fleet session, though its folder is under home", () => {
    open(sess({ id: "f", project: "Fleet", workdir: "/home/me/.local/share/episko/fleet", colorKey: "/home/me/.local/share/episko/fleet" }));
    expect(allProjects()).toEqual([]);
  });
  it("leaves a project under home its own group", () => {
    open(sess({ id: "p", project: "app", workdir: "/home/me/code/app", colorKey: "/home/me/code/app" }), home({ id: "h" }));
    const l = allProjects();
    expect(names(l)).toEqual(["/home/me/code/app", HOME]);
    expect(ids(l[0].sessions)).toEqual(["p"]);
  });
  it("makes no project of home even when it was added as one", () => {
    setFavorites([{ name: "me", path: HOME }]);
    expect(allProjects()).toEqual([]);
  });
  it("sits after the projects under every sort, so ⌘1–9 number its sessions last", () => {
    open(home({ id: "h", lastActivity: 9, phase: "done" }), sess({ id: "a", lastActivity: 1 }));
    for (const mode of ["manual", "active", "attention"] as const) {
      setSortMode(mode);
      expect(names(projectList()), mode).toEqual(["/w/epi", HOME]);
      expect(ids(orderedSessions()), mode).toEqual(["a", "h"]);
    }
    setProjOrder([HOME, "/w/epi"]);
    setSortMode("manual");
    expect(names(projectList())).toEqual(["/w/epi", HOME]);
  });
  it("sits before the projects when Settings says so, groups included", () => {
    setLoosePlace("top");
    open(sess({ id: "a" }), home({ id: "h" }));
    expect(names(projectList())).toEqual([HOME, "/w/epi"]);
    expect(ids(orderedSessions())).toEqual(["h", "a"]);
    setProjGroups({ groups: [{ id: "g", name: "Work", parent: null, collapsed: false }], of: { "/w/epi": "g" } });
    expect(groupedProjects().map((s) => s.kind)).toEqual(["project", "group"]);
  });
  it("leaves the rail when hidden, except while one of its sessions asks something", () => {
    setLoosePlace("hidden");
    const h = home({ id: "h", phase: "done" });
    open(sess({ id: "a" }), h);
    expect(names(railProjects(projectList()))).toEqual(["/w/epi"]);
    expect(ids(orderedSessions())).toEqual(["a", "h"]); // the tray, the fleet view and ⌘1–9 keep it
    h.attention = "permission";
    expect(names(railProjects(projectList()))).toEqual(["/w/epi", HOME]);
  });
  it("falls back to the bottom on a value it does not know", () => {
    setLoosePlace("left");
    open(home({ id: "h" }), sess({ id: "a" }));
    expect(names(projectList())).toEqual(["/w/epi", HOME]);
  });
  it("stays out of the user's groups and after them", () => {
    setProjGroups({ groups: [{ id: "g", name: "Work", parent: null, collapsed: false }], of: { "/w/epi": "g", [HOME]: "g" } });
    open(home({ id: "h" }), sess({ id: "a" }));
    const top = groupedProjects();
    expect(top.map((s) => (s.kind === "group" ? `group:${s.group.id}` : s.project.path))).toEqual(["group:g", HOME]);
  });
  it("never becomes a project row through a finished send or a kept checkout", () => {
    setHandoffs([{ id: "h", dir: "out", state: "done", settled: true, colorKey: HOME, resumeId: "d1", peer: { user: "ben" }, at: 0 }]);
    open(sess({ id: "a" }));
    expect(names(projectList([HOME]))).toEqual(["/w/epi"]);
  });
  it("is no project for the fleet dashboard, Maintenance or the palette's Launch rows", () => {
    open(home({ id: "h" }), sess({ id: "a" }));
    expect(names(realProjects())).toEqual(["/w/epi"]);
  });
});

describe("projectList — manual order", () => {
  it("honours the drag-drop order", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }, { name: "c", path: "/w/c" }]);
    setProjOrder(["/w/c", "/w/a"]);
    expect(names(projectList())).toEqual(["/w/c", "/w/a", "/w/b"]);
  });
  it("leaves unlisted projects in their natural order, after the listed ones", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }, { name: "c", path: "/w/c" }]);
    setProjOrder(["/w/c"]);
    expect(names(projectList())).toEqual(["/w/c", "/w/a", "/w/b"]);
  });
  it("keeps a checkout that holds only a row handed to this machine", () => {
    setFavorites([{ name: "a", path: "/w/a" }]);
    expect(names(projectList(["/w/in", "/w/a"]))).toEqual(["/w/a", "/w/in"]);
    expect(names(projectList())).toEqual(["/w/a"]);
  });
  it("leaves the sessions within a project alone", () => {
    open(sess({ id: "a", lastActivity: 1 }), sess({ id: "b", lastActivity: 9 }));
    expect(ids(projectList()[0].sessions)).toEqual(["a", "b"]);
  });
});

describe("projectList — active order", () => {
  beforeEach(() => setSortMode("active"));
  it("floats the most recently active project to the top", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    open(sess({ id: "s1", project: "a", colorKey: "/w/a", lastActivity: 10 }));
    open(sess({ id: "s2", project: "b", colorKey: "/w/b", lastActivity: 20 }));
    expect(names(projectList())).toEqual(["/w/b", "/w/a"]);
  });
  it("sorts sessions within a project newest-first", () => {
    open(sess({ id: "a", lastActivity: 5 }), sess({ id: "b", lastActivity: 50 }), sess({ id: "c", lastActivity: 20 }));
    expect(ids(projectList()[0].sessions)).toEqual(["b", "c", "a"]);
  });
  it("ranks a project by its liveliest session, not its total", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    open(sess({ id: "s1", project: "a", colorKey: "/w/a", lastActivity: 30 }));
    open(sess({ id: "s2", project: "a", colorKey: "/w/a", lastActivity: 1 }));
    open(sess({ id: "s3", project: "b", colorKey: "/w/b", lastActivity: 20 }));
    expect(names(projectList())).toEqual(["/w/a", "/w/b"]);
  });
  it("sinks a project with no sessions at all", () => {
    setFavorites([{ name: "idle", path: "/w/idle" }, { name: "live", path: "/w/live" }]);
    open(sess({ id: "s1", project: "live", colorKey: "/w/live", lastActivity: 1 }));
    expect(names(projectList())).toEqual(["/w/live", "/w/idle"]);
  });
});

describe("projectList — attention order", () => {
  beforeEach(() => setSortMode("attention"));
  it("floats the project that needs you most", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    open(sess({ id: "s1", project: "a", colorKey: "/w/a", phase: "working" }));
    open(sess({ id: "s2", project: "b", colorKey: "/w/b", phase: "error" }));
    expect(names(projectList())).toEqual(["/w/b", "/w/a"]);
  });
  it("breaks a tie by who has been waiting longest", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    open(sess({ id: "s1", project: "a", colorKey: "/w/a", phase: "done", phaseSince: 500 }));
    open(sess({ id: "s2", project: "b", colorKey: "/w/b", phase: "done", phaseSince: 100 }));
    expect(names(projectList())).toEqual(["/w/b", "/w/a"]);
  });
  it("ranks a project by its most urgent session, not its calmest", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    open(sess({ id: "s1", project: "a", colorKey: "/w/a", phase: "working" }));  // 3
    open(sess({ id: "s2", project: "a", colorKey: "/w/a", phase: "error" }));    // 1
    open(sess({ id: "s3", project: "b", colorKey: "/w/b", phase: "done" }));     // 2
    expect(names(projectList())).toEqual(["/w/a", "/w/b"]);
  });
  it("times a project by its longest-waiting session, not its most recent", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    open(sess({ id: "s1", project: "a", colorKey: "/w/a", phase: "done", phaseSince: 100 }));
    open(sess({ id: "s2", project: "a", colorKey: "/w/a", phase: "done", phaseSince: 900 }));
    open(sess({ id: "s3", project: "b", colorKey: "/w/b", phase: "done", phaseSince: 500 }));
    open(sess({ id: "s4", project: "b", colorKey: "/w/b", phase: "done", phaseSince: 600 }));
    expect(names(projectList())).toEqual(["/w/a", "/w/b"]);
  });
  it("sinks a project with no sessions — nothing there can want you", () => {
    setFavorites([{ name: "empty", path: "/w/empty" }, { name: "live", path: "/w/live" }]);
    open(sess({ id: "s1", project: "live", colorKey: "/w/live", phase: "ended" }));
    expect(names(projectList())).toEqual(["/w/live", "/w/empty"]);
  });
  it("sorts sessions within a project by urgency, then by wait", () => {
    open(
      sess({ id: "working", phase: "working", phaseSince: 1 }),
      sess({ id: "recent-done", phase: "done", phaseSince: 900 }),
      sess({ id: "old-done", phase: "done", phaseSince: 100 }),
      sess({ id: "blocked", phase: "working", attention: "Bash", phaseSince: 999 }),
    );
    expect(ids(projectList()[0].sessions)).toEqual(["blocked", "old-done", "recent-done", "working"]);
  });
});

describe("projectList — worktree grouping", () => {
  it("splits into top-level groups only in toplevel mode", () => {
    open(sess({ id: "a", workdir: "/w/epi", branch: "main" }), sess({ id: "b", workdir: "/w/wt", branch: "feature" }));
    for (const m of ["off", "subheader", "chip"] as const) {
      setWtGroup(m);
      expect(names(projectList())).toEqual(["/w/epi"]);
    }
    setWtGroup("toplevel");
    expect(names(projectList())).toEqual(["/w/epi", "/w/wt"]);
  });
  it("sorts sessions before splitting, so each split group inherits the order", () => {
    setSortMode("active");
    setWtGroup("toplevel");
    open(
      sess({ id: "wt-old", workdir: "/w/wt", branch: "feature", lastActivity: 1 }),
      sess({ id: "root", workdir: "/w/epi", branch: "main", lastActivity: 5 }),
      sess({ id: "wt-new", workdir: "/w/wt", branch: "feature", lastActivity: 9 }),
    );
    const out = projectList();
    expect(names(out)).toEqual(["/w/wt", "/w/epi"]);   // the worktree holds the liveliest session
    expect(ids(out[0].sessions)).toEqual(["wt-new", "wt-old"]);
  });
});

// ./sidebar arms the hold on the first move over the rail and drops it on leaving.
describe("the rail holds still under the pointer", () => {
  const hold = () => setRailHold(railRanks(projectList()));
  const keysOf = (p: ProjGroup) => clusterByWorktree(p, true).map((c) => c.key);

  it("holdOrder ranks what it saw and puts the rest after, in their own order", () => {
    const held = new Map([["b", 0], ["a", 1]]);
    expect(holdOrder(["x", "a", "y", "b"], (k) => k, held)).toEqual(["b", "a", "x", "y"]);
    expect(holdOrder(["x", "a"], (k) => k, null)).toEqual(["x", "a"]);
  });
  // The report: closing one of a checkout's two sessions dropped the checkout below its neighbour,
  // because a checkout sits where its first-listed session does.
  it("keeps a checkout in place when one of its sessions closes", () => {
    setWtGroup("subheader");
    open(
      sess({ id: "a1", workdir: "/w/wt-a", branch: "a" }),
      sess({ id: "b1", workdir: "/w/wt-b", branch: "b" }),
      sess({ id: "a2", workdir: "/w/wt-a", branch: "a" }),
    );
    hold();
    sessions.delete("a1");
    expect(keysOf(projectList()[0])).toEqual(["/w/wt-a", "/w/wt-b"]);
    setRailHold(null); // the pointer left: now it may re-sort
    expect(keysOf(projectList()[0])).toEqual(["/w/wt-b", "/w/wt-a"]);
  });
  it("keeps a worktree's own top-level row in place too", () => {
    setWtGroup("toplevel");
    open(
      sess({ id: "a1", workdir: "/w/wt-a", branch: "a" }),
      sess({ id: "b1", workdir: "/w/wt-b", branch: "b" }),
      sess({ id: "a2", workdir: "/w/wt-a", branch: "a" }),
    );
    hold();
    sessions.delete("a1");
    expect(names(projectList())).toEqual(["/w/wt-a", "/w/wt-b"]);
  });
  it("holds the projects of a sorted mode until the pointer leaves", () => {
    setSortMode("attention");
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    const [s1] = open(sess({ id: "s1", project: "a", colorKey: "/w/a", phase: "working" }));
    open(sess({ id: "s2", project: "b", colorKey: "/w/b", phase: "done" }));
    expect(names(projectList())).toEqual(["/w/b", "/w/a"]);
    hold();
    s1.phase = "error";
    expect(names(projectList())).toEqual(["/w/b", "/w/a"]);
    setRailHold(null);
    expect(names(projectList())).toEqual(["/w/a", "/w/b"]);
  });
  it("holds the sessions too, and so the ⌘1–9 order the rail shows", () => {
    setSortMode("active");
    const [a] = open(sess({ id: "a", lastActivity: 1 }), sess({ id: "b", lastActivity: 5 }));
    hold();
    a.lastActivity = 9;
    expect(ids(orderedSessions())).toEqual(["b", "a"]);
  });
  it("lists a session started under the pointer after the ones it holds", () => {
    setSortMode("active");
    open(sess({ id: "a", lastActivity: 1 }), sess({ id: "b", lastActivity: 5 }));
    hold();
    open(sess({ id: "new", lastActivity: 99 }));
    expect(ids(projectList()[0].sessions)).toEqual(["b", "a", "new"]);
  });
  it("tells a project row from the checkout row at the same path", () => {
    setFavorites([{ name: "epi", path: "/w/epi" }]);
    open(sess({ id: "m", workdir: "/w/epi" }), sess({ id: "w", workdir: "/w/wt" }));
    const r = railRanks(projectList());
    expect([...r.keys()]).toEqual(["p:/w/epi", "c:/w/epi", "c:/w/wt", "s:m", "s:w"]);
  });
});

describe("groupedProjects — the user's named groups folded over that list", () => {
  // A slot flattened for assertions: a project by its path, a group as "Name[member, member]".
  const shape = (l: SidebarSlot[]): string[] =>
    l.map((s) => (s.kind === "project" ? s.project.path : `${s.group.name}[${shape(s.slots).join(", ")}]`));
  const threeFavs = () => setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }, { name: "c", path: "/w/c" }]);

  it("passes everything through untouched when there are no groups", () => {
    threeFavs();
    expect(shape(groupedProjects())).toEqual(["/w/a", "/w/b", "/w/c"]);
  });

  it("collects a group's members and leaves the rest at the top level", () => {
    threeFavs();
    setProjGroups({ groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }], of: { "/w/a": "g1", "/w/c": "g1" } });
    expect(shape(groupedProjects())).toEqual(["Work[/w/a, /w/c]", "/w/b"]);
  });

  it("puts the group where its FIRST member sits, not where the group was made", () => {
    // The position is derived from the first member, which is why there is no group order to persist.
    threeFavs();
    setProjOrder(["/w/b", "/w/c", "/w/a"]);
    setProjGroups({ groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }], of: { "/w/a": "g1", "/w/c": "g1" } });
    expect(shape(groupedProjects())).toEqual(["/w/b", "Work[/w/c, /w/a]"]);
  });

  it("floats a group up in the attention sort when one of its projects needs you", () => {
    setSortMode("attention");
    open(
      sess({ id: "quiet", project: "b", colorKey: "/w/b", phase: "idle" }),
      sess({ id: "blocked", project: "a", colorKey: "/w/a", attention: "Bash" }),
    );
    setProjGroups({ groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }], of: { "/w/a": "g1" } });
    expect(shape(groupedProjects())).toEqual(["Work[/w/a]", "/w/b"]);
  });

  it("keeps an emptied group, at the end — it has no member to be ranked by", () => {
    // Dropping it would read as a deleted heading, and it is the only drop target that could refill it.
    threeFavs();
    setProjGroups({ groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }], of: {} });
    expect(shape(groupedProjects())).toEqual(["/w/a", "/w/b", "/w/c", "Work[]"]);
  });

  it("ignores a membership pointing at a group that is gone", () => {
    // clampGroups repairs this on load; the render side must still not lose a project to it.
    threeFavs();
    setProjGroups({ groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }], of: { "/w/a": "ghost" } });
    expect(shape(groupedProjects())).toEqual(["/w/a", "/w/b", "/w/c", "Work[]"]);
  });

  it("keeps a grouped repo's worktrees together in toplevel mode", () => {
    // Toplevel mode keys one group per checkout dir, but the user filed the repo, so every checkout
    // must answer with the repo or a grouped one scatters the moment a second worktree opens.
    setWtGroup("toplevel");
    open(sess({ id: "a", workdir: "/w/epi", branch: "main" }), sess({ id: "b", workdir: "/w/wt", branch: "feature" }));
    setProjGroups({ groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }], of: { "/w/epi": "g1" } });
    expect(shape(groupedProjects())).toEqual(["Work[/w/epi, /w/wt]"]);
  });

  it("draws a group inside its parent, placed by its own first member", () => {
    threeFavs();
    setProjOrder(["/w/b", "/w/c", "/w/a"]);
    setProjGroups({
      groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }, { id: "g2", name: "Client", collapsed: false, parent: "g1" }],
      of: { "/w/c": "g2", "/w/a": "g1" },
    });
    expect(shape(groupedProjects())).toEqual(["/w/b", "Work[Client[/w/c], /w/a]"]);
  });
  it("lists a group's projects in the order drawn, subgroups included, for the summary and ⌘1–9", () => {
    threeFavs();
    setProjGroups({
      groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }, { id: "g2", name: "Client", collapsed: false, parent: "g1" }],
      of: { "/w/a": "g2", "/w/b": "g1", "/w/c": "g2" },
    });
    const [slot] = groupedProjects();
    expect(slot.kind === "group" && slot.projects.map((p) => p.path)).toEqual(["/w/a", "/w/c", "/w/b"]);
  });
  it("keeps an empty subgroup, last inside its parent, and opens an empty parent for it", () => {
    threeFavs();
    setProjGroups({
      groups: [{ id: "g1", name: "Work", collapsed: false, parent: null }, { id: "g2", name: "Sub", collapsed: false, parent: "g1" },
        { id: "g3", name: "Bare", collapsed: false, parent: null }, { id: "g4", name: "Inner", collapsed: false, parent: "g3" }],
      of: { "/w/a": "g1" },
    });
    expect(shape(groupedProjects())).toEqual(["Work[/w/a, Sub[]]", "/w/b", "/w/c", "Bare[Inner[]]"]);
  });
});

describe("groupedProjects — a group placed by hand", () => {
  const shape = (l: SidebarSlot[]): string[] =>
    l.map((s) => (s.kind === "project" ? s.project.path : `${s.group.name}[${shape(s.slots).join(", ")}]`));
  const work = { id: "g1", name: "Work", collapsed: false, parent: null };
  beforeEach(() => setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }, { name: "c", path: "/w/c" }]));

  it("puts a group at its own place in the manual order, above a project ranked before its members", () => {
    setProjOrder(["group:g1", "/w/a", "/w/b", "/w/c"]);
    setProjGroups({ groups: [work], of: { "/w/c": "g1" } });
    expect(shape(groupedProjects())).toEqual(["Work[/w/c]", "/w/a", "/w/b"]);
  });
  it("keeps an EMPTY group where it was dropped, instead of at the end", () => {
    setProjOrder(["/w/a", "group:g1", "/w/b", "/w/c"]);
    setProjGroups({ groups: [work], of: {} });
    expect(shape(groupedProjects())).toEqual(["/w/a", "Work[]", "/w/b", "/w/c"]);
  });
  it("orders a subgroup among its parent's own members", () => {
    setProjOrder(["group:g1", "/w/a", "group:g2", "/w/b", "/w/c"]);
    setProjGroups({ groups: [work, { id: "g2", name: "Sub", collapsed: false, parent: "g1" }], of: { "/w/a": "g1", "/w/b": "g2", "/w/c": "g1" } });
    expect(shape(groupedProjects())).toEqual(["Work[/w/a, Sub[/w/b], /w/c]"]);
    // ⌘1–9 and the summary walk the drawn order.
    const [slot] = groupedProjects();
    expect(slot.kind === "group" && slot.projects.map((p) => p.path)).toEqual(["/w/a", "/w/b", "/w/c"]);
  });
  it("lets an unplaced group fall back to its first member, so an older store reads the same", () => {
    setProjOrder(["/w/b", "group:gone", "/w/c", "/w/a"]);
    setProjGroups({ groups: [work], of: { "/w/a": "g1", "/w/c": "g1" } });
    expect(shape(groupedProjects())).toEqual(["/w/b", "Work[/w/c, /w/a]"]);
  });
  it("ignores the hand placement in the attention sort, where a group rises with a member that needs you", () => {
    setSortMode("attention");
    setProjOrder(["/w/b", "group:g1"]);
    open(
      sess({ id: "quiet", project: "b", colorKey: "/w/b", phase: "idle" }),
      sess({ id: "blocked", project: "a", colorKey: "/w/a", attention: "Bash" }),
    );
    setProjGroups({ groups: [work], of: { "/w/a": "g1" } });
    expect(shape(groupedProjects())[0]).toBe("Work[/w/a]");
  });
});

describe("groupSummary — what a collapsed group still has to say", () => {
  it("counts sessions and externals across every project in it", () => {
    const l = [grp({ path: "/w/a", sessions: [sess({ id: "x" }), sess({ id: "y" })] }),
               grp({ path: "/w/b", externals: [ext()] })];
    expect(groupSummary(l).count).toBe(3);
  });
  it("reports the most urgent session, so folding never hides one waiting on you", () => {
    const blocked = sess({ id: "blocked", attention: "Bash" });
    const l = [grp({ path: "/w/a", sessions: [sess({ id: "done", phase: "done" })] }),
               grp({ path: "/w/b", sessions: [blocked] })];
    expect(groupSummary(l).urgent).toBe(blocked);
  });
  it("breaks a tie on who has been waiting longest", () => {
    const older = sess({ id: "older", phase: "done", phaseSince: 10 });
    const l = [grp({ sessions: [sess({ id: "newer", phase: "done", phaseSince: 99 }), older] })];
    expect(groupSummary(l).urgent).toBe(older);
  });
  it("has no urgent session when nothing in it wants anything", () => {
    expect(groupSummary([grp({ sessions: [sess({ phase: "working" })] })]).urgent).toBeNull();
  });
  it("lights dirty when ANY member folder has uncommitted changes", () => {
    expect(groupSummary([grp({ sessions: [sess({ workdir: "/w/a" })] })]).dirty).toBe(false);
    dirtyByFolder.set("/w/a", { added: 3, removed: 1, files: 2, untracked: 0, dirty: 2, upstream: null, ahead: 0, behind: 0 });
    expect(groupSummary([grp({ sessions: [sess({ workdir: "/w/a" })] })]).dirty).toBe(true);
  });
});

describe("urgencyRank — who needs you first", () => {
  it("ranks a blocking permission above everything else", () => {
    expect(urgencyRank(sess({ attention: "Bash", phase: "working" }))).toBe(0);
  });
  it("orders the phases: error, your turn, busy, idle, ended", () => {
    const rank = (phase: Sess["phase"]) => urgencyRank(sess({ phase }));
    expect(rank("error")).toBe(1);
    expect(rank("done")).toBe(2);
    expect(rank("working")).toBe(3);
    expect(rank("thinking")).toBe(3);
    expect(rank("idle")).toBe(4);
    expect(rank("ended")).toBe(5);
  });
  it("keeps that order strictly ascending in urgency", () => {
    const ranks = (["error", "done", "working", "idle", "ended"] as const).map((p) => urgencyRank(sess({ phase: p })));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(ranks).size).toBe(ranks.length);
  });
  it("never lets a shell demand attention — it has no telemetry to earn it", () => {
    for (const phase of ["error", "done", "working", "idle", "ended"] as const) {
      expect(urgencyRank(sess({ kind: "shell", phase }))).toBe(6);
    }
    expect(urgencyRank(sess({ kind: "shell", attention: "Bash" }))).toBe(6);
  });
  it("never lets a third-party agent demand attention either — same missing telemetry", () => {
    // `attention` is a field on every Sess; if the rank consulted it before the kind, a stale value
    // on a hookless pane would outrank a real permission.
    for (const phase of ["error", "done", "working", "idle", "ended"] as const) {
      expect(urgencyRank(sess({ kind: "agent", phase }))).toBe(6);
    }
    expect(urgencyRank(sess({ kind: "agent", attention: "Bash" }))).toBe(6);
  });
  it("raises a task only when it failed — a red build reads like a broken session", () => {
    expect(urgencyRank(sess({ kind: "task", phase: "error" }))).toBe(1);
    expect(urgencyRank(sess({ kind: "task", phase: "done" }))).toBe(6);
    expect(urgencyRank(sess({ kind: "task", phase: "working" }))).toBe(6);
  });
  it("sits a healthy task and a shell below an ended session", () => {
    expect(urgencyRank(sess({ kind: "task", phase: "done" }))).toBeGreaterThan(urgencyRank(sess({ phase: "ended" })));
  });
});

describe("orderedSessions — the sidebar read as one flat list", () => {
  it("concatenates each project's sessions in sidebar order", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    setProjOrder(["/w/b", "/w/a"]);
    open(sess({ id: "a1", project: "a", colorKey: "/w/a" }), sess({ id: "b1", project: "b", colorKey: "/w/b" }));
    expect(ids(orderedSessions())).toEqual(["b1", "a1"]);
  });
  it("skips externals and dormants — they are not sessions you can activate", () => {
    open(sess({ id: "a1" }));
    setExternals([ext()]);
    setDormants([dorm()]);
    expect(ids(orderedSessions())).toEqual(["a1"]);
  });
  it("follows the order GROUPS put the sidebar in, not the ungrouped one", () => {
    // A group moves its members; read ungrouped, ⌘4 would land on a session in an order nothing shows.
    open(
      sess({ id: "a", project: "a", colorKey: "/w/a" }),
      sess({ id: "b", project: "b", colorKey: "/w/b" }),
      sess({ id: "c", project: "c", colorKey: "/w/c" }),
    );
    expect(ids(orderedSessions())).toEqual(["a", "b", "c"]);
    setProjGroups({ groups: [{ id: "g1", name: "W", collapsed: false, parent: null }], of: { "/w/a": "g1", "/w/c": "g1" } });
    expect(ids(orderedSessions())).toEqual(["a", "c", "b"]);
  });
  it("keeps a collapsed group's sessions reachable — they are still running", () => {
    open(sess({ id: "a", project: "a", colorKey: "/w/a" }), sess({ id: "b", project: "b", colorKey: "/w/b" }));
    setProjGroups({ groups: [{ id: "g1", name: "W", collapsed: true, parent: null }], of: { "/w/a": "g1" } });
    expect(ids(orderedSessions())).toEqual(["a", "b"]);
  });
});

describe("nextAfterClose — which pane takes the stage", () => {
  it("prefers the sibling directly above", () => {
    const [, b, c] = open(sess({ id: "a" }), sess({ id: "b" }), sess({ id: "c" }));
    expect(nextAfterClose(c)).toBe(b);
  });
  it("prefers above over below when a session has both", () => {
    const [a, b] = open(sess({ id: "a" }), sess({ id: "b" }), sess({ id: "c" }));
    expect(nextAfterClose(b)).toBe(a);
  });
  it("takes the one below when closing the first of a project", () => {
    const [a, b] = open(sess({ id: "a" }), sess({ id: "b" }));
    expect(nextAfterClose(a)).toBe(b);
  });
  it("stays inside the project even when a neighbouring one is closer in the flat list", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    const [, a2, b1] = open(
      sess({ id: "a1", project: "a", colorKey: "/w/a" }),
      sess({ id: "a2", project: "a", colorKey: "/w/a" }),
      sess({ id: "b1", project: "b", colorKey: "/w/b" }),
    );
    expect(ids(orderedSessions())).toEqual(["a1", "a2", "b1"]); // b1 is adjacent to a2…
    expect(nextAfterClose(b1)).toBe(a2);                        // …but only because its own project is empty
    expect(nextAfterClose(a2)).not.toBe(b1);
  });
  it("leaves the project only once it is the last session there", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    const [a1, b1] = open(
      sess({ id: "a1", project: "a", colorKey: "/w/a" }),
      sess({ id: "b1", project: "b", colorKey: "/w/b" }),
    );
    expect(nextAfterClose(a1)).toBe(b1); // nothing above, so the next in sidebar order
  });
  it("goes DOWN the sidebar first when leaving a project, not up", () => {
    // In-project the row above wins; once the project is empty, the nearest row below in sidebar order.
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }, { name: "c", path: "/w/c" }]);
    const [, b1, c1] = open(
      sess({ id: "a1", project: "a", colorKey: "/w/a" }),
      sess({ id: "b1", project: "b", colorKey: "/w/b" }),
      sess({ id: "c1", project: "c", colorKey: "/w/c" }),
    );
    expect(nextAfterClose(b1)).toBe(c1);
  });
  it("falls back to the previous project when the closed one was last in the list", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    const [a1, b1] = open(
      sess({ id: "a1", project: "a", colorKey: "/w/a" }),
      sess({ id: "b1", project: "b", colorKey: "/w/b" }),
    );
    expect(nextAfterClose(b1)).toBe(a1);
  });
  it("returns null for the only session there is", () => {
    const [a] = open(sess({ id: "a" }));
    expect(nextAfterClose(a)).toBeNull();
  });
  it("returns null for a session that was already removed from the map", () => {
    // Precondition: call it before the map delete, or it cannot find a home.
    const s = sess({ id: "gone" });
    expect(nextAfterClose(s)).toBeNull();
  });
  it("reads the order the user actually sees, not insertion order", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    setProjOrder(["/w/b", "/w/a"]);
    const [a1, b1] = open(
      sess({ id: "a1", project: "a", colorKey: "/w/a" }),
      sess({ id: "b1", project: "b", colorKey: "/w/b" }),
    );
    expect(ids(orderedSessions())).toEqual(["b1", "a1"]);
    expect(nextAfterClose(a1)).toBe(b1); // above it in the sidebar, though opened first
  });
  it("hands over within the worktree group in toplevel mode", () => {
    setWtGroup("toplevel");
    const [, wt1, wt2] = open(
      sess({ id: "root", workdir: "/w/epi", branch: "main" }),
      sess({ id: "wt1", workdir: "/w/wt", branch: "feature" }),
      sess({ id: "wt2", workdir: "/w/wt", branch: "feature" }),
    );
    expect(nextAfterClose(wt2)).toBe(wt1); // its own worktree group, not the root one
  });
});

describe("needsYou — is this pane waiting on the human", () => {
  it("counts a blocking permission whatever phase it interrupted", () => {
    for (const phase of ["idle", "thinking", "working", "ended"] as const) {
      expect(needsYou(sess({ phase, attention: "Bash" }))).toBe(true);
    }
  });
  it("counts your turn and an error, but not work in progress", () => {
    expect(needsYou(sess({ phase: "done" }))).toBe(true);
    expect(needsYou(sess({ phase: "error" }))).toBe(true);
    expect(needsYou(sess({ phase: "working" }))).toBe(false);
    expect(needsYou(sess({ phase: "thinking" }))).toBe(false);
    expect(needsYou(sess({ phase: "idle" }))).toBe(false);
    expect(needsYou(sess({ phase: "ended" }))).toBe(false);
  });
  it("never counts a shell — not even a blocked-looking one", () => {
    for (const phase of ["done", "error", "working", "idle", "ended"] as const) {
      expect(needsYou(sess({ kind: "shell", phase }))).toBe(false);
    }
    expect(needsYou(sess({ kind: "shell", attention: "Bash" }))).toBe(false);
  });
  it("never counts a third-party agent — nothing can say it is waiting on you", () => {
    for (const phase of ["done", "error", "working", "idle", "ended"] as const) {
      expect(needsYou(sess({ kind: "agent", phase }))).toBe(false);
    }
    expect(needsYou(sess({ kind: "agent", attention: "Bash" }))).toBe(false);
  });
  it("counts a failed run only — a green one settles quietly and auto-dismisses", () => {
    expect(needsYou(sess({ kind: "task", phase: "error" }))).toBe(true);
    expect(needsYou(sess({ kind: "task", phase: "done" }))).toBe(false);
    expect(needsYou(sess({ kind: "task", phase: "working" }))).toBe(false);
  });
  it("ignores a task's attention string — only its exit code speaks for it", () => {
    expect(needsYou(sess({ kind: "task", phase: "working", attention: "Bash" }))).toBe(false);
  });
  it("lets the task preference switch a failed run off, and nothing else", () => {
    taskPrefs.attention = false;
    expect(needsYou(sess({ kind: "task", phase: "error" }))).toBe(false);
    expect(needsYou(sess({ phase: "error" }))).toBe(true); // an agent is not the switch's business
  });
  it("does not count a session whose background fleet is still running", () => {
    // The Workflow tool ends the parent's turn in seconds while its agents run on for minutes;
    // that is not your turn (docs/architecture.md).
    expect(needsYou(sess({ phase: "done", ...fleet(13, 12) }))).toBe(false);
    expect(urgencyRank(sess({ phase: "done", ...fleet(13, 12) }))).toBe(3); // ranks with the work it is
  });
  it("counts one whose fleet turns out to be a previous run's leftovers", () => {
    // `startFanout` restarts the counters but the agents already up carry over; a previous run's
    // ghosts must age out on their own window (`Agent.orphanedAt`), not hold the session out of the badge.
    const ghosts = sess({ phase: "done", ...fleet(34, 34), agents: agentsUp(2, NOW_MS) });
    expect(needsYou(ghosts)).toBe(false);                    // believed, so still busy
    vi.setSystemTime(NOW_MS + ORPHAN_DEAD_MS + 1000);
    expect(needsYou(ghosts)).toBe(true);                     // written off: it is your turn
  });
  it("still counts one that hit a permission or died mid-fleet", () => {
    // Both outrank the fan-out: neither resolves itself when the agents land.
    expect(needsYou(sess({ phase: "done", attention: "Bash", ...fleet(13, 12) }))).toBe(true);
    expect(needsYou(sess({ phase: "error", ...fleet(13, 12) }))).toBe(true);
  });
});

describe("syncAttn — when each pane started wanting you", () => {
  it("stamps a session on the way into the set and clears it on the way out", () => {
    const [s] = open(sess({ id: "a", phase: "working" }));
    syncAttn();
    expect(s.attnAt).toBe(0);
    s.phase = "done";
    syncAttn();
    expect(s.attnAt).toBe(NOW_MS);
    s.phase = "thinking";
    syncAttn();
    expect(s.attnAt).toBe(0);
  });
  it("does not move a stamp that is already set", () => {
    // It runs on every paint; a stamp that re-took `now` each time would leave every highlight
    // one frame long and the longest-waiting order meaningless.
    const [s] = open(sess({ id: "a", phase: "done", attnAt: NOW_MS - 5000 }));
    syncAttn();
    expect(s.attnAt).toBe(NOW_MS - 5000);
  });
  it("stamps a permission that never moved the phase", () => {
    // Not `phaseSince`: a PermissionRequest arrives mid-tool-call and leaves the phase where it was.
    const [s] = open(sess({ id: "a", phase: "working", phaseSince: NOW_MS - 60000 }));
    syncAttn();
    expect(s.attnAt).toBe(0);
    s.attention = "permission: Bash";
    syncAttn();
    expect(s.attnAt).toBe(NOW_MS);
  });
  it("stamps a fan-out whose grace window has expired, which no event announces", () => {
    const [s] = open(sess({ id: "a", phase: "done", ...fleet(4, 4) }));
    s.agents.clear();
    s.fanout!.lastAt = NOW_MS - 1000;   // still inside FANOUT_GRACE_MS
    syncAttn();
    expect(s.attnAt).toBe(0);           // the fleet is between stages, not finished
    s.fanout!.lastAt = NOW_MS - 200_000;
    syncAttn();
    expect(s.attnAt).toBe(NOW_MS);      // …and now it is your turn, with no hook to say so
  });
  it("leaves a session it has never seen alone", () => {
    const [s] = open(sess({ id: "a", kind: "shell", phase: "error" }));
    syncAttn();
    expect(s.attnAt).toBe(0);
  });
});

describe("attnPending — the needs-you set minus what you have been to", () => {
  it("drops a finished turn you have opened since", () => {
    const [s] = open(sess({ id: "a", phase: "done", attnAt: 500, seenAt: 900 }));
    expect(needsYou(s)).toBe(true);      // the raw fact is unchanged…
    expect(attnPending(s)).toBe(false);  // …but you have already read it
  });
  it("keeps one you have not been back to", () => {
    const [s] = open(sess({ id: "a", phase: "done", attnAt: 500, seenAt: 100 }));
    expect(attnPending(s)).toBe(true);
  });
  it("keeps a blocking permission you have looked at, because looking is not answering", () => {
    const [s] = open(sess({ id: "a", phase: "working", attention: "permission: Bash", attnAt: 500, seenAt: 900 }));
    expect(attnPending(s)).toBe(true);
  });
  it("drops the pane on the stage without waiting for a second click", () => {
    const [s] = open(sess({ id: "a", phase: "done", attnAt: 500, seenAt: 100 }));
    setActiveId("a");
    expect(attnPending(s)).toBe(false);
  });
  it("drops nothing with the clearing rule switched off", () => {
    setAttnPrefs({ ...ATTN_DEFAULTS, clearOnOpen: false });
    const [s] = open(sess({ id: "a", phase: "done", attnAt: 500, seenAt: 900 }));
    expect(attnPending(s)).toBe(true);
  });
});

describe("needsYouSessions — the reactor's queue", () => {
  it("keeps only the sessions that want you", () => {
    open(
      sess({ id: "busy", phase: "working" }),
      sess({ id: "turn", phase: "done" }),
      sess({ id: "shell", kind: "shell", phase: "error" }),
    );
    expect(ids(needsYouSessions())).toEqual(["turn"]);
  });
  it("orders by urgency: blocked, error, your turn", () => {
    open(
      sess({ id: "turn", phase: "done" }),
      sess({ id: "blocked", phase: "working", attention: "Bash" }),
      sess({ id: "broken", phase: "error" }),
    );
    expect(ids(needsYouSessions())).toEqual(["blocked", "broken", "turn"]);
  });
  it("keeps the urgency tier ahead of the order, whichever order is picked", () => {
    // The badge takes its wording and colour from list[0]; a permission sorted below a newer
    // finished turn would announce "1 your turn" with Claude sitting blocked.
    open(
      sess({ id: "turn", phase: "done", attnAt: 900 }),
      sess({ id: "blocked", phase: "working", attention: "Bash", attnAt: 100 }),
    );
    expect(ids(needsYouSessions())).toEqual(["blocked", "turn"]);
    setAttnPrefs({ ...ATTN_DEFAULTS, order: "waiting" });
    expect(ids(needsYouSessions())).toEqual(["blocked", "turn"]);
  });
  it("breaks a tie with the one that just landed, by default", () => {
    open(
      sess({ id: "recent", phase: "done", attnAt: 900 }),
      sess({ id: "oldest", phase: "done", attnAt: 100 }),
      sess({ id: "middle", phase: "done", attnAt: 500 }),
    );
    expect(ids(needsYouSessions())).toEqual(["recent", "middle", "oldest"]);
  });
  it("breaks it the other way when the order is set to longest-waiting", () => {
    setAttnPrefs({ ...ATTN_DEFAULTS, order: "waiting" });
    open(
      sess({ id: "recent", phase: "done", attnAt: 900 }),
      sess({ id: "oldest", phase: "done", attnAt: 100 }),
      sess({ id: "middle", phase: "done", attnAt: 500 }),
    );
    expect(ids(needsYouSessions())).toEqual(["oldest", "middle", "recent"]);
  });
  it("is independent of the sidebar sort, so the reactor stays stable", () => {
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    setProjOrder(["/w/b", "/w/a"]);
    open(
      sess({ id: "a1", project: "a", colorKey: "/w/a", phase: "done", attnAt: 900 }),
      sess({ id: "b1", project: "b", colorKey: "/w/b", phase: "done", attnAt: 100 }),
    );
    expect(ids(orderedSessions())).toEqual(["b1", "a1"]); // the sidebar puts b first…
    expect(ids(needsYouSessions())).toEqual(["a1", "b1"]); // …the reactor still asks when
  });
  it("does not consult the sidebar order even to break an exact tie", () => {
    // Same urgency, same stamp: the stable sort falls back to open order, never to the sidebar's.
    setFavorites([{ name: "a", path: "/w/a" }, { name: "b", path: "/w/b" }]);
    setProjOrder(["/w/b", "/w/a"]);
    open(
      sess({ id: "a1", project: "a", colorKey: "/w/a", phase: "done", attnAt: 100 }),
      sess({ id: "b1", project: "b", colorKey: "/w/b", phase: "done", attnAt: 100 }),
    );
    expect(ids(orderedSessions())).toEqual(["b1", "a1"]);
    expect(ids(needsYouSessions())).toEqual(["a1", "b1"]);
  });
  it("sorts a failed run in beside the agents, by its own urgency", () => {
    open(
      sess({ id: "turn", phase: "done", attnAt: 900 }),
      sess({ id: "run", kind: "task", phase: "error", attnAt: 100 }),
    );
    expect(ids(needsYouSessions())).toEqual(["run", "turn"]); // error outranks your turn
  });
  it("leaves out the ones you have already been to", () => {
    open(
      sess({ id: "read", phase: "done", attnAt: 100, seenAt: 500 }),
      sess({ id: "fresh", phase: "done", attnAt: 900, seenAt: 500 }),
    );
    expect(ids(needsYouSessions())).toEqual(["fresh"]);
  });
  it("is empty when nothing wants you", () => {
    open(sess({ id: "a", phase: "working" }));
    expect(needsYouSessions()).toEqual([]);
  });
});

describe("reactorState / reactorLabel — the badge's one rollup", () => {
  it("lets a blocking permission outrank an error it interrupted", () => {
    expect(reactorState(sess({ phase: "error", attention: "Bash" }))).toBe("attention");
  });
  it("reads an error as an error and everything else as your turn", () => {
    expect(reactorState(sess({ phase: "error" }))).toBe("error");
    expect(reactorState(sess({ phase: "done" }))).toBe("done");
  });
  it("labels each state, singular and plural", () => {
    expect(reactorLabel("attention", 1)).toBe("1 needs you");
    expect(reactorLabel("attention", 3)).toBe("3 need you");
    expect(reactorLabel("error", 1)).toBe("1 error");
    expect(reactorLabel("error", 2)).toBe("2 errors");
    expect(reactorLabel("done", 1)).toBe("1 your turn");
    expect(reactorLabel("done", 4)).toBe("4 your turn");
  });
});

// A task pane, optionally in a run group. `run` carries everything the fold reads.
function taskSess(id: string, o: Partial<Sess> = {}, run: Partial<NonNullable<Sess["run"]>> = {}): Sess {
  return sess({
    id, kind: "task", ...o,
    run: {
      id: "npm:" + id, label: id, source: "npm", sourceFile: "package.json",
      cmd: "npm run " + id, background: false, startedAt: NOW_MS, exitCode: null,
      tail: [], root: "/w/epi", ...run,
    },
  });
}

describe("paneDir — the folder a pane belongs to", () => {
  it("takes a task's discovery root over the cwd its command ran in", () => {
    const t = taskSess("build", { workdir: "/w/epi/02_backend" }, { root: "/w/epi" });
    expect(paneDir(t)).toBe("/w/epi");
    expect(checkoutOf(t, "/fallback")).toBe("/w/epi");
  });
  it("is the workdir for everything else, and for a task with no root", () => {
    expect(paneDir(sess({ workdir: "/w/epi/wt-a" }))).toBe("/w/epi/wt-a");
    expect(paneDir(sess({ kind: "shell", workdir: "/w/epi/02_backend" }))).toBe("/w/epi/02_backend");
    expect(paneDir(taskSess("build", { workdir: "/w/epi/02_backend" }, { root: "" }))).toBe("/w/epi/02_backend");
  });
});

describe("foldRunGroups — a dependsOn chain as one sidebar row", () => {
  it("collapses the members of one launch and leaves everything else alone", () => {
    const items = foldRunGroups([
      sess({ id: "agent" }),
      taskSess("typecheck", {}, { groupId: "g1", groupLabel: "fe-check" }),
      taskSess("lint", {}, { groupId: "g1", groupLabel: "fe-check" }),
      taskSess("test", {}, { groupId: "g1", groupLabel: "fe-check" }),
      taskSess("solo"),
    ]);
    expect(items.map((i) => (i.kind === "group" ? `group:${i.label}` : i.s.id)))
      .toEqual(["agent", "group:fe-check", "solo"]);
    const g = items[1];
    expect(g.kind).toBe("group");
    if (g.kind === "group") expect(ids(g.members)).toEqual(["typecheck", "lint", "test"]);
  });

  it("puts the group where its FIRST member sat, so the caller's sort still decides", () => {
    // A fold that re-sorted would undo the order projectList already chose.
    const items = foldRunGroups([
      taskSess("solo"),
      taskSess("build", {}, { groupId: "g1", groupLabel: "ship" }),
      taskSess("sign", {}, { groupId: "g1", groupLabel: "ship" }),
    ]);
    expect(items.map((i) => (i.kind === "group" ? "GROUP" : i.s.id))).toEqual(["solo", "GROUP"]);
  });

  it("keeps two launches of the same chain apart", () => {
    // groupId is minted per launch: running `fe-check` twice must give two rows, not one with six steps.
    const items = foldRunGroups([
      taskSess("a1", {}, { groupId: "g1", groupLabel: "fe-check" }),
      taskSess("a2", {}, { groupId: "g1", groupLabel: "fe-check" }),
      taskSess("b1", {}, { groupId: "g2", groupLabel: "fe-check" }),
      taskSess("b2", {}, { groupId: "g2", groupLabel: "fe-check" }),
    ]);
    expect(items.length).toBe(2);
    expect(items.every((i) => i.kind === "group")).toBe(true);
  });

  it("renders a group of one as a plain row — a header over one step is noise", () => {
    const items = foldRunGroups([taskSess("only", {}, { groupId: "g1", groupLabel: "fe-check" })]);
    expect(items).toEqual([{ kind: "one", s: expect.objectContaining({ id: "only" }) }]);
  });

  it("never groups a claude or shell pane, whatever it carries", () => {
    const items = foldRunGroups([
      sess({ id: "c", run: { groupId: "g1" } as never }),
      sess({ id: "sh", kind: "shell", run: { groupId: "g1" } as never }),
    ]);
    expect(items.map((i) => i.kind)).toEqual(["one", "one"]);
  });
});

describe("foldRunGroups — a session's split shells nest under it", () => {
  const shell = (id: string, splitOf?: string) => sess({ id, kind: "shell", provider: null, capabilities: [], splitOf });

  it("moves a split shell under its anchor wherever the sort had put it", () => {
    // The sort is by activity, so a shell you just typed in floats above the session it belongs to.
    const items = foldRunGroups([shell("sh1", "c"), sess({ id: "other" }), sess({ id: "c" }), shell("sh2", "c")]);
    expect(items.map((i) => (i.kind === "split" ? `split:${i.s.id}` : i.kind === "one" ? i.s.id : "group")))
      .toEqual(["other", "split:c"]);
    const sp = items[1];
    if (sp.kind === "split") expect(ids(sp.shells)).toEqual(["sh1", "sh2"]);
  });

  it("leaves a shell whose anchor is not in this list as a plain row", () => {
    // Clusters fold per checkout; a shell can only nest under a row that is actually drawn here.
    const items = foldRunGroups([shell("sh", "elsewhere"), sess({ id: "c" })]);
    expect(items.map((i) => i.kind)).toEqual(["one", "one"]);
  });

  it("keeps a plain shell and a session without shells as plain rows", () => {
    const items = foldRunGroups([sess({ id: "c" }), shell("sh")]);
    expect(items.map((i) => i.kind)).toEqual(["one", "one"]);
  });
});

describe("the stage's groups — a run chain or a session with shells beside it", () => {
  const shell = (id: string, splitOf?: string) => sess({ id, kind: "shell", provider: null, capabilities: [], splitOf });

  it("keys a member by its chain, else by the session it was split beside", () => {
    expect(stageKeyOf(taskSess("t", {}, { groupId: "g1" }))).toBe("g1");
    expect(stageKeyOf(shell("sh", "c"))).toBe("c");
    expect(stageKeyOf(sess({ id: "c" }))).toBeUndefined();
    // The anchor is a member of its own split by id; a chain's id is never a session's.
    expect(inStageGroup(sess({ id: "c" }), "c")).toBe(true);
    expect(inStageGroup(shell("sh", "c"), "c")).toBe(true);
    expect(inStageGroup(shell("sh"), "c")).toBe(false);
  });

  it("lists a session's shells in launch order, off the state map by default", () => {
    open(shell("late", "c"), sess({ id: "c" }), shell("early", "c"), shell("other", "d"));
    expect(ids(splitShells("c"))).toEqual(["late", "early"]);
    expect(ids(splitShells("c", [shell("x", "c")]))).toEqual(["x"]);
    expect(splitShells("nobody")).toEqual([]);
  });

  it("anchors ⌘T on the pane on stage, or on the session that pane is split from", () => {
    expect(splitAnchorFor(sess({ id: "c" }))).toBe("c");
    expect(splitAnchorFor(shell("sh", "c"))).toBe("c");
    expect(splitAnchorFor(shell("sh"))).toBe("sh");
  });

  it("never anchors on a task, an external pane, or nothing", () => {
    // A shell split into a run's output read as part of the run; an external session has no pane.
    expect(splitAnchorFor(taskSess("t", {}, { groupId: "g1" }))).toBeNull();
    expect(splitAnchorFor(taskSess("solo"))).toBeNull();
    expect(splitAnchorFor(sess({ id: "x", external: true }))).toBeNull();
    expect(splitAnchorFor(null)).toBeNull();
  });
});

describe("groupPhase — worst-of, so one row answers 'did my chain pass?'", () => {
  const p = (...phases: Sess["phase"][]) => groupPhase(phases.map((ph, i) => taskSess("s" + i, { phase: ph })));

  it("lets a failure outrank anything that came after it", () => {
    // A failed build stops the chain, so the steps behind it never run; last-of would report `done`.
    expect(p("error", "done")).toBe("error");
    expect(p("done", "error", "idle")).toBe("error");
  });
  it("is not done while any step is still going", () => {
    expect(p("done", "working")).toBe("working");
    expect(p("done", "thinking")).toBe("working");
  });
  it("reads a step queued behind a sequential dependency as still working", () => {
    expect(p("done", "idle")).toBe("working");
  });
  it("is done only when every step is", () => {
    expect(p("done", "done", "done")).toBe("done");
  });
  it("is ended only when every step is", () => {
    expect(p("ended", "ended")).toBe("ended");
    expect(p("ended", "done")).toBe("done");
  });
});

describe("nextInGroup — closing one tile stays in the mosaic", () => {
  const m = (...ids: string[]) => ids.map((id) => taskSess(id, {}, { groupId: "g1" }));
  it("promotes the tile that FOLLOWS the one closing", () => {
    // The grid reflows into the gap, so the tile after the closed one takes its place.
    expect(nextInGroup(m("a", "b", "c"), "a")?.id).toBe("b");
    expect(nextInGroup(m("a", "b", "c"), "b")?.id).toBe("c");
  });
  it("falls back to the previous tile when the last one closes", () => {
    expect(nextInGroup(m("a", "b", "c"), "c")?.id).toBe("b");
  });
  it("has nothing to offer when the group had one member", () => {
    expect(nextInGroup(m("only"), "only")).toBeNull();
  });
  it("returns null for a session that isn't in the group at all", () => {
    // the caller then falls back to nextAfterClose
    expect(nextInGroup(m("a", "b"), "elsewhere")).toBeNull();
  });
});

describe("isExited — the process behind the pane is gone", () => {
  it("reads the phase for claude and shell panes", () => {
    expect(isExited(sess({ phase: "ended" }))).toBe(true);
    expect(isExited(sess({ kind: "shell", phase: "ended" }))).toBe(true);
    expect(isExited(sess({ phase: "working" }))).toBe(false);
    // "done" is a live claude pane whose turn finished — NOT an exited one.
    expect(isExited(sess({ phase: "done" }))).toBe(false);
  });
  it("reads the phase for an agent pane too — pty-exit is the only thing that ends one", () => {
    expect(isExited(sess({ kind: "agent", phase: "ended" }))).toBe(true);
    expect(isExited(sess({ kind: "agent", phase: "idle" }))).toBe(false);
  });
  it("reads the exit code for a task — its done/error phases are live states elsewhere", () => {
    expect(isExited(taskSess("t"))).toBe(false);                                   // running
    expect(isExited(taskSess("t", { phase: "done" }, { exitCode: 0 }))).toBe(true);
    expect(isExited(taskSess("t", { phase: "error" }, { exitCode: 1 }))).toBe(true);
    // A task pane with no run record yet cannot claim to have exited.
    expect(isExited(sess({ kind: "task", phase: "error" }))).toBe(false);
  });
});

describe("ptyGone — the pane's process exited, not just its conversation", () => {
  it("ignores the ended phase SessionEnd sets on /clear and /compact", () => {
    expect(ptyGone(sess({ phase: "ended" }))).toBe(false);
    expect(ptyGone(sess({ phase: "ended", ptyExited: true }))).toBe(true);
    expect(ptyGone(sess({ kind: "shell", phase: "idle", ptyExited: true }))).toBe(true);
  });
  it("reads a task's exit code", () => {
    expect(ptyGone(taskSess("t"))).toBe(false);
    expect(ptyGone(taskSess("t", { phase: "done" }, { exitCode: 0 }))).toBe(true);
  });
});

describe("midFlight — work in flight, the question a branch switch asks", () => {
  it("counts a claude pane only while its turn is actually moving", () => {
    expect(midFlight(sess({ phase: "working" }))).toBe(true);
    expect(midFlight(sess({ phase: "thinking" }))).toBe(true);
    // A blocking permission is mid-turn too: the tool call fires the instant you allow it.
    expect(midFlight(sess({ phase: "idle", attention: "Bash" }))).toBe(true);
    // Waiting on you is not touching the tree; a parked conversation must not make a folder unswitchable.
    expect(midFlight(sess({ phase: "idle" }))).toBe(false);
    expect(midFlight(sess({ phase: "done" }))).toBe(false);
    expect(midFlight(sess({ phase: "error" }))).toBe(false);
    expect(midFlight(sess({ phase: "ended" }))).toBe(false);
  });
  it("never counts a shell — it is the prompt you would type `git switch` into", () => {
    expect(midFlight(sess({ kind: "shell", phase: "working" }))).toBe(false);
    expect(midFlight(sess({ kind: "shell", phase: "idle" }))).toBe(false);
  });
  it("never counts a third-party agent — it would block the checkout forever", () => {
    // Nothing reports an agent pane idle, so a `true` here would hold the checkout as long as it is open.
    expect(midFlight(sess({ kind: "agent", phase: "idle" }))).toBe(false);
    expect(midFlight(sess({ kind: "agent", phase: "working" }))).toBe(false);
    expect(midFlight(sess({ kind: "agent", attention: "Bash" }))).toBe(false);
  });
  it("counts a task until it exits, whatever phase it is showing", () => {
    expect(midFlight(taskSess("build"))).toBe(true);
    // A run's done/error are its exit code: once it has one, the branch under it is free to move.
    expect(midFlight(taskSess("build", { phase: "done" }, { exitCode: 0 }))).toBe(false);
    expect(midFlight(taskSess("build", { phase: "error" }, { exitCode: 1 }))).toBe(false);
    // A background run is still a run: it holds the tree for as long as it lives.
    expect(midFlight(taskSess("watch", {}, { background: true }))).toBe(true);
  });
});

describe("canShelve — which panes can be stopped and kept", () => {
  it("takes an integrated agent with a resumable conversation", () => {
    expect(canShelve(sess({ phase: "idle" }))).toBe(true);
    // Phase says nothing about it: an ended pane is the clearest case, its buffer being pure cost.
    expect(canShelve(sess({ phase: "ended" }))).toBe(true);
    expect(canShelve(sess({ phase: "working" }))).toBe(true);
  });

  it("refuses a pane with no conversation to come back to", () => {
    expect(canShelve(sess({ kind: "shell" }))).toBe(false);
    expect(canShelve(taskSess("build"))).toBe(false);
    // A terminal-only agent advertises no resume, so ⟲ on its shelved row could only fail.
    expect(canShelve(sess({ kind: "agent" }))).toBe(false);
  });

  it("refuses another provider's pane until its conversation has an id of its own", () => {
    const agy = { provider: "antigravity", capabilities: ["session-state", "resume"] as Sess["capabilities"] };
    expect(canShelve(sess({ ...agy, id: "pane", resumeId: "pane" }))).toBe(false);
    expect(canShelve(sess({ ...agy, id: "pane", resumeId: "conv-1" }))).toBe(true);
  });

  it("refuses a session running in the user's own terminal", () => {
    // `kill_session` cannot reach it, so the row would go while the agent ran on in Ghostty.
    expect(canShelve(sess({ external: true }))).toBe(false);
  });

  it("refuses a pane with no directory, since a resume runs in the original one", () => {
    expect(canShelve(sess({ workdir: "" }))).toBe(false);
  });
});

describe("midWork — what a shelve would interrupt", () => {
  it("agrees with midFlight on a turn in progress", () => {
    expect(midWork(sess({ phase: "working" }))).toBe(true);
    expect(midWork(sess({ phase: "thinking" }))).toBe(true);
    expect(midWork(sess({ phase: "idle", attention: "Bash" }))).toBe(true);
    expect(midWork(sess({ phase: "idle" }))).toBe(false);
    expect(midWork(sess({ phase: "ended" }))).toBe(false);
  });

  it("adds the one case midFlight misses: a finished turn whose fan-out runs on", () => {
    // `Stop` fires while a Workflow's fleet runs on, so the pane is `done` with no attention;
    // midFlight says no, and stopping it would kill the run.
    const s = sess({ phase: "done", ...fleet(12, 4), lastActivity: NOW_MS });
    expect(midFlight(s)).toBe(false);
    expect(midWork(s, NOW_MS)).toBe(true);
  });
});

describe("dormantBusy — a live session must not be offered for restore", () => {
  it("is busy while an Episko pane holds it, by launch id or rotated resume id", () => {
    open(sess({ id: "a", resumeId: "rot" }));
    expect(dormantBusy(dorm({ id: "a", resumeId: "rot" }))).toBe(true);
    expect(dormantBusy(dorm({ id: "other", resumeId: "rot" }))).toBe(true);
    expect(dormantBusy(dorm({ id: "other", resumeId: "other" }))).toBe(false);
  });

  it("is busy while it runs in someone else's terminal", () => {
    setExternals([ext({ session_id: "d1" })]);
    expect(dormantBusy(dorm({ id: "d1", resumeId: "d1" }))).toBe(true);
  });

  it("is busy while only the BACKEND holds its PTY — a webview reload orphan (#47)", () => {
    // After a reload the map is empty but the process lives, and `list_external_sessions` excludes
    // owned pids; without this set a second --resume would interleave the transcript it still owns.
    setBackendLive(new Set(["claude:d1"]));
    expect(dormantBusy(dorm({ id: "d1", resumeId: "d1" }))).toBe(true);
    // the backend map is keyed by the launch id, which the roster's `id` still holds after a rotation
    expect(dormantBusy(dorm({ id: "d1", resumeId: "rotated-later" }))).toBe(true);
    expect(dormantBusy(dorm({ id: "gone", resumeId: "gone" }))).toBe(false);
  });

  it("frees the row once the orphan's process exits and the poll catches up", () => {
    setBackendLive(new Set());
    expect(dormantBusy(dorm({ id: "d1", resumeId: "d1" }))).toBe(false);
  });

  it("is busy while another machine is being handed it, and free once it came back", () => {
    const rec = { id: "h", dir: "out" as const, resumeId: "d1", peer: { user: "ben" }, at: 0 };
    setHandoffs([{ ...rec, state: "offered" }]);
    expect(dormantBusy(dorm({ id: "d1", resumeId: "d1" }))).toBe(true);
    setHandoffs([{ ...rec, state: "done" }]);
    expect(dormantBusy(dorm({ id: "d1", resumeId: "d1" }))).toBe(true);
    setHandoffs([{ ...rec, state: "returned" }]);
    expect(dormantBusy(dorm({ id: "d1", resumeId: "d1" }))).toBe(false);
  });

  it("keys live conversations by provider as well as thread id", () => {
    setBackendLive(new Set(["codex:d1"]));
    expect(dormantBusy(dorm({ id: "d1", provider: "claude" }))).toBe(false);
    expect(dormantBusy(dorm({ id: "d1", provider: "codex" }))).toBe(true);
  });
});

describe("orphanAdoptions — which reload orphans get a pane rebuilt (#47)", () => {
  const live = (o: Partial<{ id: string; kind: string; provider: string | null; workdir: string }> = {}) =>
    ({ id: "o1", kind: "agent", provider: "claude", workdir: "/w/epi", ...o });

  it("adopts a claude orphan under its roster identity", () => {
    const out = orphanAdoptions([live()], [dorm({ id: "o1", resumeId: "rot", project: "Epi!" })]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("o1");
    expect(out[0].meta?.resumeId).toBe("rot");
    expect(out[0].meta?.project).toBe("Epi!");
  });

  it("still adopts an orphan the roster forgot, with meta null", () => {
    // A running conversation is worth more than a tidy label; the caller derives one from the workdir.
    const out = orphanAdoptions([live()], []);
    expect(out).toEqual([{ id: "o1", workdir: "/w/epi", provider: "claude", meta: null }]);
  });

  it("reattaches an integrated Codex pane with its provider identity", () => {
    const out = orphanAdoptions([live({ provider: "codex" })], [dorm({ id: "o1", provider: "codex" })]);
    expect(out[0]?.provider).toBe("codex");
    expect(out[0]?.meta?.provider).toBe("codex");
  });

  it("leaves shells and tasks alone — their metadata did not survive the reload", () => {
    expect(orphanAdoptions([live({ kind: "shell" }), live({ id: "o2", kind: "task" })], [])).toEqual([]);
  });

  it("never adopts a pane the frontend already has", () => {
    open(sess({ id: "o1" }));
    expect(orphanAdoptions([live()], [])).toEqual([]);
  });
});

describe("adoptIdentity — which project an adopted orphan lists under", () => {
  // What `worktree_heads` returns for a repo with one linked checkout, in Rust's normalised spelling.
  const heads: WtHead[] = [
    { path: "/w/epi", branch: "main", is_main: true, exists: true },
    { path: "/w/.cc-worktrees/epi/feat-undo-redo", branch: "feat/undo-redo", is_main: false, exists: true },
  ];

  it("takes the roster's identity verbatim and never re-derives over it", () => {
    // A worktree launch pins colorKey to the repo, and a renamed project has no other home.
    const m = dorm({ project: "Epi!", colorKey: "/w/epi", workdir: "/w/.cc-worktrees/epi/feat-undo-redo", worktree: "feat/undo-redo", branch: "feat/undo-redo" });
    expect(adoptIdentity(m.workdir, m, heads)).toEqual({
      project: "Epi!", colorKey: "/w/epi", worktree: "feat/undo-redo", branch: "feat/undo-redo",
    });
  });

  it("files a roster-less worktree pane under its REPO, not as a project of its own", () => {
    expect(adoptIdentity("/w/.cc-worktrees/epi/feat-undo-redo", null, heads)).toEqual({
      project: "epi", colorKey: "/w/epi", worktree: "feat/undo-redo", branch: "feat/undo-redo",
    });
  });

  it("leaves a roster-less pane in the repo root as the project itself", () => {
    expect(adoptIdentity("/w/epi", null, heads)).toEqual({
      project: "epi", colorKey: "/w/epi", worktree: null, branch: "main",
    });
  });

  it("resolves a folder INSIDE a checkout to that checkout", () => {
    // A task declares its own cwd and a shell inherits it, so a pane can sit deep in its checkout.
    expect(adoptIdentity("/w/.cc-worktrees/epi/feat-undo-redo/ui/src", null, heads))
      .toMatchObject({ colorKey: "/w/epi", worktree: "feat/undo-redo" });
  });

  it("levels the two spellings the comparison actually gets", () => {
    // Rust normalises its side (upper-cased drive, backslashes); a `Sess.workdir` is as the user picked it.
    const win: WtHead[] = [
      { path: "E:\\w\\epi", branch: "main", is_main: true, exists: true },
      { path: "E:\\w\\.cc-worktrees\\epi\\feat", branch: "feat/x", is_main: false, exists: true },
    ];
    expect(adoptIdentity("e:/w/.cc-worktrees/epi/feat/", null, win))
      .toMatchObject({ project: "epi", colorKey: "E:\\w\\epi", worktree: "feat/x" });
  });

  it("fails closed on a folder no repo claims", () => {
    // No roster, a scratch dir, an unreadable repo: never file a pane under a repo we could not find.
    expect(adoptIdentity("/w/scratch/thing", null, [])).toEqual({
      project: "thing", colorKey: "/w/scratch/thing", worktree: null, branch: "",
    });
  });

  it("names an unnamed roster entry after the key it kept", () => {
    expect(adoptIdentity("/w/epi", dorm({ project: "", colorKey: "/w/epi" }), heads).project).toBe("epi");
  });
});

describe("pickAgent — which agent a launch in this project starts", () => {
  const cli = (id: string, label = id): AgentCli =>
    ({ id, label, mark: id.slice(0, 2), bin: id, path: `/usr/local/bin/${id}`, capabilities: [] });
  // Known to Episko but not installed here: what `list_agents` returns for these and the picker greys out.
  const gone = (id: string, label = id): AgentCli => ({ ...cli(id, label), path: null });
  const avail = [cli("codex", "Codex"), cli("gemini", "Gemini CLI")];

  it("prefers the project override, then the global default, then Claude", () => {
    expect(pickAgent("/repo", "claude", {}, avail).id).toBe("claude");
    expect(pickAgent("/repo", "codex", {}, avail).id).toBe("codex");
    expect(pickAgent("/repo", "codex", { "/repo": "gemini" }, avail).id).toBe("gemini");
    // The override is per project, so another repo still follows the default.
    expect(pickAgent("/other", "codex", { "/repo": "gemini" }, avail).id).toBe("codex");
  });

  it("falls back to Claude when a stored id is no longer installed", () => {
    // Both prefs are ids in localStorage and `avail` is re-probed at startup, so uninstalling an
    // agent must not break ⌘N: the worst case is the wrong agent, never none.
    expect(pickAgent("/repo", "opencode", {}, avail).id).toBe("claude");
    expect(pickAgent("/repo", "codex", {}, []).id).toBe("claude");
    // A dead override drops to the default, not straight to Claude; Claude is the floor of the cascade.
    expect(pickAgent("/repo", "codex", { "/repo": "opencode" }, avail).id).toBe("codex");
    // …and when the default is dead too, the floor is where it lands.
    expect(pickAgent("/repo", "kiro", { "/repo": "opencode" }, avail).id).toBe("claude");
  });

  it("refuses an agent that is listed but not installed", () => {
    // `list_agents` returns the whole catalogue, so being in `avail` does not mean the binary is there;
    // a preference naming an uninstalled agent must not send ⌘N at a missing binary.
    const mixed = [...avail, gone("opencode", "OpenCode")];
    expect(pickAgent("/repo", "opencode", {}, mixed).id).toBe("claude");
    expect(pickAgent("/repo", "codex", { "/repo": "opencode" }, mixed).id).toBe("codex");
    expect(pickAgent("/repo", "gemini", {}, mixed).id).toBe("gemini");
  });

  it("never needs claude to be in the probed list", () => {
    // `available_agents` omits claude, which goes through spawn_claude, so it must resolve on an empty probe.
    expect(pickAgent("/repo", "claude", {}, [])).toEqual(CLAUDE_CLI);
    expect(pickAgent("/repo", "claude", { "/repo": "claude" }, [])).toEqual(CLAUDE_CLI);
  });

  it("returns the whole catalogue entry, including its launch metadata", () => {
    expect(pickAgent("/repo", "codex", {}, avail)).toEqual(avail[0]);
  });
});

describe("resumeAgent — durable provider identity", () => {
  const codex: AgentCli = {
    id: "codex", label: "Codex", mark: "Cx", bin: "codex", path: null, capabilities: [],
  };

  it("keeps legacy Claude rows and known provider rows on their own provider", () => {
    expect(resumeAgent(undefined, [codex])).toBe(CLAUDE_CLI);
    expect(resumeAgent("claude", [codex])).toBe(CLAUDE_CLI);
    expect(resumeAgent("codex", [codex])).toBe(codex);
  });

  it("refuses an unknown provider instead of silently resuming it as Claude", () => {
    expect(resumeAgent("future-agent", [codex])).toBeUndefined();
  });
});

describe("an agent group: a maintenance session's panes on one stage", () => {
  const member = (id: string, n: number, o: Partial<Sess> = {}) =>
    sess({ id, project: `p${n}`, group: { id: "g1", label: "Maintenance", what: `line ${n}`, n }, ...o });

  it("is a stage group keyed by its id, and a shell split beside a member is not in it", () => {
    const m = member("a", 0);
    const shell = sess({ id: "sh", kind: "shell", splitOf: "a" });
    expect(groupKey(m)).toBe("g1");
    expect(stageKeyOf(m)).toBe("g1");
    expect(inStageGroup(m, "g1")).toBe(true);
    expect(groupKey(shell)).toBeUndefined();
    expect(stageKeyOf(shell)).toBe("a");
    expect(inStageGroup(shell, "g1")).toBe(false);
    expect(inStageGroup(shell, "a")).toBe(true);
  });

  it("is never folded in the sidebar: its members sit under their own projects", () => {
    const items = foldRunGroups([member("a", 0), member("b", 1)]);
    expect(items.map((i) => i.kind)).toEqual(["one", "one"]);
  });

  it("orders a session's tiles as ticked, a chain's by when each started", () => {
    const list = [member("c", 2), member("a", 0), member("b", 1), sess({ id: "x" })];
    expect(stageMembers("g1", list).map((s) => s.id)).toEqual(["a", "b", "c"]);
    const chain = [taskSess("late", {}, { groupId: "r", startedAt: 20 }), taskSess("early", {}, { groupId: "r", startedAt: 10 }), taskSess("lone", {}, { startedAt: 5 })];
    expect(stageMembers("r", chain).map((s) => s.id)).toEqual(["early", "late"]);
    expect(stageMembers("nobody", chain)).toEqual([]);
  });

  describe("groupFocus", () => {
    it("takes a chain to its failure, else its newest step", () => {
      const a = taskSess("a", {}, { groupId: "r", startedAt: 10 }), b = taskSess("b", {}, { groupId: "r", startedAt: 20 });
      expect(groupFocus([a, b], null)?.id).toBe("b");
      expect(groupFocus([a, b], "a")?.id, "a chain ignores the active tile").toBe("b");
      expect(groupFocus([{ ...a, phase: "error" }, b], null)?.id).toBe("a");
    });

    it("keeps a session on the tile being read, so a late member never takes the keyboard", () => {
      const list = [member("a", 0), member("b", 1), member("c", 2, { phase: "error" })];
      expect(groupFocus(list, "b")?.id).toBe("b");
      expect(groupFocus(list, "elsewhere")?.id).toBe("a");
      expect(groupFocus(list, null)?.id).toBe("a");
    });

    it("has nothing to focus in an empty group", () => {
      expect(groupFocus([], "a")).toBeNull();
    });
  });

  describe("memberTakesStage", () => {
    it("gives the first member the stage, wherever you are", () => {
      expect(memberTakesStage(true, "g1", null, null)).toBe(true);
      expect(memberTakesStage(true, "g1", null, "other")).toBe(true);
    });
    it("re-tiles for a later member while a session holds the stage on this group", () => {
      expect(memberTakesStage(false, "g1", "g1", "a")).toBe(true);
    });
    it("never pulls you back to the mosaic from a mirror, which leaves stageGroup set", () => {
      expect(memberTakesStage(false, "g1", "g1", null)).toBe(false);
    });
    it("leaves you on another pane or another group", () => {
      expect(memberTakesStage(false, "g1", null, "other")).toBe(false);
      expect(memberTakesStage(false, "g1", "g2", "other")).toBe(false);
    });
  });

  describe("paneCapName", () => {
    it("names a task by its label", () => {
      expect(paneCapName(taskSess("build"))).toBe("build");
    });
    it("names a member by its project and what it is on, until a first prompt gives its title something to say", () => {
      const asked = [{ id: "p", text: "go", at: 1 }];
      expect(paneCapName(member("a", 3))).toBe("p3 · line 3");
      expect(paneCapName(member("a", 3, { title: "Claude Code" })), "the idle REPL's own title").toBe("p3 · line 3");
      expect(paneCapName(member("a", 3, { title: "Fix the e2e run", prompts: asked }))).toBe("p3 · Fix the e2e run");
      expect(paneCapName(member("a", 3, { title: "", prompts: asked }))).toBe("p3 · line 3");
    });
    it("leaves everything else as it was", () => {
      expect(paneCapName(sess({ title: "Claude Code" }))).toBe("Claude Code");
      expect(paneCapName(sess({ title: "", kind: "shell" }))).toBe("shell");
      expect(paneCapName(sess({ title: "", kind: "agent", provider: "codex" }))).toBe("codex");
      expect(paneCapName(sess({ title: "", kind: "agent", provider: null }))).toBe("pane");
    });
  });

  describe("checkoutBusy", () => {
    const heads: WtHead[] = [
      { path: "/w/epi", branch: "main", is_main: true, exists: true },
      { path: "/wt/maint-ci", branch: "maint/ci", is_main: false, exists: true },
    ];
    it("answers for a live agent in that checkout, a subfolder of it included", () => {
      expect(checkoutBusy("/wt/maint-ci", heads, [sess({ workdir: "/wt/maint-ci", phase: "working" })], [])).toBe(true);
      expect(checkoutBusy("/wt/maint-ci", heads, [sess({ workdir: "/wt/maint-ci/src", phase: "idle" })], [])).toBe(true);
      // One whose spawn failed holds nothing, or the retry would be refused until its pane is closed.
      expect(checkoutBusy("/wt/maint-ci", heads, [sess({ workdir: "/wt/maint-ci", phase: "idle", ptyExited: true })], [])).toBe(false);
    });
    it("does not count another checkout, an exited agent, or a shell", () => {
      expect(checkoutBusy("/wt/maint-ci", heads, [sess({ workdir: "/w/epi" })], [])).toBe(false);
      expect(checkoutBusy("/wt/maint-ci", heads, [sess({ workdir: "/wt/maint-ci", phase: "ended" })], [])).toBe(false);
      expect(checkoutBusy("/wt/maint-ci", heads, [sess({ workdir: "/wt/maint-ci", kind: "shell" })], [])).toBe(false);
      expect(checkoutBusy("/wt/maint-ci", heads, [], [])).toBe(false);
    });
    it("counts an agent running outside Episko", () => {
      expect(checkoutBusy("/wt/maint-ci", heads, [], [ext({ cwd: "/wt/maint-ci" })])).toBe(true);
    });
    it("still knows a checkout by its exact path when the roster has not caught up", () => {
      expect(checkoutBusy("/wt/maint-ci", [], [sess({ workdir: "/wt/maint-ci" })], [])).toBe(true);
    });
  });
});

describe("fleetDot — the fleet session's dot on the header's search field", () => {
  const fleetSess = (o: Partial<Sess> = {}) => sess({ id: "f", project: "Fleet", workdir: "/app/fleet", colorKey: "/app/fleet", ...o });
  beforeEach(() => setFleetDir("/app/fleet"));
  it("shows nothing when the fleet session is not running and nothing finished", () => {
    open(sess({ id: "a", phase: "working" }));
    expect(fleetSession()).toBeUndefined();
    expect(fleetDot(false, 0)).toBe("");
  });
  it("is waiting for a cleanup, or a fleet session blocked on you, before anything else", () => {
    expect(fleetDot(true, 0)).toBe("waiting");
    open(fleetSess({ phase: "working", attention: "Bash" }));
    expect(fleetDot(false, 0)).toBe("waiting");
  });
  it("is working while the fleet session works", () => {
    open(fleetSess({ phase: "thinking" }));
    expect(fleetSession()?.id).toBe("f");
    expect(fleetDot(false, 0)).toBe("working");
  });
  it("is done for a turn that ended after the palette was last opened, and not before", () => {
    const [a] = open(sess({ id: "a", phase: "done" }));
    syncAttn(NOW_MS);
    expect(a.attnAt).toBe(NOW_MS);
    expect(fleetDot(false, NOW_MS - 1)).toBe("done");
    expect(fleetDot(false, NOW_MS)).toBe("");
  });
  it("forgets a finished turn you have already been to", () => {
    const [a] = open(sess({ id: "a", phase: "done" }));
    syncAttn(NOW_MS);
    a.seenAt = NOW_MS + 1;
    expect(fleetDot(false, 0)).toBe("");
  });  it("does not take a fleet pane whose PTY is gone, or never spawned, for the running one", () => {
    open(fleetSess({ phase: "idle", ptyExited: true }));
    expect(fleetSession()).toBeUndefined();
    expect(fleetDot(false, 0)).toBe("");
    open(fleetSess({ id: "g", phase: "ended" })); // /clear "ends" a REPL that still runs
    expect(fleetSession()?.id).toBe("g");
  });
  it("leaves no neighbour to jump to when it closes, and gives a terminal beside it a row", () => {
    const [f] = open(fleetSess(), sess({ id: "a" }));
    expect(nextAfterClose(f)).toBeNull();
    open(sess({ id: "sh", kind: "shell", workdir: "/app/fleet", colorKey: "/app/fleet" }));
    expect(allProjects().find((p) => p.loose)?.sessions.map((s) => s.id)).toEqual(["sh"]);
  });
  it("picks the fleet's newest shelved conversation back up, never a project's or a running one", () => {
    setDormants([
      dorm({ id: "p", workdir: "/w/epi", lastActivity: 9 }),
      dorm({ id: "old", resumeId: "old", workdir: "/app/fleet", colorKey: "/app/fleet", lastActivity: 1 }),
      dorm({ id: "new", resumeId: "new", workdir: "/app/fleet", colorKey: "/app/fleet", lastActivity: 5 }),
    ]);
    expect(fleetDormant()?.id).toBe("new");
    open(sess({ id: "x", resumeId: "new", workdir: "/app/fleet", ptyExited: true }));
    expect(fleetDormant()?.id).toBe("new"); // its pane is over, or its resume failed: nothing holds it
    open(sess({ id: "y", resumeId: "new", workdir: "/app/fleet" }));
    expect(fleetDormant()?.id).toBe("old");
    setDormants([dorm({ id: "p", workdir: "/w/epi" })]);
    expect(fleetDormant()).toBeUndefined();
  });
});

describe("foldPast: a project's earlier shelved rows", () => {
  const d = (id: string, lastActivity: number) => ({ id, lastActivity });
  const ids = (r: { shown: { id: string }[] }) => r.shown.map((x) => x.id);
  it("folds nothing until two would hide behind the newest", () => {
    expect(foldPast([d("a", 2), d("b", 1)], false, null)).toEqual({ shown: [d("a", 2), d("b", 1)], hidden: 0, earlier: 0 });
    expect(foldPast([], false, null).earlier).toBe(0);
  });
  it("keeps the newest by its activity, not its place in the list", () => {
    const r = foldPast([d("a", 1), d("b", 3), d("c", 2)], false, null);
    expect(ids(r)).toEqual(["b"]);
    expect(r).toMatchObject({ hidden: 2, earlier: 2 });
  });
  it("never folds away the row on stage", () => {
    const r = foldPast([d("a", 3), d("b", 2), d("c", 1)], false, "c");
    expect(ids(r)).toEqual(["a", "c"]);
    expect(r.hidden).toBe(1);
  });
  it("shows every row unfolded and still counts the earlier ones for the fold back", () => {
    const r = foldPast([d("a", 3), d("b", 2), d("c", 1)], true, null);
    expect(ids(r)).toEqual(["a", "b", "c"]);
    expect(r).toMatchObject({ hidden: 0, earlier: 2 });
  });
});
