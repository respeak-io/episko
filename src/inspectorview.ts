// The inspector's markup: every card the right-hand panel shows about an agent session.
// Every function takes a Sess (or a plain value) and returns a string; no DOM, no renderer.
// It owns `gitBusy` because the git buttons are its only reader.

import { basename, elidePath, esc, escAttr, fmtDur, fmtDwell, fmtLatency, sparkline, tilde, uTok, uUsd2 } from "./format";
import { FILE_MANAGER } from "./dom";
import { glyphIcon, icon } from "./svgicons";
import { fileLabel, GROUP_ORDER, groupTouches, otherTools, shortTool } from "./files";
import {
  actKey, apiErrText, bgWaiting, canMove, fanoutTally, fanoutText, hasAgentCapability, hasSessionState, integrationOf,
  isAgent, liveCount, liveFanout, orphanAgents, ptyGone, statusKey,
  type Act, type DiffStat, type FileTouch, type ProcInfo, type Prompt, type Risk, type Sess, type TouchKind,
} from "./types";
import {
  blockLabel, compactSummary, isEnvelope, linesText, OUTLINE_SHOW, outlineItems, parseRelay, promptFlat, promptLabel, promptParts,
  type OutlineItem, type OutlinePrefs, type PromptBlock,
} from "./outline";
import type { ConversationFacts, ProviderMessage } from "./providers";
import type { Box, Member, Stack } from "./stack";
import { fetchedByRepo, sessions } from "./state";
import { modelName } from "./usage";
import { procLabel, procRows, splitLaunch } from "./servers";
import { planWindow, type CardId } from "./inspcards";

export let gitBusy: string | null = null; // session with a fetch/pull/push in flight; its buttons grey out
export let gitOp = "";                    // …and which one, so the card says so rather than only dimming
export function setGitBusy(id: string | null, op = "") { gitBusy = id; gitOp = id ? op : ""; }
// ---- inspector: shared helpers for the redesigned modules ----
const TOOL_VERB: Record<string, string> = { Read: "Reading", Edit: "Editing", Write: "Writing", Bash: "Running", Grep: "Searching", Glob: "Searching", WebFetch: "Browsing", WebSearch: "Searching", TodoWrite: "Planning" };
function toolVerb(tool: string): string {
  if (!tool) return "Working";
  if (tool.startsWith("Task")) return "Delegating";
  if (tool.startsWith("mcp__")) return "Calling tool";
  return TOOL_VERB[tool] || "Working";
}
export function toolClass(tool: string): string {
  if (!tool) return "";
  if (tool === "Read" || tool === "Grep" || tool === "Glob") return "t-read";
  if (tool === "Edit" || tool === "Write" || tool === "NotebookEdit") return "t-edit";
  if (tool === "Bash") return "t-bash";
  if (tool.startsWith("Task")) return "t-task";
  if (tool === "WebFetch" || tool === "WebSearch") return "t-web";
  return "t-mcp";
}
export const RISK_LABEL: Record<Risk, string> = { low: "low risk", med: "review", high: "high risk" };
export function verbFor(s: Sess): string {
  // Before the phase checks: a fleet still running leaves the phase at "done".
  if (bgWaiting(s)) return fanoutText(s);
  if (s.phase === "thinking") return "Thinking";
  if (s.phase === "working") return toolVerb(s.curTool);
  if (s.phase === "done") return "Your turn";
  if (s.phase === "error") return s.apiErr ? apiErrText(s.apiErr) : "Error";
  if (s.phase === "ended") return "Ended";
  return "Idle";
}
// Patched into #iDwell once a second by tickDwell; never part of the compared markup.
export function dwellText(s: Sess): string {
  if (s.phase === "ended") return "session ended";
  // The fan-out's own clock: `phaseSince` is when the turn ended, i.e. when the fleet started.
  const f = bgWaiting(s) ? liveFanout(s) : null;
  if (f) return `${fmtDwell(Date.now() - f.since)} in background`;
  const d = fmtDwell(Date.now() - s.phaseSince);
  if (s.phase === "done") return `waiting ${d}`;
  if (s.phase === "idle") return `idle ${d}`;
  if (s.phase === "error") return `${d} ago`;
  return `${d} in state`;
}
// The "your turn" session that has waited longest; only meaningful when several are waiting.
// A session whose fleet still runs is not blocked on you, so it is not in the queue.
function isLongestWaiting(s: Sess): boolean {
  const waiting = [...sessions.values()].filter((x) => x.phase === "done" && hasSessionState(x) && !x.attention && !bgWaiting(x));
  return waiting.length > 1 && waiting.every((x) => x.id === s.id || x.phaseSince >= s.phaseSince);
}
function compactWarn(pct: number | null): { txt: string; cls: string } | null {
  if (pct == null) return null;
  if (pct >= 90) return { txt: "auto-compact imminent", cls: "hot" };
  if (pct >= 78) return { txt: "approaching auto-compact", cls: "warn" };
  return null;
}

// A reference card's header: the title is its one fold control, the chevron only says the state,
// and `siblings` (↗, Files|Tools) sit beside the button, never in it (docs/native-ui.md § Inspector cards).
export function cardHead(id: CardId, label: string, summary: string, folded: boolean, siblings = "", right = false): string {
  return `<div class="ch"><button type="button" class="ch-t" data-cardfold="${id}" aria-expanded="${!folded}" aria-controls="cb-${id}"`
    + ` title="${folded ? "Unfold" : "Fold"} ${escAttr(label)}"><span class="label">${esc(label)}</span>`
    + `<span class="ch-chev" aria-hidden="true">${icon("chevronRight", "solo")}</span>`
    + `<span class="ch-sum${right ? " r" : ""}">${summary}</span></button>${siblings}</div>`;
}

