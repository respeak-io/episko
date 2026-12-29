// The project dashboard's markup: data in, string out, like every other *view module.
// ./dash owns the rules and ./dashboard owns the pane, the IPC and the events.

import { glyphIcon, icon } from "./svgicons";
import { barRow, basename, esc, escAttr, fmtDay, fmtDayLong, fmtSince, nameHue, relTime, tilde, uUsd2 } from "./format";
import { FILE_MANAGER, IS_MAC } from "./dom"; // constants, not DOM access: the *view rule allows it
import {
  syncState,
  type ProjectFacts, type ProjectTier, type RibbonDay, type SinceFacts, type SyncOp,
} from "./dash";
import {
  can, CHECK_GLYPH, checksTip, forgeLabel, hostSetup, rollupState, type PrChecks,
} from "./forge";
import type { Note, SharedNote } from "./notes";
import type { DiffStat, StatusFile, WorkingSet, WtHead } from "./types";
import { wpeekHtml } from "./inspectorview";
import { fileSetHtml } from "./patchview";
import type { ClaimAllow, ClaimPolicy, DispatchWhere } from "./claim";
import {
  ghOutdatedText, ghPickable, type GhAccount, type GhThread, type GhWho, type Holder, type KeptIssue, type WorkFilter,
  type WorkKind, type WorkTally,
} from "./ghwork";
import { type QueueFilter, type QueueFold, type QueueItem, type QueueRow } from "./queue";
import {
  anyDeletable, BRANCH_FILTERS, chosenCheckouts, filterCounts, filterRows, isDetached, localPicks, lockText,
  orderRows, remoteOf, remotePicks, syncText, trunkText, type BranchFilter, type BranchRow,
  type CheckoutRow, type MergedPrs, type ProtectCtx, type SweepResult,
} from "./branches";
import type { PickKind, PickState } from "./pick";

// The provenance mark on anything a model wrote. Just the word, no glyph: it has to be
// findable, not loud. The caller passes the whole label, since the inline mark needs a `·`
// before it and the cornered one does not.
const aiMark = (text: string, cls = "") =>
  `<span class="ai${cls ? " " + cls : ""}">${text}</span>`;
const AI_MARK = aiMark("ai", "ai-cnr"); // cornered, not inline: inline it read as part of the sentence

// ---------- skeletons ----------
// Each is drawn in the geometry of what replaces it, so the answer arriving is a
// substitution rather than a jump. The bars carry no text; ./dashboard marks the pane
// aria-busy. The shimmer (.db-sk) and spinner (.u-spin) are the usage screen's own.

// Exported: ./fleetview draws the same shimmer, and two copies of one style helper is how a
// screen ends up with a skeleton nothing else on the machine looks like.
export const sk = (w: string, h = 9) => `<i class="db-sk" style="width:${w};height:${h}px"></i>`;

// For the local reads and for the code host's half, which fires after the rest and needs one
// most: an absent Open work card reads as the host being broken rather than slow.
export function cardSkeleton(rows = 3): string {
  const body = ["78%", "62%", "88%", "70%"].slice(0, rows).map((w) =>
    `<div class="cr">${sk("13px", 13)}<span class="ti">${sk(w, 9)}</span>`
    + `<span class="rt">${sk("30px", 9)}</span></div>`).join("");
  return `<div class="ac sk"><div class="ac-h">${sk("58px", 8)}<span class="n">${sk("24px", 8)}</span></div>
    <div class="ac-b">${body}</div></div>`;
}

// ---------- what is running here ----------

// `data-sel` is deliberately not dash-prefixed: it belongs to main.ts's document dispatcher,
// so the click falls through this pane's own chain and lands on the session rail's handler.
export interface LiveRow {
  id: string; label: string; glyph: string; cls: string; ctx: string; branch: string;
  ext?: boolean;   // somebody else's terminal: Episko can show it and jump to it, not drive it
}

// `data-sel` is deliberately not dash-prefixed: it belongs to main.ts's document dispatcher,
// so the click falls through this pane's own chain and lands on the session rail's handler.
export function liveHereCard(live: LiveRow[]): string {
  // The one verb this section offers, and only when it has nothing else to say. Through a
  // helper named `act`, like every other surface, so test/dispatch.test.ts can see it.
  const act = (a: string, label: string, tip: string) =>
    `<button class="lh-new" data-dashact="${a}" data-tip="${escAttr(tip)}">${label}</button>`;
  if (!live.length) {
    return `<div class="asec"><div class="asec-h"><span class="label">Running here</span></div>
      <div class="lh-none"><span>Nothing running in this project.</span>
        ${act("launch", `${icon("plus")}Start a session`, "Pick the repo, a worktree, or a branch")}</div></div>`;
  }
  const rows = live.map((s) =>
    `<button class="srow${s.ext ? " ext" : ""}" data-sel="${escAttr(s.id)}"`
    + ` data-tip="${escAttr(s.ext ? `${s.label} · outside Episko${s.branch ? ` · ${s.branch}` : ""}` : s.branch ? `${s.label} · ${s.branch}` : s.label)}">`
    + `<span class="sglyph ${escAttr(s.cls)}">${glyphIcon(s.glyph)}</span>`
    + `<span class="sbranch">${esc(s.label)}</span>`
    + `<span class="sctx">${s.ext ? `<span class="tag">ext</span>` : esc(s.ctx)}</span></button>`).join("");
  return `<div class="asec"><div class="asec-h"><span class="label">Running here</span>
      <span class="tag warn">${live.length} live</span></div>
    <div class="ip-live">${rows}</div></div>`;
}

// ---------- the project's verbs ----------

export function verbTiles(): string {
  // One helper writes every data-dashact on this surface: test/dispatch.test.ts reads the verbs
  // off these calls, so an attribute spelled inline here would be invisible to it.
  const act = (a: string, ic: string, lb: string, tip: string) =>
    `<button class="vt" data-dashact="${a}" data-tip="${escAttr(tip)}">`
    + `<span class="vt-ic">${ic}</span><span class="vt-lb">${esc(lb)}</span></button>`;
  // `known`: whether `project_facts` has answered. Until it has, `tier` reads `none` and must
  // not be read alone, or a repo is offered the folder-only wording for its first frame.
  // No + here: the stage header's + Session already acts on this project, and two of the same
  // verb a hand's width apart is how the old twelve-row menu grew in the first place.
  return `<div class="vt-grid">
      ${act("terminal", icon("squareTerminal", "solo"), "Terminal", "Open a terminal here, with no Claude in it")}
      ${act("run", icon("playSolid", "solo"), "Run", "Run one of the scripts this project already ships")}
      ${act("history", icon("history", "solo"), "History", "Reopen a session you closed here")}
      ${act("folder", icon("folderOpen", "solo"), "Reveal", `Reveal the project folder in ${FILE_MANAGER}`)}
      ${act("copypath", icon("copy", "solo"), "Copy", "Copy the full path to the clipboard")}
    </div>`;
}

/** The column's foot: what this project is set up to run as. Each chip IS its own control. */
export function projectFoot(agent: string, gh: string, claims: boolean, ghPick: boolean, ghOld: string | null, overrides: number, host: string): string {
  const act = (a: string, inner: string, tip: string) =>
    `<button class="pfc pfc-b" data-dashact="${a}" data-tip="${escAttr(tip)}">${inner}</button>`;
  // Claims are the one fact here with no picker of its own: the preference is Settings', and the
  // project's `[claim]` table can veto it, so the chip explains rather than pretends to toggle.
  const claimTip = claims
    ? "Dispatching from here marks the issue as taken. Set in Settings; a project's [claim] table can veto it"
    : `Dispatching from here writes nothing to ${host}. Set in Settings; a project's [claim] table can veto it`;
  return `<div class="pfoot"><span class="label">Set up for</span>
    <div class="pfc-row">
      ${act("agent", esc(agent), `Runs ${agent} here · pick another for this project`)}
      ${gh && ghPick ? act("ghpick", `gh: ${esc(gh)}`, `Reads GitHub as ${gh} · pin another account to this project`)
        : gh ? `<span class="pfc mono" data-tip="${escAttr(`Reads GitHub as ${gh}`)}">gh: ${esc(gh)}</span>` : ""}
      ${ghOld ? oldGhChip(ghOld) : ""}
      <span class="pfc" data-tip="${escAttr(claimTip)}">${claims ? "claims on" : "claims off"}</span>
      ${act("prefs", `${icon("settings")}${overrides ? `${overrides} set here` : "settings"}`,
        overrides ? "This project's own settings: what it decides for itself, and what its team shares" : "Everything here follows Settings · decide anything for this project alone")}
    </div></div>`;
}

// ---------- since you were last here ----------

// A preference, not data, so the skeleton below draws the real picker rather than a bar.
// Value then label, on one baseline: "12 commits" reads as a sentence where a stacked caps
// label reads as a dashboard tile, and four of them fit a column this narrow.
// `v` and `d` are raw so a figure can carry markup — the em dash, a mark. Never user text.
const fig = (v: string, k: string, d = "") =>
  `<span class="sb-fig"><span class="v">${v}</span><span class="k">${esc(k)}</span>`
  + (d ? `<span class="d">${d}</span>` : "") + `</span>`;

const whoText = (authors: string[]): string => authors.length
  ? esc(authors.slice(0, 2).map((a) => a.split(/\s+/)[0]).join(", "))
    + (authors.length > 2 ? ` +${authors.length - 2}` : "")
  : `<span class="dim">—</span>`;

/** One day's already-generated sentence. The caller picks which; this only says how. */
export interface BandLine { key: string; when: number; commits: number; text: string; team: boolean; writing: boolean }

// A generated sentence is always marked: the mark is the only difference between a log and a
// claim. The shared line says whose day it is, since it is the project's and not yours.
function bandLine(l: BandLine): string {
  const cnr = l.team && !l.writing ? AI_MARK : ""; // floats right, so it leads the source order
  const inline = l.writing ? aiMark("· writing", "wr") : l.team ? "" : aiMark("· ai");
  // The day it is about, and the ribbon's own popover behind it: a sentence must say what it summarises.
  const tally = l.commits ? ` · ${l.commits} commit${l.commits === 1 ? "" : "s"}` : "";
  const day = `<button class="sb-day" data-dashday="${escAttr(l.key)}" data-tip="The commits this line is about">`
    + `${esc(fmtDayLong(l.when))}${tally}</button>`;
  return `<p class="sb-line"><span class="sb-tx">${cnr}`
    + (l.team ? `<span class="dim">shared · </span>` : "") + `${esc(l.text)}${inline}</span>${day}</p>`;
}

