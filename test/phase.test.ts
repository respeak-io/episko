import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  actKey, apiErrText, bgWaiting, CLAUDE_CLI, FANOUT_DEAD_MS, FANOUT_GRACE_MS, fanoutTally,
  jobWaiting, liveAgents, liveCount, liveJobs, ORPHAN_DEAD_MS, orphanAgents, phaseText, statusKey,
  type BgServer, type Sess,
} from "../src/types";
import { store } from "./localstorage"; // must precede the subject imports
import { rl, rlSamples, fcLog, midSnap, resetAccount, rlAccts, showAccount, tokenAccount } from "../src/rl";
import { usage, usageDetail, resetCostBaselines } from "../src/usage";
import {
  abbr, applyHook, applyPlan, applyStatusline, applyTodos, clearPending, confirmInterrupt, INTR_MS, noteInterruptKey, parseWorkflowMeta,
  permCmd, pushHist, riskLevel, setOnPrompt, setOnTurnEnd, setPhase, STRAGGLER_MS, stopFailureLine, toolArg,
  TURN_STALL_MS,
} from "../src/phase";
import { DETAIL_CAP } from "../src/toolio";

// Records every invoke, so clearPending's release (or its absence) can be asserted.
const ipc: { cmd: string; args: any }[] = [];
(globalThis as any).window = {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args: any) => { ipc.push({ cmd, args }); return Promise.resolve(null); } },
};

const NOW_MS = 1800000000000; // 2027-01-15T08:00:00Z
const NOW_S = NOW_MS / 1000;
const HOUR = 3600;

// A Sess as newSession() builds one, minus the DOM/xterm handles nothing here reads.
function sess(o: Partial<Sess> = {}): Sess {
  return {
    id: "sid", project: "epi", accent: "#fff", workdir: "/w/epi", colorKey: "/w/epi",
    resumeId: "sid", branch: "main", worktree: null, title: "",
    phase: "idle", phaseSince: Date.now(), lastActivity: 0, attention: null,
    pendingCmd: "", pendingPermId: null, pendRisk: null, pendingPermissions: [], agents: new Map(), fanout: null, queuedPrompt: false, apiErr: null,
    model: "", effort: null, ctxPct: null, ctxTokens: null, cost: null, durMs: null, apiMs: null, apiMsSince: 0,
    curTool: "", curArg: "", todos: [], ctxHist: [], costHist: [], tokenUsage: null, rateLimits: [], rateLimitScope: null,
    git: null, res: null, lastEvent: "", activity: [], prompts: [], files: [], tally: {}, servers: [],
    kind: "agent", provider: "claude", capabilities: [...CLAUDE_CLI.capabilities], external: false, ...o,
  } as Sess;
}
const hook = (s: Sess, hook_event_name: string, extra: Record<string, unknown> = {}) =>
  applyHook(s, { hook_event_name, ...extra });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  ipc.length = 0;
  rl.h5 = rl.h5Reset = rl.d7 = rl.d7Reset = null;
  rlSamples.h5 = []; rlSamples.d7 = [];
  fcLog.length = 0; midSnap.h5 = midSnap.d7 = null;
  for (const k of Object.keys(usage)) delete usage[k];
  for (const k of Object.keys(usageDetail)) delete usageDetail[k];
  resetCostBaselines();
  setOnTurnEnd(() => {});
  store.clear();
});
afterEach(() => { vi.useRealTimers(); });

describe("setPhase — the anchor for every dwell clock", () => {
  it("stamps phaseSince only when the phase actually changes", () => {
    const s = sess({ phase: "idle", phaseSince: 1 });
    setPhase(s, "idle");
    expect(s.phaseSince).toBe(1); // a repeated event must not restart the timer
    setPhase(s, "working");
    expect(s).toMatchObject({ phase: "working", phaseSince: NOW_MS });
  });
});

