import { beforeEach, describe, expect, it } from "vitest";
import { store } from "./localstorage"; // must precede modules that read localStorage
import { applyAgentEvent } from "../src/agents";
import { ANTIGRAVITY_PERMISSION_MODES, antigravityEvents, forget } from "../src/providers/antigravity";
import { resetCostBaselines, usage, usageDetail } from "../src/usage";
import type { Sess } from "../src/types";

const sess = (id = "pane-agy"): Sess => ({
  id, project: "episko", accent: "#fff", workdir: "/w", colorKey: "/w",
  resumeId: id, branch: "main", worktree: null, title: "Antigravity CLI",
  phase: "idle", phaseSince: 0, lastActivity: 0, attention: null,
  pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], attnAt: 0, seenAt: 0,
  agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null, revive: null, drift: null,
  model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
  tokenUsage: null, rateLimits: [], rateLimitScope: null,
  curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], git: null,
  lastEvent: "", activity: [], prompts: [], files: [], tally: {}, servers: [],
  kind: "agent", external: false, provider: "antigravity",
  capabilities: ["session-state", "activity", "context", "usage", "launch-permissions", "resume"],
  pane: {} as HTMLElement,
});

const raw = (method: "status" | "hook", params: any, sessionId = "pane-agy") =>
  ({ sessionId, provider: "antigravity", method, params, requestId: null });