// The band's one door out, in both states. `history` is a verb `verbTiles` already offers, so
// the if-chain needs nothing new — but test/dispatch.test.ts reads this surface too.
const TRAIL = `<button class="aslink sb-trail" data-dashact="history"`
  + ` title="Every session and commit this project has had">Full trail ${icon("arrowUpRight", "solo")}</button>`;

// Thirty days of commits, one bar a day: a line between two counts invents the days in
// between (./format's `barRow` is the geometry). The ribbon is a repo's fact, so a plain
// folder gets none rather than a flat row of zeroes.
// The hoverable, clickable day is the full-height `.sb-b` column, never the bar inside it:
// a quiet day's bar is a 3px sliver and the quiet days are what the strip exists to show.
function ribbonHtml(ribbon: RibbonDay[], range: number, repo: boolean): string {
  if (!repo || ribbon.length < 2) return "";
  const bars = barRow(ribbon.map((d) => d.n), Math.min(7, ribbon.length));
  const cols = ribbon.map((d, i) => {
    const tip = `${fmtDay(d.when)} · ${d.n} commit${d.n === 1 ? "" : "s"}`;
    return `<button class="sb-b" data-dashday="${escAttr(d.key)}" data-tip="${escAttr(tip)}"`
      + ` aria-label="${escAttr(tip)}">`
      + `<i class="sb-bar ${bars[i].cls}" style="height:${bars[i].h}px"></i></button>`;
  }).join("");
  return `<div class="sb-rib"><div class="sb-bars">${cols}</div>
    <div class="sb-foot"><span class="sb-rl">${range} days · from ${esc(fmtDay(ribbon[0].when))}</span>
    ${TRAIL}</div></div>`;
}

// The window's number comes from `range`, never from `f.days`: `days` is the true age of the
// stamp and outruns the window whenever you were last here longer ago than the ribbon reaches.
export function sinceBand(
  f: SinceFacts, lines: BandLine[], ribbon: RibbonDay[], range: number,
  tier: ProjectTier, known: boolean, offer: number, team: { user: string; usd: number }[] = [], note: { text: string; signIn: boolean } | null = null,
): string {
  const repo = known && tier !== "none";
  // Four wordings, never interchangeable: no stamp at all, a stamp older than anything read,
  // a visit nothing has happened since, and a gap with something in it. The first three all
  // count the window (`f.window`), so none of them may be told as "since you were last here".
  const head = f.first ? "First look here"
    : f.window ? `In the last ${range} days`
    : "Since you were last here";
  // Never a repeat of the head: with the window named above, this slot carries the visit,
  // which is the fact that explains why the figures are the window's and not yours.
  const ago = f.first ? `${range} days`
    : f.capped ? `last here ${fmtSince(f.since)}`
    : f.quiet ? `nothing new since ${fmtSince(f.since)}`
    : `${fmtSince(f.since)} → now` + (f.days >= 1 ? ` · ${f.days} day${f.days === 1 ? "" : "s"}` : "");
  const plural = (n: number, one: string) => (n === 1 ? one : `${one}s`);
  const figs = (repo ? fig(String(f.commits), plural(f.commits, "commit")) : "")
    + fig(String(f.sessions), plural(f.sessions, "session"))
    + fig(f.spend > 0 ? esc(uUsd2(f.spend)) : `<span class="dim">—</span>`, team.length ? "your spend" : "spend")
    // With teammates on the sync server, the project's figure is everyone's, and says whose.
    + (team.length ? fig(esc(uUsd2(f.spend + team.reduce((n, t) => n + t.usd, 0))), "project spend",
      esc([...(f.spend > 0 ? [`you ${uUsd2(f.spend)}`] : []), ...team.map((t) => `${t.user} ${uUsd2(t.usd)}`)].join(" · "))) : "")
    + (repo ? fig(String(f.authors.length), plural(f.authors.length, "contributor"), whoText(f.authors)) : "");
  // Only when there is a gap with something in it: with no stamp, a stamp older than the
  // window, or nothing since the last visit, there is nothing left to catch up on.
  const read = f.window
    ? "" : `<button class="sb-read" data-dashseen title="Treat everything above as read">Mark read</button>`;
  return `<div class="sinceb">
    <div class="sb-h"><span class="t">${esc(head)}</span><span class="sb-ago">${esc(ago)}</span>${read}</div>
    <div class="sb-figs">${figs}</div>
    ${lines.map(bandLine).join("")}
    ${note ? `<p class="sb-line"><span class="sb-tx dim">${esc(note.text)}</span>${note.signIn ? `<button class="aslink" data-dashact="signin" data-tip="Types claude auth login into a shell. Pressing Enter is yours">Sign in</button>` : ""}</p>` : ""}
    ${ribbonHtml(ribbon, range, repo)}
    ${workLogOffer(offer)}</div>`;
}

// Substitution rather than a jump, so the figure count is the tier's, exactly as the band
// derives it. `tier` is optional only because the very first read has not answered yet.
export function bandSkeleton(tier: ProjectTier = "forge"): string {
  const bars = (tier === "none"
    ? [["48px", "62px"], ["62px", "38px"]]
    : [["52px", "44px"], ["48px", "62px"], ["62px", "38px"], ["58px", "54px"]])
    .map(([k, v]) => `<div class="sb-fig"><span class="k">${sk(k, 7)}</span>`
      + `<span class="v">${sk(v, 15)}</span><span class="d">${sk("40px", 7)}</span></div>`).join("");
  return `<div class="sinceb">
    <div class="sb-h"><span class="t">${sk("124px", 8)}</span></div>
    <div class="sb-figs">${bars}</div>
    <div class="sb-rib">${sk("100%", 26)}</div>
    <p class="db-skhint"><span class="u-spin"></span>Reading this project's history…</p></div>`;
}

// ---------- the aside ----------
// A card appears when it has something to say and is absent otherwise: an empty panel
// reads as breakage, not as an honest blank.


// `undefined` is a folder nothing has measured yet, and it must never read as clean: the
// map is only filled for folders in play. Live and dirty are both shown — they answer
// different questions, and a checkout can be either without the other.
function checkoutTag(g: DiffStat | null | undefined): string {
  if (g === undefined) return `<span class="tag" data-tip="Nobody has read this folder yet — not the same as clean">—</span>`;
  if (!g || !g.dirty) return `<span class="tag ok">clean</span>`;
  return `<span class="tag warn">${g.dirty} uncommitted</span>`;
}
// A row is a door only when there is something behind it; `.cr[data-dashwt]` is the cursor.
function checkoutRow(w: WtHead, live: number, g: DiffStat | null | undefined, main: boolean): string {
  const open = !!g && g.dirty > 0 ? ` data-dashwt="${esc(w.path)}"` : "";
  const tip = open ? `${tilde(w.path)} · click to review its uncommitted work` : tilde(w.path);
  return `<div class="cr"${open} data-tip="${escAttr(tip)}">`
    + `<span class="k">${icon(main ? "house" : "gitBranch", "solo")}</span>`
    + `<span class="ti mono">${esc(isDetached(w) ? `${basename(w.path)}/` : w.branch)}</span>`
    + `<span class="rt">${live ? `<span class="tag acc">${live} live</span>` : ""}${checkoutTag(g)}</span></div>`;
}


// ---------- the Repository card ----------
// The main checkout's git state and the verbs that act on it. It carries state because
// a row of buttons with no branch and no counts above them answers nothing.

/** The main checkout's last-known upstream state, behind the Repository card's verbs. */
export interface DashSync {
  branch: string;     // HEAD's branch; the only place this pane names it
  g: DiffStat | null; // as of the last fetch; null until the probe answers or if git can't read the folder
  busy: SyncOp | "";  // the op in flight; greys both verbs, since the lock is one per app
}

// ⇣ Pull's tooltip. Every wording says how fresh its numbers are, since nothing on this
// pane makes them live.
function pullSub(p: DashSync): string {
  if (p.busy === "pull") return "fetching, then fast-forwarding…";
  const g = p.g;
  const b = p.branch || "the main checkout";
  switch (syncState(g)) {
    case "no-upstream": return `${b} tracks no upstream`;
    case "diverged": return `diverged · ${g!.ahead} ahead, ${g!.behind} behind`;
    case "behind": return `${g!.behind} behind ${g!.upstream} at the last fetch`;
    // "level" alone would drop the one number the button beside it exists for.
    case "ahead": return `nothing to pull at the last fetch · ${g!.ahead} unpushed`;
    case "level": return `level with ${g!.upstream} at the last fetch`;
    default: return `fetch, then fast-forward ${b}`;
  }
}

// ⇡ Push's tooltip. Behind with nothing of our own is nothing to send (the backend runs
// no git); behind with our own commits is diverged, refused with a prefilled terminal.
function pushSub(p: DashSync): string {
  if (p.busy === "push") return "fetching, then pushing…";
  const g = p.g;
  const b = p.branch || "the main checkout";
  switch (syncState(g)) {
    case "no-upstream": return `${b} tracks no upstream`;
    case "diverged": return `diverged · ${g!.ahead} ahead, ${g!.behind} behind`;
    case "behind": return `nothing to push · ${g!.behind} behind ${g!.upstream}`;
    case "ahead": return `${g!.ahead} unpushed to ${g!.upstream} at the last fetch`;
    case "level": return "nothing to push at the last fetch";
    default: return `fetch, then push ${b}`;
  }
}

// ⇄ Switch's tooltip. A dirty tree is named because it turns the click into a terminal
// rather than a switch: git would carry uncommitted changes across, so Episko declines.
function switchSub(p: DashSync): string {
  const dirty = p.g && p.g.dirty > 0 ? p.g.dirty : 0;
  if (dirty) {
    return `${dirty} uncommitted file${dirty === 1 ? "" : "s"} here, so this hands you a terminal`;
  }
  return p.branch
    ? `on ${p.branch} · every worktree keeps its own`
    : "move the main checkout to another branch";
}