describe("applyHook — the lifecycle state machine", () => {
  it("records the event name and bumps lastActivity on every hook", () => {
    // lastActivity is what "sort by activity" orders the sidebar on.
    const s = sess({ lastActivity: 0 });
    hook(s, "PostToolUse", { tool_name: "Read" });
    expect(s).toMatchObject({ lastEvent: "PostToolUse", lastActivity: NOW_MS });
  });
  it("knows a pane nobody has asked anything, until the first prompt and again after /clear", () => {
    const s = sess({ blank: true });
    hook(s, "SessionStart", { source: "startup" });
    expect(s.blank).toBe(true);
    hook(s, "UserPromptSubmit", { prompt: "hi" });
    expect(s.blank).toBe(false);
    hook(s, "SessionStart", { source: "compact" });
    expect(s.blank).toBe(false);
    hook(s, "SessionStart", { source: "clear" });
    expect(s.blank).toBe(true);
    hook(s, "SessionStart", { source: "resume" });
    expect(s.blank).toBe(false);
  });
  it("names an event-less payload rather than crashing on it", () => {
    const s = sess();
    applyHook(s, {});
    expect(s.lastEvent).toBe("?");
  });

  it("walks a plain turn idle → thinking → working → done", () => {
    const s = sess();
    hook(s, "SessionStart");
    expect(s.phase).toBe("idle");
    hook(s, "UserPromptSubmit");
    expect(s.phase).toBe("thinking");
    hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "/a/b/c.ts" } });
    expect(s).toMatchObject({ phase: "working", curTool: "Read", curArg: "c.ts" });
    hook(s, "Stop");
    expect(s).toMatchObject({ phase: "done", curTool: "", curArg: "" });
  });
  it("ends on SessionEnd and errors on a failed tool or turn", () => {
    const s = sess();
    hook(s, "PostToolUseFailure", { tool_name: "Bash" });
    expect(s.phase).toBe("error");
    hook(s, "StopFailure");
    expect(s.phase).toBe("error");
    hook(s, "SessionEnd");
    expect(s).toMatchObject({ phase: "ended", curTool: "", curArg: "" });
  });

  describe("attention", () => {
    it("raises it on a PermissionRequest, with the command and its risk", () => {
      const s = sess();
      hook(s, "PermissionRequest", { tool_name: "Bash", tool_input: { command: "git push --force" } });
      expect(s).toMatchObject({
        attention: "permission: Bash", pendingCmd: "git push --force", pendRisk: "high",
      });
    });
    it("raises it on a permission Notification, by type or by message", () => {
      const byType = sess();
      hook(byType, "Notification", { notification_type: "tool_permission" });
      expect(byType.attention).toBe("permission needed");
      const byMsg = sess();
      hook(byMsg, "Notification", { notification_type: "other", message: "Claude needs your permission to use Bash" });
      expect(byMsg).toMatchObject({ attention: "permission needed", pendingCmd: "Claude needs your permission to use Bash" });
    });
    it("treats an idle prompt as the turn being over, not as an ask", () => {
      const s = sess({ phase: "working" });
      hook(s, "Notification", { notification_type: "idle_prompt" });
      expect(s).toMatchObject({ phase: "done", attention: null });
    });
    it("passes any other notification through as its own attention text", () => {
      const s = sess();
      hook(s, "Notification", { notification_type: "", message: "" });
      expect(s.attention).toBe("notification"); // never a blank badge
      hook(s, "Notification", { message: "build finished" });
      expect(s.attention).toBe("build finished");
    });

    it("clears on any lifecycle event past the permission point", () => {
      // The user may have answered in the CLI instead of in Episko; the next
      // lifecycle event is then our only signal that the ask is done.
      for (const ev of ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "SessionEnd"]) {
        const s = sess({ attention: "permission: Bash", pendingCmd: "rm -rf /", pendingPermId: null });
        hook(s, ev);
        expect(s, ev).toMatchObject({ attention: null, pendingCmd: "" });
      }
    });
    it("releases a still-held blocking request when it clears", () => {
      const s = sess({ pendingPermId: "perm-7", attention: "permission: Bash" });
      hook(s, "Stop");
      // Left held, the tiny_http server never answers and Claude hangs forever.
      expect(ipc).toEqual([{ cmd: "resolve_permission", args: { id: "perm-7", behavior: "terminal" } }]);
      expect(s.pendingPermId).toBeNull();
    });
    it("releases every queued parallel request when lifecycle moves on", () => {
      const s = sess({
        pendingPermId: "perm-1", attention: "permission: Bash",
        pendingPermissions: [
          { id: "perm-1", tool: "Bash", command: "git push", risk: "high" },
          { id: "perm-2", tool: "Edit", command: "write app.ts", risk: "med" },
        ],
      });
      hook(s, "Stop");
      expect(ipc).toEqual([
        { cmd: "resolve_permission", args: { id: "perm-1", behavior: "terminal" } },
        { cmd: "resolve_permission", args: { id: "perm-2", behavior: "terminal" } },
      ]);
      expect(s.pendingPermissions).toEqual([]);
      expect(s.pendingPermId).toBeNull();
    });
    it("calls the backend only when something is actually held", () => {
      clearPending(sess({ pendingPermId: null }));
      expect(ipc).toHaveLength(0);
    });

    // Claude runs tools in parallel and a SUBAGENT's hooks arrive under the parent's id, so the
    // next call says nothing about this one's ask. Clearing on it took the badge out ~1s after
    // it appeared, and answered the still-held request as "terminal" with it.
    it("survives another call's PreToolUse, however many arrive", () => {
      const s = sess({
        pendingPermId: "perm-1", attention: "permission: AskUserQuestion", pendingCmd: "Who updates?",
        pendingPermissions: [{ id: "perm-1", tool: "AskUserQuestion", command: "Who updates?", risk: "med" }],
      });
      for (const tool of ["Bash", "Read", "Grep"]) {
        hook(s, "PreToolUse", { tool_name: tool, tool_input: { command: "ls" }, tool_use_id: `t-${tool}` });
        hook(s, "PostToolUse", { tool_name: tool, tool_input: { command: "ls" }, tool_use_id: `t-${tool}` });
      }
      expect(s).toMatchObject({ attention: "permission: AskUserQuestion", pendingCmd: "Who updates?" });
      expect(ipc).toHaveLength(0);
    });
    it("retires an ask when the call it gated reports back, and releases it", () => {
      const s = sess({
        pendingPermId: "perm-1", attention: "permission: AskUserQuestion", pendingCmd: "Who updates?",
        pendingPermissions: [{ id: "perm-1", tool: "AskUserQuestion", command: "Who updates?", risk: "med" }],
      });
      hook(s, "PostToolUse", {
        tool_name: "AskUserQuestion", tool_use_id: "t-1",
        tool_input: { questions: [{ question: "Who updates?" }] },
      });
      expect(s).toMatchObject({ attention: null, pendingCmd: "", pendingPermId: null });
      expect(ipc).toEqual([{ cmd: "resolve_permission", args: { id: "perm-1", behavior: "terminal" } }]);
    });
    it("retires only the ask that call answers, never a sibling still waiting", () => {
      const s = sess({
        pendingPermId: "perm-1", attention: "permission: Bash", pendingCmd: "git push",
        pendingPermissions: [
          { id: "perm-1", tool: "Bash", command: "git push", risk: "high" },
          { id: "perm-2", tool: "Edit", command: "app.ts", risk: "med" },
        ],
      });
      hook(s, "PostToolUse", { tool_name: "Bash", tool_input: { command: "git push" }, tool_use_id: "t-1" });
      expect(s.pendingPermissions).toEqual([{ id: "perm-2", tool: "Edit", command: "app.ts", risk: "med" }]);
      expect(s).toMatchObject({ attention: "permission: Edit", pendingCmd: "app.ts" });
      expect(ipc).toEqual([{ cmd: "resolve_permission", args: { id: "perm-1", behavior: "terminal" } }]);
    });
    // A denial never runs the tool, so PostToolUseFailure has to retire it too.
    it("retires it on a failure of the same call", () => {
      const s = sess({ attention: "permission: Bash", pendingCmd: "git push" });
      hook(s, "PostToolUseFailure", { tool_name: "Bash", tool_input: { command: "git push" }, error: "denied" });
      expect(s).toMatchObject({ attention: null, pendingCmd: "" });
    });
    it("leaves a scalar-only ask standing when a different call reports back", () => {
      const s = sess({ attention: "permission: Bash", pendingCmd: "git push" });
      hook(s, "PostToolUse", { tool_name: "Read", tool_input: { file_path: "/w/a.ts" } });
      expect(s).toMatchObject({ attention: "permission: Bash", pendingCmd: "git push" });
    });
  });

  // Claude Code's idle Notification fires a minute later whether the turn finished or
  // died; it must not relabel a StopFailure as "your turn" (docs/architecture.md).
  describe("a turn the API killed", () => {
    it("records why, from the StopFailure hook", () => {
      const s = sess({ phase: "working", curTool: "Bash", curArg: "ls" });
      hook(s, "StopFailure", { error: "overloaded", error_details: "API Error: 529 Overloaded." });
      expect(s).toMatchObject({ phase: "error", curTool: "", curArg: "" });
      expect(s.apiErr).toMatchObject({ kind: "overloaded", detail: "API Error: 529 Overloaded." });
    });
    it("still records something when the payload carries no reason", () => {
      const s = sess();
      hook(s, "StopFailure");
      expect(s.apiErr).toMatchObject({ kind: "unknown", detail: "" });
    });
    it("stays failed when the idle nudge arrives a minute later", () => {
      const s = sess({ phase: "working" });
      hook(s, "StopFailure", { error: "overloaded" });
      vi.setSystemTime(NOW_MS + 60_000);
      hook(s, "Notification", { notification_type: "idle_prompt" });
      expect(s).toMatchObject({ phase: "error", attention: null }); // never "done"
    });
    it("stays failed even if a Stop somehow follows, and skips the run-on-stop rule", () => {
      let runs = 0;
      setOnTurnEnd(() => { runs++; });
      const s = sess({ phase: "working" });
      hook(s, "StopFailure", { error: "rate_limit" });
      hook(s, "Stop");
      expect(s.phase).toBe("error");
      expect(runs).toBe(0); // verifying half-written files helps nobody
    });
    it("ignores one that arrives between turns, which killed no turn of ours", () => {
      // Seen live: Stop at 12:28, then a StopFailure at 13:21 with no prompt in between, for a
      // request Claude Code made on its own; the watchdog then typed six continues into it.
      for (const phase of ["done", "ended"] as const) {
        const s = sess({ phase });
        hook(s, "StopFailure", { error: "rate_limit", error_details: "You've hit your monthly spend limit" });
        expect(s, phase).toMatchObject({ phase, apiErr: null });
      }
      const failed = { kind: "overloaded", detail: "", at: 1 };
      const s = sess({ phase: "error", apiErr: failed });
      hook(s, "StopFailure", { error: "rate_limit" });
      expect(s.apiErr).toBe(failed); // the turn that did die keeps its own reason and timing
    });
    it("still takes one from a turn stuck in its first request", () => {
      // The stall rule moves such a turn to idle; its eventual StopFailure is the revive case.
      const s = sess({ phase: "idle" });
      hook(s, "StopFailure", { error: "overloaded" });
      expect(s).toMatchObject({ phase: "error", apiErr: { kind: "overloaded" } });
      const t = sess({ phase: "error", apiErr: null }); // a failed tool call, turn still running
      hook(t, "StopFailure", { error: "overloaded" });
      expect(t.apiErr).toMatchObject({ kind: "overloaded" });
    });
    it("logs which fields the hook carried, and never the conversation", () => {
      const line = stopFailureLine({
        session_id: "x", hook_event_name: "StopFailure", error: "rate_limit", apiError: "usage_limit_reached",
        error_details: "You've hit your monthly spend limit", last_assistant_message: "secret", info: { a: 1 },
      }, "done", false);
      expect(line).toContain("phase=done · between turns, ignored");
      expect(line).toContain("keys=[session_id,hook_event_name,error,apiError,error_details,last_assistant_message,info]");
      expect(line).toContain("error=rate_limit apiError=usage_limit_reached info={…}");
      expect(line).toContain(`"You've hit your monthly spend limit"`);
      expect(line).not.toContain("secret");
    });
    it("clears the moment the session starts another turn", () => {
      for (const [ev, extra] of [["UserPromptSubmit", {}], ["PreToolUse", { tool_name: "Read" }], ["SessionStart", {}], ["SessionEnd", {}]] as const) {
        const s = sess({ phase: "error", apiErr: { kind: "overloaded", detail: "", at: 1 } });
        hook(s, ev, extra);
        expect(s.apiErr, ev).toBeNull();
      }
    });
    it("lets the next turn end green again", () => {
      const s = sess({ phase: "working" });
      hook(s, "StopFailure", { error: "overloaded" });
      hook(s, "UserPromptSubmit");
      hook(s, "Stop");
      expect(s).toMatchObject({ phase: "done", apiErr: null });
    });
    it("names the failure wherever a state is spelled out", () => {
      const s = sess({ phase: "error", apiErr: { kind: "overloaded", detail: "", at: 1 } });
      expect(phaseText(s)).toBe("API overloaded");
      expect(phaseText(sess({ phase: "error" }))).toBe("error");   // no reason to name
      expect(phaseText(sess({ phase: "done" }))).toBe("your turn"); // unchanged otherwise
      // An enum value Claude adds later still reads as itself, not as a blank.
      expect(apiErrText({ kind: "teapot_error", detail: "", at: 1 })).toBe("teapot error");
      expect(apiErrText({ kind: "", detail: "", at: 1 })).toBe("API error");
    });
  });

  describe("the activity timeline", () => {
    it("opens an entry on PreToolUse and closes it with its latency", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" } });
      expect(s.activity[0]).toMatchObject({ tool: "Bash", arg: "ls", durMs: null });
      vi.setSystemTime(NOW_MS + 250);
      hook(s, "PostToolUse", { tool_name: "Bash" });
      expect(s.activity[0].durMs).toBe(250);
    });
    // The next three carry no `tool_use_id`, so pairing falls back to the tool name:
    // the fallback's spec, not the preferred path.
    it("closes the most recent still-open call of that tool", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "a.ts" } });
      vi.setSystemTime(NOW_MS + 100);
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "b.ts" } });
      vi.setSystemTime(NOW_MS + 300);
      hook(s, "PostToolUse", { tool_name: "Read" });
      // unshift means [0] is the newest; it is the one that gets the latency.
      expect(s.activity.map((a) => [a.arg, a.durMs])).toEqual([["b.ts", 200], ["a.ts", null]]);
    });
    it("skips an already-closed entry and reaches the one still open behind it", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "a.ts" } });
      vi.setSystemTime(NOW_MS + 100);
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "b.ts" } });
      vi.setSystemTime(NOW_MS + 300);
      hook(s, "PostToolUse", { tool_name: "Read" }); // closes b.ts at 200ms
      vi.setSystemTime(NOW_MS + 900);
      hook(s, "PostToolUse", { tool_name: "Read" }); // closes a.ts at 900ms
      expect(s.activity.map((a) => [a.arg, a.durMs])).toEqual([["b.ts", 200], ["a.ts", 900]]);
    });
    it("caps the timeline at 12 entries, newest first", () => {
      const s = sess();
      for (let i = 0; i < 15; i++) hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: `f${i}.ts` } });
      expect(s.activity).toHaveLength(12);
      expect(s.activity[0].arg).toBe("f14.ts");
    });
    it("keeps the plan tools off the timeline — the plan is its own module", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "TodoWrite", tool_input: { todos: [{ content: "a", status: "pending" }] } });
      hook(s, "PreToolUse", { tool_name: "ExitPlanMode", tool_input: { plan: "- step one" } });
      expect(s.activity).toHaveLength(0);
      expect(s.todos.map((t) => t.content)).toEqual(["step one"]);
    });
    it("ignores a PostToolUse with no matching open call", () => {
      const s = sess();
      hook(s, "PostToolUse", { tool_name: "Grep" });
      expect(s.activity).toHaveLength(0);
    });
    it("drops a Post whose id matches nothing rather than closing another call's row", () => {
      // The name match is for a payload with NO id, never a second chance for an id that
      // missed: falling back here would staple this output onto another call's row.
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "ls" } });
      vi.setSystemTime(NOW_MS + 400);
      hook(s, "PostToolUse", { tool_name: "Bash", tool_use_id: "gone", tool_response: { stdout: "not mine" } });
      expect(s.activity.map((a) => [a.arg, a.durMs])).toEqual([["ls", null]]);
      expect(s.activity[0].out).toBe("");
      hook(s, "PostToolUse", { tool_name: "Bash", tool_use_id: "t1", tool_response: { stdout: "mine" } });
      expect(s.activity[0].durMs).toBe(400);
    });
  });

  // Pre and Post pair by `tool_use_id`, never by tool name: two calls of one tool overlap
  // routinely under parallel subagents, and output on the wrong row is a lie the card
  // states in full.
  describe("what a tool call ran and what it returned", () => {
    it("pairs Pre with Post by tool_use_id, whatever order the answers arrive in", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "slow" } });
      vi.setSystemTime(NOW_MS + 100);
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t2", tool_input: { command: "fast" } });
      vi.setSystemTime(NOW_MS + 200);
      // t1 answers while t2 is the newest open Bash; a name match would put its output on t2.
      hook(s, "PostToolUse", { tool_name: "Bash", tool_use_id: "t1", tool_response: { stdout: "from-slow" } });
      expect(s.activity.map((a) => [a.arg, a.out, a.durMs])).toEqual([
        ["fast", "", null],
        ["slow", "from-slow", 200],
      ]);
      hook(s, "PostToolUse", { tool_name: "Bash", tool_use_id: "t2", tool_response: { stdout: "from-fast" } });
      expect(s.activity.map((a) => [a.arg, a.out])).toEqual([["fast", "from-fast"], ["slow", "from-slow"]]);
    });
    it("keeps the whole command, not the 64 characters the row label shows", () => {
      const s = sess();
      const cmd = "echo " + "x".repeat(300);
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t", tool_input: { command: cmd } });
      expect(s.activity[0].arg).toHaveLength(64);
      expect(s.activity[0].inp).toBe(cmd);
    });
    // A PostToolUseFailure carries no `tool_response`; the reason is a plain string in `error`.
    it("records a failure and its reason", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t", tool_input: { command: "cat nope" } });
      hook(s, "PostToolUseFailure", {
        tool_name: "Bash", tool_use_id: "t", tool_response: null,
        error: "Exit code 1\ncat: nope: No such file or directory",
      });
      expect(s.activity[0]).toMatchObject({ failed: true, out: "Exit code 1\ncat: nope: No such file or directory" });
    });
    it("leaves a successful call unmarked", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t", tool_input: { command: "ls" } });
      hook(s, "PostToolUse", { tool_name: "Bash", tool_use_id: "t", tool_response: { stdout: "a" } });
      expect(s.activity[0].failed).toBe(false);
    });
    // Capped at capture, not in the view: a Read response is a whole file, and the ring holds twelve.
    it("caps both sides as they land, not when they are drawn", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t", tool_input: { command: "x".repeat(50_000) } });
      hook(s, "PostToolUse", { tool_name: "Bash", tool_use_id: "t", tool_response: { stdout: "y".repeat(50_000) } });
      expect(s.activity[0].inp.length).toBeLessThan(DETAIL_CAP + 80);
      expect(s.activity[0].out.length).toBeLessThan(DETAIL_CAP + 80);
    });
    it("fills an input the Pre hook lacked, and never overwrites one it had", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t", tool_input: {} });
      hook(s, "PostToolUse", { tool_name: "Bash", tool_use_id: "t", tool_input: { command: "ls" }, tool_response: { stdout: "" } });
      expect(s.activity[0].inp).toBe("ls");

      const s2 = sess();
      hook(s2, "PreToolUse", { tool_name: "Bash", tool_use_id: "u", tool_input: { command: "as submitted" } });
      hook(s2, "PostToolUse", { tool_name: "Bash", tool_use_id: "u", tool_input: {}, tool_response: { stdout: "" } });
      expect(s2.activity[0].inp).toBe("as submitted");
    });
    // Keyed, not indexed: the ring shifts under a live session and an index would move an open row.
    it("keys a row by its tool_use_id, falling back to when it started", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "toolu_abc", tool_input: { command: "a" } });
      hook(s, "PreToolUse", { tool_name: "Bash", tool_input: { command: "b" } });
      expect(actKey(s.activity[1])).toBe("toolu_abc");
      expect(actKey(s.activity[0])).toBe(`t${NOW_MS}`);
    });
  });

  describe("subagent depth suppresses the phase flips", () => {
    // A subagent's tool calls arrive on the parent's hooks; letting them drive the phase
    // would flap the glyph.
    it("counts SubagentStart/Stop, never below zero", () => {
      const s = sess();
      hook(s, "SubagentStart"); hook(s, "SubagentStart");
      expect(liveCount(s)).toBe(2);
      hook(s, "SubagentStop"); hook(s, "SubagentStop"); hook(s, "SubagentStop");
      expect(liveCount(s)).toBe(0); // a Stop we never saw the Start for must not go negative
    });
    it("leaves the phase and the vital header alone while a subagent is running", () => {
      const s = sess({ phase: "thinking", curTool: "", curArg: "" });
      hook(s, "SubagentStart");
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "x.ts" } });
      expect(s).toMatchObject({ phase: "thinking", curTool: "", curArg: "" });
      hook(s, "PostToolUse", { tool_name: "Read" });
      expect(s.phase).toBe("thinking");
      hook(s, "PostToolUseFailure", { tool_name: "Read" });
      expect(s.phase).toBe("thinking"); // a subagent's failed tool is not the session's error
    });
    it("still records the subagent's calls on the timeline", () => {
      const s = sess({ phase: "thinking" });
      hook(s, "SubagentStart");
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "x.ts" } });
      expect(s.activity[0]).toMatchObject({ tool: "Read", arg: "x.ts" });
    });
    it("resumes driving the phase once the last subagent stops", () => {
      const s = sess({ phase: "thinking" });
      hook(s, "SubagentStart"); hook(s, "SubagentStop");
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "x.ts" } });
      expect(s).toMatchObject({ phase: "working", curArg: "x.ts" });
    });
    it("applies the same guard to a turn that just finished", () => {
      // The hooks are concurrent curls, so a turn's last PostToolUse can land just after
      // its Stop; it must not take the pane back to "working".
      const s = sess({ phase: "done" });
      hook(s, "PostToolUse", { tool_name: "Read", tool_input: { file_path: "x.ts" } });
      expect(s.phase).toBe("done");
    });
    it("but lets a tool call past that window drive the phase again", () => {
      // `done` must not suppress tool hooks forever: a turn with no UserPromptSubmit of
      // its own (the model carrying on, a queued prompt) would run behind a green tick.
      const s = sess({ phase: "done" });
      vi.setSystemTime(NOW_MS + STRAGGLER_MS);
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "x.ts" } });
      expect(s).toMatchObject({ phase: "working", curArg: "x.ts" });
    });
    it("keeps suppressing a fan-out's calls however long it runs", () => {
      // The window is the straggler's, not the fleet's: an agent still up owns the row.
      const s = sess({ phase: "done" });
      hook(s, "SubagentStart");
      vi.setSystemTime(NOW_MS + FANOUT_GRACE_MS);
      hook(s, "PreToolUse", { tool_name: "Read", tool_input: { file_path: "x.ts" } });
      expect(s.phase).toBe("done");
    });
  });

  // A fan-out is the one case where the turn ending says nothing about the work ending;
  // the cockpit's readout is assembled from hooks alone (see Fanout in types.ts).
  describe("background fan-outs", () => {
    const WF = `export const meta = {
  name: 'legal-launch-audit',
  description: 'Audit every German-law surface before the lawyer meeting',
  phases: [
    { title: 'Repo-Audit', detail: 'read every legal surface in the codebase' },
    { title: 'Verifikation', detail: 'adversarial verify' },
  ],
}
const DIMENSIONS = [{ key: 'agb', prompt: 'you are named Bob and your title is auditor' }]
await parallel(DIMENSIONS.map((d) => () => agent(d.prompt, { label: \`audit:\${d.key}\` })))
`;

    describe("parseWorkflowMeta", () => {
      it("lifts the name, the description and the phase titles out of the script", () => {
        expect(parseWorkflowMeta(WF)).toEqual({
          name: "legal-launch-audit",
          detail: "Audit every German-law surface before the lawyer meeting",
          phases: ["Repo-Audit", "Verifikation"],
        });
      });
      it("stops at the meta literal, so an agent prompt can't supply a name or a phase", () => {
        // Below the literal is arbitrary JavaScript full of `name:` and `title:`; an
        // unbounded match would label the run "Bob".
        const m = parseWorkflowMeta(WF);
        expect(m.name).not.toBe("Bob");
        expect(m.phases).not.toContain("auditor");
      });
      it("survives a script with no meta at all", () => {
        // Never throws: the counts come from the hooks, and an unnamed fleet is still worth showing.
        expect(parseWorkflowMeta("await agent('go')")).toEqual({ name: "", detail: "", phases: [] });
        expect(parseWorkflowMeta("")).toEqual({ name: "", detail: "", phases: [] });
      });
      it("takes double quotes, backticks and escaped quotes", () => {
        const m = parseWorkflowMeta(`export const meta = {\n  name: "it's-fine",\n  description: \`a \\\`quoted\\\` run\`,\n  phases: [{ title: "One" }],\n}\n`);
        expect(m.name).toBe("it's-fine");
        expect(m.phases).toEqual(["One"]);
      });
      it("bounds what it stores, so a 4kB description can't reach a tooltip", () => {
        const m = parseWorkflowMeta(`export const meta = {\n  name: '${"n".repeat(400)}',\n  description: '${"d".repeat(4000)}',\n}\n`);
        expect(m.name.length).toBeLessThanOrEqual(56);
        expect(m.detail.length).toBeLessThanOrEqual(120);
      });
    });

    it("names the fleet from the Workflow call, before a single agent has started", () => {
      // Claude Code's own run-state file is written when the run finishes; the hook lands 2s in.
      const s = sess({ phase: "working" });
      hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
      expect(s.fanout).toMatchObject({ name: "legal-launch-audit", started: 0, done: 0 });
      expect(s.fanout!.phases).toEqual(["Repo-Audit", "Verifikation"]);
    });
    it("counts cumulatively while the agent set stays the live one", () => {
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
      for (let i = 0; i < 3; i++) hook(s, "SubagentStart");
      hook(s, "SubagentStop");
      expect(liveCount(s)).toBe(2);
      expect(s.fanout).toMatchObject({ started: 3, done: 1 });
    });
    it("mints an unnamed fleet for a plain Task burst", () => {
      const s = sess();
      hook(s, "SubagentStart"); hook(s, "SubagentStart");
      expect(s.fanout).toMatchObject({ name: "", started: 2, done: 0 });
    });
    it("never books a completion it has no start for", () => {
      const s = sess();
      hook(s, "SubagentStop"); hook(s, "SubagentStop");
      expect(s.fanout).toBeNull();      // a Stop alone is not a fan-out
      expect(liveCount(s)).toBe(0);
      hook(s, "SubagentStart"); hook(s, "SubagentStop"); hook(s, "SubagentStop");
      expect(s.fanout).toMatchObject({ started: 1, done: 1 }); // done never passes started
    });
    it("clears the fleet on SessionStart and SessionEnd", () => {
      // /clear, /compact and a resume mint a new Claude session; a SubagentStop we will
      // never see would pin the count above zero forever.
      for (const ev of ["SessionStart", "SessionEnd"]) {
        const s = sess();
        hook(s, "SubagentStart"); hook(s, "SubagentStart");
        hook(s, ev);
        expect({ ev, n: liveCount(s), f: s.fanout }).toEqual({ ev, n: 0, f: null });
      }
    });
    it("keeps the fleet across a prompt typed while it runs", () => {
      // Clearing on UserPromptSubmit would drop the run's name mid-flight.
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
      hook(s, "SubagentStart");
      hook(s, "UserPromptSubmit");
      expect(s.fanout).toMatchObject({ name: "legal-launch-audit", started: 1 });
      expect(liveCount(s)).toBe(1);
    });
    it("names a resumed run from its script path, since a resume carries no script", () => {
      // A resume passes `scriptPath` + `resumeFromRunId` and no `script`; the persisted
      // file is named `<meta.name>-<runId>.js`.
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: {
        scriptPath: "/x/y/workflows/scripts/tabs-refactor-wf_36528eec-064.js", resumeFromRunId: "wf_36528eec-064",
      } });
      expect(s.fanout).toMatchObject({ name: "tabs-refactor", started: 0, done: 0 });
    });
    it("keeps the description and phases across a resume the pane launched inline", () => {
      // The filename recovers only the name; the record from the inline parse carries the
      // rest and wins when the names agree.
      const s = sess();
      hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
      hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: {
        scriptPath: "/x/scripts/legal-launch-audit-wf_12ab34cd-001.js", resumeFromRunId: "wf_12ab34cd-001",
      } });
      expect(s.fanout).toMatchObject({
        name: "legal-launch-audit",
        detail: "Audit every German-law surface before the lawyer meeting",
        started: 0,
      });
      expect(s.fanout!.phases).toEqual(["Repo-Audit", "Verifikation"]);
    });

    describe("what the cockpit reads off it", () => {
      // The turn is over, the fleet is not.
      const fleet = (o: Partial<Sess> = {}) => {
        const s = sess({ phase: "done", ...o });
        hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
        for (let i = 0; i < 13; i++) hook(s, "SubagentStart");
        for (let i = 0; i < 12; i++) hook(s, "SubagentStop");
        setPhase(s, "done");
        return s;
      };
      it("stops calling it your turn", () => {
        const s = fleet();
        expect(statusKey(s)).toBe("background");
        expect(phaseText(s)).toBe("1 agent working");
        expect(bgWaiting(s)).toBe(true);
      });
      it("hands the sidebar a done/total the bar and the row agree on", () => {
        expect(fanoutTally(fleet())).toEqual({ done: 12, total: 13 });
      });
      it("counts a second workflow's agents rather than showing 14 of 2", () => {
        // A second fan-out restarts the counters while the first fleet is still up, so
        // `started` alone lags the live count.
        const s = fleet();
        hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
        setPhase(s, "done");
        expect(fanoutTally(s)).toEqual({ done: 0, total: 1 });
      });
      it("yields to a permission and to a broken turn", () => {
        // Both outrank a fleet: Claude blocked on you now, or a turn that will not come back.
        expect(statusKey(fleet({ attention: "permission: Bash" }))).toBe("attention");
        const err = fleet();
        setPhase(err, "working"); // the parent's next turn, killed
        hook(err, "StopFailure", { error: "overloaded" });
        expect(statusKey(err)).toBe("error");
      });
      it("stands down once the fleet has been quiet for the grace window", () => {
        // The grace window covers the lulls between a workflow's stages, where the live
        // count is legitimately 0.
        const s = fleet();
        hook(s, "SubagentStop");                 // the last one lands
        expect(bgWaiting(s)).toBe(true);
        vi.setSystemTime(NOW_MS + FANOUT_GRACE_MS - 1000);
        expect(bgWaiting(s)).toBe(true);
        vi.setSystemTime(NOW_MS + FANOUT_GRACE_MS + 1000);
        expect(bgWaiting(s)).toBe(false);
        expect(phaseText(s)).toBe("your turn");  // and it really is, now
      });
      it("hands the turn back at once when the parent ends one after its agents reported", () => {
        // The grace window is for a workflow's stage lulls; a Stop after the last SubagentStop
        // means the parent has read the results, so ◐ would only hide the "your turn".
        const s = fleet();
        hook(s, "SubagentStop");
        hook(s, "UserPromptSubmit", { prompt: "<task-notification>done</task-notification>" });
        hook(s, "Stop");
        expect(statusKey(s)).toBe("done");
        expect(fanoutTally(s)).toBeNull();
      });
      it("hands it back after a foreground Task too", () => {
        const s = sess({ phase: "thinking" });
        hook(s, "PreToolUse", { tool_name: "Agent", tool_input: {} });
        hook(s, "SubagentStart"); hook(s, "SubagentStop");
        hook(s, "PostToolUse", { tool_name: "Agent" });
        hook(s, "Stop");
        expect(statusKey(s)).toBe("done");
      });
      it("keeps the fleet through the Stop that launched it", () => {
        // Workflow returns before its first agent has started or finished; that Stop is no report.
        const s = sess({ phase: "working" });
        hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
        hook(s, "Stop");
        expect(statusKey(s)).toBe("background");
        hook(s, "SubagentStart"); hook(s, "SubagentStop"); hook(s, "SubagentStart");
        hook(s, "Stop");                          // a turn with one agent still up
        expect(statusKey(s)).toBe("background");
      });
      it("keeps a long-running agent alive past the window", () => {
        // An agent can run eighteen minutes without one event; a recency rule would drop
        // the biggest runs first.
        const s = fleet();
        vi.setSystemTime(NOW_MS + FANOUT_GRACE_MS * 10);
        expect(bgWaiting(s)).toBe(true);
      });
      it("writes the fleet off once the silence outlasts what any real run has shown", () => {
        // A SubagentStop can genuinely never come (an interrupted run, a dropped POST);
        // past FANOUT_DEAD_MS the silence outvotes the counter.
        const s = fleet();                                // one agent up, per the counter
        vi.setSystemTime(NOW_MS + FANOUT_DEAD_MS - 60_000);
        expect(bgWaiting(s)).toBe(true);                  // still believed…
        vi.setSystemTime(NOW_MS + FANOUT_DEAD_MS + 1000);
        expect(bgWaiting(s)).toBe(false);                 // …and now written off
        expect(statusKey(s)).toBe("done");
        expect(fanoutTally(s)).toBeNull();
      });
      it("zeroes the leaked count on the next event, so no later fleet inherits it", () => {
        // total is `done + running`: a ghost left in the set would put a fresh burst at 0/2.
        const s = fleet();
        vi.setSystemTime(NOW_MS + FANOUT_DEAD_MS + 1000);
        hook(s, "UserPromptSubmit");
        expect(liveCount(s)).toBe(0);
        hook(s, "SubagentStart");
        setPhase(s, "done");                              // the turn ends; the burst runs on
        expect(s.fanout).toMatchObject({ started: 1, done: 0 });
        expect(fanoutTally(s)).toEqual({ done: 0, total: 1 });
      });
      it("starts a new fleet for a burst after the old one stood down", () => {
        // Resuming the retired record would show 12 of 14 done for two agents that just launched.
        const s = fleet();
        hook(s, "SubagentStop");                          // the 13th lands; all done
        vi.setSystemTime(NOW_MS + FANOUT_GRACE_MS * 2);   // the grace window passes
        hook(s, "SubagentStart");
        expect(s.fanout).toMatchObject({ name: "", started: 1, done: 0 });
        expect(liveCount(s)).toBe(1);
      });
      it("says nothing about a session that never fanned out", () => {
        const s = sess({ phase: "done" });
        expect(statusKey(s)).toBe("done");
        expect(fanoutTally(s)).toBeNull();
      });
    });

    // Both hooks carry `agent_id`, so an agent is retired by name rather than by a counter
    // that can only drift up.
    it("ages an inherited agent faster than a live fleet, which is the whole point", () => {
      // A real event re-stamps `lastAt` and revives a fleet; an orphan has no run left to
      // report it, so the same hour would be a ghost's life support.
      expect(ORPHAN_DEAD_MS).toBeLessThan(FANOUT_DEAD_MS);
    });

    describe("agents by id", () => {
      it("retires the agent the Stop names, not whichever started first", () => {
        const s = sess();
        hook(s, "SubagentStart", { agent_id: "a1", agent_type: "Explore" });
        hook(s, "SubagentStart", { agent_id: "a2", agent_type: "code-reviewer" });
        hook(s, "SubagentStop", { agent_id: "a1", agent_type: "Explore" });
        expect(liveAgents(s).map((a) => a.type)).toEqual(["code-reviewer"]);
      });
      it("ignores a Start replayed under an id already up", () => {
        // A curl the CLI retried, or a POST that landed twice.
        const s = sess();
        hook(s, "SubagentStart", { agent_id: "a1" });
        hook(s, "SubagentStart", { agent_id: "a1" });
        expect(liveCount(s)).toBe(1);
      });
      it("falls back to the oldest agent when the payload carries no id", () => {
        // An older CLI, or a hook shape we mis-read: a synthetic id in, oldest-first out.
        const s = sess();
        hook(s, "SubagentStart"); hook(s, "SubagentStart");
        expect(liveCount(s)).toBe(2);
        hook(s, "SubagentStop");
        expect(liveCount(s)).toBe(1);
      });
    });

    // `startFanout` restarts the counters while the live set carries over whole; see
    // `Agent.orphanedAt` and the "34 / 36" bug in docs/architecture.md.
    describe("a fan-out that inherits the last one's agents", () => {
      // `orphans` left behind by the interrupted burst; `total` agents in the replacement run, all landed.
      const inherit = (orphans: number, total: number) => {
        const s = sess({ phase: "working" });
        hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } });
        for (let i = 0; i < orphans; i++) hook(s, "SubagentStart", { agent_id: `old${i}`, agent_type: "Explore" });
        hook(s, "PreToolUse", { tool_name: "Workflow", tool_input: { script: WF } }); // the restart
        for (let i = 0; i < total; i++) hook(s, "SubagentStart", { agent_id: `new${i}`, agent_type: "general-purpose" });
        for (let i = 0; i < total; i++) hook(s, "SubagentStop", { agent_id: `new${i}`, agent_type: "general-purpose" });
        setPhase(s, "done");
        return s;
      };
      it("keeps counting them while they could still be real", () => {
        // Not dropped on sight: launching a second workflow over one still finishing is ordinary.
        const s = inherit(2, 34);
        expect(fanoutTally(s)).toEqual({ done: 34, total: 36 });
        expect(bgWaiting(s)).toBe(true);
      });
      it("names them apart from the run that inherited them", () => {
        const s = inherit(2, 34);
        expect(orphanAgents(s).map((a) => a.type)).toEqual(["Explore", "Explore"]);
        expect(liveAgents(s)).toHaveLength(2);
      });
      it("does not credit their Stops to the run that inherited them", () => {
        // `done` is this run's agents and nobody else's; an old fleet's straggler is not progress.
        const s = inherit(2, 34);
        hook(s, "SubagentStop", { agent_id: "old0" });
        expect(s.fanout).toMatchObject({ started: 34, done: 34 });
        expect(orphanAgents(s)).toHaveLength(1);
        expect(fanoutTally(s)).toEqual({ done: 34, total: 35 });
      });
      it("writes them off on their own clock, not the live run's", () => {
        // The inheriting run keeps re-stamping `lastAt`, so the hour that guards a live
        // fleet never elapses; an orphan ages from the moment it was inherited.
        const s = inherit(2, 34);
        vi.setSystemTime(NOW_MS + ORPHAN_DEAD_MS - 1000);
        expect(fanoutTally(s)).toEqual({ done: 34, total: 36 });   // still believed…
        vi.setSystemTime(NOW_MS + ORPHAN_DEAD_MS + 1000);
        expect(orphanAgents(s)).toEqual([]);                       // …and now written off
        expect(liveCount(s)).toBe(0);
      });
      it("hands the session back to you once they expire", () => {
        // `bgWaiting` suppresses the reactor badge, the tray title and the palette's
        // "Needs you" group.
        const s = inherit(2, 34);
        expect(statusKey(s)).toBe("background");
        vi.setSystemTime(NOW_MS + ORPHAN_DEAD_MS + FANOUT_GRACE_MS);
        expect(statusKey(s)).toBe("done");
        expect(phaseText(s)).toBe("your turn");
        expect(fanoutTally(s)).toBeNull();
      });
      it("sweeps the expired ones out of the set on the next event", () => {
        // The read side applies the window; the sweep is what stops a later fleet
        // inheriting the ghosts in turn.
        const s = inherit(2, 34);
        vi.setSystemTime(NOW_MS + ORPHAN_DEAD_MS + 1000);
        hook(s, "UserPromptSubmit");
        expect(s.agents.size).toBe(0);
      });
      it("still counts a genuinely overlapping fleet", () => {
        // A second workflow launched while the first is really running; its agents are retired by name.
        const s = inherit(3, 2);
        expect(fanoutTally(s)).toEqual({ done: 2, total: 5 });
        for (let i = 0; i < 3; i++) hook(s, "SubagentStop", { agent_id: `old${i}` });
        expect(liveCount(s)).toBe(0);
        expect(fanoutTally(s)).toEqual({ done: 2, total: 2 });
      });
    });
  });

  describe("the end of a turn", () => {
    it("hands the session to whatever main.ts wired as the run-on-stop hook", () => {
      const seen: string[] = [];
      setOnTurnEnd((s) => seen.push(s.id));
      hook(sess({ id: "abc" }), "Stop");
      expect(seen).toEqual(["abc"]);
    });
    it("fires only on Stop, not on a failed turn or a session end", () => {
      let n = 0;
      setOnTurnEnd(() => { n++; });
      const s = sess();
      hook(s, "StopFailure"); hook(s, "SessionEnd"); hook(s, "PostToolUse", { tool_name: "Read" });
      expect(n).toBe(0);
      hook(s, "Stop");
      expect(n).toBe(1);
    });
    it("is a no-op by default, so the module stands alone", () => {
      expect(() => hook(sess(), "Stop")).not.toThrow();
    });
  });

  // The outline (./outline) is fed from the same hook, and its anchor has to be taken as the
  // prompt lands rather than looked up later.
  describe("the conversation outline", () => {
    afterEach(() => { setOnPrompt(() => {}); });
    it("lists what you asked and offers it for anchoring, once", () => {
      const anchored: string[] = [];
      setOnPrompt((_s, p) => anchored.push(p.id));
      const s = sess();
      hook(s, "UserPromptSubmit", { prompt: "why is the badge red?" });
      hook(s, "UserPromptSubmit", { prompt: "  " });
      expect(s.prompts.map((p) => p.text)).toEqual(["why is the badge red?"]);
      expect(anchored).toEqual([s.prompts[0].id]);
    });
    it("survives a compact but not a /clear", () => {
      const s = sess();
      hook(s, "UserPromptSubmit", { prompt: "first" });
      hook(s, "SessionStart", { source: "compact" });
      expect(s.prompts).toHaveLength(1);
      hook(s, "SessionStart", { source: "clear" });
      expect(s.prompts).toEqual([]);
    });
  });

  // UserPromptSubmit fires the instant Enter is pressed, even mid-turn (the message is
  // queued), so the outstanding turn's Stop lands AFTER the new prompt.
  describe("a prompt queued behind a running turn", () => {
    it("files the outstanding turn's answer under the question it answered", () => {
      const s = sess();
      hook(s, "UserPromptSubmit", { prompt: "fix the build" });
      hook(s, "PreToolUse", { tool_name: "Read" });
      hook(s, "UserPromptSubmit", { prompt: "and then commit" });
      hook(s, "Stop", { last_assistant_message: "The build is fixed." });
      hook(s, "Stop", { last_assistant_message: "Committed." });
      expect(s.prompts.map((p) => p.answer)).toEqual(["The build is fixed.", "Committed."]);
    });
    it("does not let the outstanding turn's Stop call it your turn", () => {
      const s = sess();
      hook(s, "UserPromptSubmit");                                  // turn 1 starts
      hook(s, "PreToolUse", { tool_name: "Read" });                  // …and is working
      hook(s, "UserPromptSubmit");                                  // typed ahead; queued
      expect(s.queuedPrompt).toBe(true);
      hook(s, "Stop");                                              // …turn 1 ends here
      expect(s).toMatchObject({ phase: "thinking", queuedPrompt: false });
      hook(s, "Stop");                                              // turn 2 really ends
      expect(s.phase).toBe("done");
    });
    it("excuses exactly one Stop, however many prompts were queued", () => {
      // Queued messages do not get a Stop each: one turn usually answers several, so a
      // counter would be left holding a phantom prompt.
      const s = sess();
      hook(s, "UserPromptSubmit");
      hook(s, "PreToolUse", { tool_name: "Read" });
      for (let i = 0; i < 4; i++) hook(s, "UserPromptSubmit");      // all four queued
      hook(s, "Stop");
      expect(s.phase).toBe("thinking");
      hook(s, "Stop");                                              // one turn answers them
      expect(s.phase).toBe("done");
    });
    it("does not queue a turn Claude submitted for you: a background task's notice mid-turn", () => {
      // The hook fires for the notice as if you had typed it, but the running turn answers it
      // in place and gets one Stop; queued, that Stop was spent and the row stayed ● after the answer.
      const s = sess();
      hook(s, "UserPromptSubmit", { prompt: "run the gates" });
      hook(s, "PreToolUse", { tool_name: "Bash" });
      hook(s, "UserPromptSubmit", { prompt: "<task-notification>\n<task-id>b7zdlx39i</task-id>\n<status>completed</status>\n</task-notification>" });
      expect(s.queuedPrompt).toBe(false);
      hook(s, "PreToolUse", { tool_name: "Bash" });
      hook(s, "Stop");
      expect(s.phase).toBe("done");
    });
    it("does not queue a subagent's report either: it rides the same queue", () => {
      const s = sess();
      hook(s, "UserPromptSubmit", { prompt: "fan it out" });
      hook(s, "PreToolUse", { tool_name: "Agent" });
      hook(s, "UserPromptSubmit", { prompt: "<agent-message from=\"a23e00d8074b3d756\">\n[Subagent hand-back] The report follows:\n  done" });
      expect(s.queuedPrompt).toBe(false);
      expect(s.prompts.at(-1)?.relay?.kind).toBe("agent");
    });
    it("ignores a prompt typed at a REPL that is not mid-tool-call", () => {
      // Two prompts back to back at an idle REPL are not a queue behind a running turn.
      const s = sess({ phase: "done" });
      hook(s, "UserPromptSubmit"); hook(s, "UserPromptSubmit");
      expect(s.queuedPrompt).toBe(false);
      hook(s, "Stop");
      expect(s.phase).toBe("done");
    });
    it("holds the run-on-stop rule back until the last one is answered", () => {
      // A run at the first Stop would verify work the agent is about to change under it.
      const seen: string[] = [];
      setOnTurnEnd((x) => seen.push(x.phase));
      const s = sess();
      hook(s, "UserPromptSubmit");
      hook(s, "PreToolUse", { tool_name: "Read" });
      hook(s, "UserPromptSubmit");
      hook(s, "Stop");
      expect(seen).toEqual([]);
      hook(s, "Stop");
      expect(seen).toEqual(["done"]);
    });
    it("clears the flag on a failed turn, so it cannot excuse the next one", () => {
      // The phase stays `error` (./revive watches it); only the flag is spent.
      const s = sess({ phase: "working", queuedPrompt: true });
      hook(s, "StopFailure", { error: "overloaded" });
      expect(s).toMatchObject({ phase: "error", queuedPrompt: false });
    });
    it("lets the 60s idle nudge repair a flag that was never spent", () => {
      // A queued prompt cancelled with Esc fires no Stop; a REPL idle for a minute is
      // proof nothing is queued.
      const s = sess({ phase: "working", queuedPrompt: true });
      hook(s, "Notification", { notification_type: "idle_prompt" });
      expect(s).toMatchObject({ phase: "done", queuedPrompt: false });
    });
    it("drops the queue with the REPL that held it", () => {
      // /clear, /compact and a resume each mint a fresh conversation; nothing queued survives it.
      for (const ev of ["SessionStart", "SessionEnd"]) {
        const s = sess({ phase: "working", queuedPrompt: true });
        hook(s, ev);
        expect(s.queuedPrompt, ev).toBe(false);
      }
    });
    it("ends a turn green when nothing was queued behind it", () => {
      // A pane adopted mid-turn, or one whose UserPromptSubmit was lost, must still earn its tick.
      const s = sess({ phase: "working" });
      hook(s, "Stop");
      expect(s).toMatchObject({ phase: "done", queuedPrompt: false });
    });
  });
});

