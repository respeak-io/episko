// An agent's background shells (`Bash{run_in_background:true}`, and a `Monitor`): payload in, records out,
// log text in, facts out. Pure; ./serversui owns the DOM, IPC and timers. Every backgrounded
// shell is a record, only a URL makes it a server, and no rule reads the command text.

import type { BgEnd, BgKind, BgMissReason, BgServer, PaneProcs, ProcInfo } from "./types";
import { fmtDur, fmtMb } from "./format";
export type { PaneProcs, ProcInfo } from "./types";

const NOT_A_START = new Set(["TaskStop", "TaskOutput"]); // their responses carry the same id; not a start

// Keyed on the response field, not `run_in_background`: the id is the handle TaskStop takes.
// A Monitor answers `taskId` instead, and its log and sentinels are a backgrounded shell's.
export function bgTaskId(tool: string, response: unknown): string {
  if (NOT_A_START.has(tool)) return "";
  const r = response as Record<string, unknown> | null | undefined;
  const id = tool === "Monitor" ? r?.taskId : r?.backgroundTaskId;
  return typeof id === "string" && id.trim() ? id.trim() : "";
}

export function bgStopId(tool: string, input: unknown): string {
  if (tool !== "TaskStop") return "";
  const i = input as Record<string, unknown> | null | undefined;
  const id = i?.task_id;
  return typeof id === "string" && id.trim() ? id.trim() : "";
}

// Claude Code auto-backgrounds any Bash command past its 120s timeout, and those arrive as
// records too. A number rather than a boolean so a row can say `after 2m`; rules ask `isJob`.
export function bgTimedOut(response: unknown): number {
  const r = response as Record<string, unknown> | null | undefined;
  const ms = r?.timedOutAfterMs;
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
}

// A Monitor's command is a whole polling script; its description is what a row can say.
function bgCmd(tool: string, input: unknown): string {
  const i = input as Record<string, unknown> | null | undefined;
  const c = tool === "Monitor" && typeof i?.description === "string" && i.description.trim() ? i.description : i?.command;
  return typeof c === "string" ? c.replace(/\s+/g, " ").trim() : "";
}

export function applyBg(
  list: BgServer[], tool: string, input: unknown, response: unknown,
  transcript: unknown, now: number,
): boolean { // mutates in place; the boolean keeps the render pass quiet for every other tool call
  const stopped = bgStopId(tool, input);
  if (stopped) {
    const rec = list.find((b) => b.taskId === stopped);
    if (!rec || rec.ended) return false;
    rec.ended = now; rec.exit = null; // TaskStop is a kill; set now rather than on the sentinel
    return true;
  }
  const taskId = bgTaskId(tool, response);
  if (!taskId) return false;
  if (list.some((b) => b.taskId === taskId)) return false; // TaskOutput echoing, or a hook seen twice
  const rec: BgServer = {
    taskId,
    cmd: bgCmd(tool, input),
    transcript: typeof transcript === "string" ? transcript : "", // captured now; see BgServer.transcript
    startedAt: now,
  };
  const timedOut = bgTimedOut(response); // only the start payload carries it
  if (timedOut > 0) rec.timedOut = timedOut;
  list.push(rec);
  return true;
}

// ---------- reading the log ----------

// Keep only what follows the last `\r`, as a terminal does: progress bars redraw their line that way.
export function logLines(text: string): string[] {
  return text.split("\n").map((l) => {
    const i = l.lastIndexOf("\r");
    return (i >= 0 ? l.slice(i + 1) : l).trimEnd();
  });
}