// Trims the branch's own name off the tracking ref (`main` on `origin/main` reads "origin");
// the header already says the branch. A differently named upstream stays in full.
function upName(g: DiffStat, branch: string): string {
  const u = g.upstream ?? "";
  const tail = `/${branch}`;
  return branch && u.endsWith(tail) ? u.slice(0, -tail.length) : u;
}

// States the position once; each button's tooltip says what it would do with it. The
// staleness is part of the sentence, not a footnote.
function syncLine(p: DashSync): string {
  if (p.busy) return p.busy === "pull" ? "fetching, then fast-forwarding…" : "fetching, then pushing…";
  const g = p.g;
  const up = g ? esc(upName(g, p.branch)) : "";
  const old = ` <span class="dim">as of the last fetch</span>`;
  // Uncommitted work is the Working set card's, directly above: this line is about the
  // remote, and `switchSub` still names the dirty-tree refusal on the button it refuses.
  const ah = `<span class="ah">↑${g?.ahead}</span>`, bh = `<span class="bh">↓${g?.behind}</span>`;
  switch (syncState(g)) {
    case "no-upstream": return `${esc(p.branch || "the main checkout")} tracks no upstream`;
    case "diverged": return `${ah} ${bh} diverged from ${up}${old}`;
    case "behind": return `${bh} behind ${up}${old}`;
    case "ahead": return `${ah} unpushed to ${up}${old}`;
    case "level": return `in sync with ${up}${old}`;
    // Not read yet, or not a repo: every verb fetches first, so this is unknown, not wrong.
    default: return `<span class="dim">not read yet · every verb here fetches first</span>`;
  }
}

const DASH_FILES_SHOWN = 5;   // the aside is a card, not a diff viewer; the rest is a click away

// What is uncommitted in the main checkout, and in which files: the peek every other host
// draws over ./patchview's rows, so a working set is spelled the same wherever it is asked
// about. Each row is a door onto that file. No `⤢` — this card's enlargement is the diff
// overlay, and `data-dashopen-view` must keep meaning one mechanism (`#dashOverlay`).
export function worksetCard(
  dir: string, title: string, g: WorkingSet | null | undefined, known: boolean,
): string {
  if (!known || !dir) return "";
  if (g === undefined) return cardSkeleton(2);   // in flight: pending is not clean
  if (!g || (!g.dirty && !g.stash)) return "";   // a card with nothing to say is absent, not empty
  const door = (f: StatusFile) =>
    ` data-diff="${escAttr(dir)}" data-difftitle="${escAttr(title)}" data-difffocus="${escAttr(f.path)}"`;
  // A clean tree with stashes still earns the card: it is the only way to them from here.
  const stash = g.stash
    ? `<button class="aslink" data-diff="${escAttr(dir)}" data-difftitle="${escAttr(title)}" data-difftab="stashes"`
      + ` title="The repo's stash, shared by every worktree">${g.stash} stash${g.stash === 1 ? "" : "es"}</button>`
    : "";
  if (!g.dirty) {
    return `<div class="ac"><div class="ac-h"><span class="t">Working set</span>`
      + `<span class="n" title="${escAttr(tilde(dir))}">${esc(title)} · clean</span>${stash}</div></div>`;
  }
  const body = `<div class="wsb">${wpeekHtml(dir, title, g)}`
    + `${fileSetHtml(g.entries, DASH_FILES_SHOWN, g.dirty, door)}</div>`;
  const n = g.dirty === 1 ? "1 file" : `${g.dirty} files`;
  // The review button is the card's enlargement, so it says what it opens rather than wearing
  // the bare enlarge icon every other card uses — this is the one people came here to click.
  return `<div class="ac"><div class="ac-h"><span class="t">Working set</span>`
    + `<span class="n" title="${escAttr(tilde(dir))}">${esc(title)} · uncommitted</span>`
    + `<button class="aslink" data-diff="${escAttr(dir)}" data-difftitle="${escAttr(title)}"`
    + ` title="Review every uncommitted change">Review ${esc(n)} ${icon("arrowUpRight", "solo")}</button>${stash}</div>`
    + `<div class="ac-b">${body}</div></div>`;
}

// `known` is `factsKnown`. Three states, never merged: unknown gets a skeleton, a folder
// that is no repo gets nothing (`missingCard` says why), a repo gets the card.
export function checkoutCard(
  sync: DashSync | null, known: boolean,
  heads: WtHead[], liveFor: (path: string) => number, statFor: (path: string) => DiffStat | null | undefined,
): string {
  if (!known) return cardSkeleton(2);
  if (!sync) return "";
  const busy = !!sync.busy;
  const gb = (a: string, label: string, tip: string, cls = "gitb", off = false) =>
    `<button class="${cls}" data-dashact="${a}"${off ? " disabled" : ""}`
    + ` data-tip="${escAttr(tip)}">${label}</button>`;
  // A dropdown, not a door into another dialog: every guard is behind the pick itself.
  const pick = `<button class="brpick" data-dashswitch aria-haspopup="listbox"`
    + ` data-tip="${escAttr(`Switch this checkout to another branch · ${switchSub(sync)}`)}"><span class="g">${icon("gitBranch", "solo")}</span>`
    + `<span class="v mono">${esc(sync.branch || "—")}</span><span class="c">${icon("chevronDown", "solo")}</span></button>`;
  // One checkout is not a list; the enlarge only earns its place once there are folders to compare.
  const many = heads.length > 1;
  const rows = many
    ? heads.map((w) => checkoutRow(w, liveFor(w.path), statFor(w.path), w.is_main)).join("")
    : "";
  return `<div class="asec"><div class="asec-h"><span class="label">Checkout</span>
      ${many ? `<span class="tag">${heads.length}</span>
        <button class="xb" data-dashopen-view="checkouts" aria-label="Every checkout" data-tip="Every checkout and every branch, in one table">${icon("arrowUpRight", "solo")}</button>` : ""}</div>
    ${pick}
    <p class="gsub">${syncLine(sync)}</p>
    <div class="gbts">
      ${gb("pull", `${icon("arrowDownToLine")}${sync.busy === "pull" ? "Pulling…" : "Pull"}`, pullSub(sync), "gitb", busy)}
      ${gb("push", `${icon("arrowUpFromLine")}${sync.busy === "push" ? "Pushing…" : "Push"}`, pushSub(sync), "gitb", busy)}
    </div>
    ${rows ? `<div class="cos">${rows}</div>` : ""}
    ${gb("cleanup", `${icon("gitBranch")}Branches &amp; cleanup…`, "merged, orphaned and remote-only branches", "aslink")}</div>`;
}

// ---------- the queue: one ranked list where four cards used to be ----------
// ./queue ranks; this only draws. Every row keeps the attributes the card it came from
// already had, so no probe here is new and the overlays still answer the same clicks.

const QFILTERS: { id: QueueFilter; label: string; tip: string }[] = [
  { id: "all", label: "All", tip: "Everything waiting on this project" },
  { id: "ci", label: "CI", tip: "Checks failing on the default branch" },
  { id: "iss", label: "Issues", tip: "Open issues only" },
  { id: "pr", label: "PRs", tip: "Open pull requests only" },
  { id: "deps", label: "Deps", tip: "Advisories, bot pull requests and out-of-date packages" },
  { id: "note", label: "Notes", tip: "Your notes and the ones committed to this repo" },
  { id: "quiet", label: "Quiet", tip: "Issues nothing has happened to in a while — a facet, so these are counted as issues too" },
];

// Which enlargement the ⤢ opens. "triage" has no chip of its own — a suggestion is open work
// carrying a reason — so its own ⤢ rides the rows that have one. "All" is not here: it has no
// board, so `enlarge` below picks one that can hold rows.
const QVIEW: Record<QueueFilter, string> = {
  all: "work", iss: "work", pr: "work", deps: "deps", note: "notes", quiet: "triage", ci: "maint",
};

function qrow(cls: string, attrs: string, lead: string, i: QueueItem, right: string, tip = ""): string {
  return `<div class="qrow ${cls}"${attrs} data-tip="${escAttr(tip || i.title)}">${lead}
    <span class="mid"><span class="ti">${esc(i.title)}</span>`
    + (i.sub ? `<span class="sub">${esc(i.sub)}</span>` : "") + `</span>
    <span class="rt">${right}</span></div>`;
}

// The row's SECOND verbs, collapsed until the row is under the pointer. ▶ is never in here:
// it is what the row is for, and a list whose one verb appears only on hover is a list you
// have to hunt across to see what you can do with.
const qacts = (html: string): string => (html ? `<span class="qacts">${html}</span>` : "");

/** What a row says about its code host: the name its verbs use, and the checks read so far. */
export interface HostRead { label: string; checks: ReadonlyMap<number, PrChecks> }

// Absent until the checks were read, and for good where nothing runs: neither is a state.
function checkMark(n: number, checks: ReadonlyMap<number, PrChecks>): string {
  const p = checks.get(n);
  const st = p ? rollupState(p.checks) : "none";
  if (!p || st === "none") return "";
  return `<span class="ckm ${st}" data-tip="${escAttr(checksTip(p))}">${glyphIcon(CHECK_GLYPH[st], "solo")}</span>`;
}

// A claimed row turns its ▶ into a ◍ in the same slot; a name in the row made the column
// ragged. The enlarged view says who and for how long.
function qWorkRow(i: QueueItem, reading: number | null, on: HostRead): string {
  const t = i.thread!;
  const h = i.held ?? null;
  const go = h
    ? `<button class="go held${h.stale ? " stale" : ""}" data-dashwork="${t.number}"
        data-tip="${escAttr(`${h.who}${h.mine ? " (you)" : ""} ${h.stale ? "claimed a while ago, probably stale" : "is on this"}. Start one anyway?`)}">${icon("userRoundCheck", "solo")}</button>`
    : `<button class="go" data-dashwork="${t.number}" data-tip="Start an agent on this">${icon("playSolid", "solo")}</button>`;
  // The row reads the thread HERE; the browser is the second verb, never the click.
  const web = `<button class="tb" data-dashurl="${escAttr(t.url)}" data-tip="Open it on ${escAttr(on.label)}">${icon("externalLink", "solo")}</button>`;
  const review = t.kind === "pr"
    ? `<button class="tb${t.review_requested ? " ask" : ""}" data-dashreview="${t.number}" data-tip="${t.review_requested ? "Your review was requested. " : ""}Review its changes here">${icon("files", "solo")}</button>` : "";
  const triage = i.triage
    ? `<button class="tb yes" data-dashclose="${t.number}" data-tip="Close it on ${escAttr(on.label)}, with a comment">${icon("check", "solo")}</button>`
      + `<button class="tb no" data-dashkeep="${t.number}" data-tip="Keep it, so nobody on the team is asked again">${icon("x", "solo")}</button>`
    : "";
  return qrow(`q-work${h ? " claimed" : ""}${t.number === reading ? " reading" : ""}`, ` data-dashissue="${t.number}"`,
    `<span class="k ${KIND(t)}${DRAFT(t)}">${KIND(t)} ${t.number}</span>`, i,
    checkMark(t.number, on.checks) + qacts(`${triage}${review}${web}`) + go, `${t.title} — read it here`);
}