describe("a finished turn with a background shell still up", () => {
  // `Bash{run_in_background:true}`, as ./servers records it; a URL is what makes one a server.
  const job = (o: Partial<BgServer> = {}): BgServer =>
    ({ taskId: "t1", cmd: "gh run watch", transcript: "/t.jsonl", startedAt: NOW_MS, ...o });

  it("marks the done rather than taking it away", () => {
    const s = sess({ phase: "done", servers: [job()] });
    expect(statusKey(s)).toBe("donebg");   // ⧗, not ✓
    expect(jobWaiting(s)).toBe(true);
    expect(phaseText(s)).toBe("your turn"); // it still is: needsYou reads the phase
  });
  it("counts a Monitor, the tool an agent watches CI with", () => {
    // The hook payload as Claude Code delivers it; the response says `taskId`, not `backgroundTaskId`.
    const s = sess({ phase: "working" });
    hook(s, "PostToolUse", {
      tool_name: "Monitor", tool_use_id: "toolu_m1", transcript_path: "/t.jsonl",
      tool_input: { description: "TEST deploy run job results", command: "while true; do gh run view 1; done" },
      tool_response: { taskId: "b1hd1gb44", timeoutMs: 1800000, persistent: false },
    });
    hook(s, "Stop");
    expect([statusKey(s), liveJobs(s)]).toEqual(["donebg", 1]);
  });
  it("leaves a dev server on the plain check", () => {
    // Infrastructure you left running is not what the turn ended on top of, and the
    // header pill already counts it.
    const s = sess({ phase: "done", servers: [job({ url: "http://localhost:5173" })] });
    expect([statusKey(s), liveJobs(s)]).toEqual(["done", 0]);
  });
  it("stands down the moment the job ends, however it ended", () => {
    const s = sess({ phase: "done", servers: [job({ ended: NOW_MS, exit: 0 })] });
    expect(statusKey(s)).toBe("done");
  });
  it("says nothing mid-turn: `working` is the truer reading", () => {
    expect(statusKey(sess({ phase: "working", servers: [job()] }))).toBe("working");
    expect(statusKey(sess({ phase: "idle", servers: [job()] }))).toBe("idle");
  });
  it("yields to a permission, a broken turn and a live fleet", () => {
    expect(statusKey(sess({ phase: "done", attention: "permission: Bash", servers: [job()] }))).toBe("attention");
    expect(statusKey(sess({ phase: "error", servers: [job()] }))).toBe("error");
    const fleet = sess({ phase: "done", servers: [job()] });
    hook(fleet, "SubagentStart");
    setPhase(fleet, "done");
    expect(statusKey(fleet)).toBe("background"); // nothing is asked of you yet
  });
});