// ---- inspector: per-module HTML builders (act → track → reference) ----
export function vitalHtml(s: Sess): string {
  const sk = statusKey(s);
  const fan = fanoutTally(s);
  // The heartbeat means "something is happening here", so a live fleet beats too.
  const live = (s.phase === "working" || s.phase === "thinking" || bgWaiting(s)) && !s.attention;
  const verb = s.attention ? "Needs you" : verbFor(s);
  const tcls = (!s.attention && s.phase === "working") ? toolClass(s.curTool) : "";
  const doing = (!s.attention && s.phase === "working" && s.curTool)
    ? `<div class="doing"><span class="tk ${toolClass(s.curTool)}">${esc(s.curTool)}</span>${s.curArg ? `<code>${esc(s.curArg)}</code>` : ""}</div>` : "";
  const chips = [s.model ? esc(s.model) : "", s.effort ? `${esc(s.effort)} effort` : "", s.account ? `on ${esc(s.account)}` : "", ...(fan ? [`${fan.done} done`, `${liveCount(s)} running`] : [])]
    .filter(Boolean).map((c) => `<span class="chip-s">${c}</span>`).join("");
  const longest = s.phase === "done" && !bgWaiting(s) && isLongestWaiting(s) ? `<span class="chip-s hot">longest waiting</span>` : "";
  // Said beside the figures: an extension inside a third-party agent supplies them.
  const integ = integrationOf(s.provider);
  const community = integ
    ? `<span class="chip-s" title="${escAttr(`Community integration, tested with ${integ.name} ${integ.testedWith}: these figures come from an extension running inside the agent. Approvals stay in its terminal.`)}">community</span>` : "";
  const meta = chips || longest || community ? `<div class="vmeta">${chips}${community}${longest}</div>` : "";
  return `<div class="vital st-${sk}">
    <div class="vrow">
      <div class="vmain">
        <div class="vtop"><span class="heart ${live ? "" : "still"}"></span><span class="vstate ${tcls}">${verb}</span><span class="dwell" id="iDwell"></span></div>
        ${doing}${meta}
      </div>
      ${ctxRingHtml(s)}
    </div>
    ${ctxFootHtml(s)}</div>`;
}
// The background fleet card, directly under the vital. No clock in this markup: the
// elapsed lives in #iDwell, patched by textContent, or paintInspector's guard never bites.
// Phases are listed, never ticked off; no hook says which one a workflow has reached.
export function fanoutHtml(s: Sess): string {
  const f = liveFanout(s), t = fanoutTally(s);
  if (!f || !t) return "";
  const pct = t.total ? Math.round((t.done / t.total) * 100) : 0;
  const name = f.name || "Background agents";
  const detail = f.detail ? `<div class="fo-detail">${esc(f.detail)}</div>` : "";
  const phases = f.phases.length
    ? `<div class="fo-phases">${f.phases.map((p) => `<span class="fo-ph">${esc(p)}</span>`).join("")}</div>` : "";
  // Agents a newer fan-out inherited are counted in the total but named apart, so "34 / 36"
  // says whose they are; they leave the card when they expire (docs/architecture.md).
  const orph = orphanAgents(s);
  const kinds = [...new Set(orph.map((a) => a.type).filter(Boolean))].slice(0, 3).join(", ");
  const carried = orph.length
    ? `<div class="fo-orph"><span class="fo-og">${icon("history", "solo")}</span>${orph.length} still up from an earlier run${kinds ? ` · ${esc(kinds)}` : ""}</div>` : "";
  return `<div class="fanout">
    <div class="fo-h"><span class="fo-g">${icon("contrast", "solo")}</span><span class="fo-name" title="${esc(name)}">${esc(name)}</span><span class="fo-frac">${t.done} / ${t.total}</span></div>
    ${detail}
    <div class="fo-bar"><i style="width:${pct}%"></i></div>
    ${carried}${phases}</div>`;
}
/** What the pane runs: the session's own process, the work it started (wrappers hidden), and
 *  the MCP servers an agent launched with itself as one line. Names only: every figure is a
 *  `data-pstat`/`data-psum` slot ./inspector patches, or each poll would repaint the panel. */
export function procsHtml(s: Sess, fold?: { folded: boolean }): string {
  if (!s.procs || ptyGone(s)) return "";
  const { pane } = s.procs;
  const { launch, later } = splitLaunch(pane, isAgent(s));
  const work = procRows(later);
  if (!work.length && !pane.root) return "";
  const row = (p: ProcInfo, depth: number, label: string, kill: boolean) => {
    const tip = `${p.cmd.join(" ") || p.name}${p.cwd ? `\nin ${p.cwd}` : ""}`;
    const x = kill
      ? `<button class="pkill" data-pkill="${p.pid}:${p.started}" title="Kill pid ${p.pid} and everything it started">${icon("x", "solo")}</button>`
      : "";
    return `<div class="prow" style="--d:${depth}" title="${escAttr(tip)}"><div class="pn">${esc(label)}</div>`
      + `<div class="pst">${p.pid} · <span data-pstat="${p.pid}"></span></div>${x}</div>`;
  };
  const self = pane.root ? row(pane.root, 0, `${procLabel(pane.root, 40)} (this session)`, false) : "";
  const mcp = launch.length
    ? `<div class="prow psub" title="${escAttr(launch.map((p) => procLabel(p, 80)).join("\n"))}"><div class="pn">${launch.length} started with the agent (MCP servers)</div><div class="pst"><span data-psum="launch"></span></div></div>`
    : "";
  const body = `${self}${work.map(({ p, depth }) => row(p, depth, procLabel(p, 60), true)).join("")}${mcp}
    ${work.length ? "" : `<div class="pr-none">Nothing started since the session opened.</div>`}`;
  // The total stays in the header either way, so ./inspector's tickProcs keeps patching a folded card.
  const tot = `<span class="pr-tot" data-psum="all"></span>`;
  if (!fold) {
    return `<div class="procs" id="iProcs">
    <div class="pr-h"><span class="pr-g">${icon("cpu", "solo")}</span>Processes${tot}</div>${body}</div>`;
  }
  return `<div class="procs icard${fold.folded ? " folded" : ""}" id="iProcs">${cardHead("procs", "Processes", tot, fold.folded, "", true)}`
    + (fold.folded ? "" : `<div class="cb" id="cb-procs">${body}</div>`) + `</div>`;
}