// An advisory's whole row opens its page, as the Dependencies card's did. A bot PR cannot: its
// ▶ is nested, and `data-dashdepopen` is probed above everything, so the row would eat it.
function qDepsRow(i: QueueItem, on: HostRead): string {
  if (i.advisory) {
    return qrow("q-deps", ` data-dashdepopen="${escAttr(i.advisory.url)}"`,
      `<span class="k adv">adv</span>`, i, `<span class="age">${esc(i.advisory.ghsa)}</span>`,
      `${i.advisory.summary || i.advisory.ghsa} — open it on ${on.label}`);
  }
  if (i.pr) {
    return qrow("q-deps", "", `<span class="k pr">pr</span>`, i,
      `<span class="age">${esc(shortAge(i.pr.updatedAt))}</span>`
      + qacts(`<button class="tb" data-dashdepopen="${escAttr(i.pr.url)}" data-tip="Open this pull request on ${escAttr(on.label)}">${icon("externalLink", "solo")}</button>`)
      + `<button class="go" data-dashdeppr="${i.pr.number}" data-tip="Read it, then start an agent on it">${icon("playSolid", "solo")}</button>`);
  }
  // The row opens the table rather than ticking it: the overlay's tick attribute mutates a pick
  // set this card draws no tick for, so the state was invisible and a second click silently undid
  // the first. (Spelling that attribute here would also put it in dispatch.test's emitted set.)
  return qrow("q-deps", ` data-dashopen-view="deps"`, `<span class="k">pkg</span>`, i,
    "", `Open the Dependencies view, where this upgrade is briefed and dispatched`);
}

// A colleague's note is dispatchable but not editable here: this is a read of their file.
function qNoteRow(i: QueueItem): string {
  if (i.shared) {
    return qrow("q-note", "", `<span class="k">note</span>`, i,
      `<button class="nb" data-dashdispatchtext="${escAttr(i.shared.text)}" data-tip="Start an agent on this note">${icon("playSolid", "solo")}</button>`);
  }
  const n = i.note!;
  return qrow("q-note", ` data-dashnote="${escAttr(n.id)}"`, `<span class="k">note</span>`, i,
    `<span class="age">${esc(relTime(n.created))}</span>`
    + qacts(`<button class="nb" data-dashdrop="${escAttr(n.id)}" data-tip="Delete this note">${icon("x", "solo")}</button>`)
    + `<button class="nb" data-dashdispatch="${escAttr(n.id)}" data-tip="Start an agent on this note">${icon("playSolid", "solo")}</button>`);
}

// The whole row opens Maintenance, as an advisory's opens GitHub: its To do line carries the Fix,
// and the tab's first look re-reads a line that only the last check's snapshot knew.
function qCiRow(i: QueueItem): string {
  const past = !!i.ci && i.ci.asOf !== null;
  return qrow(`q-ci${past ? " past" : ""}`, ` data-dashtab="maint"`, `<span class="k">ci</span>`, i, "",
    past ? "Last known from an earlier check. Open Maintenance to check it again" : "Open Maintenance, where an agent can be started on it");
}

const qRow = (i: QueueItem, reading: number | null, on: HostRead): string =>
  i.kind === "work" ? qWorkRow(i, reading, on) : i.kind === "deps" ? qDepsRow(i, on) : i.kind === "ci" ? qCiRow(i) : qNoteRow(i);

// The whole row toggles, so the chevron says the state rather than being a second control
// beside it. An open fold keeps its head: that head is how you close it again.
function qFoldRow(f: QueueFold): string {
  const lead = f.items[0].pr ? `<span class="k pr">pr</span>` : `<span class="k">pkg</span>`;
  return `<div class="qrow qfold${f.open ? " open" : ""}" data-dashqfold="${escAttr(f.key)}"
    role="button" aria-expanded="${f.open}"
    data-tip="${escAttr(f.open ? "Fold these back into one row" : `Show all ${f.items.length}`)}">${lead}
    <span class="mid"><span class="ti">${esc(f.title)}</span><span class="sub">${esc(f.sub)}</span></span>
    <span class="rt"><span class="qchev">${icon(f.open ? "chevronUp" : "chevronDown", "solo")}</span></span></div>`;
}

// One box for an open fold's rows, so the indent and the rule down their left are one rule
// rather than a class every child has to remember to carry.
const drawRow = (r: QueueRow, reading: number | null, on: HostRead): string =>
  r.kind === "item" ? qRow(r.item, reading, on)
  : qFoldRow(r.fold) + (r.fold.open ? `<div class="qkids">${r.fold.items.map((i) => qRow(i, reading, on)).join("")}</div>` : "");

export function queueCard(
  rows: QueueRow[], tally: Record<QueueFilter, number>, filter: QueueFilter, query: string,
  ghKnown: boolean, depKnown: boolean, reading: number | null, on: HostRead,
): string {
  // A count of nought is not a filter worth arming: the chip stays, greyed, so the list's
  // shape is still readable — "no PRs open" is an answer.
  // CI is drawn only while it holds a row: a red default branch is rare, and a greyed chip on
  // every project would teach the eye to skip it.
  const chips = QFILTERS.filter((c) => c.id !== "ci" || tally.ci || filter === "ci").map((c) => {
    const off = c.id !== "all" && !tally[c.id];
    return `<button class="qchip${c.id === filter ? " on" : ""}${c.id === "quiet" ? " facet" : ""}`
      + `${off ? " off" : ""}"${off ? ` aria-disabled="true"` : ""} data-dashqfilter="${c.id}"`
      + ` data-tip="${escAttr(off ? `Nothing here: ${c.tip.toLowerCase()}` : c.tip)}">`
      + `${esc(c.label)} ${tally[c.id]}</button>`;
  }).join("");
  // "All" spans every kind, so its ⤢ opens one that can hold a row: a project with no host
  // has an Open work board that can never fill. A half still in flight keeps its place.
  const enlarge = filter !== "all" ? QVIEW[filter]
    : tally.iss + tally.pr || !ghKnown ? "work"
    : tally.deps || !depKnown ? "deps"
    : "notes";
  // The notes are local and never wait for the network, so the half that has answered is drawn
  // and only the half still in flight is a skeleton.
  const waiting = (!ghKnown && filter !== "deps" && filter !== "note")
    || (!depKnown && filter !== "iss" && filter !== "note");
  // Every row, because the column is a scroller with a sticky head and a pinned foot: a cap
  // plus "…and 14 more" made a list that ended in an apology where there was room to read.
  const html = rows.map((r) => drawRow(r, reading, on)).join("") + (waiting ? cardSkeleton(2) : "");
  // A search that matches nothing says so against the words you typed; the empty queue
  // says the other thing, and the two must not be one sentence.
  const body = html
    || (query
      ? `<div class="ac-empty">Nothing here matches <b>${esc(query)}</b>.</div>`
      : `<div class="ac-empty">Nothing open, nothing out of date, nothing jotted.</div>`);
  // The head stays on screen while the list scrolls under it: the search and the chips are
  // how you get back out of a narrowed list.
  return `<div class="qsec"><div class="qhead"><div class="asec-h"><span class="label">What&#39;s next</span>
      <button class="aslink" ${enlarge === "maint" ? `data-dashtab="maint"` : `data-dashopen-view="${enlarge}"`}
        data-tip="${escAttr(`Open ${QLABEL[enlarge] ?? "all of it"} in full`)}">${esc(QLABEL[enlarge] ?? "All")} ${icon("arrowUpRight", "solo")}</button></div>
    <div class="qfind"><input class="qq" id="dashQ" type="search" spellcheck="false" autocomplete="off"
      placeholder="Search what&#39;s next…" aria-label="Search what's next"
      data-tip="Narrow the list: a number, a package, a word in a title" value="${escAttr(query)}" />`
    + (query ? `<button class="qqx" data-dashqclear data-tip="Clear the search">${icon("x", "solo")}</button>` : "")
    + `</div>
    <div class="qchips">${chips}</div></div>
    <div class="qlist">${body}</div></div>`;
}

const QLABEL: Record<string, string> = {
  work: "Open work", deps: "Dependencies", notes: "Notes", triage: "Triage", maint: "Maintenance",
};

// The one-time offer to start a shared work log, under the sentences it talks about.
// Absent once the project has a digest: from then on every closed day is contributed
// automatically. `n` counts the project's lines, the only ones that go in.
export function workLogOffer(n: number): string {
  if (!n) return "";
  return `<div class="miss db-share"><span class="t">Not written down anywhere</span>
    <p>Episko has read ${n === 1 ? "one day" : `${n} days`} of this project's history and can keep the
       result in <code>.episko/digest.md</code>. Committed, everyone who pulls gets the same account of
       what the project did, instead of re-deriving, and paying for, their own.</p>
    <p>Only the commits and pull requests go in. Your own sessions and spend stay on this machine.</p>
    <button class="act" data-dashworklog>${icon("arrowUpFromLine")}Start the work log</button>
    <button class="act ghost" data-dashworklogno>Don't offer this</button></div>`;
}

// The way to Settings › Code hosts, with this project's host filled in; nothing where none can be set up.
const setupButton = (f: ProjectFacts | null, label: string): string => f?.problem || hostSetup(f)
  ? `<button class="act" data-dashsetup data-tip="Its address and a token, in Settings › Code hosts">${icon("settings")}${esc(label)}</button>` : "";

