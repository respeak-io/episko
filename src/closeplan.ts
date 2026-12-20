// What closing a pane will end, as the backend planned it (`pane_kill_plan`), and how much of
// that is worth a question before the close. Pure: the plan and the poll are handed in.

import { isPlumbing, procLabel, type ProcInfo } from "./servers";
import type { Sess } from "./types";

/** `safe` spares windows, editors, browsers and shared daemons; `aggressive` ends the whole tree. */
export type PaneKill = "safe" | "aggressive";
export const paneKillMode = (v: string | null | undefined): PaneKill => (v === "aggressive" ? "aggressive" : "safe");

/** One process the close would reach; `spared` ones stay, and `why` says what saved them. */
export interface PlannedProc {
  session: string; pid: number; started: number; name: string; cmd: string;
  runtimeSecs: number; root: boolean; spared: boolean; why: string | null;
}
/** The rows a preview shows; `ended` empty means the close needs no question. */
export interface ShownPlan { ended: PlannedProc[]; spared: PlannedProc[] }

/** A process the last poll saw; the agent's own launch (its MCP servers) is passed in as these. */
export interface SeenProc { pid: number; started: number }

const MAX_ENDED = 8;
const MAX_SPARED = 5;

/** The argv a joined command line most likely was: the exe path may hold spaces, so it ends at
 *  the process's own name. Only ever used for a label. */
export function planArgv(name: string, cmd: string): string[] {
  const c = cmd.trim();
  const split = (s: string) => s.trim() ? s.trim().split(/\s+/).map((a) => a.replace(/^"(.*)"$/, "$1")) : [];
  if (!c) return [];
  if (c.startsWith("\"")) {
    const end = c.indexOf("\"", 1);
    if (end > 0) return [c.slice(1, end), ...split(c.slice(end + 1))];
  }
  const lc = c.toLowerCase(), n = name.toLowerCase();
  for (let at = n ? lc.indexOf(n) : -1; at >= 0; at = lc.indexOf(n, at + 1)) {
    const end = at + n.length;
    const leads = at === 0 || /[\\/\s]/.test(c[at - 1]);
    if (leads && (end === c.length || /\s/.test(c[end]))) return [c.slice(0, end), ...split(c.slice(end))];
  }
  return split(c);
}

export const asProc = (p: PlannedProc): ProcInfo =>
  ({ pid: p.pid, ppid: null, started: p.started, name: p.name, cmd: planArgv(p.name, p.cmd), cwd: "", mem: 0, cpu: 0 });

export const procName = (p: PlannedProc) => procLabel(asProc(p), 48);

/** Worth showing: never the pane's own root, never what the agent launched with itself (it
 *  always ends with it), never a wrapper that only waits on work listed anyway. */
export function shownPlan(plan: PlannedProc[], launch: readonly SeenProc[] = []): ShownPlan {
  const launched = (p: PlannedProc) => launch.some((l) => l.pid === p.pid && Math.abs(l.started - p.started) <= 1);
  const seen = new Set<number>();
  const ended: PlannedProc[] = [], spared: PlannedProc[] = [];
  for (const p of plan) {
    if (p.root || seen.has(p.pid)) continue;
    seen.add(p.pid);
    if (p.spared) spared.push(p);
    else if (!launched(p) && !isPlumbing(asProc(p))) ended.push(p);
  }
  const order = (a: PlannedProc, b: PlannedProc) => a.started - b.started || a.pid - b.pid;
  return { ended: ended.sort(order), spared: spared.sort(order) };
}

/** `45s`, `12m`, `3h 5m`, `2d 4h`. */
export function runtimeText(secs: number): string {
  if (!(secs >= 0)) return "";
  if (secs < 60) return `${Math.floor(secs)}s`;
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

// The dialog's body is plain text with backticks for code (./format dialogBody), so a name
// carrying one would open a span the row never closes.
const clean = (s: string) => s.replace(/[`\r\n]+/g, " ").trim();

/** The question's list: what ends and what is kept, each row prefixed by its pane once the
 *  plan spans more than one. `lead` reads as "Closing it also ends"; `keptNote` follows the kept. */
export function planText(shown: ShownPlan, lead: string, labelOf: (session: string) => string = () => "", keptNote = ""): string {
  const many = new Set([...shown.ended, ...shown.spared].map((p) => p.session)).size > 1;
  const pane = (p: PlannedProc) => {
    const l = many ? clean(labelOf(p.session)) : "";
    return l ? `${l} · ` : "";
  };
  const list = (rows: PlannedProc[], max: number, tail: (p: PlannedProc) => string) => {
    const out = rows.slice(0, max).map((p) => `• ${pane(p)}\`${clean(procName(p))}\` · ${tail(p)}`);
    if (rows.length > max) out.push(`• …and ${rows.length - max} more`);
    return out.join("\n");
  };
  const ended = list(shown.ended, MAX_ENDED, (p) => [runtimeText(p.runtimeSecs), `pid ${p.pid}`].filter(Boolean).join(" · "));
  let text = `${lead}:\n\n${ended}`;
  if (shown.spared.length) {
    text += `\n\nKept running:\n\n${list(shown.spared, MAX_SPARED, (p) => clean(p.why ?? "") || "kept")}`;
    if (keptNote) text += `\n\n${keptNote}`;
  }
  return text;
}

/** The plan in half a line, for a row that has no room for the list; "" when nothing ends with it. */
export function planShort(ended: readonly PlannedProc[]): string {
  const names = [...new Set(ended.map((p) => clean(procName(p))))];
  return names.length ? `also ends ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}` : "";
}

/** A pane as a plan row names it: project first, then what the pane is. */
export function paneLabel(s: Pick<Sess, "kind" | "project" | "title" | "branch" | "provider" | "run">): string {
  const what = s.kind === "task" ? (s.run?.label ?? "task")
    : s.kind === "shell" ? "shell"
      : s.title || s.branch || (s.provider ?? "session");
  return `${s.project} · ${what}`;
}
