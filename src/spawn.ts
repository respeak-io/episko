// Sessions an agent starts through the Episko MCP server (`start_session`): who may and how
// deep, what a call may ask for, and what the three session tools answer. ./mcp drives it;
// docs/mcp.md § Sessions.

import { CODEX_ID } from "./providers/ids";
import type { AgentCli, Phase } from "./types";

// `ask` puts each start to the user first. depth 0 is no limit; 1 lets only a session a
// person started start others.
export interface SpawnPrefs { on: boolean; ask: boolean; depth: number }
export const SPAWN_DEFAULTS: SpawnPrefs = { on: true, ask: false, depth: 3 };
export const SPAWN_DEPTHS = [1, 2, 3, 0] as const;

export function clampSpawnPrefs(v: unknown): SpawnPrefs {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const flag = (k: "on" | "ask") => (typeof o[k] === "boolean" ? (o[k] as boolean) : SPAWN_DEFAULTS[k]);
  const depth = (SPAWN_DEPTHS as readonly number[]).includes(o.depth as number) ? (o.depth as number) : SPAWN_DEFAULTS.depth;
  return { on: flag("on"), ask: flag("ask"), depth };
}

/** Whether a session at `depth` is launched with `start_session` among its tools. */
export const mayStart = (p: SpawnPrefs, depth: number): boolean =>
  p.on && (p.depth === 0 || depth < p.depth);

export interface StartArgs { prompt: string; title: string; where: string; branch: string; named: boolean; base: string; agent: string }

const PROMPT_MAX = 24_000; // spawn_claude's own cap, where the prompt rides in argv; Codex takes the same
/** What `agent` may name, as mcp.rs's enum spells it. */
const AGENT_NAMES = new Map<string, string>([["claude", "Claude Code"], [CODEX_ID, "Codex"]]);

/** Whether a provider's pane takes Episko's tools and starts on a brief (manifest `episko-tools`). */
export const takesBrief = (a: Pick<AgentCli, "capabilities">): boolean => a.capabilities.includes("episko-tools");

/**
 * The agent a started session runs on: the one asked for, else the project's own, else the first
 * of `clis` (installed and taking a brief, Claude first). A string says why none can.
 */
export function childAgent(want: string, projectAgent: AgentCli, clis: readonly AgentCli[]): AgentCli | string {
  if (want) return clis.find((a) => a.id === want) ?? `${AGENT_NAMES.get(want) ?? want} is not installed on this machine.${clis[0] ? ` Leave out \`agent\` to use ${clis[0].label}.` : ""}`;
  return clis.find((a) => a.id === projectAgent.id) ?? clis[0] ?? "Neither Claude Code nor Codex is installed on this machine.";
}
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** A branch name from a title: what `git` and a folder name both take, never empty. */
export function slugBranch(title: string): string {
  const slug = title.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return `agent/${slug || "task"}`;
}

/** The name `create_worktree` will actually give a branch (git.rs's `safe_branch`). */
export const safeBranch = (b: string): string => b.trim().replace(/[^\p{L}\p{N}\-_/.]/gu, "-");

/** `want`, or `want-2`, `want-3`… the first no branch or checkout already uses. */
export function freeBranch(want: string, taken: ReadonlySet<string>): string {
  if (!taken.has(want)) return want;
  for (let i = 2; ; i++) if (!taken.has(`${want}-${i}`)) return `${want}-${i}`;
}

/** The call's arguments, or why they cannot start a session. Mirrors spawn_claude's prompt check. */
export function startArgs(a: Record<string, unknown>): StartArgs | string {
  const prompt = typeof a.prompt === "string" ? a.prompt : "";
  const t = prompt.trim();
  if (!t) return "start_session needs a prompt: the whole brief, since the new session knows nothing of this conversation.";
  if (t.startsWith("-") || !/\s/.test(t)) return "The prompt must be a sentence, not a flag or a single word.";
  if (prompt.includes("\0")) return "The prompt contains a NUL character.";
  const bytes = new TextEncoder().encode(prompt).length; // spawn_claude counts UTF-8 bytes
  if (bytes > PROMPT_MAX) return `The prompt is ${bytes} bytes; a session starts on ${PROMPT_MAX} at most. Put the detail in a file and point to it.`;
  const title = (str(a.title) || t.split(/\s+/).slice(0, 6).join(" ")).slice(0, 80);
  const where = str(a.where) || "new";
  const branch = str(a.branch);
  if (where !== "new" && branch) return "`branch` names the branch of a new worktree; with where: \"here\" or a path the session works on whatever is checked out there.";
  const agent = str(a.agent).toLowerCase();
  if (agent && !AGENT_NAMES.has(agent)) return "`agent` is claude or codex; leave it out for the project's own agent.";
  // `named`: the caller's own branch is taken as it is; only a derived name is numbered past others.
  return { prompt, title, where, branch: where === "new" ? safeBranch(branch) || slugBranch(title) : "", named: !!safeBranch(branch), base: str(a.base), agent };
}

/** What `session_status` and `list_sessions` say about one session. */
export interface SessFacts {
  id: string; title: string; branch: string; folder: string;
  phase: Phase; state: string; // the pill's words (phaseText)
  asking: string | null; // a pending permission's command or tool, when it is waiting on one
  parent: string | null; parentTitle: string | null;
  started: boolean; // a prompt has reached it; a fresh pane is idle before its first turn
  question: string | null; answer: string | null;
  changed: { files: number; added: number; removed: number } | null;
  commits: { n: number; base: string } | null; // committed on its branch since the base it was cut from
  costUsd: number | null;
}

/** Whether there is something to report: its turn ended, or it needs its user. */
export const settled = (f: SessFacts): boolean =>
  !!f.asking || f.phase === "done" || f.phase === "error" || f.phase === "ended" || (f.phase === "idle" && f.started);

const ANSWER_SHOWN = 6_000;
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}\n[… ${t.length - n} more characters]` : t);

