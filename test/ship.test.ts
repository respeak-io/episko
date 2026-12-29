import { describe, expect, it } from "vitest";
import "./localstorage";
import { CI_QUIET_MS, ciSays, deployTasks, finishArgs, gateTasks, intoOf, mergeMethod, shipBrief, shipLine } from "../src/ship";
import { reaches, type ShipRule } from "../src/shiplevel";
import { clampFleetAuto } from "../src/fleetauto";
import { clampProjPrefs, overriders, shipRule, withShip } from "../src/projprefs";
import type { Runnable } from "../src/types";

const rule = (o: Partial<ShipRule> = {}): ShipRule => ({ level: "merge", tidy: "never", into: "", deploy: "", note: "", ...o });
const task = (id: string, o: Partial<Runnable> = {}): Runnable => ({
  id, label: id, detail: null, source: "npm", sourceFile: "", group: "test", exec: { mode: "argv", program: "pnpm", args: [id] }, cwd: "/a", env: {},
  background: false, inputs: [], dependsOn: [], dependsOrder: "parallel", blocked: null, compound: false, defaultFor: null, ...o,
} as Runnable);
const HEAD = "a".repeat(40);
const pr = (o: object = {}) => ({ state: "OPEN", draft: false, head_oid: HEAD, mergeable: "MERGEABLE", merge_state: "CLEAN", checks: [{ name: "ci", state: "pass", url: "", workflow: "" }], ...o });
const check = (name: string, state: string) => ({ name, state, url: "", workflow: "" });

describe("how far a project lets green work go", () => {
  it("goes nowhere unless a known word says so, here or in Settings", () => {
    for (const junk of [null, {}, { ship: true }, { ship: "live" }, { ship: "MERGE" }]) expect(clampFleetAuto(junk).ship).toBe("none");
    expect(clampProjPrefs({ "/a": { ship: "prod", tidy: 1, shipInto: "  ", shipDeploy: 4 } })["/a"]?.ship).toBeUndefined();
  });
  it("takes a project's own answer over Settings, field by field, and gives it back", () => {
    const g = { level: "merge", tidy: "merge" } as const;
    let s = withShip({}, "/a", { ship: "pr", shipInto: "dev", shipNote: "merge to dev is enough" });
    expect(shipRule(g, s, "/a")).toEqual({ level: "pr", tidy: "merge", into: "dev", deploy: "", note: "merge to dev is enough" });
    expect(shipRule(g, s, "/b")).toEqual(rule({ tidy: "merge" }));
    expect(overriders(s, "ship")).toBeTruthy();
    s = withShip(s, "/a", { ship: null, shipInto: null, shipNote: null });
    expect(shipRule(g, s, "/a")).toEqual(rule({ tidy: "merge" }));
  });
  it("keeps every written field through storage", () => {
    const s = withShip({}, "/a", { ship: "deploy", tidy: "pr", shipInto: "dev", shipDeploy: "just:deploy", shipNote: "x" });
    expect(clampProjPrefs(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });
  it("orders the levels", () => {
    expect([reaches("merge", "pr"), reaches("pr", "merge"), reaches("none", "commit"), reaches("deploy", "deploy")]).toEqual([true, false, false, true]);
  });
  it("names the target without its remote", () => {
    expect([intoOf(rule(), "origin/dev"), intoOf(rule(), "refs/remotes/origin/main"), intoOf(rule({ into: "next" }), "main"), intoOf(rule(), "feat/origin/x")]).toEqual(["dev", "main", "next", "feat/origin/x"]);
  });
  it("tells the agents the limit and the user's words, and nothing where nothing is allowed", () => {
    expect(shipLine(rule({ level: "none" }), "main")).toBe("");
    expect(shipLine(rule({ level: "pr" }), "origin/dev")).toContain("pull request into dev");
    expect(shipLine(rule({ level: "deploy" }), "main")).toContain("no deploy task");
    expect(shipLine(rule({ note: "a\nb" }), "main")).toContain("a b");
    expect(shipBrief(rule({ level: "none", note: "x" }))).toBe("");
    expect(shipBrief(rule({ note: "bump the version" }))).toMatch(/Do not push[\s\S]*bump the version/);
  });
});

describe("what Episko runs itself", () => {
  it("takes tests and checks that end by themselves, each command once", () => {
    const all = [task("npm:test"), task("npm:t2", { exec: { mode: "argv", program: "pnpm", args: ["npm:test"] } }), task("npm:lint", { group: "check" }), task("npm:build", { group: "build" }),
      task("npm:watch", { background: true }), task("w", { kind: "watch" }), task("b", { blocked: "no" }), task("c", { compound: true, dependsOn: ["x"] }),
      task("ask", { inputs: [{ name: "n", default: null }] as unknown as Runnable["inputs"] })];
    expect(gateTasks(all).map((r) => r.id)).toEqual(["npm:test", "npm:lint"]);
  });
  it("offers no server, watcher, test or blocked task as a deploy", () => {
    expect(deployTasks([task("deploy", { group: null }), task("npm:test"), task("dev", { group: null, background: true }), task("x", { group: null, blocked: "no" }), task("w", { group: null, kind: "watch" })]).map((r) => r.id)).toEqual(["deploy"]);
  });
});

describe("ciSays", () => {
  const says = (o: object, local = 1, ms = CI_QUIET_MS) => ciSays(pr(o), HEAD, local, ms);
  it("merges only what was checked, with a green CI", () => {
    expect(says({}).is).toBe("green");
    expect(says({ head_oid: "b".repeat(40) })).toMatchObject({ is: "no", why: expect.stringContaining("pushed") });
    expect(says({ checks: [check("ci", "pass"), check("e2e", "fail")] })).toMatchObject({ is: "no", why: expect.stringContaining("e2e") });
    expect(says({ checks: [check("ci", "pass"), check("e2e", "pending")] }).is).toBe("wait");
  });
  it("gives a CI time to appear, then takes the local checks, but never nothing at all", () => {
    expect(says({ checks: [] }, 1, 1_000).is).toBe("wait");
    expect(says({ checks: [] }).is).toBe("green");
    expect(says({ checks: [] }, 0)).toMatchObject({ is: "no" });
    expect(says({ checks: [check("docs", "skip")] }, 0)).toMatchObject({ is: "no" });
  });
  it("never takes checks it could not read for no checks", () => {
    expect(says({ checks: [], checks_error: "the token may not read them" }).is).toBe("wait");
  });
  it("stops at whatever a person would have to decide", () => {
    for (const o of [{ state: "CLOSED" }, { draft: true }, { mergeable: "CONFLICTING" }, { merge_state: "DIRTY" }, { merge_state: "BLOCKED" }, { merge_state: "BEHIND" }]) expect(says(o).is, JSON.stringify(o)).toBe("no");
    expect(says({ mergeable: "UNKNOWN" }).is).toBe("wait");
  });
  it("squashes where the repository allows it", () => {
    expect([mergeMethod(["merge", "squash"]), mergeMethod(["rebase"]), mergeMethod([])]).toEqual(["squash", "rebase", "merge"]);
  });
});

it("finishArgs needs a session and a title of one line", () => {
  expect(finishArgs({ id: " a ", title: "Fix\n it", body: 3 })).toEqual({ id: "a", title: "Fix it", body: "" });
  for (const bad of [{}, { id: "a" }, { title: "x" }, { id: "a", title: "x".repeat(201) }]) expect(typeof finishArgs(bad)).toBe("string");
});
