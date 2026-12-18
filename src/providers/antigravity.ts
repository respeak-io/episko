// Antigravity CLI (agy) statusLine + hooks -> Episko's provider-neutral agent events.
// Pure module: no DOM, no Tauri. Per-session state tracks agent_state edges and Stop errors.

import type { AgentEvent, AgentFileTouch, ProviderEvent } from "../agents";
import type { AgentPermissionMode, AgentTokenBreakdown, AgentTokenUsage, TouchKind } from "../types";

// Ids only; agent.rs whitelists each to `--mode`, never passing arbitrary strings into argv.
export const ANTIGRAVITY_PERMISSION_MODES: readonly AgentPermissionMode[] = [
  { id: "default",      label: "Antigravity settings", sub: "Uses Agent Mode from Antigravity settings",       glyph: "◇", asks: true },
  { id: "accept-edits", label: "Accept edits",         sub: "File edits go through; commands still ask",       glyph: "✎", asks: true },
  { id: "auto",         label: "Auto",                 sub: "Runs edits and commands automatically",           glyph: "◈", asks: false },
  { id: "plan",         label: "Plan",                 sub: "Reads and plans; runs nothing until you accept",  glyph: "⊙", asks: false },
];

// `tool_use` is measured (1.5.20): shown exactly while an approval is on screen, never as a tool runs.
type AgyState = "idle" | "working" | "blocked";
const STATES: ReadonlyMap<string, AgyState> = new Map([["idle", "idle"], ["working", "working"], ["tool_use", "blocked"], ["waiting", "blocked"]]);
interface SessionMemory {
  state: AgyState;
  conversationId: string;
  pendingFailure: string | null;
  // What may end the turn: an `idle` statusLine counts only after a `working` one or a Stop, since a
  // turn opened by a hook can still be followed by a late `idle` from before it.
  sawWorking: boolean;
  stopped: boolean;
  skippedIdle: boolean; // an `idle` came in too early to tell; if it was the last one, Stop ends the turn
  // agy reports one call's usage at a time; the cumulative totals are summed here, per call.
  lastCall: string;
  sawEmpty: boolean; // this conversation was seen before its first call, so that call is new work
  total: AgentTokenBreakdown;
}

const memory = new Map<string, SessionMemory>();
const getMemory = (sid: string): SessionMemory => {
  let m = memory.get(sid);
  if (!m) memory.set(sid, m = { state: "idle", conversationId: "", pendingFailure: null, sawWorking: false, stopped: false, skippedIdle: false, lastCall: "", sawEmpty: false, total: { ...ZERO } });
  return m;
};

/** Clear per-session state on pane close or between tests. */
export function forget(sessionId?: string): void {
  if (sessionId === undefined) memory.clear();
  else memory.delete(sessionId);
}

const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : {});
const text = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const leaf = (p: string) => p.split(/[/\\]/).pop() || p;
const clip = (v: unknown, n = 12_000): string => {
  if (v == null) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
};

const ZERO: AgentTokenBreakdown = {
  totalTokens: 0, inputTokens: 0, cachedInputTokens: 0,
  cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0,
};
const NORMAL_STOP: ReadonlySet<string> = new Set(["NO_TOOL_CALL", "USER_CANCELED"]);
const QUOTA_WINDOWS: readonly [string, number][] = [
  ["gemini-5h", 300],
  ["gemini-weekly", 10080],
];

function mapUsage(mem: SessionMemory, raw: unknown, live: boolean): AgentTokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const cw = obj(raw);
  // agy's own context figure (its used_percentage) is total_input_tokens: the context now, not a sum.
  const ctx = count(cw.total_input_tokens);
  const curRaw = cw.current_usage;
  const hasCur = !!curRaw && typeof curRaw === "object" && !Array.isArray(curRaw);
  if (!hasCur && ctx === 0) { mem.sawEmpty = true; return null; }

  let last: AgentTokenBreakdown = { ...ZERO };
  if (hasCur) {
    const c = obj(curRaw);
    const cIn = count(c.input_tokens);
    const cOut = count(c.output_tokens);
    const cRead = count(c.cache_read_input_tokens);
    const cWrite = count(c.cache_creation_input_tokens);
    // The neutral input count includes cache reads (as Codex/protocol.ts do); agy's excludes them.
    last = {
      totalTokens: cIn + cRead + cWrite + cOut, inputTokens: cIn + cRead,
      cachedInputTokens: cRead, cacheWriteInputTokens: cWrite,
      outputTokens: cOut, reasoningOutputTokens: 0,
    };
    // Every statusLine repeats the last call until the next one lands, so a call counts once. A
    // conversation's first one counts in a live turn or after an empty reading: else it is a
    // resumed pane's, already booked.
    const key = `${cIn}/${cOut}/${cRead}/${cWrite}`;
    if (key !== mem.lastCall) {
      const first = mem.lastCall === "";
      mem.lastCall = key;
      if (live || !first || mem.sawEmpty) for (const k of Object.keys(ZERO) as (keyof AgentTokenBreakdown)[]) mem.total[k] += last[k];
    }
  }
  const winSize = count(cw.context_window_size);
  return { total: { ...mem.total }, last: { ...last, totalTokens: ctx || last.totalTokens }, contextWindow: winSize > 0 ? winSize : null };
}