function changedText(c: SessFacts["changed"], k: SessFacts["commits"]): string {
  const work = !c ? "uncommitted work unknown" : c.files ? `${c.files} file${c.files === 1 ? "" : "s"}, +${c.added} −${c.removed}, uncommitted` : "nothing uncommitted";
  return k ? `${k.n} commit${k.n === 1 ? "" : "s"} on top of ${k.base}; ${work}` : work;
}

export function startedText(id: string, title: string, folder: string, branch: string, made: boolean, reports = false): string {
  return [
    `Started session "${title}" (id ${id}).`,
    made ? `It works in a new worktree on branch ${branch}: ${folder}` : `It works in ${folder}${branch ? ` (branch ${branch})` : ""}.`,
    "It runs on its own; the user can watch it and talk to it in Episko. " + (reports ? "Episko tells you by itself when it is done or needs its user, so end your turn if there is nothing else to do; session_status with this id waits instead."
      : "Call session_status with this id to wait for its answer."),
  ].join("\n");
}

export function statusText(f: SessFacts, waitedOut: boolean): string {
  const lines = [`Session "${f.title}" (id ${f.id}): ${f.state}.`, `Branch ${f.branch || "(none)"} in ${f.folder}.`];
  if (f.asking) lines.push(`It is waiting for its user to answer a permission prompt: ${f.asking}`);
  else if (waitedOut) lines.push("Its turn is still going; call session_status again to keep waiting.");
  else if (!f.started && f.phase === "idle") lines.push("It has not started its first turn yet.");
  lines.push(`Changed: ${changedText(f.changed, f.commits)}.`);
  if (f.costUsd != null) lines.push(`Spent so far: $${f.costUsd.toFixed(2)}.`);
  if (f.answer) lines.push("", `Its last answer${f.question ? ` (to: ${clip(f.question.replace(/\s+/g, " "), 120)})` : ""}:`, clip(f.answer, ANSWER_SHOWN));
  return lines.join("\n");
}

/** A start that outlived its call (the user had not decided yet): still waiting, or why it never began. */
export interface LateStart { caller: string; title: string; note: string }

export function sessionsText(list: readonly SessFacts[], self: string, late: readonly LateStart[] = []): string {
  const rows = list.map((f) => {
    const who = f.id === self ? " (you)" : f.parent === self ? " (started by you)" : f.parentTitle ? ` (started by "${f.parentTitle}")` : "";
    return `- ${f.id} · "${f.title}"${who} · ${f.state} · ${f.branch || "(no branch)"} · ${f.folder}`;
  });
  const notes = late.filter((l) => l.caller === self).map((l) => `- "${l.title}" (yours, not started): ${l.note}`);
  if (!rows.length && !notes.length) return "No agent sessions are open for this repository.";
  return [...rows, ...notes].join("\n");
}