/** What a board that did answer is missing: rows a page never brought, or checks nobody could read. */
export const boardNote = (label: string, problems: readonly string[]): string => problems.length
  ? `<div class="miss"><span class="t">${esc(label)} answered in part</span>${problems.map((p) => `<p>${esc(p)}</p>`).join("")}</div>` : "";

// What this folder can't do, said once, in place of the cards it replaces.
export function missingCard(tier: ProjectTier, f: ProjectFacts | null): string {
  if (tier === "forge") return "";
  if (tier === "git") {
    const why = f?.problem ? esc(f.problem) : f?.host
      ? `Episko knows no code host at <code>${esc(f.host)}</code>, where this project's origin is.
         If it runs Forgejo or Gitea, set it up and they appear here.`
      : "This project has no remote at all.";
    return `<div class="miss"><span class="t">${f?.problem ? "Code host not settled" : f?.host ? "No code host set up" : "No code host"}</span>
      <p>Issues, pull requests, checks and claims need one. ${why}</p>
      ${setupButton(f, f?.problem ? "Open Code hosts" : "Set it up")}
      <p><b>Sharing still works.</b> <code>.episko/</code> is committed like any other file, so the
         work log reaches whoever pulls. A code host was never what made it shared.</p></div>`;
  }
  return `<div class="miss"><span class="t">Not a repository</span>
    <p>The timeline is still real: sessions and spend come from Claude's own transcripts, which never
       needed git. What's missing is the commit half: no checkouts, no contributors, no work log.</p>
    <p>Notes stay on this machine: there is nothing to commit <code>.episko/</code> into.</p></div>`;
}

// ---------- the enlarge overlay ----------
// One component, N contents. It covers the dashboard rather than replacing it; Esc steps
// out one layer, as in the commit graph's message overlay.

export function overlayHtml(title: string, sub: string, body: string, foot: string): string {
  return `<div class="ovl-h"><span class="t">${esc(title)}</span><span class="s">${esc(sub)}</span>
      <span class="rt"><button class="act" data-dashclose-view data-tip="Close this view (Esc)">${icon("x", "solo")}<span class="txt"> Close</span></button></span></div>
    <div class="ovl-b">${body}</div>
    ${foot ? `<div class="ovl-f">${foot}</div>` : ""}`;
}

// ---------- the selection controls every tick-box table shares ----------
// Four tables tick rows (Branches, Checkouts, Advisories, Out of date). They had three
// different answers to "select everything" in two different places, and shift-click in
// exactly one of them. ./pick owns the rule; these two draw it, and `kind` is what routes
// a click back to the right table.

export const PICK_MARK: Record<PickState, string> = { none: "", some: "–", all: icon("check", "solo") };

/** The tri-state tick in a table header's own tick column: the select-all, where the ticks are. */
export function pickHead(kind: PickKind, st: PickState): string {
  const title = st === "all" ? "Clear every row shown" : "Tick every row shown";
  return `<span class="ck"><span class="brck pk ${st}" role="checkbox" aria-checked="${st === "all"}"
    data-dashpickall="${escAttr(kind)}" title="${escAttr(title)}">${PICK_MARK[st]}</span></span>`;
}

/** The same verbs spelled out, in the action bar where the count and the verb already are. */
export function pickButtons(kind: PickKind): string {
  return `<button class="act" data-dashpickall="${escAttr(kind)}" title="Tick every row shown">All</button>`
    + `<button class="act" data-dashpicknone="${escAttr(kind)}">None</button>`;
}

// ---------- Branches & checkouts ----------
// One overlay, two tabs, one row per thing. The rules are ./branches; this only draws them.
// A branch lives in one row wherever its refs are, and the scope toggles in the action bar
// say where a delete lands — never which rows may be ticked, or a repo whose work all sits
// on the remote would open with every row inert.

export interface CleanReport {
  wts: { label: string; ok: boolean; note: string }[];
  local: SweepResult | null;
  remote: { swept: SweepResult; remote: string } | null;
  summary: string;
}

export interface RowProg { st: "queued" | "working" | "done" | "failed"; note?: string }

// The row's last cell while a delete runs: where this one is, in place of the hover buttons.
function progMark(p: RowProg): string {
  const [glyph, title] = p.st === "working" ? [`<span class="u-spin"></span>`, "deleting…"]
    : p.st === "done" ? [icon("check", "solo"), "deleted"]
    : p.st === "failed" ? [icon("x", "solo"), p.note || "kept"]
    : [icon("dot", "solo"), "waiting its turn"];
  return `<span class="prog ${p.st}" title="${esc(title)}">${glyph}</span>`;
}

// "Deleting 4 of 13…": the row in hand, counting the ones that finished either way.
function busyLabel(prog: ReadonlyMap<string, RowProg>, verb: string): string {
  const all = [...prog.values()];
  if (!all.length) return "Working…";
  const ended = all.filter((p) => p.st === "done" || p.st === "failed").length;
  return `${verb} ${Math.min(ended + 1, all.length)} of ${all.length}…`;
}

export interface BranchesView {
  tab: "branches" | "checkouts";
  root: string;     // the project's own folder
  project: string;  // and what the rail calls it; both only so a row can name its menu's target
  rows: BranchRow[];
  checkouts: CheckoutRow[];
  picked: ReadonlySet<string>;
  cpicked: ReadonlySet<string>;
  filter: BranchFilter;
  query: string;
  now: number;
  untouchedDays: number; // the project's stale_branch_days, which the Untouched chip measures by
  trunk: string;
  remoteName: string;
  protect: ProtectCtx;
  prs: MergedPrs | null;
  prsLoading: boolean;
  busy: boolean;
  // A delete's progress per row (branch name, or checkout path); empty when nothing runs.
  prog: ReadonlyMap<string, RowProg>;
  loading: boolean;
  result: CleanReport | null;
  // What the header tick shows for each tab; ./pick decides, this only draws it.
  headState: PickState;
  coHeadState: PickState;
}

const brHead = (st: PickState) => `<div class="dbbr-hd">${pickHead("branches", st)}<span>Branch</span><span>Where</span>`
  + `<span>Why it's here</span><span>Vs the trunk</span><span>Author</span>`
  + `<span>Last commit</span><span></span></div>`;

export function branchesOverlay(o: BranchesView): string {
  if (o.result) return overlayHtml("Cleaned up", esc(o.result.summary), cleanResultHtml(o.result), "");
  const tabs = `<div class="bvtabs">`
    + tab("branches", "Branches", o.loading ? "" : String(o.rows.length), o.tab)
    + tab("checkouts", "Checkouts", o.loading ? "" : String(o.checkouts.length), o.tab)
    + `<span class="sp"></span>`
    + (o.loading ? "" : `<button class="bk-cmp bk-ask" data-dashbrask title="Start an agent here with what this view knows, prefilled&#10;It proposes a plan and waits before it changes anything">${icon("sparkle")}Ask an agent to tidy up</button>`)
    + (o.tab === "branches"
      ? `<input class="bvq" id="dashBrQ" spellcheck="false" autocomplete="off" placeholder="Filter branches…"`
        + ` aria-label="Filter branches" value="${escAttr(o.query)}" />`
        + `<button class="bk-cmp" data-dashbrtrunk title="Every row is measured against this&#10;Click to compare against another">vs ${esc(o.trunk || "nothing")}</button>`
      : "")
    + `</div>`;
  const body = o.tab === "checkouts" ? checkoutsBody(o) : branchesBody(o);
  return overlayHtml("Branches", subFor(o), tabs + body, "");
}

const subFor = (o: BranchesView) => o.loading ? "reading the repo…"
  : o.tab === "checkouts" ? `${o.checkouts.length} checkout${o.checkouts.length === 1 ? "" : "s"}`
  : `${o.rows.filter((r) => r.hasLocal).length} local · ${o.rows.filter((r) => r.hasRemote).length} on a remote`;

const tab = (id: string, label: string, n: string, on: string) =>
  `<button class="bvtab${id === on ? " on" : ""}" data-dashbrtab="${id}">${label}`
  + (n ? `<span class="n">${esc(n)}</span>` : "") + `</button>`;

const readOn = (label: string) => `<button class="aslink" data-dashbrreadon>${label}</button>`;

function branchesBody(o: BranchesView): string {
  if (o.loading) return brHead("none") + skeletonRows();
  const gh = o.prsLoading ? `<div class="dbbr-note">Reading merged pull requests…</div>`
    : o.prs && !o.prs.available
      ? `<div class="dbbr-note warn">No pull-request data: ${esc(o.prs.reason || "the code host did not answer")}. `
        + `A squash-merged branch is contained in nothing, so without this it can't be identified and isn't offered. ${readOn("Try again")}</div>`
      : o.prs?.reason
        ? `<div class="dbbr-note warn">Not every merged pull request was read: ${esc(o.prs.reason)}. `
          + `A squash-merged branch whose pull request is missing isn't offered. ${readOn("Read on")}</div>`
        : "";
  // A file that does not parse protects nothing, and silence would read as "nothing is
  // protected here" — the `prs.available` rule, one list along.
  const lock = o.protect.readable ? "" : `<div class="dbbr-note warn">`
    + `<b>.episko/episko.toml</b> could not be parsed, so no branch here is protected. `
    + `Fix the file and reopen this view.</div>`;
  const counts = filterCounts(o.rows, o.now, o.untouchedDays);
  const chips = `<div class="bvchips">`
    + BRANCH_FILTERS.map((f) => `<button class="bvchip${f.id === o.filter ? " on" : ""}" data-dashbrfilter="${f.id}"`
      + (f.id === "untouched" ? ` title="Only on this machine, no commit in ${o.untouchedDays} days"` : "") + `>`
      + `${esc(f.label)}<span class="n">${counts[f.id]}</span></button>`).join("")
    + `</div>`;
  const shown = orderRows(filterRows(o.rows, o.filter, o.query, o.now, o.untouchedDays));
  const list = shown.length
    ? brHead(o.headState) + shown.map((r) => branchRow(r, o)).join("")
    : `<div class="ac-empty">${o.rows.length ? "No branch matches that." : "No branches here yet."}</div>`;
  return gh + lock + chips + list + actionBar(o);
}