function mapRateLimits(raw: unknown, scope: string | null): AgentEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const q = obj(raw);
  const windows: { usedPercent: number; resetsAt: number | null; windowMins: number | null }[] = [];
  for (const [key, windowMins] of QUOTA_WINDOWS) {
    const b = q[key];
    if (!b || typeof b !== "object") continue;
    const resetStr = text(b.reset_time);
    const ms = resetStr ? Date.parse(resetStr) : NaN;
    // Unused quota buckets report the Unix epoch (1970-01-01T00:00:00Z).
    if (!Number.isFinite(ms) || ms <= 0 || resetStr.startsWith("1970-")) continue;
    const rem = b.remaining_fraction;
    if (typeof rem !== "number" || !Number.isFinite(rem)) continue;
    const usedPercent = Math.round(Math.max(0, Math.min(100, (1 - rem) * 100)) * 100) / 100;
    windows.push({ usedPercent, resetsAt: Math.floor(ms / 1000), windowMins });
  }
  return windows.length ? { type: "rate-limits", windows, scope } : null;
}

function mapTool(name: string, args: Record<string, any>): {
  tool: string; arg: string; input: string; inputData: any; desc: string; files: AgentFileTouch[];
} {
  const filePath = text(args.Path ?? args.path ?? args.TargetFile ?? args.AbsolutePath);
  switch (name) {
    case "read_file":
      return {
        tool: "Read", arg: leaf(filePath), input: filePath,
        inputData: { file_path: filePath }, desc: "",
        files: filePath ? [{ path: filePath, kind: "read" }] : [],
      };
    case "write_file": {
      // write_file refuses an existing file unless Overwrite or Append is set (its tool description).
      const kind: TouchKind = args.Overwrite === true || args.Append === true ? "edited" : "created";
      return {
        tool: "Write", arg: leaf(filePath), input: filePath,
        inputData: { file_path: filePath }, desc: "",
        files: filePath ? [{ path: filePath, kind }] : [],
      };
    }
    case "edit_file": case "replace_file_content": case "multi_replace_file_content":
      return {
        tool: "Edit", arg: leaf(filePath), input: clip(args),
        inputData: { file_path: filePath }, desc: "",
        files: filePath ? [{ path: filePath, kind: "edited" }] : [],
      };
    case "run_command": {
      const cmd = text(args.CommandLine ?? args.command);
      return {
        tool: "Bash", arg: cmd, input: cmd,
        inputData: { command: cmd }, desc: text(args.toolSummary), files: [],
      };
    }
    case "search_web": {
      const q = text(args.query ?? args.Query);
      return { tool: "WebSearch", arg: q, input: q, inputData: { query: q }, desc: "", files: [] };
    }
    case "read_url_content": case "fetch_url": {
      const u = text(args.Url ?? args.url);
      return { tool: "WebFetch", arg: u, input: u, inputData: { url: u }, desc: "", files: [] };
    }
    case "grep_search":
      return { tool: "Grep", arg: text(args.Query ?? args.query), input: clip(args), inputData: args, desc: "", files: [] };
    case "find_by_name": case "list_dir":
      return { tool: "Glob", arg: text(args.Pattern ?? args.DirectoryPath ?? args.SearchPath), input: clip(args), inputData: args, desc: "", files: [] };
    case "invoke_subagent":
      return { tool: "Task", arg: text(args.Role ?? args.TypeName), input: clip(args), inputData: args, desc: "", files: [] };
    default:
      return { tool: name, arg: "", input: clip(args), inputData: args, desc: "", files: [] };
  }
}

function openTurn(mem: SessionMemory, out: AgentEvent[]): void {
  if (mem.state !== "idle") return;
  mem.state = "working";
  mem.pendingFailure = null;
  mem.sawWorking = false;
  mem.stopped = false;
  mem.skippedIdle = false;
  out.push({ type: "turn-started" });
}

function endTurn(mem: SessionMemory, out: AgentEvent[]): void {
  out.push({ type: "turn-completed", failed: mem.pendingFailure !== null, detail: mem.pendingFailure ?? "", durationMs: null });
  mem.pendingFailure = null;
  mem.state = "idle";
}

const isLive = (mem: SessionMemory) => mem.state !== "idle" && (mem.sawWorking || mem.stopped);

