import "./localstorage";
import { describe, expect, it } from "vitest";
import { ageHere, captureLabel, suggestBefore, type AtlasCapture, type AtlasList } from "../src/atlas";
import { against, historyMade, historyMenu, historyRuns, noHistory, plainRef } from "../src/atlashistory";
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