describe("applyStatusline — the meters, and the proof a session is alive", () => {
  it("un-ends a session that keeps sending statusLines", () => {
    // The id-rotation backstop (.claude/rules/phase.md): a statusLine only comes from a live REPL.
    const s = sess({ phase: "ended", phaseSince: 1 });
    applyStatusline(s, {});
    expect(s).toMatchObject({ phase: "idle", phaseSince: NOW_MS });
  });
  it("leaves any other phase alone", () => {
    for (const p of ["idle", "thinking", "working", "done", "error"] as const) {
      const s = sess({ phase: p });
      applyStatusline(s, {});
      expect(s.phase, p).toBe(p);
    }
  });

  // Claude fires UserPromptSubmit at Enter, so a prompt cancelled with Esc (or edited and
  // re-sent) leaves `thinking` with no hook and no idle Notification to correct it — measured at
  // 14 minutes of a pulsing amber dot on a session that had finished.
  describe("a turn that never started", () => {
    const stale = (o: Partial<Sess> = {}) => sess({
      phase: "thinking", phaseSince: NOW_MS - TURN_STALL_MS, apiMs: 5_000, apiMsSince: NOW_MS - TURN_STALL_MS, ...o,
    });
    it("calls a thinking pane idle once neither clock has moved", () => {
      const s = stale();
      applyStatusline(s, { cost: { total_api_duration_ms: 5_000 } });
      expect(s).toMatchObject({ phase: "idle", phaseSince: NOW_MS });
    });
    it("says nothing while a request is still completing", () => {
      // The API clock only moves as a request FINISHES, so one that has been in flight the whole
      // window looks identical to a dead turn from the statusLine alone — hence the phase clock.
      const s = stale({ phaseSince: NOW_MS - 20_000 });
      applyStatusline(s, { cost: { total_api_duration_ms: 5_000 } });
      expect(s.phase).toBe("thinking");
    });
    it("says nothing while the API clock is still moving", () => {
      const s = stale();
      applyStatusline(s, { cost: { total_api_duration_ms: 9_000 } });
      expect(s).toMatchObject({ phase: "thinking", apiMs: 9_000, apiMsSince: NOW_MS });
    });
    it("leaves a stalled working pane alone", () => {
      // A tool call that never reported back is a different failure; guessing at it here would
      // be the second "is this really running?" test the sound rule warns about.
      const s = stale({ phase: "working" });
      applyStatusline(s, { cost: { total_api_duration_ms: 5_000 } });
      expect(s.phase).toBe("working");
    });
    it("needs no API figure at all to eventually give up", () => {
      const s = stale({ apiMs: null, apiMsSince: NOW_MS - TURN_STALL_MS });
      applyStatusline(s, {});
      expect(s.phase).toBe("idle");
    });
  });

  // Measured against CLI 2.1.314: Ctrl+C and Esc mid-turn fire no Stop and no other hook, only
  // a statusLine and the title's spinner frame turning into ✳. The pane pulsed amber until the next prompt.
  describe("an interrupted turn", () => {
    const SPIN = "◐ Sleep 45 seconds", STILL = "✳ Sleep 45 seconds";
    const busy = (phase: Sess["phase"] = "working") => sess({ phase, curTool: "Bash", rawTitle: SPIN });
    const flip = (s: Sess, t = STILL) => { const prev = s.rawTitle; s.rawTitle = t; return confirmInterrupt(s, prev); };
    it("goes idle when the title stops spinning right after the key", () => {
      const s = busy();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "sleep 45" } });
      noteInterruptKey(s);
      vi.advanceTimersByTime(300);
      expect(flip(s)).toBe(true);
      expect(s).toMatchObject({ phase: "idle", curTool: "" });
      // The cut-off call's row is closed, or the Tools tab times it forever.
      expect(s.activity[0]).toMatchObject({ durMs: 300, failed: true, out: "interrupted" });
    });
    it("keeps the cut-off call's late hook from re-driving the pane", () => {
      const s = busy();
      hook(s, "PreToolUse", { tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "sleep 45" } });
      noteInterruptKey(s);
      flip(s);
      hook(s, "PostToolUseFailure", { tool_name: "Bash", tool_use_id: "t1", error: "interrupted" });
      expect(s.phase).toBe("idle");
      vi.advanceTimersByTime(STRAGGLER_MS);
      hook(s, "UserPromptSubmit", { prompt: "next" });
      hook(s, "PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" } });
      expect(s.phase).toBe("working");
    });
    it("ignores a key that did not stop the turn", () => {
      const s = busy("thinking");
      noteInterruptKey(s);
      expect(flip(s, "◑ Sleep 45 seconds")).toBe(false);
      vi.advanceTimersByTime(INTR_MS + 1);
      // A turn that stills on its own later (a permission dialog, the end) is not the key's doing.
      expect(flip(s)).toBe(false);
      expect(s.phase).toBe("thinking");
    });
    it("needs the key: a still title alone is not an interrupt", () => {
      expect(flip(busy())).toBe(false);
    });
    it("is not armed while the title is already still, nor from a finished pane", () => {
      const s = sess({ phase: "working", rawTitle: STILL });
      noteInterruptKey(s);
      const done = sess({ phase: "done", rawTitle: SPIN });
      noteInterruptKey(done);
      expect([s.intrAt, done.intrAt]).toEqual([undefined, undefined]);
    });
    it("leaves a held permission standing", () => {
      const s = busy();
      hook(s, "PermissionRequest", { tool_name: "Bash", tool_input: { command: "rm x" } });
      noteInterruptKey(s);
      expect(flip(s)).toBe(false);
      expect(s.attention).toBe("permission: Bash");
    });
    it("is disarmed by a new prompt", () => {
      const s = busy();
      noteInterruptKey(s);
      hook(s, "UserPromptSubmit", { prompt: "next" });
      expect(flip(s)).toBe(false);
      expect(s.phase).toBe("thinking");
    });
  });

  it("fills model, context and duration when they are present", () => {
    const s = sess();
    applyStatusline(s, {
      model: { display_name: "Opus 4.8" },
      context_window: { used_percentage: 41, used_tokens: 82_000 },
      cost: { total_duration_ms: 90_000 },
    });
    expect(s).toMatchObject({ model: "Opus 4.8", ctxPct: 41, ctxTokens: 82_000, durMs: 90_000 });
    expect(s.ctxHist).toEqual([41]);
  });
  it("accepts the older `tokens` spelling of the context field", () => {
    const s = sess();
    applyStatusline(s, { context_window: { tokens: 5 } });
    expect(s.ctxTokens).toBe(5);
  });
  it("leaves every field it wasn't told about untouched", () => {
    // Fields come and go across Claude Code releases; a missing one must not blank a live meter.
    const s = sess({ model: "Opus 4.8", ctxPct: 41, cost: 1.5, durMs: 90_000 });
    applyStatusline(s, { model: {}, context_window: {}, cost: {} });
    expect(s).toMatchObject({ model: "Opus 4.8", ctxPct: 41, cost: 1.5, durMs: 90_000 });
  });
  it("keeps a reported worktree but never clears one", () => {
    const s = sess({ worktree: "wt-a" });
    applyStatusline(s, { workspace: {} });
    expect(s.worktree).toBe("wt-a"); // the live git poll owns this label, not us
    applyStatusline(s, { workspace: { git_worktree: "wt-b" } });
    expect(s.worktree).toBe("wt-b");
  });

  describe("cost", () => {
    it("rolls up only the increment, since the statusLine reports a running total", () => {
      const s = sess({ model: "Opus 4.8" });
      applyStatusline(s, { cost: { total_cost_usd: 1.25 } });
      applyStatusline(s, { cost: { total_cost_usd: 3.0 } });
      expect(s.cost).toBe(3.0);
      expect(Object.values(usage)[0]).toBeCloseTo(3.0, 10); // 1.25 + 1.75, not 4.25
      expect(Object.values(usageDetail)[0].models).toEqual({ "Opus 4.8": 3.0 });
    });
    it("adds nothing when a repeated statusLine reports the same total", () => {
      const s = sess();
      applyStatusline(s, { cost: { total_cost_usd: 2 } });
      applyStatusline(s, { cost: { total_cost_usd: 2 } });
      expect(Object.values(usage)[0]).toBe(2);
    });
    it("does not re-book the running total when a resume replaces the pane", () => {
      // Move session, restore and a History reopen launch a new `Sess` (`cost: null`) for a
      // conversation Claude resumes with its total intact (docs/sessions.md).
      const before = sess({ resumeId: "conv", model: "Opus 4.8" });
      applyStatusline(before, { cost: { total_cost_usd: 28 } });
      const after = sess({ id: "relaunched", resumeId: "conv", model: "Opus 4.8" });
      applyStatusline(after, { cost: { total_cost_usd: 28 } });
      applyStatusline(after, { cost: { total_cost_usd: 30 } });
      expect(after.cost).toBe(30);
      expect(Object.values(usage)[0]).toBeCloseTo(30, 10); // not 58
      // Both panes stay named: the money moved once, the attribution did not.
      expect(Object.keys(Object.values(usageDetail)[0].sess!)).toEqual(["sid", "relaunched"]);
      expect(Object.values(usageDetail)[0].sess!.sid.usd).toBeCloseTo(28, 10);
      expect(Object.values(usageDetail)[0].sess!.relaunched.usd).toBeCloseTo(2, 10);
    });
    it("counts a rotated conversation from scratch, since its counter restarted too", () => {
      // /clear mints a new runtime id *and* zeroes the total. main.ts re-points
      // resumeId before the statusLine lands, so the new id starts its own baseline.
      const s = sess({ resumeId: "conv" });
      applyStatusline(s, { cost: { total_cost_usd: 5 } });
      s.resumeId = "conv2";
      applyStatusline(s, { cost: { total_cost_usd: 0.25 } });
      expect(Object.values(usage)[0]).toBeCloseTo(5.25, 10);
    });
    it("keeps a history for the sparkline, capped", () => {
      const s = sess();
      for (let i = 1; i <= 30; i++) applyStatusline(s, { cost: { total_cost_usd: i } });
      expect(s.costHist).toHaveLength(24);
      expect(s.costHist[23]).toBe(30);
    });
  });

  describe("effort", () => {
    it("follows the statusLine, and goes when the model takes no effort setting", () => {
      const s = sess();
      applyStatusline(s, { model: { display_name: "Opus 5.5" }, effort: { level: "xhigh" } });
      expect(s.effort).toBe("xhigh");
      applyStatusline(s, { cost: { total_cost_usd: 1 } }); // a partial payload says nothing about it
      expect(s.effort).toBe("xhigh");
      applyStatusline(s, { model: { display_name: "Haiku 5.5" } });
      expect(s.effort).toBeNull();
    });
  });

  describe("rate limits", () => {
    it("merges both windows into the one account-wide copy", () => {
      applyStatusline(sess(), {
        rate_limits: {
          five_hour: { used_percentage: 22, resets_at: NOW_S + HOUR },
          seven_day: { used_percentage: 61, resets_at: NOW_S + 3 * 86400 },
        },
      });
      expect(rl).toMatchObject({ h5: 22, h5Reset: NOW_S + HOUR, d7: 61, d7Reset: NOW_S + 3 * 86400 });
    });
    it("keeps the peak when a lagging session reports a staler number", () => {
      // Each session's statusLine carries the account numbers only as fresh as it last refreshed them.
      const limits = (pct: number) => ({ rate_limits: { five_hour: { used_percentage: pct, resets_at: NOW_S + HOUR } } });
      applyStatusline(sess({ id: "busy" }), limits(21));
      applyStatusline(sess({ id: "idle" }), limits(13));
      expect(rl.h5).toBe(21);
    });
    it("feeds the burn-rate sampler as readings arrive", () => {
      const limits = (pct: number) => ({ rate_limits: { five_hour: { used_percentage: pct, resets_at: NOW_S + HOUR } } });
      applyStatusline(sess(), limits(20));
      vi.setSystemTime(NOW_MS + 10 * 60_000);
      applyStatusline(sess(), limits(30));
      expect(rlSamples.h5.map((x) => x.pct)).toEqual([20, 30]);
    });
    it("logs the close and resets the samples when a window rotates", () => {
      const limits = (pct: number, reset: number) => ({ rate_limits: { five_hour: { used_percentage: pct, resets_at: reset } } });
      applyStatusline(sess(), limits(95, NOW_S + 60));
      vi.setSystemTime(NOW_MS + 120_000); // the old window has now passed its reset
      applyStatusline(sess(), limits(4, NOW_S + 5 * HOUR));
      expect(rl).toMatchObject({ h5: 4, h5Reset: NOW_S + 5 * HOUR });
      expect(fcLog.map((e) => [e.w, e.final])).toEqual([["h5", 95]]);
    });
    it("ignores a window the payload doesn't mention", () => {
      applyStatusline(sess(), { rate_limits: { five_hour: { used_percentage: 10, resets_at: NOW_S + HOUR } } });
      expect(rl.d7).toBeNull();
    });
    it("drops the 5-hour window only once a pane that just reached the API reports none", () => {
      const s = sess();
      const line = (api: number, h5?: number) => ({
        cost: { total_api_duration_ms: api },
        rate_limits: {
          ...(h5 == null ? {} : { five_hour: { used_percentage: h5, resets_at: NOW_S + HOUR } }),
          seven_day: { used_percentage: 30, resets_at: NOW_S + 3 * 86400 },
        },
      });
      applyStatusline(s, line(1000, 6));
      applyStatusline(s, line(1000)); // the clock has not moved: nothing new was heard
      expect(rl.h5).toBe(6);
      applyStatusline(s, line(1400));
      expect(rl.h5).toBeNull();
      expect(s.rateLimits.map((w) => w.windowMins)).toEqual([10080]);
    });
    describe("after a /login to another account", () => {
      beforeEach(() => { resetAccount(); for (const k of Object.keys(rlAccts)) delete rlAccts[k]; });
      const A = { id: "acct-a", tier: "default_claude_max_20x" }, B = { id: "acct-b", tier: "default_claude_max_5x" };
      const line = (acct: object, api: number, d7: number, d7Reset: number) => ({
        episko_account: acct, cost: { total_api_duration_ms: api },
        rate_limits: { seven_day: { used_percentage: d7, resets_at: d7Reset } },
      });
      it("drops a pane's figures until it has reached the API as the new account", () => {
        const idle = sess({ id: "idle" }), busy = sess({ id: "busy" });
        applyStatusline(idle, line(A, 1000, 99, NOW_S + 86400));
        vi.setSystemTime(NOW_MS + 60_000);
        applyStatusline(busy, line(B, 500, 3, NOW_S + 3 * 86400));
        expect(rl).toMatchObject({ d7: 3, d7Reset: NOW_S + 3 * 86400 });
        vi.setSystemTime(NOW_MS + 70_000);
        // Its API clock has not moved since the switch: those are the old account's numbers.
        applyStatusline(idle, line(B, 1000, 99, NOW_S + 5 * 86400));
        expect(rl).toMatchObject({ d7: 3, d7Reset: NOW_S + 3 * 86400 });
        applyStatusline(idle, line(B, 1400, 4, NOW_S + 3 * 86400));
        expect(rl.d7).toBe(4);
        expect(fcLog).toEqual([]);
      });
      it("a token pane files its figures under its own account, whoever is logged in", () => {
        showAccount(tokenAccount("max20"));
        const pane = sess({ id: "tok", account: "max5" });
        applyStatusline(pane, { episko_account: A, rate_limits: { seven_day: { used_percentage: 65, resets_at: NOW_S + 86400 } } });
        expect(rl.d7).toBeNull();
        expect(rlAccts["tok:max5"].d7).toBe(65);
        expect(pane.rateLimits).toEqual([{ usedPercent: 65, resetsAt: NOW_S + 86400, windowMins: 10080 }]);
      });
      it("still reads a CLI whose statusLine carries no API clock", () => {
        applyStatusline(sess(), { episko_account: A, rate_limits: { five_hour: { used_percentage: 50, resets_at: NOW_S + HOUR } } });
        vi.setSystemTime(NOW_MS + 60_000);
        applyStatusline(sess(), { episko_account: B, rate_limits: { five_hour: { used_percentage: 2, resets_at: NOW_S + 2 * HOUR } } });
        expect(rl.h5).toBe(2);
      });
    });
  });
});