// Context rides in the vital card rather than a card of its own: state, model and how full
// the window is are one glance, and three stacked boxes pushed everything else below the fold.
// Spend and limits describe the account and stay in the footer.
function ctxRingHtml(s: Sess): string {
  const ctx = s.ctxPct;
  const tokTxt = s.ctxTokens != null ? `${Math.round(s.ctxTokens / 1000)}k` : "ctx";
  return `<div class="vgauge" title="Context window used${s.ctxTokens != null ? ` — ${s.ctxTokens.toLocaleString()} tokens` : ""}">
    <svg class="mini-ring" viewBox="0 0 40 40"><circle class="trk" cx="20" cy="20" r="15"></circle><circle class="fil" cx="20" cy="20" r="15" pathLength="100" stroke-dasharray="${Math.max(0, Math.min(100, ctx ?? 0))} 100"></circle></svg>
    <div class="gnum">${ctx != null ? Math.round(ctx) + "%" : "–"}</div><div class="glab">${tokTxt}</div></div>`;
}
// The warning wins over the sparkline: "auto-compact imminent" is the one thing the ring
// alone cannot say, and both together would wrap the card.
function ctxFootHtml(s: Sess): string {
  const warn = compactWarn(s.ctxPct);
  if (warn) return `<div class="warn-line ${warn.cls}">${warn.txt}</div>`;
  const spark = sparkline(s.ctxHist, { lo: 0, hi: 100 });
  return spark ? `<div class="gspark">${spark}</div>` : "";
}
// Rows windowed around the live step (./inspcards' planWindow); `all` is ./inspector's in-memory toggle.
export function planHtml(s: Sess, all: boolean, folded: boolean): string {
  const done = s.todos.filter((t) => t.status === "completed").length, total = s.todos.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const head = cardHead("plan", "Plan", `<span class="frac">${done} / ${total}</span>`, folded, "", true);
  const bar = `<div class="pbar"><i style="width:${pct}%"></i></div>`;
  if (folded) return `<div class="plan icard folded">${head}${bar}</div>`;
  const w = planWindow(s.todos, all);
  const rows = w.rows.map((t) => {
    const cls = t.status === "completed" ? "done" : t.status === "in_progress" ? "now" : "";
    return `<div class="todo ${cls}"><span class="bx"></span><span class="tx">${esc(t.content)}</span></div>`;
  }).join("");
  const doneLine = w.done ? `<div class="todo-done">✓ ${w.done} done</div>` : "";
  const label = all ? "Show fewer" : w.more ? `+${w.more} more` : `Show the ${w.done} done`;
  const more = w.windowed ? `<button type="button" class="fx-more todo-more" data-planmore="1" aria-expanded="${all}">${label}</button>` : "";
  return `<div class="plan icard">${head}${bar}<div class="cb" id="cb-plan">${doneLine}${rows}${more}</div></div>`;
}
// "This session is somewhere else": sits above every figure that reads the launch folder.
// Copy and button differ by `via`: a cwd drift is Episko being behind (follow, free); a
// write drift is a relocation only Episko can perform (move). See docs/worktrees.md.
const moveBtn = (s: Sess) => canMove(s) ? `<button data-driftfollow="${esc(s.id)}">Move session here</button>` : "";
export function driftHtml(s: Sess): string {
  const d = s.drift!;
  const here = esc(s.branch || basename(s.workdir));
  const cwdMove = d.via === "cwd";
  const note = cwdMove
    ? `Claude moved this session itself, so its conversation is already there. Episko is still showing <span class="b">${here}</span>; following it costs nothing and interrupts nothing.`
    : `The session is still running in <span class="b">${here}</span>, so its branch, working set and git buttons read that checkout. ${canMove(s) ? "Moving restarts it there with the conversation; showing" : "Showing"} it here changes only what Episko displays.`;
  const btns = cwdMove
    ? `<button data-driftfollow="${esc(s.id)}">Follow it here</button>`
    : `${moveBtn(s)}<button data-drifttrack="${esc(s.id)}" title="Show this checkout without restarting; the agent keeps running where it started">Just show it here</button>`;
  return `<div class="drift">
    <div class="drift-h"><span class="drift-g">${icon("route", "solo")}</span><span class="drift-t">Working in <span class="b">${esc(d.branch)}</span></span></div>
    <div class="drift-path" title="${esc(d.dir)}">${esc(tilde(d.dir))}</div>
    <div class="drift-note">${note}</div>
    <div class="drift-btns">${btns}</div>
  </div>`;
}
// A tracked pane (Sess.home): it shows one checkout while the agent runs in another.
export function trackedHtml(s: Sess): string {
  const h = s.home!;
  const at = esc(h.branch || basename(h.workdir));
  return `<div class="drift tracked">
    <div class="drift-h"><span class="drift-g">${icon("route", "solo")}</span><span class="drift-t">Started in <span class="b">${at}</span></span></div>
    <div class="drift-path" title="${esc(h.workdir)}">${esc(tilde(h.workdir))}</div>
    <div class="drift-note">Episko shows <span class="b">${esc(s.branch || basename(s.workdir))}</span>, where its work lands. The agent itself still runs in <span class="b">${at}</span>: its relative paths, project instructions and settings come from there, and resuming reopens it there.</div>
    <div class="drift-btns">${moveBtn(s)}<button data-driftback="${esc(s.id)}" title="Show ${at} again; nothing restarts">Show where it runs</button></div>
  </div>`;
}
// The clickable half of the working-set card; ./mirror paints the same block for an
// external session's folder. No churn, no split bar. Count everything git calls dirty,
// not only numstat's tracked files, and drop the `+N −M` pair rather than print `+0 −0`.
// How much is uncommitted, in words. Exported because the sidebar's session menu offers
// the same card behind a row and must not spell its own count.
export function dirtyCount(g: DiffStat): string {
  // git's porcelain count covers what numstat misses; the sum is for a stat that predates it.
  const touched = g.dirty || g.files + g.untracked;
  const plural = touched === 1 ? "" : "s";
  // When every dirty entry is new, say so instead of "1 file · 1 new".
  return g.untracked >= touched
    ? `${touched} new file${plural}`
    : `${touched} file${plural}${g.untracked ? ` · ${g.untracked} new` : ""}`;
}
export function wpeekHtml(dir: string, title: string, g: DiffStat): string {
  const churn = g.added + g.removed;
  const aw = churn ? Math.round((g.added / churn) * 100) : 0;
  const count = dirtyCount(g);
  const lines = churn ? `<span class="add">+${g.added}</span><span class="del">−${g.removed}</span>` : "";
  const bar = churn
    ? `<div class="stackbar"><span class="sa" style="width:${aw}%"></span><span class="sd" style="width:${100 - aw}%"></span></div>`
    : `<div class="stackbar flat"></div>`;
  return `<div class="wpeek" data-diff="${escAttr(dir)}" data-difftitle="${escAttr(title)}" title="Review the working set — ${escAttr(count)}">
      <div class="wtop">${lines}<span class="files${lines ? "" : " lone"}">${count}</span><span class="wpeek-cue">${icon("arrowUpRight", "solo")}</span></div>
      ${bar}</div>`;
}
export function wsetHtml(s: Sess): string {
  const g = s.git!;
  const dirty = g.files || g.untracked;
  // Only draw the diff half when something is uncommitted; the branch row is always needed.
  const diff = dirty ? wpeekHtml(s.workdir, s.project + (s.branch ? " · " + s.branch : ""), g) : "";
  // An automatic fetch that cannot reach the remote leaves these numbers frozen, and a
  // frozen count reads exactly like a true one; ./autofetch backs it off, the tooltip says so.
  const last = fetchedByRepo.get(s.colorKey || s.workdir);
  const stale = last && !last.ok ? " · the last automatic fetch couldn't reach the remote" : "";
  const sync = gitBusy === s.id
    ? `<span class="sync busy" title="${escAttr(gitOp)} in flight"><span class="u-spin"></span>${esc(gitOp)}…</span>`
    : g.upstream
    ? `<span class="sync${g.ahead || g.behind ? "" : " even"}" title="${escAttr(g.upstream + " · as of the last fetch" + stale)}">${
        g.ahead || g.behind ? `${g.ahead ? `<span class="ah">↑${g.ahead}</span>` : ""}${g.behind ? `<span class="bh">↓${g.behind}</span>` : ""}` : "in sync"
      }</span>`
    : `<span class="sync none" title="This branch tracks no upstream">no upstream</span>`;
  // The branch row is about the branch only; file counts belong in wpeekHtml. The name is
  // the control that changes it: this checkout switches on its own, whatever the root is on.
  // Its own name goes in the title too, since a long branch is ellipsized to keep `sync` in.
  return `<div class="wset">${diff}
    <div class="branch"><button class="bsw" data-brswitch="${esc(s.id)}" aria-haspopup="listbox"
        title="${escAttr((s.branch || "—") + " — switch this checkout to another branch")}">${s.worktree ? icon("gitBranch") : ""}<span class="b">${esc(s.branch || "—")}</span><span class="c">${icon("chevronDown", "solo")}</span></button>${sync}</div>
    ${gitBtnsHtml(s, g)}</div>`;
}

