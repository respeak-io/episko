// What a sidebar row's hover card says about its session. Built when the pointer arrives, never put
// in the row's markup: half of it moves every few seconds and would defeat #projects' innerHTML guard.

import { fmtSpan, relTime, tilde, uTok, uUsd2 } from "./format";
import { modelName } from "./usage";
import { apiErrText, fanoutTally, liveJobs, PILL_TEXT, type Sess } from "./types";

/** What the card needs from beyond the session itself; the caller reads it from state. */
export interface TipContext {
  label: string; // the row's own words, so the card heads with what the row says
  agent?: string; // the provider's label
  startedBy?: string; // `null`-ish when the starter has closed: "an agent session that has closed"
  started?: string[]; // sessions this one started that are still open
  load?: string; // ./servers `loadText`, when the pane runs something beyond itself
  now?: number;
}

export interface TipFacts {
  title: string;
  status: string;
  warn?: string; // what stands in the way: an approval, a failed turn
  lines: [string, string][];
}

const span = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))}s` : fmtSpan(ms / 1000));
const clip = (s: string, n = 72) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function sessFacts(s: Sess, c: TipContext): TipFacts {
  const now = c.now ?? Date.now();
  const lines: [string, string][] = [];
  const add = (k: string, v: string | null | undefined | false) => { if (v) lines.push([k, v]); };

  const kind = s.kind === "shell" ? "shell" : s.kind === "task" ? "task" : "";
  const phase = s.kind === "task" && s.run?.exitCode != null
    ? (s.run.exitCode === 0 ? "finished" : `failed, exit ${s.run.exitCode}`)
    : PILL_TEXT[s.phase];
  const since = s.phaseSince > 0 && now > s.phaseSince ? ` for ${span(now - s.phaseSince)}` : "";
  const status = [kind, phase + since].filter(Boolean).join(" · ");

  const warn = s.pendingPermissions.length
    ? `Waiting for your approval${s.pendingCmd ? `: ${clip(s.pendingCmd, 60)}` : ""}`
    : s.phase === "error" && s.apiErr ? apiErrText(s.apiErr) : undefined;

  add("Project", s.project + (s.branch ? ` · ${s.branch}${s.worktree ? " (worktree)" : ""}` : ""));
  add("Folder", tilde(s.workdir));
  if (s.drift) add("Writing to", s.drift.branch);
  else if (s.home) add("Started in", s.home.branch || tilde(s.home.workdir));

  if (s.run) {
    add("Command", clip(s.run.cmd));
    add("From", s.run.sourceFile || s.run.source);
    add("Address", s.run.url);
    const end = s.run.endedAt ?? (s.run.exitCode == null ? now : 0);
    if (s.run.startedAt && end) add("Ran", span(end - s.run.startedAt));
  } else if (s.kind === "agent") {
    add("Agent", [c.agent, s.model && modelName(s.model), s.effort].filter(Boolean).join(" · "));
    if (s.ctxPct != null) add("Context", `${Math.round(s.ctxPct)}%${s.ctxTokens ? ` · ${uTok(s.ctxTokens)} tokens` : ""}`);
    if (s.cost != null) add("Cost", uUsd2(s.cost) + (s.durMs ? ` over ${span(s.durMs)}` : ""));
    if (s.phase === "working" && s.curTool) add("Now", clip(s.curArg ? `${s.curTool} ${s.curArg}` : s.curTool));
    if (s.todos.length) {
      const done = s.todos.filter((t) => t.status === "completed").length;
      const cur = s.todos.find((t) => t.status === "in_progress");
      add("Todos", `${done} of ${s.todos.length} done${cur ? ` · ${clip(cur.content, 48)}` : ""}`);
    }
    const fan = fanoutTally(s, now);
    if (fan) add("Background", `${s.fanout?.name ? `${s.fanout.name}: ` : ""}${fan.done} of ${fan.total} agents done`);
    const jobs = liveJobs(s);
    if (jobs) add("Shells", `${jobs} background shell${jobs === 1 ? "" : "s"} running`);
    add("Account", s.account);
  }

  const g = s.git;
  if (g && (g.files || g.untracked || g.ahead || g.behind)) {
    const parts = [
      g.files ? `+${g.added} −${g.removed} in ${g.files} file${g.files === 1 ? "" : "s"}` : "",
      g.untracked ? `${g.untracked} new` : "",
      g.ahead ? `${g.ahead} ahead` : "", g.behind ? `${g.behind} behind` : "",
    ];
    add("Changes", parts.filter(Boolean).join(" · "));
  }
  add("Processes", c.load);
  if (s.group) add("Run group", `${s.group.label} · ${s.group.n} panes`);
  if (s.spawnedBy) add("Started by", c.startedBy || "an agent session that has closed");
  if (c.started?.length) add("Started", c.started.join(", "));
  if (s.lastActivity > 0) add("Last activity", relTime(s.lastActivity));

  return { title: c.label, status, warn, lines };
}