// Once a pane scrolls, ConPTY ends a wrapped row with a real `\r\n`, then jumps back to its last
// column and retypes that character. The retyped character is the proof; without the join a URL
// is cut at the pane's width (`:8787` latched as `:87`).
const CONPTY_WRAP = /([^\r\n])((?:\x1b\[[\d;]*m)*)\r\n((?:\x1b\[[\d;]*m)*)\x1b\[\d+;\d{2,}H\1/gu;
export const joinWraps = (raw: string): string => raw.replace(CONPTY_WRAP, "$1$2$3");

// A third ending exists (`[exited with code unknown]`), and it must not read as a kill.
export type BgEndSignal = { kind: "exit"; code: number } | { kind: "killed" } | { kind: "unknown" };

// The ending the log announces, or `undefined` while running. Most abandoned shells are
// never reaped and write no sentinel, so bgRetire and the `session` ending exist beside
// this. Whole-line matches, so `[output truncated: …]` never ends a live server.
export function bgSentinel(text: string): BgEndSignal | undefined {
  const m = /^\[exited with code (-?\d+)\]\s*$/m.exec(text);
  if (m) return { kind: "exit", code: Number(m[1]) };
  if (/^\[exited with code unknown\]\s*$/m.test(text)) return { kind: "unknown" };
  if (/^\[killed\]\s*$/m.test(text)) return { kind: "killed" };
  return undefined;
}

// A server announcing itself (`Local:`, `running on`, `listening`); NOT `Vue DevTools: Open http://…`.
const ANNOUNCE = /\b(local|listening|running|serving|server|ready|started|available)\b/i;

// Loopback URLs, `*.localhost` included (browsers resolve it locally). `0.0.0.0` and `[::]`
// become localhost; a path is kept only when asked and not bare `/`, so vite's `/` collapses.
function localUrls(line: string, keepPath = false): string[] {
  const out: string[] = [];
  const re = /\bhttps?:\/\/((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::\])(?![\w.-])(?::(\d{1,5}))?(\/[^\s"'<>`]*)?/gi;
  for (const m of line.matchAll(re)) {
    const scheme = m[0].slice(0, m[0].indexOf(":"));
    const host = /0\.0\.0\.0|\[::\]/.test(m[1]) ? "localhost" : m[1];
    const path = keepPath ? (m[3] ?? "").replace(/[.,;:!?)\]]+$/, "") : "";
    out.push(`${scheme}://${host}${m[2] ? ":" + m[2] : ""}${path === "/" ? "" : path}`);
  }
  return out;
}

// Announcement lines beat a stray `curl http://localhost:…`; within the set the last wins,
// since a server that restarts on a config change prints a fresh line.
export function serverUrl(text: string): string {
  const lines = logLines(text);
  const announced: string[] = [], any: string[] = [];
  for (const l of lines) {
    const said = ANNOUNCE.test(l);
    const o = localUrls(l, said); // a stray URL's path is a request, not where the app lives
    if (!o.length) continue;
    (said ? announced : any).push(...o);
  }
  const pick = announced.length ? announced : any;
  return pick.length ? pick[pick.length - 1] : "";
}

/** One address a task announced, named by the word before it (`Frontend`, `docs`, `Local`). */
export interface Page { label: string; url: string }

// Lines that MENTION a URL rather than announce one: a command echo, a request log, a fetch.
const MENTION = /^\s*[$>#]\s|\b(?:curl|wget|GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/;
// A label is a capitalised word (`▶ Frontend http://…`) or any word with a colon (`docs: http://…`).
const LABEL = /(?<![\w-])([A-Za-z][\w-]{1,24})(:?)\s*$/;
function labelOf(before: string): string | undefined {
  const m = LABEL.exec(before);
  return m && (m[2] || /^[A-Z]/.test(m[1])) ? m[1] : undefined;
}
const BULLET = /^\s*[→➜▶•*-]\s*$/; // `→ http://…`: a banner that names nothing still announces

// Every URL a line announces. No any-URL fallback, unlike `serverUrl`: these latch, so a stray
// URL would stick to a row. A URL counts on an announcing word or when something labels it.
export function announcedPages(line: string): Page[] {
  if (MENTION.test(line)) return [];
  const said = ANNOUNCE.test(line);
  const out: Page[] = [];
  const re = /\bhttps?:\/\/((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::\])(?![\w.-])(?::(\d{1,5}))?(\/[^\s"'<>`]*)?/gi;
  for (const m of line.matchAll(re)) {
    const before = line.slice(0, m.index);
    const label = labelOf(before);
    if (!said && !label && !BULLET.test(before)) continue;
    const url = localUrls(m[0], true)[0];
    if (url) out.push({ label: label ?? "", url });
  }
  return out;
}

const urlPort = (u: string) => portOf(u);
const plainHost = (u: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1?\])(?=[:/]|$)/i.test(u);

/**
 * Fold one line's announcements into what a task has said so far. A label said again is a
 * restart, replaced in place. On one port the NAMED host wins: a project serving on
 * `wirksam.localhost` means it (cookies and CORS are per host); `127.0.0.1` is only the bind.
 */
export function foldPages(prev: readonly Page[], line: string): Page[] {
  const said = announcedPages(line);
  if (!said.length) return prev as Page[];
  const out = [...prev];
  for (const p of said) {
    const same = out.findIndex((x) => x.url === p.url);
    if (same >= 0) { if (!out[same].label && p.label) out[same] = p; continue; }
    const relabel = p.label ? out.findIndex((x) => x.label === p.label) : -1;
    if (relabel >= 0) { out[relabel] = p; continue; }
    // Only a plain-loopback pair is one server twice; `/docs` beside `/` on one port is two pages.
    const twin = out.findIndex((x) => urlPort(x.url) === urlPort(p.url) && plainHost(x.url) !== plainHost(p.url));
    if (twin >= 0) {
      if (plainHost(out[twin].url) && !plainHost(p.url)) out[twin] = { label: out[twin].label || p.label, url: p.url };
      continue; // a plain-loopback twin of a named host adds nothing but the wrong origin
    }
    if (out.length < 8) out.push(p);
  }
  return out;
}

// Generic banner words name nothing; the address itself is the better name then.
const GENERIC = new Set(["local", "ready", "running", "listening", "serving", "server", "started", "available", "network", "url", "at", "on", "open"]);
export function pageName(p: Page): string {
  return p.label && !GENERIC.has(p.label.toLowerCase()) ? p.label : p.url.replace(/^https?:\/\//, "");
}

export function logTail(text: string, n = 12): string[] {
  const lines = logLines(text).filter((l) => l.trim());
  return lines.slice(Math.max(0, lines.length - n));
}

// One `read_bg_log` answer: the backend's `BgLog` minus `missing` (test/ipc.test.ts holds them in step).
// Exactly one of `path` and `tried` is ever the answer; a `notYet` miss names in `path` the file it awaits.
export interface BgRead {
  path: string; text: string; len: number; unchanged: boolean;
  reason: BgMissReason; tried: string[]; rootRank: number; discovered: boolean;
}

export function applyBgLog(rec: BgServer, read: BgRead, now: number): boolean {
  let changed = false;
  const { path, text } = read;
  if (path && rec.log !== path) { rec.log = path; changed = true; }
  if (rec.reason && rec.reason !== "none") { rec.reason = "none"; rec.tried = []; changed = true; }
  rec.missSince = undefined; // bgRetire's clock, stamped in applyBgMiss; nothing drawn reads it
  rec.rootRank = read.rootRank; // not a change: a new root means a new path, reported above
  if (read.unchanged) { rec.len = read.len; return changed; } // no text was read; folds nothing
  rec.len = read.len;
  const url = serverUrl(text);
  if (url && rec.url !== url) { rec.url = url; changed = true; }
  const tail = logTail(text);
  if (tail.join("\n") !== (rec.tail ?? []).join("\n")) { rec.tail = tail; changed = true; }
  const sent = bgSentinel(text);
  // `undefined` (still running) must never clear an end; endBg guards that.
  if (sent) {
    const end: BgEnd = sent.kind === "unknown" ? "unknown" : "sentinel";
    if (endBg(rec, now, end, sent.kind === "exit" ? sent.code : null)) changed = true;
  }
  return changed;
}

// A read that found nothing. `reason` and `tried` come off `read_bg_log` verbatim (this module
// cannot see a filesystem); `missSince`, bgRetire's clock, is stamped on the first miss only.
export function applyBgMiss(rec: BgServer, read: BgRead, now: number): boolean {
  let changed = false;
  rec.missSince ??= now; // every miss, not just notYet; moves no pixel
  if (read.path && rec.log !== read.path) { rec.log = read.path; changed = true; }
  if (rec.reason !== read.reason) { rec.reason = read.reason; changed = true; }
  if ((rec.tried ?? []).join("\n") !== read.tried.join("\n")) { rec.tried = read.tried; changed = true; }
  rec.rootRank = read.rootRank;
  return changed;
}

// Every ending but the agent's own TaskStop (applyBg) is set here. Never overwrites: a TaskStop
// ends a record before its last line lands, and a poll in that window must not re-end it.
export function endBg(rec: BgServer, now: number, end: BgEnd, exit: number | null): boolean {
  if (rec.ended) return false;
  rec.ended = now; rec.exit = exit; rec.endReason = end;
  return true;
}

export const BG_RETIRE_MS = 10 * 60_000; // how long a findable-but-absent log is given

// Retire a record whose log never appeared, as `stale`. On `notYet` only (`noRoot` and `ambiguous`
// are an outage, not an ending), never with a URL, and measured from when the log went missing
// rather than `startedAt`, or a log read for an hour and then removed would retire on the next poll.
export function bgRetire(rec: BgServer, now: number): boolean {
  if (rec.ended || rec.url) return false;
  if (rec.reason !== "notYet") return false;
  if (now - (rec.missSince ?? rec.startedAt) <= BG_RETIRE_MS) return false;
  return endBg(rec, now, "stale", null);
}

// ---------- the ports the kernel says are open ----------

/** One TCP port a session's process tree is listening on, from `session_ports`. `orphan`: its pane is gone. */
export interface SessionPort { sessionId: string; port: number; pid: number; name: string; orphan: boolean }

export function portOf(url: string): number {
  const m = /^(https?):\/\/[^/:]+(?::(\d{1,5}))?/i.exec(url);
  if (!m) return 0;
  return m[2] ? Number(m[2]) : m[1].toLowerCase() === "https" ? 443 : 80;
}

const DEBUG_PORTS = new Set([9229, 9230]); // Node's inspector and its worker variant: never a page
const EPHEMERAL_FROM = 49152; // IANA dynamic range: a port in it was chosen by the kernel, not a person

// A port somebody chose. One `wrangler dev` holds five sockets, four of them noise; a real
// server on an ephemeral port (`vite --port 0`) has to announce itself, so the log has it.
export function usefulPort(port: number): boolean {
  return port > 0 && port < EPHEMERAL_FROM && !DEBUG_PORTS.has(port);
}

// A command Claude backgrounded on its own timeout may never adopt a loose port. That is
// the one thing `timedOutAfterMs` decides; the popover's heading is `bgKind`'s question.
export function isJob(b: BgServer): boolean {
  return (b.timedOut ?? 0) > 0;
}

// What a session said against what it is listening on; returns the ports nothing accounts for.
// The ladder in .claude/rules/servers.md: a port a record names is that record's; ONE silent record and ONE loose
// port are each other (fail closed on any ambiguity; a job is never a candidate); the rest get rows.
export function reconcilePorts(
  records: BgServer[], taskUrl: string | undefined, ports: readonly number[],
): { loose: number[]; changed: boolean } {
  const live = liveServers(records);
  const claimed = new Set<number>();
  if (taskUrl) claimed.add(portOf(taskUrl));
  for (const b of live) if (b.url) claimed.add(portOf(b.url));
  const loose = [...new Set(ports)]
    .filter((p) => usefulPort(p) && !claimed.has(p)) // applies to adoption too: never adopt a control socket
    .sort((a, b) => a - b);

  const silent = live.filter((b) => !b.url && !isJob(b));
  if (loose.length === 1 && silent.length === 1) {
    silent[0].url = `http://localhost:${loose[0]}`;
    return { loose: [], changed: true };
  }
  return { loose, changed: false };
}

// ---------- what the header asks ----------

export function liveServers(list: readonly BgServer[]): BgServer[] {
  return list.filter((b) => !b.ended); // what the indicator counts and the poll re-reads
}

export function servingUrls(list: readonly BgServer[]): BgServer[] {
  return liveServers(list).filter((b) => b.url); // worth a badge; a live `sleep 45` is listed, not counted
}

// A non-zero exit stays until dismissed, the rule task panes follow (docs/tasks.md); an
// exit of 0 is not news and a null one was asked for.
export function failedServers(list: readonly BgServer[]): BgServer[] {
  return list.filter((b) => b.ended && b.exit != null && b.exit !== 0);
}

export function shownServers(list: readonly BgServer[]): BgServer[] {
  return [...liveServers(list), ...failedServers(list)]; // the popover's list; the poll re-reads liveServers
}

// After Episko killed whatever held `port`: end the live records that named it as "stopped"
// (exit null, like a TaskStop), so the kill's own non-zero exit sentinel never paints it red.
export function markKilled(list: BgServer[], port: number, now: number): boolean {
  let changed = false;
  for (const b of liveServers(list)) {
    if (!b.url || portOf(b.url) !== port) continue;
    b.ended = now; b.exit = null;
    changed = true;
  }
  return changed;
}

export function forgetServer(list: BgServer[], taskId: string): boolean {
  const i = list.findIndex((b) => b.taskId === taskId && b.ended); // ended only; a live one is stopped
  if (i < 0) return false;
  list.splice(i, 1);
  return true;
}

// On evidence: a URL, printed or adopted, is a server and everything else a job. Not
// `isJob`'s question: a `pnpm dev` Claude auto-backgrounded is a server once it prints its URL.
export function bgKind(b: BgServer): BgKind {
  return b.url ? "server" : "job";
}

export function bgBlind(b: BgServer): boolean {
  return b.reason === "noRoot" || b.reason === "ambiguous"; // an outage, which the header says out loud
}

export function bgLogPath(b: BgServer): string {
  return b.log || b.tried?.[0] || ""; // a candidate is worth offering: "not here" is debuggable
}

export function bgPeekEmpty(b: BgServer): string {
  switch (b.reason) {
    case "noRoot": return `no log found — looked in ${b.tried?.length ?? 0} places`;
    case "ambiguous": return "two logs match — refusing to guess";
    case "notYet": return "no log file yet";
    case "unreadable": return "the log could not be read";
    case "badId": return "no log address for this shell";
    default: return "no output yet"; // "none" or never read: the file is there and empty
  }
}

// Three endings carry `exit: null`; only the unnamed one (the agent's own TaskStop) reads as "stopped".
export function bgOutcome(b: BgServer): string {
  if (!b.ended) return "";
  switch (b.endReason) {
    case "unknown": return "ended";
    case "stale": return "log never appeared";
    case "session": return "session ended";
  }
  return b.exit == null ? "stopped" : b.exit === 0 ? "finished" : `exited ${b.exit}`;
}

export function cmdLabel(cmd: string, max = 52): string {
  let c = cmd.trim();
  const m = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*(.+)$/s.exec(c);
  if (m) c = m[1].trim(); // drop the leading `cd … &&`: the row already says which project
  // A shell redirect to a log file is plumbing the agent added, never the command.
  c = c.replace(/\s*(?:\d?>>?|2>&1)\s*(?:"[^"]*"|'[^']*'|\S+)?\s*/g, " ").trim();
  return c.length > max ? c.slice(0, max - 1) + "…" : c;
}

// ---------- what panes run, and what they left running ----------

/** `sessionId` null: no poll saw it under a pane; it was found by the folder it runs in (`root`). */
export interface LeftBehind { pid: number; started: number; sessionId: string | null; root: string | null; procs: ProcInfo[] }
export interface ProcPoll { ports: SessionPort[]; panes: PaneProcs[]; left: LeftBehind[]; cores: number }

/** How much the poll watches (Settings › Watch what sessions run): everything, no CPU readings
 *  nor process lists, or no poll at all. Anything unknown reads as the default. */
export type ProcWatch = "full" | "nofigures" | "off";
export const procWatchMode = (v: string | null | undefined): ProcWatch =>
  v === "nofigures" || v === "off" ? v : "full";

export const LEFT_GRACE_MS = 8_000; // a closing pane's tree takes a beat to die; never flash it
// An agent starts its MCP servers with itself: measured up to 35s after the agent on a busy
// Windows machine, so the window is generous, and a shell branch is work whenever it began.
export const AT_LAUNCH_S = 120;
// How an agent runs a command (Claude's Bash tool, a `!` line); MCP servers go via `cmd /c` or directly.
const TOOL_SHELLS = /^(sh|bash|zsh|fish|dash|powershell|pwsh)(\.exe)?$/i;

const SHELLS = /^(sh|bash|zsh|fish|dash|cmd|conhost|openconsole|powershell|pwsh|winpty-agent)(\.exe)?$/i;
const INTERPRETERS = /^(node|bun|deno|python[\d.]*|pythonw|ruby|php)(\.exe)?$/i;
// A package manager's own script only waits on the child that does the work.
const LAUNCHER = /[\\/](npm|pnpm|yarn|npx|corepack)(-cli)?(\.c?js|\.mjs)?$/i;
const LAUNCHER_EXE = /^(uvx?|npx|pnpx|just|make)(\.exe)?$/i;
// npm retitles itself, so on macOS its whole argv is one string: `npm exec @playwright/mcp@latest`.
const NPM_TITLE = /^npm\s/;
// A package manager waits on a child, bar these: `npm ci` is the work. Listed by what is work
// because pnpm and yarn take a bare script name (`pnpm dev`), so wrappers cannot be listed.
const PM_SCRIPT = /[\\/](npm|pnpm|yarn)(-cli)?(\.c?js|\.mjs)?$/i;
const PM_WORK = /^(ci|i|install|add|remove|rm|uninstall|update|up|upgrade|rebuild|dedupe|prune|audit|outdated|publish|pack|fetch)$/;

// Outlives its parent by design and retires on its own idle timer; listing it teaches you to
// ignore the section (the ./health rule about ordinary code).
// Holds what external.rs `is_daemon` spares on a safe close, so a kept one is never accused.
const DAEMONS = [/fsmonitor--daemon/, /VBCSCompiler/i, /MSBuild(\.exe)?\b.*nodemode/i, /GradleDaemon/, /KotlinCompileDaemon/,
  /nx[\\/]src[\\/]daemon/, /\bturbod\b|\bturbo(\.exe)? daemon\b/, /\bsccache\b/, /mspdbsrv/i, /\b(ssh|gpg)-agent\b/];

const base = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p;

// `node …/node_modules/.bin/../vite/bin/vite.js build --watch` → `vite build --watch`.
export function procLabel(p: ProcInfo, max = 52): string {
  const args = [...p.cmd];
  if (!args.length) return p.name;
  if (NPM_TITLE.test(args[0])) return cmdLabel(args.join(" "), max); // a title, not a path to shorten
  if (INTERPRETERS.test(base(args[0]))) args.shift();
  if (args.length) {
    const s = args[0].replace(/[\\/]+/g, "/");
    const pkg = /node_modules\/(?:\.bin\/\.\.\/)?((?:@[^/]+\/)?[^/.][^/]*)\/[^]*$/.exec(s);
    args[0] = pkg ? pkg[1] : base(s).replace(/\.(c?js|mjs|exe)$/i, "");
  }
  return cmdLabel(args.join(" ") || p.name, max);
}

/** A wrapper that only waits on the process doing the work: a shell, a console host, `npx`. */
export const isPlumbing = (p: ProcInfo) => SHELLS.test(p.name) || LAUNCHER_EXE.test(p.name) || launcherWaits(p.cmd);

function launcherWaits(cmd: string[]): boolean {
  const first = cmd[0] ?? "";
  if (NPM_TITLE.test(first)) return !first.trim().split(/\s+/).some((a) => PM_WORK.test(a));
  const at = LAUNCHER.test(cmd[1] ?? "") ? 1 : LAUNCHER.test(first) ? 0 : -1;
  return at >= 0 && !(PM_SCRIPT.test(cmd[at]) && cmd.slice(at + 1).some((a) => PM_WORK.test(a)));
}

/** The process a set is named after: the biggest one doing real work, else `top`. */
export function leadOf(procs: ProcInfo[], top?: number): ProcInfo {
  const work = procs.filter((p) => !isPlumbing(p)).sort((a, b) => b.mem - a.mem);
  return work[0] ?? procs.find((p) => p.pid === top) ?? procs[0];
}

export const leftLead = (g: LeftBehind) => leadOf(g.procs, g.pid);
export const memOf = (procs: ProcInfo[]) => procs.reduce((n, p) => n + p.mem, 0);
export const leftMem = (g: LeftBehind) => memOf(g.procs);

export function isDaemon(g: LeftBehind): boolean {
  const lead = leftLead(g);
  return DAEMONS.some((re) => re.test(lead.cmd.join(" ") || lead.name));
}

export const leftKey = (g: LeftBehind) => `${g.pid}:${g.started}`;

// The rows worth drawing: no daemon, nothing younger than the grace. `firstSeen` is the
// caller's, stamped here and pruned of every tree that has gone.
export function leftShown(groups: LeftBehind[], firstSeen: Map<string, number>, now: number): LeftBehind[] {
  const live = new Set(groups.map(leftKey));
  for (const k of [...firstSeen.keys()]) if (!live.has(k)) firstSeen.delete(k);
  for (const g of groups) if (!firstSeen.has(leftKey(g))) firstSeen.set(leftKey(g), now);
  return groups.filter((g) => !isDaemon(g) && now - firstSeen.get(leftKey(g))! >= LEFT_GRACE_MS);
}

/** Trees a pane left that nobody has been told about yet; marks them told. A folder match is
 *  never news: it was found at startup, not seen leaving. */
export function newlyLeft(shown: LeftBehind[], told: Set<string>): LeftBehind[] {
  const live = new Set(shown.map(leftKey));
  for (const k of [...told]) if (!live.has(k)) told.delete(k);
  const fresh = shown.filter((g) => g.sessionId && !told.has(leftKey(g)));
  for (const g of fresh) told.add(leftKey(g));
  return fresh;
}

// Each process's ancestor directly under the set's top (its ppid is outside the set).
function topsOf(procs: ProcInfo[]): Map<number, ProcInfo> {
  const by = new Map(procs.map((p) => [p.pid, p]));
  const out = new Map<number, ProcInfo>();
  for (const p of procs) {
    let cur = p;
    for (let i = 0; i < 32 && cur.ppid != null && by.has(cur.ppid); i++) cur = by.get(cur.ppid)!;
    out.set(p.pid, cur);
  }
  return out;
}

/** A pane's processes split into what the agent launched with itself (its MCP servers: a
 *  non-shell branch begun within `AT_LAUNCH_S`) and work. A shell pane's are all work. */
export function splitLaunch(pane: PaneProcs, agent: boolean): { launch: ProcInfo[]; later: ProcInfo[] } {
  if (!agent) return { launch: [], later: pane.procs };
  const tops = topsOf(pane.procs);
  const mcpish = (t: ProcInfo) => !TOOL_SHELLS.test(t.name);
  // A root the OS gave no start time (0): the earliest branch that could be an MCP server stands in.
  const ref = pane.started || Math.min(...[...tops.values()].filter((t) => mcpish(t) && t.started > 0).map((t) => t.started));
  const launch: ProcInfo[] = [], later: ProcInfo[] = [];
  for (const p of pane.procs) {
    const top = tops.get(p.pid)!;
    (mcpish(top) && top.started - ref <= AT_LAUNCH_S ? launch : later).push(p);
  }
  return { launch, later };
}

export const hasWork = (procs: ProcInfo[]) => procs.some((p) => !isPlumbing(p));

/** One name per branch, oldest first, each after its topmost worker: what a close stopped or a
 *  row is running. Never by memory, which moves every poll: this reaches guarded markup. */
export function branchLabels(procs: ProcInfo[]): string[] {
  const tops = topsOf(procs);
  const branches = new Map<ProcInfo, ProcInfo[]>();
  for (const p of procs) {
    const t = tops.get(p.pid)!;
    branches.set(t, [...(branches.get(t) ?? []), p]);
  }
  const named = [...branches].filter(([, b]) => hasWork(b))
    .sort(([a], [b]) => a.started - b.started || a.pid - b.pid)
    .map(([, b]) => procRows(b)[0]?.p ?? b.find((p) => !isPlumbing(p))!);
  return [...new Set(named.map((p) => procLabel(p, 40)))];
}

/** `a, b and 2 more`. */
export function nameList(names: string[], max = 2): string {
  if (names.length <= max) return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

/** A tree as table rows, parents before children. A hidden wrapper's children move up to its
 *  depth, so `cmd /c npx vite` reads as `vite` unless `all` asks for the wrappers too. */
export function procRows(procs: ProcInfo[], all = false): { p: ProcInfo; depth: number }[] {
  const by = new Map(procs.map((p) => [p.pid, p]));
  const kids = new Map<number | null, ProcInfo[]>();
  for (const p of procs) {
    const up = p.ppid != null && by.has(p.ppid) && p.ppid !== p.pid ? p.ppid : null;
    kids.set(up, [...(kids.get(up) ?? []), p]);
  }
  for (const l of kids.values()) l.sort((a, b) => a.started - b.started || a.pid - b.pid);
  const out: { p: ProcInfo; depth: number }[] = [];
  const seen = new Set<number>();
  const walk = (parent: number | null, depth: number) => {
    for (const c of kids.get(parent) ?? []) {
      if (seen.has(c.pid)) continue;
      seen.add(c.pid);
      const shown = all || !isPlumbing(c);
      if (shown) out.push({ p: c, depth });
      walk(c.pid, shown ? depth + 1 : depth);
    }
  };
  walk(null, 0);
  return out;
}

// ---------- what a pane's work costs ----------

/** CPU as a share of the whole machine, as Task Manager shows it: each process's percent of one
 *  core (Activity Monitor's column), summed and divided by the logical CPUs. */
export const machineCpu = (procs: ProcInfo[], cores: number) =>
  procs.reduce((n, p) => n + p.cpu, 0) / Math.max(1, cores);

export function cpuText(pct: number): string {
  if (pct <= 0) return "0%";
  return pct < 1 ? "<1%" : `${Math.round(pct)}%`;
}

/** A pane's own work: what it started since it opened, never the MCP servers an agent launched
 *  with itself (those are the agent). Null while nothing but wrappers runs. */
export interface PaneLoad { work: ProcInfo[]; launch: ProcInfo[]; n: number; cpu: number; mem: number }
export function paneLoad(pane: PaneProcs, agent: boolean, cores: number): PaneLoad | null {
  const { launch, later } = splitLaunch(pane, agent);
  if (!hasWork(later)) return null;
  return { work: later, launch, n: later.filter((p) => !isPlumbing(p)).length, cpu: machineCpu(later, cores), mem: memOf(later) };
}

/** The sidebar chip: how many processes and what they burn. */
export const loadText = (l: PaneLoad) => `${l.n} · ${cpuText(l.cpu)}`;
/** The process chip's figures with either half left out (Settings › Sidebar). */
export const loadPartText = (l: PaneLoad, procs: boolean, cpu: boolean) =>
  procs && cpu ? loadText(l) : procs ? String(l.n) : cpu ? cpuText(l.cpu) : "";

/** One process's live figures: how long it has run (unless the OS gave no start), its CPU share, its memory. */
export function procStat(p: ProcInfo, cores: number, now: number): string {
  const ran = p.started > 0 ? `${fmtDur(Math.max(0, now - p.started * 1000))} · ` : "";
  return `${ran}${cpuText(p.cpu / Math.max(1, cores))} · ${fmtMb(p.mem / 1048576)}`;
}

/** A set's total, for a heading. */
export const setStat = (procs: ProcInfo[], cores: number) => `${cpuText(machineCpu(procs, cores))} · ${fmtMb(memOf(procs) / 1048576)}`;