describe("toolArg — the one field worth showing from a tool call", () => {
  it("collapses a path to its basename, on either separator", () => {
    expect(toolArg("Read", { file_path: "/a/b/c.ts" })).toBe("c.ts");
    expect(toolArg("Edit", { file_path: "E:\\proj\\src\\main.ts" })).toBe("main.ts");
    expect(toolArg("Write", { path: "/a/b/c.ts" })).toBe("c.ts");
  });
  it("shows a bare filename whole, and keeps other tools' paths whole", () => {
    expect(toolArg("Read", { file_path: "notes.md" })).toBe("notes.md");
    expect(toolArg("Bash", { command: "cat /a/b/c.ts" })).toBe("cat /a/b/c.ts");
  });
  it("prefers file_path, then path, then command, over the rest", () => {
    expect(toolArg("Bash", { command: "ls", query: "q" })).toBe("ls");
    expect(toolArg("Grep", { pattern: "TODO", query: "q" })).toBe("TODO");
    expect(toolArg("Task", { description: "d" })).toBe("d");
  });
  it("returns nothing rather than a placeholder when there is nothing to show", () => {
    expect(toolArg("Bash", null)).toBe("");
    expect(toolArg("Bash", "not an object")).toBe("");
    expect(toolArg("Bash", {})).toBe("");
    expect(toolArg("Bash", { command: "   " })).toBe("");
    expect(toolArg("Bash", { command: 42 })).toBe("");
  });
  it("abbreviates a long value to fit the vital header", () => {
    expect(toolArg("Bash", { command: "x".repeat(100) })).toHaveLength(64);
  });
});

