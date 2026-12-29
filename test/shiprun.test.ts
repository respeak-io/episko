import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "./localstorage"; // must precede the subject import
import type { Runnable, Sess } from "../src/types";
import type { ShipHost } from "../src/shiprun";

const HEAD = "a".repeat(40);
const calls: { cmd: string; a: Record<string, unknown> }[] = [];
let replies: Record<string, (a: Record<string, unknown>) => unknown> = {};
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a: Record<string, unknown>) => { calls.push({ cmd, a }); if (!replies[cmd]) throw new Error(`unexpected ${cmd}`); return replies[cmd](a); },
}));
vi.mock("../src/dom", async (real) => ({ ...await real<typeof import("../src/dom")>(), toast: () => {} }));
vi.mock("../src/debug", () => ({ dlog: () => {} }));
let tasks: Runnable[] = [];
vi.mock("../src/tasks", async (real) => ({ ...await real<typeof import("../src/tasks")>(), discoverTasks: async () => tasks }));
vi.setConfig({ testTimeout: 30_000 });

const task = (id: string, group: string | null): Runnable => ({ id, label: id, group, exec: { mode: "argv", program: id, args: [] }, cwd: "/a", env: {}, inputs: [], dependsOn: [], blocked: null, background: false, compound: false } as unknown as Runnable);
const ran: string[] = [];
let outcome: Record<string, boolean[]> = {};
const shelved: string[] = [];
const ARGS = { id: "x", title: "Fix it", body: "why" };
const said = () => calls.map((c) => c.cmd).filter((c) => c !== "land_state");

async function boot(prefs: object, project: object = {}) {
  vi.resetModules();
  store.clear();
  store.set("cc-fleet-auto", JSON.stringify(prefs));
  store.set("cc-proj-prefs", JSON.stringify({ "/a": project }));
  const st = await import("../src/state"), m = await import("../src/shiprun");
  const x = { id: "x", resumeId: "x", kind: "agent", provider: "claude", colorKey: "/a", workdir: "/a-wt", title: "x", phase: "done", attention: null, underFleet: true, owes: true, lastSaid: "ok", turns: 1, capabilities: ["resume", "session-state"], servers: [], fleet: null, agents: 0 } as unknown as Sess;
  st.sessions.set("x", x);
  const host: ShipHost = {
    run: async (r, _x, dir) => { ran.push(`${r.id}@${dir}`); const ok = outcome[r.id]?.shift() ?? true; return { ok, why: ok ? "" : "exit code 1", output: "boom" }; },
    trunk: async () => "origin/dev", asking: () => null, shelve: (id) => { shelved.push(id); return true; }, refreshGit: () => {},
  };
  return { st, x, host, finish: () => m.finishSession(x, ARGS, host) };
}
const review = (o: object = {}) => ({ available: true, reason: null, state: "OPEN", draft: false, head_oid: HEAD, mergeable: "MERGEABLE", merge_state: "CLEAN", merge_methods: ["squash"], checks: [{ name: "ci", state: "pass", url: "", workflow: "" }], ...o });

beforeEach(() => {
  calls.length = ran.length = shelved.length = 0;
  outcome = {};
  tasks = [task("npm:test", "test"), task("npm:lint", "check"), task("just:deploy", null)];
  replies = {
    land_state: (a) => (a.workdir === "/a" ? { branch: "dev", head: "d", dirty: 0, ahead: 0, behind: 1 } : { branch: "agent/x", head: HEAD, dirty: 0, ahead: 2, behind: 0 }),
    land_push: () => "agent/x", land_pr: () => ({ number: 7, url: "https://github.com/o/r/pull/7", existed: false }),
    pr_review: () => review(), pr_merge: () => "merged #7 (squash)", git_action: () => ({ ok: true, summary: "pulled" }),
  };
});
afterEach(() => { vi.useRealTimers(); });