// The same card before the first `git_diffstat` answers. A pane's branch is what you look
// for the moment it opens, and a card that appears half a second later shoves everything
// under it down the panel; this holds the space and says it is still reading.
export function wsetSkeleton(): string {
  const btn = (label: string) => `<button class="gitb" disabled>${label}</button>`;
  return `<div class="wset sk" aria-busy="true">
    <div class="branch"><span class="db-sk bsk-name"></span><span class="db-sk bsk-sync"></span></div>
    <div class="gitrow">${btn("fetch")}${btn("pull")}${btn("push")}</div></div>`;
}

// The way into the repo's stash when the tree is clean and there is no peek to open; only
// drawn when there is one, since the stack is shared by every worktree and usually empty.
function stashBtn(s: Sess, g: DiffStat): string {
  if (!g.stash) return "";
  const title = s.project + (s.branch ? " · " + s.branch : "");
  return `<button class="gitb" data-diff="${escAttr(s.workdir)}" data-difftitle="${escAttr(title)}" data-difftab="stashes"`
    + ` title="${g.stash} stash${g.stash === 1 ? "" : "es"} in this repo, shared by every worktree">stash ${g.stash}</button>`;
}

// Fetch / pull / push. Only grey a button when there is nothing to do, never for the
// awkward states: diverged or no-upstream keeps it live, since the backend then refuses
// with a suggestion and hands over a prefilled terminal. "Nothing to do" needs an upstream.
function gitBtnsHtml(s: Sess, g: DiffStat): string {
  const busy = gitBusy === s.id;
  const up = !!g.upstream;
  const btn = (op: string, label: string, off: string, hint: string) =>
    `<button class="gitb" data-git="${op}" data-gitsid="${s.id}"${busy || off ? " disabled" : ""} title="${esc(off || hint)}">${label}</button>`;
  const pullHint = !up ? "No upstream; opens a terminal to set one"
    : g.ahead && g.behind ? `Diverged; opens a terminal to rebase`
    : `git pull --ff-only (${g.behind} behind)`;
  const pushHint = !up ? "No upstream; opens a terminal to publish the branch"
    : g.behind ? "Behind; opens a terminal to pull first"
    : `git push (${g.ahead} ahead)`;
  return `<div class="gitrow${busy ? " busy" : ""}">
    ${btn("fetch", "fetch", "", "git fetch --prune")}
    ${btn("pull", "pull", up && !g.behind ? "Nothing to pull" : "", pullHint)}
    ${btn("push", "push", up && !g.ahead ? "Nothing to push" : "", pushHint)}
    ${stashBtn(s, g)}
  </div>`;
}

// ---------- the conversation outline: what you asked, and where ----------
// Newest first, like the tool timeline: the jump you want is usually a recent one, and the
// number carries the chronology the order drops. A row is a click target back into the
// pane's scrollback, so `anchored` decides which ones can still keep that promise.

const promptClock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// Who relayed a message: another agent, or a person on another machine.
export const relayIcon = (kind: string) => icon(kind === "agent" ? "bot" : "arrowLeftRight", "solo");

