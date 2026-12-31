import "./localstorage";
import { describe, expect, it } from "vitest";
import { against, ageHere, captureLabel, firstPick, suggestBefore, type AtlasCapture, type AtlasList } from "../src/atlas";
import { capturedTips, historyMade, historyMenu, historyRuns, knownRuns, noHistory, plainRef, rangeRun, type AtlasPast } from "../src/atlashistory";
import type { GraphCommit } from "../src/graph";
import { execCmd, withArgs } from "../src/tasks";
import type { Runnable } from "../src/types";

const SHA = "a1b2c3d4".repeat(5), P1 = "1".repeat(40), P2 = "2".repeat(40);
const commit = (over: Partial<GraphCommit> = {}): GraphCommit =>
  ({ sha: SHA, short: SHA.slice(0, 7), parents: [P1], subject: "s", author: "a", unix: 0, rel: "", refs: "", ...over });
const ids = (c: GraphCommit, base: string | null = "dev") => historyRuns(c, base, "main").map((r) => r.id);

describe("what is offered for a commit", () => {
  it("compares it with the commit before it, and everything after it with the checkout", () => {
    const [one, since] = historyRuns(commit(), "dev", "feat/x");
    expect(one).toMatchObject({ id: "commit", args: ["--since", P1, "--to", SHA], shows: ".out-a1b2c3d4" });
    expect(since).toMatchObject({ id: "since", args: ["--since", SHA, "--commits"], shows: ".out" });
    expect(since.sub).toContain("feat/x as it is now");
  });
  it("compares a merge with the line it went into, and the first commit with nothing", () => {
    expect(historyRuns(commit({ parents: [P1, P2] }), null, "main")[0].args).toEqual(["--since", P1, "--to", SHA]);
    expect(ids(commit({ parents: [] }))).toEqual(["since"]);
  });
  it("offers a branch once, against the main checkout's, and no tag", () => {
    const refs = "refs/heads/feat/x, refs/remotes/origin/feat/x, tag: refs/tags/v1, refs/remotes/origin/feat/y";
    expect(ids(commit({ refs }))).toEqual(["ref:feat/x", "ref:origin/feat/y", "commit", "since"]);
    expect(historyRuns(commit({ refs }), "dev", "main")[0]).toMatchObject({ args: ["--since", "dev", "--to", "feat/x", "--commits"], shows: ".out-a1b2c3d4" });
    expect(ids(commit({ refs }), null)).toEqual(["commit", "since"]);
  });
  it("measures a branch from what the main checkout's tracks, where that is newer", () => {
    expect(historyRuns(commit({ refs: "refs/heads/feat/x" }), "origin/main", "main")[0]).toMatchObject({
      sub: expect.stringContaining("Since it left origin/main"), args: ["--since", "origin/main", "--to", "feat/x", "--commits"],
    });
  });
  it("offers nothing against itself, and does not mistake a branch that ends the same", () => {
    expect(ids(commit({ refs: "HEAD -> refs/heads/dev, refs/remotes/origin/dev" }))).toEqual(["commit", "since"]);
    expect(ids(commit({ refs: "refs/remotes/origin/dev" }))).toEqual(["commit", "since"]);
    expect(ids(commit({ refs: "refs/heads/feat/dev" }))).toEqual(["ref:feat/dev", "commit", "since"]);
  });
  it("puts nothing but a plain name into the command", () => {
    for (const r of ["feat/x", "origin/fix/pdf-lecks", "größe", "v1.2"]) expect(plainRef(r)).toBe(true);
    for (const r of ["-x", "a;b", "a$(b)", "a`b`", "a&b", "a|b", "a'b", "a b", "%PATH%", ""]) expect(plainRef(r)).toBe(false);
    expect(historyRuns(commit({ refs: "refs/heads/a;b" }), "dev", "main")[0].args).toEqual(["--since", "dev", "--to", SHA, "--commits"]);
    expect(ids(commit({ refs: "refs/heads/x" }), "a;b")).toEqual(["commit", "since"]);
  });
});

const task = (over: Partial<Runnable> = {}): Runnable => ({
  id: "npm:atlas", label: "atlas", detail: "atlas capture", source: "npm", sourceFile: "package.json", group: null,
  exec: { mode: "argv", program: "pnpm", args: ["run", "atlas"] }, cwd: "/w", env: {}, background: false, inputs: [], dependsOn: [], dependsOrder: "parallel",
  blocked: null, compound: false, defaultFor: null, ...over,
} as Runnable);

