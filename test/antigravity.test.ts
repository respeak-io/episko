import { beforeEach, describe, expect, it } from "vitest";
import { store } from "./localstorage"; // must precede modules that read localStorage
import { applyAgentEvent, applyAgentEventToFleet } from "../src/agents";
import { needsYou } from "../src/grouping";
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
    expect(antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state: "constructor" })).map((e) => e.type)).not.toContain("blocked");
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

  it("asks for you while an approval is on screen, and stops once it is answered", () => {
    // Measured (1.5.20): `tool_use` while the prompt is up, `working` again the moment it is answered.
    for (const asking of ["tool_use", "waiting"]) {
      const s = sess(`pane-${asking}`);
      const at = (agent_state: string) => {
        for (const ev of antigravityEvents(raw("status", { ...STATUS_WORKING, agent_state }, s.id))) applyAgentEvent(s, ev);
      };
      at("working");
      expect(needsYou(s)).toBe(false);
      at(asking); at(asking);
      expect(s.attention).toMatch(/permission/); // what picks the permission sound
      expect(s.pendingPermId).toBeNull();        // agy answers in its own TUI, so no buttons
      expect(needsYou(s)).toBe(true);
      at("working");
      expect(s.attention).toBeNull();
      expect(s.phase).toBe("thinking");
      at(asking);
      at("idle"); // cancelled at the prompt
      expect([s.attention, s.phase]).toEqual([null, "done"]);
    }
  });

  it("marks a failed call without calling the running turn failed", () => {
    const s = sess();
    feed(s, "status", STATUS_WORKING);
    feed(s, "hook", { hookEventName: "PostToolUse", error: "exit 1", toolCall: { id: "t1", name: "run_command", args: { CommandLine: "ls /nope" } } });
    expect(s.activity[0].failed).toBe(true);
    expect(s.phase).toBe("thinking");
    expect(needsYou(s)).toBe(false);
  });

  it("ends a turn on its Stop when the only idle statusLine came too early to trust", () => {
    const s = sess();
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "one" });
    feed(s, "status", idle);
    feed(s, "hook", { hookEventName: "Stop", terminationReason: "ERROR", error: "model quota exceeded", fullyIdle: true });
    expect(s.phase).toBe("error");
    // The next turn starts clean: no leftover failure, and a stale idle cannot end it.
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "two" });
    feed(s, "status", idle);
    expect(s.phase).toBe("thinking");
    expect(s.apiErr).toBeNull();
  });

  it("leaves a turn that did report `working` to its closing idle, whatever came before", () => {
    const s = sess();
    const seen: string[] = [];
    const go = (method: "status" | "hook", p: object) => {
      for (const ev of antigravityEvents(raw(method, p))) { seen.push(ev.type); applyAgentEvent(s, ev); }
    };
    const noCall = { total_input_tokens: 0, total_output_tokens: 0, context_window_size: 1048576, current_usage: null };
    go("hook", { hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "one" });
    go("status", { ...idle, context_window: noCall }); // measured: idle again right after the submit
    go("status", { ...STATUS_WORKING, context_window: noCall });
    go("hook", { hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", error: "", fullyIdle: true });
    go("status", { ...STATUS_WORKING, context_window: noCall }); // still in flight when Stop landed
    go("status", idle); // carries the turn's only call
    go("status", idle);
    expect(seen.filter((t) => t.startsWith("turn-"))).toEqual(["turn-started", "turn-completed"]);
    expect(s.phase).toBe("done");
    expect(s.tokenUsage?.total.totalTokens).toBe(10713);
  });

  it("books a new conversation's first call even when no `working` was seen", () => {
    const s = sess();
    feed(s, "status", { ...idle, context_window: { total_input_tokens: 0, total_output_tokens: 0, context_window_size: 1048576, current_usage: null } });
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "one" });
    feed(s, "status", idle);
    feed(s, "hook", { hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", error: "", fullyIdle: true });
    expect(s.phase).toBe("done");
    expect(s.tokenUsage?.total.totalTokens).toBe(10713);
  });

  it("keeps a turn the agent continues after a Stop open, approval and all", () => {
    const s = sess();
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "one" });
    feed(s, "status", { ...STATUS_WORKING, agent_state: "tool_use" });
    feed(s, "hook", { hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", error: "", fullyIdle: false, continuationActive: true });
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 1 });
    expect(s.attention).toMatch(/permission/);
    expect(s.phase).toBe("thinking");
  });

  it("opens the next turn even if the last one's idle statusLine never arrived", () => {
    const s = sess();
    feed(s, "status", STATUS_WORKING);
    feed(s, "hook", { hookEventName: "Stop", terminationReason: "ERROR", error: "boom" });
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "two" });
    feed(s, "status", STATUS_WORKING);
    feed(s, "status", idle);
    expect(s.phase).toBe("done");
  });

  it("does not book a resumed pane's old call when the prompt beats its first statusLine", () => {
    const s = sess();
    feed(s, "hook", { hookEventName: "PreInvocation", invocationNum: 0, conversationId: STATUS_WORKING.conversation_id, lastUserInput: "go" });
    feed(s, "status", idle);
    expect(s.tokenUsage?.total.totalTokens).toBe(0);
    // A later, different call is new work, in or out of a turn we saw.
    feed(s, "status", { ...idle, context_window: { ...STATUS_WORKING.context_window, current_usage: { input_tokens: 100, output_tokens: 20 } } });
    expect(s.tokenUsage?.total.totalTokens).toBe(120);
  });

  it("keeps a quota reading that names no account to its own pane", () => {
    const a = sess("a"), b = sess("b");
    const to = (s: Sess, p: object) => {
      for (const ev of antigravityEvents(raw("status", p, s.id))) applyAgentEventToFleet(s, ev, [a, b]);
    };
    to(a, STATUS_WORKING); to(b, STATUS_WORKING);
    const before = structuredClone(b.rateLimits);
    const { accountScope: _, ...anonymous } = STATUS_WORKING;
    to(a, { ...anonymous, quota: { "gemini-5h": { remaining_fraction: 0.1, reset_time: "2026-11-30T13:29:18Z" } } });
    expect(a.rateLimits[0].usedPercent).toBe(90);
    expect(b.rateLimits).toEqual(before);
    expect(b.rateLimitScope).toBe(STATUS_WORKING.accountScope);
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