// Three states, two classes. A restored row nobody has clicked yet is NOT greyed: it has no
// marker because Episko never watched it, and the resume usually replayed it into the pane,
// so the click is what settles it (./terminal searches once and stamps `lost` on a miss).
// `lost` on a live row means only that the search missed; its submit marker still jumps.
function outlineRow(s: Sess, p: Prompt, n: number, anchored: boolean, prefs: OutlinePrefs): string {
  const gone = !anchored && (!p.restored || !!p.lost);
  const sent = p.relay ? "Sent" : "Asked";
  const why = anchored ? "Jump to it in the terminal"
    : !p.restored ? "Scrolled out of the terminal"
    : p.lost ? `${sent} before this pane, and not in its scrollback`
    : `${sent} before this pane — click to look for it in the scrollback`;
  const back = p.restored ? `<span class="ol-b" title="From before this pane was resumed">${icon("history", "solo")}</span>` : "";
  const r = p.relay;
  const from = r ? `${r.name} · ${r.report ? "report" : "message"}` : "";
  // The tooltip is the fold's fallback, not a second copy: a row that unfolds under the pointer
  // is already showing the words a `title` would then cover up.
  const tip = prefs.hover ? why : `${promptLabel(p.text)}\n${why}`;
  const txt = `<div class="ol-txt" style="--ol-lines:${prefs.lines}">${esc(promptFlat(p.text))}</div>`;
  return `<div class="ol-row${r ? " relay" : ""}${gone ? " gone" : ""}" data-oljump="${escAttr(p.id)}" data-olsid="${escAttr(s.id)}" title="${escAttr(r ? `From ${r.name}${r.from ? ` (${r.from})` : ""}, not you\n${tip}` : tip)}">`
    + (r ? `<span class="ol-n ol-g">${relayIcon(r.kind)}</span><div class="ol-body"><span class="ol-from">${esc(from)}</span>${txt}</div>`
      : `<span class="ol-n">${n}</span>${txt}`)
    + `<span class="ol-t">${back}${p.at ? promptClock(p.at) : ""}</span></div>`;
}

// A run of relays reads as one line until opened; the senders are named so the run says whose.
function relaysRow(s: Sess, id: string, ps: Prompt[], open: boolean, anchored: ReadonlySet<string>, prefs: OutlinePrefs): string {
  const names = [...new Set(ps.map((p) => p.relay!.name))];
  const who = names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
  const reports = ps.every((p) => p.relay!.report);
  const last = ps[ps.length - 1];
  const head = `<div class="ol-gh" data-olgrp="${escAttr(id)}" title="${open ? "Fold" : "Show"} these — none of them is from you">`
    + `<span class="ol-n ol-g">${icon(open ? "chevronDown" : "chevronRight", "solo")}</span>`
    + `<div class="ol-body"><span class="ol-gt">${ps.length} ${reports ? "agent reports" : "messages from agents"}</span><span class="ol-from">${esc(who)}</span></div>`
    + `<span class="ol-t">${last.at ? promptClock(last.at) : ""}</span></div>`;
  const body = open ? `<div class="ol-gb">${ps.slice().reverse().map((p) => outlineRow(s, p, 0, anchored.has(p.id), prefs)).join("")}</div>` : "";
  return `<div class="ol-grp${open ? " open" : ""}">${head}${body}</div>`;
}

// A divider, not a jump: the summary is in no scrollback, and the Questions sheet unfolds it.
const compactRow = (p: Prompt) =>
  `<div class="ol-cmp" title="Claude summarised the conversation up to here to free its context">${icon("chevronsDownUp", "solo")}`
  + `<span>context compacted</span><span class="ol-t">${p.at ? promptClock(p.at) : ""}</span></div>`;

function itemHtml(s: Sess, it: OutlineItem, anchored: ReadonlySet<string>, prefs: OutlinePrefs, groups: ReadonlySet<string>): string {
  if (it.kind === "compact") return compactRow(it.p);
  if (it.kind === "relays") return relaysRow(s, it.id, it.ps, groups.has(it.id), anchored, prefs);
  return outlineRow(s, it.p, it.kind === "ask" ? it.n : 0, anchored.has(it.p.id), prefs);
}

export function outlineHtml(s: Sess, prefs: OutlinePrefs, anchored: ReadonlySet<string>, all: boolean, groups: ReadonlySet<string>, folded = false): string {
  const items = outlineItems(s.prompts);
  const asks = items.reduce((n, it) => it.kind === "ask" ? it.n : n, 0);
  const open = items.length ? `<button class="ol-open" type="button" data-olopen="${escAttr(s.id)}" title="Every question with its answer" aria-label="Every question with its answer">${icon("arrowUpRight", "solo")}</button>` : "";
  const head = cardHead("questions", "Your questions", `<span class="fx-sub">${asks || ""}</span>`, folded, open);
  if (folded) return `<div class="outline icard folded">${head}</div>`;
  if (!items.length) {
    return `<div class="outline icard">${head}<div class="cb insp-empty" id="cb-questions" style="padding:14px 0">Nothing asked yet.</div></div>`;
  }
  const total = items.length;
  const shown = all ? total : Math.min(OUTLINE_SHOW, total);
  const rest = total - shown;
  const more = rest > 0 ? `<button class="fx-more" data-olmore="1">+${rest} earlier</button>`
    : all && total > OUTLINE_SHOW ? `<button class="fx-more" data-olmore="1">Show fewer</button>` : "";
  // Newest first, but numbered from the start of the conversation, so #1 is the first thing asked.
  const rows = items.slice(total - shown).reverse().map((it) => itemHtml(s, it, anchored, prefs, groups)).join("");
  return `<div class="outline icard">${head}<div class="cb" id="cb-questions"><div class="ol">${rows}</div>${more}</div></div>`;
}