describe("finishSession", () => {
  it("does no more than each level allows", async () => {
    const want: Record<string, string[]> = {
      commit: [], pr: ["land_push", "land_pr"], merge: ["land_push", "land_pr", "pr_review", "pr_review", "pr_merge"],
      deploy: ["land_push", "land_pr", "pr_review", "pr_review", "pr_merge", "git_action"],
    };
    for (const [ship, cmds] of Object.entries(want)) {
      calls.length = ran.length = 0;
      const got = await (await boot({ ship }, { shipDeploy: "just:deploy" })).finish();
      expect(got.ok, got.text).toBe(true);
      expect(said(), ship).toEqual(cmds);
      expect(ran.includes("just:deploy@/a"), ship).toBe(ship === "deploy");
    }
  });
  it("merges exactly the commit its checks ran on, into the branch the project names", async () => {
    await (await boot({ ship: "merge" }, { shipInto: "next" })).finish();
    expect(calls.find((c) => c.cmd === "land_push")!.a).toMatchObject({ head: HEAD, into: "next" });
    expect(calls.find((c) => c.cmd === "pr_merge")!.a).toMatchObject({ headOid: HEAD, method: "squash", deleteBranch: false });
  });
  it("runs a red check once more on its own, and stops at a second red", async () => {
    outcome = { "npm:test": [false, true] };
    expect((await (await boot({ ship: "pr" })).finish()).ok).toBe(true);
    expect(ran).toEqual(["npm:test@/a-wt", "npm:lint@/a-wt", "npm:test@/a-wt"]);
    calls.length = 0;
    outcome = { "npm:test": [false, false] };
    const got = await (await boot({ ship: "deploy" })).finish();
    expect(got).toMatchObject({ ok: false, text: expect.stringMatching(/failed twice[\s\S]*boom/) });
    expect(said()).toEqual([]);
  });
  it("refuses uncommitted work, a checkout that moved, and one on the target itself", async () => {
    for (const at of [{ dirty: 1 }, { branch: "dev" }, { branch: "" }, { ahead: 0 }]) {
      calls.length = 0;
      const was = replies.land_state;
      replies.land_state = () => ({ branch: "agent/x", head: HEAD, dirty: 0, ahead: 2, behind: 0, ...at });
      expect((await (await boot({ ship: "deploy" })).finish()).ok, JSON.stringify(at)).toBe(false);
      expect(said()).toEqual([]);
      replies.land_state = was;
    }
    let n = 0;
    replies.land_state = () => ({ branch: "agent/x", head: n++ ? "b".repeat(40) : HEAD, dirty: 0, ahead: 2, behind: 0 });
    expect((await (await boot({ ship: "deploy" })).finish()).text).toContain("changed while its checks ran");
    expect(said()).toEqual([]);
  });
  it("does not merge a red pull request, nor one the user has since switched off", async () => {
    replies.pr_review = () => review({ checks: [{ name: "e2e", state: "fail", url: "", workflow: "" }] });
    expect((await (await boot({ ship: "merge" })).finish()).text).toContain("e2e");
    expect(said()).not.toContain("pr_merge");
    calls.length = 0;
    const b = await boot({ ship: "merge" });
    replies.pr_review = () => { b.st.setFleetAuto({ ...b.st.fleetAuto, ship: "pr" }); return review(); };
    expect((await b.finish()).text).toContain("switched the next step off");
    expect(said()).not.toContain("pr_merge");
  });
  it("waits for a CI that is still running", async () => {
    let n = 0;
    replies.pr_review = () => review(n++ < 2 ? { checks: [{ name: "ci", state: "pending", url: "", workflow: "" }] } : {});
    const b = await boot({ ship: "merge" });
    vi.useFakeTimers();
    const end = b.finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await end).ok).toBe(true);
    expect(said().filter((c) => c === "pr_review")).toHaveLength(4);
  });
  it("deploys only from a clean main checkout on the target, once, and says the merge stands", async () => {
    const land = replies.land_state;
    for (const at of [{ branch: "feat/mine" }, { dirty: 2 }, { ahead: 1 }]) {
      ran.length = 0;
      replies.land_state = (a) => (a.workdir === "/a" ? { branch: "dev", head: "d", dirty: 0, ahead: 0, behind: 0, ...at } : land(a));
      expect((await (await boot({ ship: "deploy" }, { shipDeploy: "just:deploy" })).finish()).text).toMatch(/merged, but not deployed/);
      expect(ran).not.toContain("just:deploy@/a");
    }
    replies.land_state = land;
    ran.length = 0;
    outcome = { "just:deploy": [false, true] };
    expect((await (await boot({ ship: "deploy" }, { shipDeploy: "just:deploy" })).finish())).toMatchObject({ ok: false, text: expect.stringContaining("not tried again") });
    expect(ran.filter((r) => r.startsWith("just:deploy"))).toHaveLength(1);
  });
  it("ends at the merge where no deploy task is picked", async () => {
    const got = await (await boot({ ship: "deploy" })).finish();
    expect(got).toMatchObject({ ok: true, text: expect.stringContaining("picked no deploy task") });
    expect(ran).not.toContain("just:deploy@/a");
  });
  it("shelves at the step chosen, and never a session with work nobody pushed", async () => {
    for (const [ship, tidy, gone] of [["pr", "never", false], ["pr", "merge", false], ["pr", "pr", true], ["merge", "pr", true], ["merge", "merge", true], ["commit", "pr", false]] as const) {
      shelved.length = 0;
      await (await boot({ ship, tidy })).finish();
      expect(shelved, `${ship} ${tidy}`).toEqual(gone ? ["x"] : []);
    }
    shelved.length = 0;
    let n = 0;
    replies.land_state = () => ({ branch: "agent/x", head: HEAD, dirty: n++ < 2 ? 0 : 1, ahead: 2, behind: 0 });
    const got = await (await boot({ ship: "pr", tidy: "pr" })).finish();
    expect(got.text).toContain("left the session open");
    expect(shelved).toEqual([]);
  });
  it("leaves a session alone that is working or asks its user something", async () => {
    const b = await boot({ ship: "merge" });
    b.host.asking = () => "Bash";
    expect((await b.finish()).ok).toBe(false);
    b.host.asking = () => null;
    b.x.phase = "working";
    expect((await b.finish()).ok).toBe(false);
    expect(said()).toEqual([]);
  });
});