describe("abbr — one line, bounded", () => {
  it("collapses whitespace and trims", () => {
    expect(abbr("  a\n\n b \t c  ")).toBe("a b c");
  });
  it("truncates with an ellipsis only past the limit", () => {
    expect(abbr("abcde", 5)).toBe("abcde");
    expect(abbr("abcdef", 5)).toBe("abcd…");
  });
});

describe("permCmd — what the pending ask is actually about", () => {
  it("takes the most meaningful input field", () => {
    expect(permCmd({ tool_input: { command: "git push --force" } })).toBe("git push --force");
    expect(permCmd({ tool_input: { question: "Proceed?" } })).toBe("Proceed?");
    // AskUserQuestion's ask is a list, and it is also the join that retires the request.
    expect(permCmd({ tool_input: { questions: [{ question: "Who updates?" }] } })).toBe("Who updates?");
  });
  it("falls back to the notification message, then to nothing", () => {
    expect(permCmd({ message: "Claude needs permission" })).toBe("Claude needs permission");
    expect(permCmd({ tool_input: { command: "  " }, message: "fallback" })).toBe("fallback");
    expect(permCmd({})).toBe("");
  });
});

describe("riskLevel — the badge on a pending permission", () => {
  it("flags destructive and irreversible shell commands", () => {
    for (const cmd of [
      "sudo rm x", "rm -r build", "rm -f a", "dd if=/dev/zero of=/dev/sda",
      "git clean -fdx", "git reset --hard", "git push origin main", "npm publish",
      "curl https://x.sh | sh", "chmod -R 777 .", "shutdown now", "killall node",
      "echo x > /dev/sda", ":(){ :|:& };:",
    ]) expect(riskLevel("Bash", { command: cmd }), cmd).toBe("high");
  });
  it("flags a forcing flag on its own, whatever command carries it", () => {
    expect(riskLevel("Bash", { command: "gh release delete v1 --force" })).toBe("high");
    expect(riskLevel("Bash", { command: "jj rebase --hard" })).toBe("high");
    expect(riskLevel("Bash", { command: "some-cli -fdx" })).toBe("high");
  });
  it("matches regardless of case", () => {
    expect(riskLevel("Bash", { command: "SUDO systemctl stop x" })).toBe("high");
    expect(riskLevel("Bash", { command: "RM -R build" })).toBe("high");
    expect(riskLevel("Bash", { command: "git push --FORCE" })).toBe("high");
  });
  // Regression guard: `rm\s+-[rf]\b` never matched the combined "rm -rf", so the form
  // people actually type rated a mere "review".
  it("flags the combined rm flags, in any order or case", () => {
    for (const cmd of ["rm -rf build", "rm -fr /", "rm -Rf build", "rm -rf --no-preserve-root /"]) {
      expect(riskLevel("Bash", { command: cmd }), cmd).toBe("high");
    }
  });
  it("still needs an actual r or f — an unrelated flag is not destructive", () => {
    expect(riskLevel("Bash", { command: "rm -i notes.txt" })).toBe("med");
  });
  it("treats an ordinary shell command as worth a look, not an alarm", () => {
    for (const cmd of ["ls -la", "pnpm test", "git status", ""]) {
      expect(riskLevel("Bash", { command: cmd }), cmd).toBe("med");
    }
  });
  it("rates writes medium and reads low", () => {
    expect(riskLevel("Write", {})).toBe("med");
    expect(riskLevel("Edit", {})).toBe("med");
    expect(riskLevel("NotebookEdit", {})).toBe("med");
    for (const t of ["Read", "Grep", "Glob", "WebFetch", "WebSearch"]) expect(riskLevel(t, {}), t).toBe("low");
  });
  it("defaults an unknown tool (an MCP server's, say) to medium", () => {
    expect(riskLevel("mcp__whatever__do_thing", {})).toBe("med");
    expect(riskLevel("Bash", null)).toBe("med");
  });
});