// The questions half of a transcript's tail, for History's detail pane. Same rows as the live
// outline and newest first, but unnumbered: a tail's number would count from nowhere.
const askClock = (at: string | null | undefined) => {
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
};
export function askedHtml(msgs: readonly ProviderMessage[], show: number): string {
  const asked = msgs.filter((m) => m.role === "user" && !m.compact && !isEnvelope(m.text.trim()) && !parseRelay(m.text.trim()));
  if (!asked.length) return "";
  const shown = asked.slice(-show).reverse();
  const rest = asked.length - shown.length;
  const rows = shown.map((m) =>
    `<div class="ol-row static"><div class="ol-txt" style="--ol-lines:2">${esc(m.text)}</div>`
    + `<span class="ol-t">${esc(askClock(m.at))}</span></div>`).join("");
  return `<div class="ol">${rows}</div>`
    + (rest > 0 ? `<div class="hist-qmore">+${rest} earlier in this window</div>` : "");
}

// ---------- a shelved conversation: what it left behind (./mirror's card) ----------
// Each piece is absent when the transcript never recorded it, never a zero standing in for one.

export function recapHtml(text: string): string {
  return text ? `<div class="ext-recap"><span class="label">Where it stood</span><p>${esc(text)}</p></div>` : "";
}

export function pastFactRows(f: ConversationFacts): string {
  const row = (label: string, value: string, tip = "") =>
    `<div class="ext-meta"${tip ? ` title="${escAttr(tip)}"` : ""}><span class="label">${label}</span><span>${esc(value)}</span></div>`;
  const out: string[] = [];
  if (f.started) out.push(row("Started", new Date(f.started * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })));
  if (f.cost_usd != null) out.push(row("Cost", uUsd2(f.cost_usd) + (f.api_ms ? ` · ${fmtDur(f.api_ms)} model time` : ""), "The whole conversation, resumes included"));
  if (f.model) out.push(row("Model", modelName(f.model)));
  if (f.context_tokens) {
    const compacted = f.compactions ? ` · compacted ${f.compactions}×` : "";
    out.push(row("Context", `${uTok(f.context_tokens)} tokens${compacted}`, "What the context held when it stopped: a resume starts from here"));
  }
  if (f.lines_added || f.lines_removed) out.push(row("Lines", `+${f.lines_added} −${f.lines_removed}`));
  return out.join("");
}

export interface PrState { state: string; title: string } // the host's answer for that very URL