describe("the project's own task with a commit", () => {
  it("gets the arguments behind it, for npm after a --", () => {
    expect(execCmd(withArgs(task(), ["--since", "dev"]))).toBe("pnpm run atlas --since dev");
    expect(execCmd(withArgs(task({ exec: { mode: "argv", program: "npm", args: ["run", "atlas"] } }), ["--since", "dev"]))).toBe("npm run atlas -- --since dev");
    expect(execCmd(withArgs(task({ source: "episko", exec: { mode: "shell", line: "atlas capture" } }), ["--since", "dev"]))).toBe("atlas capture --since dev");
    const t = task();
    expect(withArgs(t, undefined)).toBe(t);
  });
  it("can only be one that ends in the capture", () => {
    expect(noHistory(task())).toBeNull();
    expect(noHistory(task({ detail: "node ../x/cli.mjs capture --workers 4" }))).toBeNull();
    expect(noHistory(task({ source: "episko", exec: { mode: "shell", line: "atlas capture" } }))).toBeNull();
    for (const t of [task({ detail: "atlas capture && atlas view" }), task({ detail: "node shots.mjs" }), task({ source: "just", detail: "capture", exec: { mode: "argv", program: "just", args: ["atlas"] } })]) {
      expect(noHistory(t)).toContain("ends in");
    }
    expect(noHistory(null)).toContain("no task named atlas");
    expect(noHistory(task({ blocked: "pnpm is not installed" }))).toContain("pnpm is not installed");
  });
  it("shows why in the menu and lets nothing be picked", () => {
    const [g] = historyMenu(historyRuns(commit(), "dev", "main"), "no");
    expect(g.items.every((i) => i.disabled)).toBe(true);
    expect(g.warn).toBe("no");
    expect(historyMenu(historyRuns(commit(), "dev", "main"), null)[0].items.some((i) => i.disabled)).toBe(false);
  });
});

const cap = (name: string, day: number, over: Partial<AtlasCapture> = {}): AtlasCapture => ({
  dir: `/w/atlas/${name}`, checkout: "/w", name, product: "Demo", capturedAt: `2026-12-${day}T08:00:00.000Z`,
  commit: "ffff0000", branch: "main", behind: 0, screens: 2, stories: 0, failed: [], error: null, ...over,
});
const list = (captures: AtlasCapture[]): AtlasList => ({ checkouts: [{ path: "/w", branch: "main", isMain: true, head: "ffff000", config: true }], captures });

describe("from the captures there have been", () => {
  const past = (commit: string, over: Partial<AtlasPast> = {}): AtlasPast => ({ commit, at: "2026-12-10T08:00:00.000Z", taken: 77, count: 77, full: true, dirty: false, ...over });
  const c = commit({ refs: "refs/heads/feat/x" }), runs = historyRuns(c, "dev", "main");
  const range = { from: commit({ sha: P1, short: "1111111" }), to: commit(), between: new Set([SHA, P2]), line: true };
  const known = (p: AtlasPast[], r: typeof range | null = null) => knownRuns(r ? [rangeRun(r)] : runs, c, r, p).map((x) => x.id);

  it("asks the same without starting the app", () => {
    const [ref, one] = knownRuns(runs, c, null, [past(SHA), past(P1)]);
    expect(ref).toMatchObject({ label: "What feat/x changed", args: ["--since", "dev", "--to", "feat/x", "--known"], shows: ".out-changes" });
    expect(one.args).toEqual(["--since", P1, "--to", SHA, "--known"]);
    expect(rangeRun(range)).toMatchObject({ label: "What changed from 1111111 to a1b2c3d", args: ["--since", P1, "--to", SHA, "--commits"], shows: ".out-a1b2c3d4" });
    expect(rangeRun({ ...range, line: false }).label).toBe("What a1b2c3d changed since it parted from 1111111");
  });
  it("is offered only where a capture can tell", () => {
    expect(known([past(SHA)])).toEqual([]);
    expect(known([past(P1), past(P2)])).toEqual(["known:ref:feat/x", "known:since"]);
    expect(known([past(P1), past("3".repeat(40))], range)).toEqual([]);
    expect(known([past(P1), past(P2)], range)).toEqual(["known:range"]);
    // Captured before it was committed: that may be the commit in question.
    expect(known([past(P1), past(P1, { dirty: true })])).toContain("known:commit");
    expect(known([past(P1), past(P1, { dirty: true })], range)).toEqual(["known:range"]);
  });
  it("comes first in the menu, and capturing stays there", () => {
    const g = historyMenu(runs, null, knownRuns(runs, c, null, [past(SHA), past(P1)]));
    expect(g.map((x) => x.label)).toEqual(["From the captures so far", "Capture both states now"]);
    expect(new Set(g.flatMap((x) => x.items.map((i) => i.id))).size).toBe(6);
  });
  it("marks a commit with its newest capture, and none that shows more than it", () => {
    const tips = capturedTips([past(SHA, { at: "2026-12-12T08:00:00.000Z", full: false, taken: 3 }), past(SHA), past(P1, { dirty: true })]);
    expect([...tips.keys()]).toEqual([SHA]);
    expect(tips.get(SHA)).toMatch(/: 3 of 77 screens$/);
  });
  it("shows the two drawn states together, and never beside a real capture", () => {
    const out = cap(".out", 12, { commit: SHA, compared: { with: "2026-12-10T08:00:00.000Z", at: 1 } }), old = cap(".out-11111111", 10, { commit: P1 });
    const to = cap(".out-changes", 12, { commit: SHA, compared: { with: old.capturedAt, at: 5000 } }), from = cap(".out-changes-before", 10, { commit: P1 });
    const l = list([out, old, to, from]);
    expect(against(l, to)).toBe(from);
    expect(against(l, out)).toBe(old);
    expect(suggestBefore(l, to.dir)).toBe(from);
    expect(suggestBefore(l, out.dir)).toBe(old);
    expect(historyMade(l, "/w", ".out-changes", 4000)).toEqual({ c: to, before: from });
    expect(historyMade(l, "/w", ".out", 4000)).toBeNull();
    expect(firstPick(l)?.dir).toBe(out.dir);
    expect(captureLabel(l, to)).toBe("Up to a1b2c3d4, from earlier captures");
    expect(ageHere(l, to).level).toBe("ok");
  });
});