// Measured agy 1.5.20 statusLine payload (email replaced with opaque accountScope by agent.rs).
const STATUS_WORKING = {
  cwd: "/w",
  session_id: "3dd57446-5d53-4cbe-9299-c1f416d06f22",
  conversation_id: "3dd57446-5d53-4cbe-9299-c1f416d06f22",
  transcript_path: "/Users/u/.gemini/antigravity-cli/brain/3dd5/transcript.jsonl",
  model: { id: "Gemini 4 Neon (High)", display_name: "Gemini 4 Neon (High)", effort: "high" },
  workspace: { current_dir: "/w", project_dir: "/w" },
  version: "1.5.20",
  context_window: {
    total_input_tokens: 14714, total_output_tokens: 427, context_window_size: 1048576,
    used_percentage: 1.4, remaining_percentage: 98.6,
    current_usage: { input_tokens: 10286, output_tokens: 427, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  },
  exceeds_200k_tokens: null,
  product: "antigravity",
  quota: {
    "3p-5h": { remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z", reset_in_seconds: 0 },
    "3p-weekly": { remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z", reset_in_seconds: 0 },
    "gemini-5h": { remaining_fraction: 0.97, reset_time: "2026-11-30T13:29:18Z", reset_in_seconds: 17989 },
    "gemini-weekly": { remaining_fraction: 0.99, reset_time: "2026-12-07T08:29:18Z", reset_in_seconds: 604789 },
  },
  agent_state: "working",
  accountScope: "antigravity:0123456789abcdef",
  vcs: { type: "git" },
  cycle_mode: "auto",
  sandbox: { enabled: false },
  plan_tier: "Google AI Ultra",
  terminal_width: 140,
};

beforeEach(() => {
  forget();
  store.clear();
  for (const k of Object.keys(usage)) delete usage[k];
  for (const k of Object.keys(usageDetail)) delete usageDetail[k];
  resetCostBaselines();
});

describe("Antigravity provider adapter", () => {
  it("exposes whitelisted launch permission modes", () => {
    expect(ANTIGRAVITY_PERMISSION_MODES.map((m) => m.id)).toEqual([
      "default", "accept-edits", "auto", "plan",
    ]);
  });

  it("emits turn edges only on agent_state transitions and ignores unknown states", () => {
    const idleBeforePrompt = {
      ...STATUS_WORKING,
      session_id: "", conversation_id: "",
      context_window: { total_input_tokens: 0, total_output_tokens: 0, context_window_size: 1048576, current_usage: null },
      agent_state: "idle",
    };
    expect(antigravityEvents(raw("status", idleBeforePrompt)).map((e) => e.type)).not.toContain("turn-started");
    expect(antigravityEvents(raw("status", idleBeforePrompt)).map((e) => e.type)).not.toContain("usage");

    // idle -> working emits turn-started once; repeated working does not re-emit.
    const start = antigravityEvents(raw("status", STATUS_WORKING));
    expect(start.map((e) => e.type)).toContain("turn-started");
    expect(antigravityEvents(raw("status", STATUS_WORKING)).map((e) => e.type)).not.toContain("turn-started");

    // Unknown agent_state leaves state unchanged (no turn-completed or turn-started).
    const bogus = antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state: "compacting_v2" }));
    expect(bogus.map((e) => e.type)).not.toContain("turn-completed");
    expect(bogus.map((e) => e.type)).not.toContain("turn-started");

    // working -> waiting -> working stays in the same turn.
    expect(antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state: "waiting" })).map((e) => e.type))
      .not.toContain("turn-completed");
    expect(antigravityEvents(raw("status", STATUS_WORKING)).map((e) => e.type))
      .not.toContain("turn-started");

    // working -> idle emits turn-completed once; repeated idle does not.
    const done = antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state: "idle" }));
    expect(done).toContainEqual({ type: "turn-completed", failed: false, detail: "", durationMs: null });
    expect(antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state: "idle" })).map((e) => e.type))
      .not.toContain("turn-completed");
  });

  it("maps thread identity, context usage and active quota windows while skipping unused 1970 buckets", () => {
    const s = sess();
    const events = antigravityEvents(raw("status", STATUS_WORKING));
    for (const ev of events) applyAgentEvent(s, ev);

    expect(s.resumeId).toBe("3dd57446-5d53-4cbe-9299-c1f416d06f22");
    expect(s.model).toBe("Gemini 4 Neon (High)");
    expect(s.tokenUsage).toEqual({
      total: {
        totalTokens: 10713, inputTokens: 10286, cachedInputTokens: 0,
        cacheWriteInputTokens: 0, outputTokens: 427, reasoningOutputTokens: 0,
      },
      last: {
        totalTokens: 14714, inputTokens: 10286, cachedInputTokens: 0,
        cacheWriteInputTokens: 0, outputTokens: 427, reasoningOutputTokens: 0,
      },
      contextWindow: 1048576,
    });
    // The gauge reads agy's own figure (used_percentage = total_input_tokens / window).
    expect(s.ctxTokens).toBe(14714);
    expect(s.ctxPct).toBeCloseTo(1.4032, 3);
    expect(s.rateLimitScope).toBe("antigravity:0123456789abcdef");
    expect(s.rateLimits).toEqual([
      { usedPercent: 3, resetsAt: Math.floor(Date.parse("2026-11-30T13:29:18Z") / 1000), windowMins: 300 },
      { usedPercent: 1, resetsAt: Math.floor(Date.parse("2026-12-07T08:29:18Z") / 1000), windowMins: 10080 },
    ]);
  });

  it("sums each model call once into the totals and restarts them with a new conversation", () => {
    const totals = (p: object) => antigravityEvents(raw("status", p))
      .flatMap((e) => e.type === "usage" ? [e.usage.total] : []);
    // Measured: the second call of one turn, 8220 tokens of it served from cache.
    const second = {
      ...STATUS_WORKING,
      context_window: {
        ...STATUS_WORKING.context_window, total_input_tokens: 14951, total_output_tokens: 230,
        current_usage: { input_tokens: 2350, output_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 8220 },
      },
    };
    expect(totals(STATUS_WORKING)[0].totalTokens).toBe(10713);
    expect(totals(STATUS_WORKING)[0].totalTokens).toBe(10713); // the same call, repeated
    expect(totals(second)[0]).toEqual({
      totalTokens: 10713 + 10600, inputTokens: 10286 + 10570, cachedInputTokens: 8220,
      cacheWriteInputTokens: 0, outputTokens: 457, reasoningOutputTokens: 0,
    });
    expect(totals({ ...STATUS_WORKING, conversation_id: "other", session_id: "other" })[0].totalTokens).toBe(10713);
  });

  it("books nothing for the call a resumed conversation shows before its first turn", () => {
    const resumed = { ...STATUS_WORKING, agent_state: "idle" };
    const usage = antigravityEvents(raw("status", resumed)).find((e) => e.type === "usage");
    expect(usage?.type === "usage" && usage.usage.total.totalTokens).toBe(0);
    expect(usage?.type === "usage" && usage.usage.last.totalTokens).toBe(14714); // the gauge still reads
  });

  // The orders below are the ones two independent curl POSTs can arrive in.
  const feed = (s: Sess, method: "status" | "hook", p: object) => {
    for (const ev of antigravityEvents(raw(method, p))) applyAgentEvent(s, ev);
  };
  const idle = { ...STATUS_WORKING, agent_state: "idle" };

  it("opens a turn on the first hook and lets no stale idle statusLine end it", () => {
    const s = sess();
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "go" });
    expect(s.phase).toBe("thinking");
    feed(s, "status", idle); // rendered before the turn began
    expect(s.phase).toBe("thinking");
    feed(s, "status", STATUS_WORKING);
    feed(s, "status", idle);
    expect(s.phase).toBe("done");
  });

  it("keeps a tool that reports after the turn ended out of the phase", () => {
    const s = sess();
    feed(s, "status", STATUS_WORKING);
    feed(s, "status", idle);
    feed(s, "hook", { hookEventName: "PostToolUse", error: "", toolCall: { id: "late", name: "read_file", args: { Path: "/w/late.txt" } } });
    expect(s.phase).toBe("done");
    expect(s.files.map((f) => f.path)).toEqual(["/w/late.txt"]);
  });

  it("reports a failed Stop that lands after the idle statusLine", () => {
    const s = sess();
    feed(s, "status", STATUS_WORKING);
    feed(s, "status", idle);
    feed(s, "hook", { hookEventName: "Stop", terminationReason: "ERROR", error: "model quota exceeded" });
    expect(s.phase).toBe("error");
    expect(s.apiErr?.detail).toContain("model quota exceeded");
  });

  it("files a write_file without Overwrite as created, since agy refuses an existing file then", () => {
    const s = sess();
    feed(s, "status", STATUS_WORKING);
    feed(s, "hook", { hookEventName: "PostToolUse", error: "", toolCall: { id: "w1", name: "write_file", args: { Path: "/w/new.ts", Content: "x" } } });
    feed(s, "hook", { hookEventName: "PostToolUse", error: "", toolCall: { id: "w2", name: "write_file", args: { Path: "/w/log.txt", Content: "x", Append: true } } });
    expect(s.files.map((f) => [f.path, f.kind])).toEqual([["/w/new.ts", "created"], ["/w/log.txt", "edited"]]);
  });

  it("translates hook prompts, tool calls, touched files and failures", () => {
    const s = sess();
    const hooks = [
      { hookEventName: "SessionStart", conversationId: "3dd5", cwd: "/w", lastUserInput: "Read a.txt", modelName: "gemini-4-neon-high" },
      { hookEventName: "PreInvocation", invocationNum: 0, initialNumSteps: 1, conversationId: "3dd5", lastUserInput: "Read a.txt" },
      { hookEventName: "PostToolUse", stepIdx: 2, error: "", toolCall: { id: "call_read", name: "read_file", args: { Path: "/w/a.txt" } } },
      { hookEventName: "PostToolUse", stepIdx: 3, error: "", toolCall: { id: "call_write", name: "write_file", args: { Path: "/w/b.txt", Content: "world\n", Overwrite: true } } },
      { hookEventName: "PostToolUse", stepIdx: 4, error: "", toolCall: { id: "call_create", name: "write_file", args: { Path: "/w/c.txt", Content: "new\n", Overwrite: false } } },
      { hookEventName: "PostToolUse", stepIdx: 5, error: "", toolCall: { id: "call_cmd", name: "run_command", args: { CommandLine: "ls /w" } } },
      { hookEventName: "PostToolUse", stepIdx: 6, error: "permission denied", toolCall: { id: "call_fail", name: "read_file", args: { Path: "/w/secret.txt" } } },
      { hookEventName: "PostInvocation", invocationNum: 0 },
      { hookEventName: "PreInvocation", invocationNum: 1, lastUserInput: "Read a.txt" },
      { hookEventName: "Stop", executionNum: 0, terminationReason: "NO_TOOL_CALL", error: "", fullyIdle: true, continuationActive: false },
    ];
    for (const h of hooks) {
      for (const ev of antigravityEvents(raw("hook", h))) applyAgentEvent(s, ev);
    }

    expect(s.resumeId).toBe("3dd5");
    expect(s.prompts.map((p) => p.text)).toEqual(["Read a.txt"]);
    expect(s.files.map((f) => [f.path, f.kind])).toEqual([
      ["/w/a.txt", "read"],
      ["/w/b.txt", "edited"],
      ["/w/c.txt", "created"],
    ]);
    expect(s.activity.map((a) => [a.id, a.tool, a.arg, a.failed])).toEqual([
      ["call_fail", "Read", "secret.txt", true],
      ["call_cmd", "Bash", "ls /w", false],
      ["call_create", "Write", "c.txt", false],
      ["call_write", "Write", "b.txt", false],
      ["call_read", "Read", "a.txt", false],
    ]);
    expect(s.activity[0].out).toBe("permission denied");
  });

  it("carries Stop ERROR failure into the next working->idle edge, but not USER_CANCELED", () => {
    const s = sess();
    for (const ev of antigravityEvents(raw("status", STATUS_WORKING))) applyAgentEvent(s, ev);
    expect(s.phase).toBe("thinking");

    for (const ev of antigravityEvents(raw("hook", {
      hookEventName: "Stop", executionNum: 0, terminationReason: "ERROR", error: "model quota exceeded",
    }))) applyAgentEvent(s, ev);
    for (const ev of antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state: "idle" }))) applyAgentEvent(s, ev);

    expect(s.phase).toBe("error");
    expect(s.apiErr?.detail).toContain("model quota exceeded");

    // Next turn cancelled by user ends as done, not error.
    for (const ev of antigravityEvents(raw("status", STATUS_WORKING))) applyAgentEvent(s, ev);
    for (const ev of antigravityEvents(raw("hook", {
      hookEventName: "Stop", executionNum: 1, terminationReason: "USER_CANCELED", error: "",
    }))) applyAgentEvent(s, ev);
    for (const ev of antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state: "idle" }))) applyAgentEvent(s, ev);

    expect(s.phase).toBe("done");
    expect(s.apiErr).toBeNull();
  });
});