export function pastPrsHtml(prs: ConversationFacts["prs"], states: ReadonlyMap<string, PrState>): string {
  if (!prs.length) return "";
  const rows = prs.map((p) => {
    const st = states.get(p.url);
    const state = (st?.state ?? "").toLowerCase();
    return `<div class="ext-pr" data-extlink="${escAttr(p.url)}" title="${escAttr(`${p.url}\nOpen it ${/^https:\/\/github\.com\//i.test(p.url) ? "on GitHub" : "in your browser"}`)}">`
      + `<span class="ext-pr-n">#${p.number}</span><span class="ext-pr-t">${esc(st?.title || p.repo)}</span>`
      + (state ? `<span class="ext-pr-s ${escAttr(state)}">${esc(state)}</span>` : "") + `</div>`;
  }).join("");
  return `<div class="ext-sec"><div class="fx-head"><span class="label">Pull requests</span><span class="fx-sub">${prs.length}</span></div>${rows}</div>`;
}

// A task pane's stack, seen from one member: the others, their containers, and any address not
// already on a row. The rules and states are ./stack's; this only lays them out for the rail.
const portUrl = (p: number) => `http://localhost:${p}`;
const bareUrl = (u: string) => u.replace(/^https?:\/\//, "");
const linkHtml = (u: string) => `<button class="ext-link mono ell" data-taskurl="${escAttr(u)}" title="Open ${escAttr(u)}">${esc(bareUrl(u))}</button>`;
const M_TONE: Record<Member["state"], string> = { running: "", serving: " up", done: " done", failed: " down" };
const B_TONE: Record<Box["state"], string> = { up: " up", starting: "", failing: " down", done: " done", stopped: " done" };

export function taskStackHtml(st: Stack, self: string, shown: readonly string[]): string {
  const others = st.members.filter((m) => m.sid !== self);
  const seen = new Set(shown.map((u) => u.replace(/\/$/, "")));
  const member = others.map((m) => {
    const url = m.url || (m.ports.length ? portUrl(m.ports[0]) : "");
    if (url) seen.add(url.replace(/\/$/, ""));
    const val = m.state === "failed" ? `<span class="mono bad">${m.exit != null && m.exit !== 0 ? `exited ${m.exit}` : "stopped"}</span>`
      : m.state === "done" ? `<span class="mono">done</span>`
      : url ? linkHtml(url) : `<span class="mono">${m.background ? "not listening yet" : "running"}</span>`;
    return `<div class="ext-meta"><span class="tsk-n ell" title="${escAttr(m.label)}"><span class="tsk-dot${M_TONE[m.state]}"></span>${esc(m.label)}</span>${val}</div>`;
  }).join("");
  const boxes = st.boxes.map((b) => {
    const bits = [b.c.state === "running" ? (b.health === "none" ? "up" : b.health) : b.c.status.replace(/\s+ago$/, " ago"), ...b.hostPorts.map((p) => `:${p}`)];
    return `<div class="ext-meta"><span class="tsk-n ell" title="${escAttr(`${b.c.name} · ${b.c.project}`)}"><span class="tsk-dot${B_TONE[b.state]}"></span>${icon("container", "solo")}${esc(b.c.service)}</span>`
      + `<span class="mono${b.state === "failing" ? " bad" : ""}">${esc(bits.join(" · "))}</span></div>`;
  }).join("");
  const pages = st.pages.filter((p) => !seen.has(p.url.replace(/\/$/, "")))
    .map((p) => `<div class="ext-meta"><span class="tsk-n ell" title="${escAttr(p.name)}">${esc(p.name)}</span>${linkHtml(p.url)}</div>`).join("");
  if (!member && !boxes && !pages) return "";
  const sub = [st.state === "leftover" ? "" : st.state, st.why].filter(Boolean).join(" · ");
  return `<div class="ext-sec tsk-stack"><div class="fx-head"><span class="label">Stack</span><span class="fx-sub">${esc(sub)}</span></div>${member}${boxes}${pages}</div>`;
}

// The Context card's rows over what the transcript says was written; reads are not recorded here.
const PAST_FILES_SHOW = 12;
export function pastFilesHtml(files: ConversationFacts["files"], workdir: string): string {
  if (!files.length) return "";
  const groups = (["created", "edited"] as const).map((kind) => {
    const list: FileTouch[] = files.filter((f) => f.created === (kind === "created")).map((f) => ({ path: f.path, kind, n: f.n, at: 0 }));
    if (!list.length) return "";
    const m = KIND_META[kind];
    const rest = list.length - PAST_FILES_SHOW;
    return `<div class="fx-grp k-${kind}"><div class="fx-gh"><span class="fx-gg">${m.glyph}</span><span class="fx-gn">${m.label}</span><span class="fx-gc">${list.length}</span></div>`
      + list.slice(0, PAST_FILES_SHOW).map((f) => fileRow(f, workdir)).join("")
      + (rest > 0 ? `<div class="hist-qmore">+${rest} more</div>` : "") + `</div>`;
  }).join("");
  return `<div class="ext-sec"><div class="fx-head"><span class="label">Files it wrote</span><span class="fx-sub">${files.length}</span></div>${groups}</div>`;
}

const BLOCK_FOLD = 4; // a block longer than this starts folded: the question is what you came for

function blockHtml(b: PromptBlock, key: string): string {
  const lines = b.body.split("\n");
  const shown = b.attrs.filter(([k]) => k !== "id").map(([k, v]) => (v ? `${k}=${v}` : k)).join(" "); // an id is a handle, not content
  const first = lines.find((l) => l.trim())?.trim() ?? "";
  return `<details class="q-blk"${key ? ` data-qblk="${escAttr(key)}"` : ""}${b.cut || lines.length > BLOCK_FOLD ? "" : " open"}>`
    + `<summary title="${escAttr(b.tag)}">${icon("chevronRight", "solo")}<span class="q-blk-n">${esc(blockLabel(b.name))}</span>`
    + (shown ? `<span class="q-blk-a">${esc(shown)}</span>` : "")
    + `<span class="q-blk-p">${esc(first)}</span>`
    + `<span class="q-blk-c"${b.cut ? ` title="Only the start of this message was kept"` : ""}>${linesText(b)}</span></summary>`
    + `<div class="q-blk-b">${esc(b.body)}</div></details>`;
}

/** A question as typed, its tagged blocks (a paste, a pasted reminder) drawn as folds. `key` keeps a fold open across repaints. */
export function promptHtml(text: string, key = ""): string {
  return promptParts(text).map((x, i) => (x.kind === "text" ? esc(x.text) : blockHtml(x.block, key && `${key}:${i}`))).join("");
}

// One transcript message, as History and the mirror draw it. A relay is a `user` turn nobody
// here typed, so it loses the prompt mark and the highlight that mean "you".
export function tvMsgHtml(m: { role: string; text: string; compact?: boolean }, agent: string, cap = 0): string {
  if (m.compact) {
    // A preview is one line, so it only says where; the mirror folds the summary itself away.
    const sum = cap ? "" : compactSummary(m.text);
    const label = `${icon("chevronsDownUp", "solo")}Context compacted`;
    return `<div class="tvmsg cmp">${sum ? `<details><summary>${label}</summary><div class="tvtext">${esc(sum)}</div></details>` : `<div class="tvcmp">${label}</div>`}</div>`;
  }
  const r = m.role === "user" ? parseRelay(m.text.trim()) : null;
  const text = r ? r.body : m.text;
  const one = cap ? promptFlat(text).replace(/\s+/g, " ").trim() : text; // a capped preview is one run of prose
  const shown = cap ? esc(one.length > cap ? one.slice(0, cap - 1) + "…" : one) : m.role === "user" ? promptHtml(text) : esc(text);
  if (r) {
    return `<div class="tvmsg relay"><span class="tvgutter" title="${escAttr(`From ${r.relay.name}, not you`)}">${relayIcon(r.relay.kind)}</span>`
      + `<div class="tvtext"><span class="ol-from">${esc(r.relay.name)} · ${r.relay.report ? "report" : "message"}</span>${shown}</div></div>`;
  }
  const user = m.role === "user";
  return `<div class="tvmsg ${esc(m.role)}"><span class="tvgutter" title="${user ? "You" : escAttr(agent)}">${icon(user ? "chevronRight" : "dot", "solo")}</span><div class="tvtext">${shown}</div></div>`;
}

// ---------- context: what the session has been into ----------
// The default card; the tool timeline is one click away under `Tools` (./files for why).

const KIND_META: Record<TouchKind, { label: string; glyph: string }> = {
  created: { label: "Created", glyph: "✦" },
  edited: { label: "Edited", glyph: "◆" },
  read: { label: "Read", glyph: "○" },
};
// Rows a group shows before it folds. Read is routinely hundreds of files; the others are the point.
const GROUP_SHOW: Record<TouchKind, number> = { created: 10, edited: 10, read: 6 };

// The row is the open target and the reveal button a target inside it, so main.ts must test `freveal` before `fopen`.
function fileRow(f: FileTouch, workdir: string): string {
  const { name, dir, outside } = fileLabel(f.path, workdir);
  // An outside path is shortened here, not by CSS: `text-overflow` drops the tail (the half
  // that identifies it) and `direction: rtl` reorders the separators at the edges.
  const where = outside ? elidePath(tilde(dir), 34) : dir;
  const times = f.n > 1 ? `<i class="fx-x">×${f.n}</i>` : "";
  const tip = `${tilde(f.path)}\nOpen it · the folder button reveals it in ${FILE_MANAGER}`;
  return `<div class="fx-row${outside ? " out" : ""}" data-fopen="${escAttr(f.path)}" title="${escAttr(tip)}">`
    + `<span class="fx-f">${esc(name)}</span>`
    + `<span class="fx-p">${esc(where)}</span>${times}`
    + `<button class="fx-r" data-freveal="${escAttr(f.path)}" title="Reveal in ${FILE_MANAGER}">${icon("folderOpen", "solo")}</button></div>`;
}

function fileGroup(kind: TouchKind, files: FileTouch[], workdir: string, open: boolean): string {
  if (!files.length) return "";
  const m = KIND_META[kind];
  const lim = GROUP_SHOW[kind];
  const shown = open ? files : files.slice(0, lim);
  const rest = files.length - shown.length;
  // "Show fewer" only on a group that was folded, so a group of four never offers to collapse.
  const more = rest > 0 ? `<button class="fx-more" data-fgroup="${kind}">+${rest} more</button>`
    : open && files.length > lim ? `<button class="fx-more" data-fgroup="${kind}">Show fewer</button>` : "";
  return `<div class="fx-grp k-${kind}">`
    + `<div class="fx-gh"><span class="fx-gg">${glyphIcon(m.glyph)}</span><span class="fx-gn">${m.label}</span><span class="fx-gc">${files.length}</span></div>`
    + shown.map((f) => fileRow(f, workdir)).join("") + more + `</div>`;
}

// Both modes share one header so the toggle sits still. `hint` says what a row does (both
// lists are click targets that don't look it); empty when there is nothing to click.
function ctxCard(mode: CtxMode, sub: string, hint: string, body: string): string {
  const tab = (m: CtxMode, t: string) => `<button type="button" class="${m === mode ? "on" : ""}" data-fmode="${m}" aria-pressed="${m === mode}">${t}</button>`;
  const seg = `<span class="fx-seg" role="group" aria-label="Context shows">${tab("files", "Files")}${tab("tools", "Tools")}</span>`;
  return `<div class="ctxc icard">${cardHead("context", "Context", `<span class="fx-sub">${esc(sub)}</span>`, false, seg)}`
    + `<div class="cb" id="cb-context">${hint ? `<p class="fx-note">${esc(hint)}</p>` : ""}${body}</div></div>`;
}

export type CtxMode = "files" | "tools";

// Folded, the pair goes: a switch for a closed body would open on nothing.
function ctxFolded(s: Sess): string {
  const calls = Object.values(s.tally).reduce((a, n) => a + n, 0);
  const sum = hasAgentCapability(s, "activity")
    ? `${s.files.length} file${s.files.length === 1 ? "" : "s"} · ${calls} call${calls === 1 ? "" : "s"}` : "";
  return `<div class="ctxc icard folded">${cardHead("context", "Context", `<span class="fx-sub">${esc(sum)}</span>`, true)}</div>`;
}

// The Context card. `open` is the unfolded Files groups, view state owned by ./inspector
// and passed in so this stays a pure function. A Tools row opens ./callsheet; no fold.
export function contextHtml(s: Sess, open: ReadonlySet<string>, mode: CtxMode, folded = false): string {
  if (folded) return ctxFolded(s);
  if (!hasAgentCapability(s, "activity")) {
    const msg = mode === "tools"
      ? "Tool calls are not reported for this session."
      : "Touched files are not reported for this session.";
    return ctxCard(mode, "", "", `<div class="insp-empty" style="padding:14px 0">${msg}</div>`);
  }
  if (mode === "tools") {
    const hint = s.activity.length ? "Click a row to see what ran and what came back." : "";
    return ctxCard(mode, "last 8 calls", hint, timelineHtml(s));
  }

  const g = groupTouches(s.files);
  const others = otherTools(s.tally);
  const foot = others.length
    ? `<div class="fx-foot">${others.map((o) => `<span class="fx-t ${toolClass(o.tool)}">${esc(shortTool(o.tool))}<i>×${o.n}</i></span>`).join("")}</div>`
    : "";
  if (!s.files.length) {
    // Tools but no files (a Bash sweep, a research turn) is a real state: say so, keep the tally.
    const note = others.length ? "No files opened yet." : "Nothing touched yet.";
    return ctxCard(mode, "", "", `<div class="insp-empty" style="padding:14px 0">${note}</div>` + foot);
  }
  const body = GROUP_ORDER.map((k) => fileGroup(k, g[k], s.workdir, open.has(k))).join("");
  return ctxCard(mode, "", "Click a file to open it.", `<div class="fx">${body}</div>` + foot);
}

// The first line of a failure's reason: the one payload put on the row unasked, since it
// has no other surface in the app. The rest wants the sheet's width.
function failLine(a: Act): string {
  const first = (a.out || "").split("\n").find((l) => l.trim()) || "";
  return first.length > 84 ? `${first.slice(0, 84)}…` : first;
}

// The Tools timeline: the last eight calls, one line each, opening ./callsheet. A row
// never expands in place; a 296px rail cannot hold a payload (.claude/rules/inspector.md).
export function timelineHtml(s: Sess): string {
  const acts = s.activity.slice(0, 8);
  if (!acts.length) return `<div class="insp-empty" style="padding:14px 0">No tool calls yet.</div>`;
  const maxDur = Math.max(1, ...acts.map((a) => a.durMs ?? 0));
  const rows = acts.map((a) => {
    const cls = toolClass(a.tool);
    const running = a.durMs == null;
    const w = running ? 100 : Math.max(6, Math.round(((a.durMs ?? 0) / maxDur) * 100));
    const ms = running ? "···" : fmtLatency(a.durMs!);
    const why = a.failed ? failLine(a) : "";
    // The sid rides on the row: markup outlives the `activeId` that produced it.
    return `<div class="tl2i${a.failed ? " bad" : ""}">`
      + `<div class="row" data-tlrow="${escAttr(actKey(a))}" data-tlsid="${escAttr(s.id)}" title="${escAttr(`${a.tool} · ${a.arg}\nOpen what ran and what came back`)}">`
      + `<span class="dot ${cls}"></span><span class="nm ${cls}">${esc(a.tool)}</span>`
      + `<span class="arg">${esc(a.arg)}</span>`
      + `<span class="lat"><span class="latbar ${running ? "run" : ""}" style="width:${w}%"></span><span class="ms">${ms}</span></span></div>`
      + (why ? `<div class="tl2f">${esc(why)}</div>` : "")
      + `</div>`;
  }).join("");
  return `<div class="tl2">${rows}</div>`;
}