// A row is one branch. The Where cell is the whole reason there is one row and not two: each
// half says whether it exists, whether it may go, and — once ticked — whether it is going.
function branchRow(r: BranchRow, o: BranchesView): string {
  const on = o.picked.has(r.name);
  const off = !anyDeletable(r);
  const b = r.br;
  const tag = r.pr ? `<span class="tag ok" title="${esc(r.pr.title)}">#${r.pr.number} merged</span>`
    : b.gone ? `<span class="tag">gone</span>`
    : b.merged ? `<span class="tag ok">merged</span>`
    : "";
  // The refusal is only worth a column when nothing at all can go; otherwise the Where cell
  // carries it per half, where the answer actually differs.
  // A lock is something someone decided, so it is a tag rather than the warn-coloured
  // refusal every other blocked row carries; the evidence tag still rides beside it.
  const lockTag = r.lock
    ? `<span class="tag lock" title="${esc(lockText(r.lock))} — right-click the row to change it">${icon("lock")}protected</span>`
    : "";
  const why = r.lock ? lockTag + tag
    : off
    ? `<span class="warn">${esc(r.local.block || r.remote.block || "nothing says it has landed")}</span>`
    : tag
      + (r.wt ? `<span class="tag" title="Its checkout at ${esc(r.wt.path)} is removed with it">${icon("gitBranch")}${esc(basename(r.wt.path))}/</span>` : "")
      // `-D` rather than "forced": it is the command the row earns, and it is two characters
      // wide beside an evidence tag that already fills the column.
      + (r.local.force ? `<span class="tag warn" title="Its pull request merged, so a squash is why git branch -d refuses it and this one needs -D">-D</span>` : "");
  // The whole row is the target; the box is inside it and carries the same attribute, so
  // `closest` answers the same name whichever half of the row the pointer landed on.
  const p = o.prog.get(r.name);
  return `<div class="dbbr${off ? " off" : ""}${on ? " on" : ""}${p ? ` p-${p.st}` : ""}" data-dashbr="${escAttr(r.name)}">
    <span class="ck"><span class="brck${on ? " on" : ""}" role="checkbox"
      aria-checked="${on}" aria-disabled="${off}"
      title="${esc(off ? (r.local.block || r.remote.block) : "Pick this branch")}"></span></span>
    <span class="bn mono" title="${esc(syncText(b))}">${b.current ? icon("house") : ""}${esc(r.name)}</span>
    <span class="wh">${whereCell(r, on)}</span>
    <span class="why">${why}</span>
    <span class="st mono" title="${esc(b.base ? `versus ${b.base}` : "no trunk to compare against")}">${esc(trunkText(b))}</span>
    <span class="au mono">${esc(b.author)}</span>
    <span class="ag mono">${esc(b.rel)}</span>
    <span class="ra">${p ? progMark(p) : `<button class="act" data-dashbrsw="${esc(r.name)}"
      title="Switch ${esc(basename(o.root))}/ — the project's own folder — to ${esc(r.name)}">${icon("arrowLeftRight", "solo")}</button><button class="act"
      data-dashbrmenu="${escAttr(r.name)}" title="Start a session, protect it, more…">${icon("ellipsis", "solo")}</button>`}</span>
  </div>`;
}

function whereCell(r: BranchRow, on: boolean): string {
  const half = (label: string, sc: { ok: boolean; block: string }) => {
    const going = on && sc.ok;
    const title = sc.block || (sc.ok ? "deletable" : "");
    return `<span class="hf${sc.ok ? "" : " no"}${going ? " go" : ""}" title="${esc(title)}">${esc(label)}</span>`;
  };
  const out: string[] = [];
  if (r.hasLocal) out.push(half("local", r.local));
  if (r.hasRemote) out.push(half(remoteOf(r.br) || "remote", r.remote));
  if (!out.length) out.push(`<span class="hf no" title="its remote branch was deleted">local</span>`);
  return out.join("");
}

// What is ticked and the two deletes it can take. Where a delete lands is the button, not
// a switch beside it: a switch left off made a ticked remote-only row delete nothing.
function actionBar(o: BranchesView): string {
  const nLocal = localPicks(o.rows, o.picked).length;
  const nRemote = remotePicks(o.rows, o.picked).length;
  const picked = o.rows.filter((r) => o.picked.has(r.name)).length;
  const remote = esc(o.remoteName);
  const hint = picked && !nLocal && !nRemote ? `<span class="hint">nothing ticked can be deleted</span>` : "";
  const busy = o.busy ? busyLabel(o.prog, "Deleting") : "";
  const here = busy || (nLocal ? `Delete ${nLocal} here` : "Delete here");
  const both = busy || (nRemote ? `Delete ${nLocal ? `${nLocal} here + ` : ""}${nRemote} on ${remote}` : `Delete on ${remote}`);
  const note = `<div class="note"><b>Delete here</b> runs git's safe delete on local refs only; what it refuses is kept `
    + `and listed with git's own words. <span class="warn">On ${remote} runs <b>git push ${remote} --delete</b>, which `
    + `removes the branch for everyone.</span> Only branches contained in ${esc(o.trunk || "the trunk")} or whose pull `
    + `request merged are offered there, and each comes back with its sha so it can be restored.</div>`;
  return `<div class="bvbar${picked ? " on" : ""}">
    <span class="sel">${picked} selected</span>${hint}<span class="sp"></span>
    ${pickButtons("branches")}
    <button class="brgo" data-dashbrrun="local"${nLocal && !o.busy ? "" : " disabled"}>${here}</button>
    <button class="brgo share" data-dashbrrun="both"${nRemote && !o.busy ? "" : " disabled"}>${both}</button>
    ${note}
  </div>`;
}

// The folder as the rail names it: a worktree lives two levels down a path nobody reads,
// and the whole thing truncated from the left says only which drive it is on.
const twoDeep = (p: string) => p.split(/[/\\]/).filter(Boolean).slice(-2).join("/") + "/";

const coHead = (st: PickState) => `<div class="dbwt-hd">${pickHead("checkouts", st)}<span>Branch</span><span>Folder</span>`
  + `<span>State</span><span>Sessions</span><span></span></div>`;

// The checkouts half: the same table keyed by folder, for the rows a branch cannot carry.
function checkoutsBody(o: BranchesView): string {
  if (o.loading) return coHead("none") + skeletonRows();
  if (!o.checkouts.length) return `<div class="ac-empty">No checkouts here.</div>`;
  const rows = o.checkouts.map((c) => {
    const on = o.cpicked.has(c.wt.path);
    const p = o.prog.get(c.wt.path);
    // `data-wt` and its four companions are ./projmenu's contract for the checkout cluster menu: the
    // row a checkout has here is the same checkout the rail's header opens a menu on.
    const menu = `data-wt="${escAttr(c.wt.path)}" data-root="${escAttr(o.root)}" `
      + `data-proj="${escAttr(o.project)}" data-branch="${escAttr(c.wt.branch)}"`
      + (c.wt.is_main ? ` data-main="1"` : "");
    return `<div class="dbwt${c.ok ? "" : " off"}${on ? " on" : ""}${p ? ` p-${p.st}` : ""}" data-dashco="${escAttr(c.wt.path)}" ${menu}>
      <span class="ck"><span class="brck${on ? " on" : ""}" role="checkbox"
        aria-checked="${on}" aria-disabled="${!c.ok}"
        title="${esc(c.block || "Pick this checkout")}"></span></span>
      <span class="bn mono">${icon(c.wt.is_main ? "house" : "gitBranch")}${esc(c.name)}</span>
      <span class="pt mono" title="${esc(c.wt.path)}">${esc(twoDeep(c.wt.path))}</span>
      <span class="tags">${c.wt.dirty && c.wt.exists && !c.wt.is_main
        ? `<span class="warn lnk" data-dashwt="${escAttr(c.wt.path)}" title="Review its uncommitted work">${esc(c.block)}</span>`
        : c.block ? `<span class="warn">${esc(c.block)}</span>` : `<span class="dim">${esc(c.note)}</span>`}</span>
      <span class="tags">${c.live ? `<span class="tag acc">${c.live} live</span>` : ""}</span>
      <span class="acts">${p ? progMark(p) : `<button class="act" data-dashwtadd="${escAttr(c.wt.path)}" title="New session here">${icon("plus", "solo")}</button>
        <button class="act" data-dashwtterm="${escAttr(c.wt.path)}" title="Open a terminal here">${icon("squareTerminal", "solo")}</button>`}</span>
    </div>`;
  }).join("");
  const n = chosenCheckouts(o.checkouts, o.cpicked).length;
  const bar = `<div class="dbbr-note">Removing a checkout takes its folder and, when the branch is fully `
    + `merged, the branch with it. A folder git records but disk has lost is only unregistered — nothing is lost.</div>`
    + `<div class="bvbar${n ? " on" : ""}"><span class="sel">${n} selected</span>
      <span class="sp"></span>
      ${pickButtons("checkouts")}
      <button class="brgo" data-dashcorun${n && !o.busy ? "" : " disabled"}>
        ${o.busy ? busyLabel(o.prog, "Removing") : n ? `Remove ${n} checkout${n === 1 ? "" : "s"}` : "Remove"}</button></div>`;
  return coHead(o.coHeadState) + rows + bar;
}

const skeletonRows = () => [72, 54, 63, 48].map((w) =>
  `<div class="dbbr sk"><span></span><span>${sk(`${w}%`, 9)}</span><span>${sk("60%", 8)}</span>`
  + `<span>${sk("70%", 8)}</span><span>${sk("50%", 8)}</span><span>${sk("60%", 8)}</span>`
  + `<span>${sk("40%", 8)}</span><span></span></div>`).join("");

