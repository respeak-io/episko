import { describe, expect, it } from "vitest";
import "./localstorage"; // must precede the subject imports
import { sessFacts } from "../src/sesstip";
import type { Sess } from "../src/types";

const NOW = 1800000000000;

function sess(o: Partial<Sess> = {}): Sess {
  return {
    id: "sid", project: "epi", accent: "#fff", workdir: "/w/epi", colorKey: "/w/epi",
    resumeId: "sid", branch: "main", worktree: null, title: "",
    phase: "idle", phaseSince: 0, attnAt: 0, seenAt: 0, lastActivity: 0, attention: null,
    pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null,
    git: null, lastEvent: "", activity: [], prompts: [], files: [], tally: {}, servers: [],
    kind: "agent", provider: "claude", capabilities: [], external: false, ...o,
  } as Sess;
}
const keys = (s: Sess, c = {}) => sessFacts(s, { label: "x", now: NOW, ...c }).lines.map(([k]) => k);
const val = (s: Sess, k: string, c = {}) => sessFacts(s, { label: "x", now: NOW, ...c }).lines.find(([key]) => key === k)?.[1];

describe("sessFacts", () => {
  it("heads with the row's words and says how long the phase has lasted", () => {
    const f = sessFacts(sess({ phase: "done", phaseSince: NOW - 3 * 60_000 }), { label: "Fix the rail", now: NOW });
    expect(f.title).toBe("Fix the rail");
    expect(f.status).toBe("your turn for 3m");
  });
  it("leaves out what the session does not know yet", () => {
    expect(keys(sess())).toEqual(["Project", "Folder"]);
  });
  it("names agent, model and effort on one line, and context with its tokens", () => {
    const s = sess({ model: "claude-opus-5-5", effort: "high", ctxPct: 44.6, ctxTokens: 89_000 });
    expect(val(s, "Agent", { agent: "Claude Code" })).toMatch(/^Claude Code · .+ · high$/);
    expect(val(s, "Context")).toBe("45% · 89K tokens");
  });
  it("puts an approval in front of everything else", () => {
    const s = sess({ pendingCmd: "rm -rf dist", pendingPermissions: [{} as Sess["pendingPermissions"][number]] });
    expect(sessFacts(s, { label: "x", now: NOW }).warn).toBe("Waiting for your approval: rm -rf dist");
  });
  it("counts todos and names the one in progress", () => {
    const s = sess({ todos: [{ content: "a", status: "completed" }, { content: "write tests", status: "in_progress" }, { content: "c", status: "pending" }] });
    expect(val(s, "Todos")).toBe("1 of 3 done · write tests");
  });
  it("shows the tool only while working", () => {
    expect(val(sess({ phase: "working", curTool: "Bash", curArg: "pnpm test" }), "Now")).toBe("Bash pnpm test");
    expect(val(sess({ phase: "done", curTool: "Bash" }), "Now")).toBeUndefined();
  });
  it("sums the checkout's changes and drops a clean one", () => {
    const g = { added: 12, removed: 3, files: 2, untracked: 1, dirty: 3, upstream: null, ahead: 1, behind: 0 };
    expect(val(sess({ git: g }), "Changes")).toBe("+12 −3 in 2 files · 1 new · 1 ahead");
    expect(val(sess({ git: { ...g, files: 0, untracked: 0, ahead: 0 } }), "Changes")).toBeUndefined();
  });
  it("tells who started it, even once the starter has closed", () => {
    expect(val(sess({ spawnedBy: "p" }), "Started by", { startedBy: "Plan" })).toBe("Plan");
    expect(val(sess({ spawnedBy: "p" }), "Started by")).toBe("an agent session that has closed");
  });
  it("describes a task by its command and exit, not by agent facts", () => {
    const run = { id: "r", label: "test", source: "npm", sourceFile: "package.json", cmd: "pnpm test", background: false,
      startedAt: NOW - 90_000, endedAt: NOW - 30_000, exitCode: 1, tail: [], root: "/w/epi" };
    const s = sess({ kind: "task", provider: null, run, ctxPct: 50 });
    const f = sessFacts(s, { label: "test", now: NOW });
    expect(f.status).toBe("task · failed, exit 1");
    expect(val(s, "Command")).toBe("pnpm test");
    expect(val(s, "Ran")).toBe("1m");
    expect(val(s, "Context")).toBeUndefined();
  });
});