describe("applyTodos — Claude's own plan, off the TodoWrite payload", () => {
  it("takes content and status, falling back to activeForm", () => {
    const s = sess();
    applyTodos(s, { todos: [{ content: "one", status: "completed" }, { activeForm: "two-ing" }] });
    expect(s.todos).toEqual([
      { content: "one", status: "completed" },
      { content: "two-ing", status: "pending" },
    ]);
  });
  it("drops empty items and leaves an existing plan alone when the payload isn't a list", () => {
    const s = sess({ todos: [{ content: "kept", status: "pending" }] });
    applyTodos(s, { todos: "nope" });
    applyTodos(s, undefined);
    expect(s.todos).toEqual([{ content: "kept", status: "pending" }]);
    applyTodos(s, { todos: [{ content: "" }, { content: "real" }] });
    expect(s.todos.map((t) => t.content)).toEqual(["real"]);
  });
});

describe("applyPlan — plan mode's markdown, into the same plan module", () => {
  it("parses bullets, numbered steps and checkboxes alike", () => {
    const s = sess();
    applyPlan(s, { plan: "# Plan\n- one\n* two\n+ three\n1. four\n2) five\n- [x] six" });
    expect(s.todos.map((t) => t.content)).toEqual(["one", "two", "three", "four", "five", "six"]);
    expect(s.todos.every((t) => t.status === "pending")).toBe(true); // a proposal, not in flight
  });
  it("strips inline markdown from a step", () => {
    const s = sess();
    applyPlan(s, { plan: "- run **`pnpm test`** first" });
    expect(s.todos[0].content).toBe("run pnpm test first");
  });
  it("falls back to prose lines when there is no list, skipping headings", () => {
    const s = sess();
    applyPlan(s, { plan: "## Heading\nfirst thing\nsecond thing" });
    expect(s.todos.map((t) => t.content)).toEqual(["first thing", "second thing"]);
  });
  it("caps the plan at 12 steps", () => {
    const s = sess();
    applyPlan(s, { plan: Array.from({ length: 20 }, (_, i) => `- step ${i}`).join("\n") });
    expect(s.todos).toHaveLength(12);
  });
  it("leaves an existing plan alone for an empty or non-string payload", () => {
    const s = sess({ todos: [{ content: "kept", status: "pending" }] });
    applyPlan(s, { plan: "   " });
    applyPlan(s, { plan: 42 });
    applyPlan(s, {});
    expect(s.todos).toEqual([{ content: "kept", status: "pending" }]);
  });
});

describe("pushHist — the sparkline buffers", () => {
  it("appends and keeps only the most recent cap entries", () => {
    const a: number[] = [];
    for (let i = 0; i < 30; i++) pushHist(a, i);
    expect(a).toHaveLength(24);
    expect([a[0], a[23]]).toEqual([6, 29]);
  });
  it("honours an explicit cap", () => {
    const a: number[] = [];
    for (let i = 0; i < 5; i++) pushHist(a, i, 3);
    expect(a).toEqual([2, 3, 4]);
  });
});