function cleanResultHtml(r: CleanReport): string {
  const line = (n: string, right: string, title = "") =>
    `<div class="dbbr res"${title ? ` title="${esc(title)}"` : ""}><span class="bn mono">${esc(n)}</span>`
    + `<span class="rr mono">${right}</span></div>`;
  const swept = (s: SweepResult, remote: string) => `${s.deleted.length
      ? `<div class="bk"><div class="bk-h"><span class="t">Deleted${remote ? ` on ${esc(remote)}` : ""}</span>
          <span class="n">${remote
            ? `git push ${esc(remote)} &lt;sha&gt;:refs/heads/&lt;name&gt; restores one`
            : `git branch &lt;name&gt; &lt;sha&gt; puts one back`}</span></div>`
        + s.deleted.map((d) => line(d.branch, `<span class="sha">${esc(d.sha)}</span>${d.forced ? ` <span class="warn">forced</span>` : ""}`)).join("")
        + `</div>` : ""}
    ${s.kept.length ? `<div class="bk"><div class="bk-h"><span class="t">Kept${remote ? ` on ${esc(remote)}` : ""}</span></div>`
        + s.kept.map((k) => line(k.branch, `<span class="warn">${esc(k.reason)}</span>`, `${k.branch}: ${k.reason}`)).join("")
        + `</div>` : ""}`;
  return `${r.wts.length ? `<div class="bk"><div class="bk-h"><span class="t">Checkouts</span></div>`
      + r.wts.map((w) => line(`${w.label}/`, w.ok ? `<span class="ok">removed</span>` : `<span class="warn">${esc(w.note)}</span>`)).join("")
      + `</div>` : ""}
    ${r.local ? swept(r.local, "") : ""}
    ${r.remote ? swept(r.remote.swept, r.remote.remote) : ""}
    <div class="dbbr-act">
      ${r.local?.suggest ? `<button class="act" data-dashbrterm>Open a terminal with <b>-D</b> ready</button>` : ""}
      <button class="brgo" data-dashbrdone>Done</button></div>`;
}

export function notesOverlay(
  notes: Note[], shared: SharedNote[], sharedIds: Set<string>, canShare: boolean,
): string {
  const mine = notes.length
    ? `<div class="ncol">${notes.map((n) => `<div class="ncard" data-dashnote="${esc(n.id)}">
        <span class="tx">${esc(n.text)}</span>
        <span class="mt"><span>${esc(relTime(n.created))}</span></span>
        <span class="bar"><button class="act" data-dashdispatch="${esc(n.id)}">${icon("playSolid")}Start an agent</button>
          <button class="act" data-dashdrop="${esc(n.id)}">${icon("x", "solo")}</button>
          ${canShare ? `<span class="dsw${sharedIds.has(n.id) ? " on" : ""}" data-dashshare="${esc(n.id)}"
            title="Write this into .episko/notes.toml so the team can read it"><i></i>shared</span>` : ""}
        </span></div>`).join("")}</div>`
    : `<div class="ac-empty">Nothing queued yet.</div>`;
  // A colleague's note is dispatchable but not editable here: this is a read of their file.
  const theirs = shared.length
    ? `<div class="bk"><div class="bk-h"><span class="t">From the repo</span><span class="n">${shared.length}</span></div>
        <div class="ncol">${shared.map((n) => `<div class="ncard">
          <span class="tx">${esc(n.text)}</span>
          <span class="mt"><span class="clm">${icon("userRoundCheck")}${esc(n.who || "someone")}</span><span>${esc(n.at)}</span></span>
          <span class="bar"><button class="act" data-dashdispatchtext="${esc(n.text)}">${icon("playSolid")}Start an agent</button></span>
        </div>`).join("")}</div></div>`
    : "";
  const body = `<div class="bk"><div class="bk-h"><span class="t">Yours</span><span class="n">${notes.length}</span></div>${mine}</div>${theirs}`;
  return overlayHtml("Notes", `${notes.length} yours · ${shared.length} from the repo`, body,
    canShare
      ? `A note is yours alone until you flip <b>shared</b>, which writes it to <code>.episko/notes.toml</code>: committable, and readable by a colleague who never opens Episko. Flipping it back removes it from the file.`
      : `Notes stay on this machine. There is no repository to commit them into.`);
}

// ---------- the code host's half ----------
// Issues and pull requests in one list; a kind chip separates them more cheaply than a heading.

const KIND = (t: GhThread) => (t.kind === "pr" ? "pr" : "iss");
// GitHub's own mark for a draft is a dashed outline; the chip wears it wherever a PR is listed.
export const DRAFT = (t: GhThread): string => (t.kind === "pr" && t.draft ? " draft" : "");

export function shortAge(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const m = Math.max(0, Date.now() - t) / 60_000;
  if (m < 60) return `${Math.round(m)}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  const d = Math.round(m / 1440);
  return d < 14 ? `${d}d` : `${Math.round(d / 7)}w`;
}

// The host unreachable, logged out, or signed in as the wrong account: one quiet row, never
// an error dialog. The account picker is offered here because here is where you find out;
// it is absent for anybody with one account, where it could not change the answer.
export function ghUnavailable(reason: string, f: ProjectFacts | null, accounts: GhAccount[], who: GhWho, ghOld: string | null): string {
  const picks = can(f?.forge, "accounts");
  const t = ghOld && picks ? ghOutdatedText(ghOld, IS_MAC) : null;
  const old = t ? `<p>${esc(t.why)} Update with <code>${esc(t.how)}</code> and reopen the dashboard.</p>` : "";
  return `<div class="miss"><span class="t">${esc(forgeLabel(f?.forge))}</span><p>${esc(reason.replace(/\.$/, ""))}.</p>
    <p>Everything else on this dashboard still works.</p>${old}${picks ? ghPicker(accounts, who) : setupButton(f, "Check its settings")}</div>`;
}

// Stands where the account chip would be, since that is where its absence is noticed.
function oldGhChip(version: string): string {
  const t = ghOutdatedText(version, IS_MAC);
  return `<span class="pfc pfc-warn" data-tip="${escAttr(`${t.why} Update with: ${t.how}`)}">${esc(t.short)}</span>`;
}

// One button per account gh holds, the effective one marked; the label underneath says
// whether that is gh's default or a pin, which only matters the day the default changes.
export function ghPicker(accounts: GhAccount[], who: GhWho): string {
  if (!ghPickable(accounts)) return "";
  const btn = (login: string, on: boolean) =>
    `<button class="act${on ? " on" : ""}" data-dashact="ghacct:${esc(login)}">${esc(login)}</button>`;
  const rows = accounts.map((a) => btn(a.login, a.login === who.login)).join("");
  // A pin gh has forgotten still holds (the backend refuses rather than answering as
  // somebody else), so it is shown, marked and inert; the way out is another account or clear.
  const gone = who.source === "pinned" && !who.known && who.login
    ? `<button class="act on" disabled>${esc(who.login)}</button>` : "";
  const sub = who.source === "pinned"
    ? (who.known ? "set for this project" : `gh is not logged in as ${esc(who.login ?? "")} any more`)
    : "gh's default account, for every project that sets none";
  return `<div class="ghpick"><span class="lb">Read this project as</span>
    <div class="row">${gone}${rows}${who.source === "pinned"
      ? `<button class="act" data-dashact="ghacctclear">Follow gh's default</button>` : ""}</div>
    <span class="sb">${sub}</span></div>`;
}

// ---------- the enlarged views ----------
// One fixed column geometry per view, declared once in CSS: an `auto` trailing track
// would let each row size to its own button label and the columns stagger.

const BUCKET_LABEL: Record<string, string> = { today: "Today", week: "This week", older: "Older" };

// A row's label is also a filter: clicking one is the quickest way to ask "what else is this?".
function workBigRow(t: GhThread, h: Holder | null, picked: ReadonlySet<string>, on: HostRead): string {
  const labels = t.labels.slice(0, 3).map((l) =>
    `<span class="lbl${picked.has(l) ? " on" : ""}" style="--lc:${nameHue(l)}" data-dashwlabel="${escAttr(l)}"`
    + ` title="${escAttr(picked.has(l) ? `Stop filtering by ${l}` : `Only show ${l}`)}">${esc(l)}</span>`).join("");
  const claim = h
    ? `<span class="clm${h.mine ? " mine" : ""}${h.stale ? " stale" : ""}">${icon("userRoundCheck")}${esc(h.mine ? "you" : h.who)}</span>` : "";
  const verb = h ? (h.mine ? `${icon("userRoundCheck")}Yours` : `${icon("playSolid")}Anyway`)
    : `${icon("playSolid")}${t.kind === "pr" ? "Agent" : "Start"}`;
  // A fork's head is written owner:branch, as the hosts do: its `main` is not this repo's.
  const head = t.branch ? `${t.fork ? `${t.fork}:` : ""}${t.branch}` : "";
  const refs = t.kind === "pr" && head && t.base
    ? `<span class="refs" title="${escAttr(`Merges ${head} into ${t.base}${t.fork ? `, from ${t.fork}'s fork` : ""}`)}">`
      + `<span class="hd">${esc(head)}</span>${icon("arrowRight")}<span class="bs">${esc(t.base)}</span></span>` : "";
  const draft = DRAFT(t) ? `<span class="dft" title="A draft: not asking for review yet">draft</span>` : "";
  const mark = checkMark(t.number, on.checks);
  return `<div class="br" data-dashissue="${t.number}" title="Read it here">
    <span class="k ${KIND(t)}${DRAFT(t)}">${t.kind === "pr" ? "pr" : "issue"}</span>
    <span class="num">${t.number}</span>
    <span class="mid"><span class="ti">${esc(t.title)}</span>
      ${draft || mark || refs || labels || claim ? `<span class="sub">${draft}${mark}${refs}${labels}${claim}</span>` : ""}</span>
    <span class="age">${esc(shortAge(t.updated_at))}</span>
    <span class="go-slot">${t.kind === "pr" ? `<button class="web" data-dashreview="${t.number}" title="Review its changes here">${icon("files", "solo")}</button>` : ""}<button class="web" data-dashurl="${escAttr(t.url)}" title="Open it on ${escAttr(on.label)}">${icon("externalLink", "solo")}</button><button
      class="go${h ? " busy" : ""}" data-dashwork="${t.number}">${verb}</button></span>
  </div>`;
}

const WORK_KINDS: { id: WorkKind; label: string }[] = [
  { id: "all", label: "All" }, { id: "iss", label: "Issues" }, { id: "pr", label: "Pull requests" },
];

export interface WorkView {
  groups: { bucket: string; rows: GhThread[] }[];
  slug: string;
  total: number;    // the whole board, before any filter
  shown: number;
  filter: WorkFilter;
  tally: WorkTally;
  holder: (t: GhThread) => Holder | null;
  on: HostRead;
  loading: boolean;
  missing: string;  // what could not be read; an empty list beside it is not "nothing open"
}

function workTools(o: WorkView): string {
  const f = o.filter;
  const kinds = WORK_KINDS.map((k) => `<button class="bvchip${k.id === f.kind ? " on" : ""}" data-dashwkind="${k.id}">`
    + `${esc(k.label)}<span class="n">${o.tally.kinds[k.id]}</span></button>`).join("")
    + `<button class="bvchip${f.free ? " on" : ""}" data-dashwfree title="Only what nobody has claimed or been assigned">`
    + `Unclaimed<span class="n">${o.tally.free}</span></button>`;
  const labels = o.tally.labels.map((l) =>
    `<button class="wlchip${l.on ? " on" : ""}" style="--lc:${nameHue(l.name)}" data-dashwlabel="${escAttr(l.name)}">`
    + `${esc(l.name)}<span class="n">${l.n}</span></button>`).join("");
  const clear = f.labels.size ? `<button class="aslink" data-dashwlabelclear>Clear labels</button>` : "";
  return `<div class="bvchips">${kinds}<span class="sp"></span>`
    + `<input class="bvq wq" id="dashWorkQ" type="search" spellcheck="false" autocomplete="off" placeholder="Filter open work…"`
    + ` aria-label="Filter open work" value="${escAttr(f.query)}" /></div>`
    + (labels ? `<div class="wlchips">${labels}${clear}</div>` : "");
}

export function workOverlay(o: WorkView): string {
  if (!o.total) {
    const [sub, body] = o.loading ? [`reading ${esc(o.on.label)}…`, `<span class="u-spin"></span> Reading ${esc(o.on.label)}…`]
      : o.missing ? ["not read", `The open work could not be read: ${esc(o.missing)}`]
      : ["nothing open", "Nothing is open here."];
    return overlayHtml("Open work", `${esc(o.slug)} · ${sub}`, `<div class="ac-empty">${body}</div>`, "");
  }
  const sub = `${esc(o.slug)} · ${o.total} open${o.shown === o.total ? "" : ` · ${o.shown} shown`}`;
  const list = o.shown
    ? `<div class="lst-hd"><span>Kind</span><span class="r">#</span><span>Title</span>
      <span class="r">Age</span><span class="r">Action</span></div>`
      + o.groups.map((g) => `<div class="bk">
        <div class="bk-h"><span class="t">${esc(BUCKET_LABEL[g.bucket] ?? g.bucket)}</span><span class="n">${g.rows.length}</span></div>
        ${g.rows.map((t) => workBigRow(t, o.holder(t), o.filter.labels, o.on)).join("")}</div>`).join("")
    : `<div class="ac-empty">Nothing open matches these filters. <a href="#" data-dashwreset>Show everything</a></div>`;
  return overlayHtml("Open work", sub, workTools(o) + list,
    `<b>${icon("userRoundCheck", "solo")}</b> is a claim: somebody dispatched an agent at it. It is a hint rather than a lock, so you can always start anyway, and a claim older than 30 minutes reads as stale.`);
}

// ---------- triage ----------

export function triageOverlay(
  rows: { t: GhThread; why: string }[], kept: KeptIssue[], canWrite: boolean,
): string {
  const body = `<div class="lst-hd"><span class="r">#</span><span>Title &amp; why it's suggested</span><span class="r">Decide</span></div>`
    + `<div class="bk"><div class="bk-h"><span class="t">Suggested for closing</span><span class="n">${rows.length}</span></div>`
    + (rows.length ? rows.map(({ t, why }) => `<div class="tg" data-dashissue="${t.number}" title="Read it here">
        <span class="num">${t.number}</span>
        <span class="mid"><span class="ti">${esc(t.title)}</span><span class="sub"><span>${esc(why)}</span></span></span>
        <span class="tg-b"><button class="act go-close" data-dashclose="${t.number}">${icon("check")}Close</button>
          <button class="act go-keep" data-dashkeep="${t.number}">${icon("x")}Keep</button></span></div>`).join("")
        : `<div class="ac-empty">Nothing has gone quiet. Triage has nothing to ask about.</div>`)
    + `</div>`
    // The keep list is committed, so it has to be reviewable here.
    + (kept.length ? `<div class="bk"><div class="bk-h"><span class="t">Kept · never suggested again</span>
        <span class="n">${kept.length}</span></div>`
      + kept.map((k) => `<div class="kept"><span class="num">${k.number}</span>
          <span class="ti">kept by ${esc(k.who || "someone")}</span>
          <span class="who">${esc(k.at)} <a href="#" data-dashunkeep="${k.number}">undo</a></span></div>`).join("")
      + `</div>` : "");
  return overlayHtml("Still needed?", `${rows.length} quiet · ${kept.length} kept`, body,
    canWrite
      ? `The keep list lives in <code>.episko/episko.toml</code> and is <b>committed</b>, so a colleague is never asked about an issue you both already decided to keep. That is also why it is reviewable and undoable here.`
      : `Keeping an issue needs a repository to commit the decision into.`);
}