describe("what a run left", () => {
  const before = cap(".out-11111111", 10, { commit: P1, branch: null, behind: 9 });
  const after = cap(".out-a1b2c3d4", 12, { commit: SHA, branch: "feat/x", compared: { with: before.capturedAt, at: 5000 } });
  const l = list([cap(".out", 11), before, after]);
  it("is the two captures, once the comparison is newer than the run", () => {
    expect(historyMade(l, "/w", ".out-a1b2c3d4", 4000)).toEqual({ c: after, before });
    expect(historyMade(l, "/w", ".out-a1b2c3d4", 6000)).toBeNull();
    expect(historyMade(l, "/w", ".out", 4000)).toBeNull();
    expect(historyMade(l, "/other", ".out-a1b2c3d4", 4000)).toBeNull();
    expect(against(list([after]), after)).toBeUndefined();
  });
  it("is where the branch stands when the command starts, and the newest of them", () => {
    const moved = cap(".out-b2c3d4e5", 13, { commit: "b2c3d4e", compared: { with: before.capturedAt, at: 7000 } });
    expect(historyMade(list([before, after, moved]), "/w", ".out-a1b2c3d4", 6000)?.c).toBe(moved);
    expect(historyMade(list([before, moved, after]), "/w", ".out-a1b2c3d4", 4000)?.c).toBe(moved);
    const own = cap(".out", 13, { compared: { with: before.capturedAt, at: 8000 } }), copy = cap(".out-before", 13, { compared: own.compared });
    expect(historyMade(list([before, own, copy]), "/w", ".out-a1b2c3d4", 6000)).toBeNull();
    expect(historyMade(list([before, own, moved]), "/w", ".out", 6000)?.c).toBe(own);
  });
  it("is known by git's own short sha too, which has 7 characters in most repositories", () => {
    const short = cap(".out-a1b2c3d4", 12, { commit: SHA.slice(0, 7), branch: "feat/x", behind: 3 }), out = cap(".out", 11);
    const m = list([out, short]);
    expect(captureLabel(m, short)).toBe("feat/x at a1b2c3d4");
    expect(ageHere(m, short).level).toBe("ok");
    expect(suggestBefore(m, out.dir)).toBeNull();
    expect(captureLabel(m, cap(".out-a1b2c3d4", 12, { commit: "a1b2c3e" }))).toBe("main · a1b2c3d4");
  });
  it("is called by its commit, and suggested as what to compare with", () => {
    expect(captureLabel(l, after)).toBe("feat/x at a1b2c3d4");
    expect(captureLabel(l, before)).toBe("commit at 11111111");
    expect(suggestBefore(l, after.dir)).toBe(before);
    expect(suggestBefore(l, "/w/atlas/.out")).toBeNull();
  });
});