/** True when `id` starts a new conversation (/clear, a resume), which restarts the per-call sum. */
function noteConversation(mem: SessionMemory, id: string): boolean {
  if (!id || id === mem.conversationId) return false;
  if (mem.conversationId) { mem.total = { ...ZERO }; mem.lastCall = ""; }
  mem.conversationId = id;
  mem.sawEmpty = false; // an empty reading from before the id may be a resume still loading
  return true;
}

function statusEvents(sid: string, p: Record<string, any>): AgentEvent[] {
  const mem = getMemory(sid);
  const out: AgentEvent[] = [];
  const convId = text(p.conversation_id) || text(p.session_id);
  const model = text(obj(p.model).display_name) || text(obj(p.model).id);
  noteConversation(mem, convId);
  if (convId || model) out.push({ type: "thread", id: convId, model: model || undefined });

  // The idle statusLine that ends a turn often carries its last call, so that one counts too.
  const wasLive = isLive(mem);
  const next = STATES.get(text(p.agent_state));
  if (next === "idle") {
    if (wasLive) endTurn(mem, out);
    else if (mem.state !== "idle") mem.skippedIdle = true;
  } else if (next) {
    openTurn(mem, out);
    if (next !== mem.state) out.push({ type: "blocked", on: next === "blocked" });
    mem.state = next;
    mem.sawWorking = true;
    mem.skippedIdle = false; // so the idle that ends this turn is still to come
  }

  const u = mapUsage(mem, p.context_window, wasLive || isLive(mem));
  if (u) out.push({ type: "usage", usage: u });
  const rl = mapRateLimits(p.quota, text(p.accountScope) || null);
  if (rl) out.push(rl);
  return out;
}

function hookEvents(sid: string, p: Record<string, any>): AgentEvent[] {
  const mem = getMemory(sid);
  const out: AgentEvent[] = [];
  const convId = text(p.conversationId);
  if (noteConversation(mem, convId)) out.push({ type: "thread", id: convId });
  switch (text(p.hookEventName)) {
    case "PreInvocation":
      // Hooks reach us before the statusLine says `working` (measured), so a turn opens on
      // whichever comes first; the other then finds it open. One after a Stop is the next turn's.
      if (mem.stopped) mem.state = "idle";
      openTurn(mem, out);
      if (p.invocationNum === 0) {
        const prompt = text(p.lastUserInput).trim();
        if (prompt) out.push({ type: "prompt", text: prompt });
      }
      break;
    case "PostToolUse": {
      const tc = obj(p.toolCall);
      const rawName = text(tc.name);
      const id = text(tc.id) || (Number.isFinite(p.stepIdx) ? `step-${p.stepIdx}` : "");
      if (!rawName || !id) break;
      const err = text(p.error).trim();
      const failed = err.length > 0;
      const m = mapTool(rawName, obj(tc.args));
      // After the turn ended (a background task's tool), opening a row would set `working` with
      // nothing left to close it: keep the files and the tally, leave the phase alone.
      if (mem.state === "idle") {
        out.push({ type: "activity-completed", id, tool: m.tool, input: m.input, inputData: m.inputData, output: err, failed: false, files: failed ? [] : m.files });
        break;
      }
      // No PreToolUse hook (fact: `{}` denies tools), so a completed tool emits both halves at once.
      out.push({ type: "activity-started", id, tool: m.tool, arg: m.arg, input: m.input, desc: m.desc });
      out.push({
        type: "activity-completed", id, tool: m.tool, input: m.input,
        inputData: m.inputData, output: err, failed, files: failed ? [] : m.files,
      });
      // Only the call failed: with no start hook to follow it, `error` would stand until the next tool ends.
      if (failed) out.push({ type: "thread-status", status: "active", waiting: false });
      break;
    }
    case "Stop": {
      const reason = text(p.terminationReason);
      const err = text(p.error).trim();
      const failure = reason && !NORMAL_STOP.has(reason) ? err || reason : null;
      // The turn-ending statusLine may have landed first; then the failure has no edge left to ride.
      if (failure && mem.state === "idle") out.push({ type: "error", detail: failure });
      else if (failure) mem.pendingFailure = failure;
      else if (NORMAL_STOP.has(reason)) mem.pendingFailure = null;
      // `fullyIdle: false` is a Stop the agent continues from, so it ends nothing.
      if (mem.state !== "idle" && p.fullyIdle !== false) {
        mem.stopped = true;
        if (mem.skippedIdle) endTurn(mem, out);
      }
      break;
    }
  }
  return out;
}

export function antigravityEvents(event: ProviderEvent): AgentEvent[] {
  const p = obj(event.params);
  if (event.method === "status") return statusEvents(event.sessionId, p);
  if (event.method === "hook") return hookEvents(event.sessionId, p);
  return [];
}