// ---------- the confirm sheets ----------
// Closing and claiming are public writes one click from a dashboard you open constantly;
// neither happens without showing exactly what will be written.

export function closeSheet(t: GhThread, comment: string, slug: string, host: string): string {
  return `<h4>Close #${t.number} on ${esc(host)}?</h4>
    <div class="body">
      <p>This posts a comment and closes the issue in <b>${esc(slug)}</b>. Everyone watching the repo sees it.</p>
      <p class="sheet-ti">${esc(t.title)}</p>
      <textarea id="dashCloseText" rows="4">${esc(comment)}</textarea>
    </div>
    <div class="foot"><button class="act" data-dashsheet="cancel">Cancel</button><span class="sp"></span>
      <button class="act primary" data-dashsheet="close">${icon("check")}Comment &amp; close</button></div>`;
}

/** The dispatch sheet's Where block: what it is set to and everything it may be set to. */
export interface WhereView {
  where: DispatchWhere;
  heads: WtHead[];                        // the repo's checkouts; `is_main` is this folder
  bases: { name: string; note: string }[];
  exists: boolean;                        // the new branch is already a local one, so it is attached
  problem: string | null;
}

function whereBlock(w: WhereView): string {
  const main = w.heads.find((h) => h.is_main);
  const val = w.where.kind === "here" ? "here" : w.where.kind === "new" ? "new" : `wt:${w.where.path}`;
  const opt = (v: string, label: string) => `<option value="${escAttr(v)}"${v === val ? " selected" : ""}>${esc(label)}</option>`;
  const opts = [opt("here", `This folder${main?.branch ? ` · ${main.branch}` : ""}`)]
    .concat(w.heads.filter((h) => !h.is_main && h.exists).map((h) => opt(`wt:${h.path}`, `Worktree · ${isDetached(h) ? `${basename(h.path)}/` : h.branch}`)))
    .concat(opt("new", "New worktree…"));
  let fields = "";
  if (w.where.kind === "new") {
    const base = w.where.base;
    const bases = w.bases.some((b) => b.name === base) ? w.bases : [{ name: base, note: "" }, ...w.bases];
    fields = `<label class="dw-f"><span>Branch</span><input id="dashDispBranch" spellcheck="false" autocomplete="off" value="${escAttr(w.where.branch)}"></label>
      <label class="dw-f"><span>From</span><select id="dashDispBase"${w.exists ? " disabled" : ""}>${bases.map((b) =>
        `<option value="${escAttr(b.name)}"${b.name === base ? " selected" : ""}>${esc(b.name || "this folder's HEAD")}${b.note ? ` · ${esc(b.note)}` : ""}</option>`).join("")}</select></label>
      ${w.exists && !w.problem ? `<p class="dim-line">${esc(w.where.branch)} already exists, so its worktree checks it out as it is.</p>` : ""}`;
  }
  return `<div class="opts dw">
      <label class="dw-f"><span>Where</span><select id="dashDispWhere">${opts.join("")}</select></label>
      ${fields}
      ${w.problem ? `<p class="warn-line">${esc(w.problem)}</p>` : ""}
    </div>`;
}

// Being assigned yourself is the normal case, so it says nothing; your own earlier agent is
// worth a quiet line, someone else's a warning.
function holderLine(h: Holder | null): string {
  if (!h || (h.mine && h.via === "assignee")) return "";
  if (h.mine) return `<p class="dim-line">${icon("userRoundCheck")}You ${h.stale ? "claimed this a while ago" : "already have an agent on this"}. Starting another is fine.</p>`;
  return `<p class="warn-line">${icon("userRoundCheck")}${esc(h.who)} ${h.stale ? "claimed this a while ago, probably stale" : "is already on this"}. Starting a second agent is allowed; a claim is only ever a hint.</p>`;
}

export function dispatchSheet(t: GhThread, p: ClaimPolicy, allow: ClaimAllow, mode: string, holder: Holder | null, w: WhereView | null): string {
  const sw = (k: string, on: boolean, permitted: boolean, label: string) =>
    `<span class="dsw${on && permitted ? " on" : ""}${permitted ? "" : " off"}" data-dashclaim="${k}"
      ${permitted ? "" : `title="This project's .episko/episko.toml switches it off for everyone"`}><i></i>${label}</span>`;
  return `<h4>Start an agent on #${t.number}</h4>
    <div class="body">
      <p class="sheet-ti">${esc(t.title)}</p>
      ${holderLine(holder)}
      <p>A session in this project, with the prompt <b>typed in but not sent</b>: say what you want done, then press Enter.</p>
      ${w ? whereBlock(w) : ""}
      <div class="opts">
        ${sw("assign", p.assign, allow.assign, "assign the issue to me")}
        ${sw("comment", p.comment, allow.comment, "comment that my agent is on it")}
        ${sw("label", !!p.label, allow.label, `label <code>${esc(p.label || "agent: running")}</code>`)}
      </div>
      <p class="dim-line">Permission mode: <b>${esc(mode)}</b>. Anything that doesn't ask before acting will act unattended.</p>
    </div>
    <div class="foot"><button class="act" data-dashsheet="cancel">Cancel</button><span class="sp"></span>
      <button class="act primary" data-dashsheet="dispatch"${w?.problem ? " disabled" : ""}>${icon("playSolid")}Claim &amp; start</button></div>`;
}
