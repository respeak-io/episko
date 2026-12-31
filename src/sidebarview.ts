// The sidebar's rows and the glyph vocabulary shared with the mini-rail and the tray. Data in,
// string out: ./sidebar owns the elements and handlers, ./grouping the split and the order.

import { basename, esc, escAttr, relTime, tilde } from "./format";
import { handoffBusy, rowText } from "./handoff";
import { handoffRowHtml } from "./handoffview";
import {
  fanoutTally, hasSessionState, isAgent, ptyGone, statusKey,
  taskStateText, type ExtSession, type Restorable, type Sess,
} from "./types";
import {
  accentFor, activeId, collapsedRuns, extMirrorId, folderDirty, handoffs, pastMirrorId, removingWt,
  pastOpen, peekPrefs, reviewMirror, rowPrefs, sessions, shelvedInTree, stageGroup, wtGroup,
} from "./state";
import { ctxShow, loadShown, rowShown, type RowTag } from "./rowprefs";
import type { TipFacts } from "./sesstip";
import {
  checkoutOf, clusterByWorktree, clusterIsLive, dormantBusy, foldPast, foldRunGroups, placeDormants, placeReviews, reviewCheckout,
  shellElsewhere, stageMembers, type GroupSummary, type ProjGroup, type RunItem, type WtCluster,
} from "./grouping";
import { openReviewTag, type OpenReview } from "./review";
import { peekStaysOpen } from "./peek";
import { glyphIcon, icon } from "./svgicons";
import { branchLabels, nameList, paneLoad, type PaneLoad } from "./servers";
import type { GroupDef } from "./projgroups";

// ---------- the header of a user-defined project group ----------
// `.pf*`, never `.pg*`: `.pgroup` is a project and `.pgpeek` its idle checkouts, both inside
// this fold, and three handlers find `.pgroup` by class. `data-gtoggle`/`data-gid` sit on the
// header, not the wrapper, or a project head inside would `closest()` the group's gid.
export function foldHead(g: GroupDef, sum: GroupSummary, n: number): string {
  const plural = (c: number, word: string) => `${c} ${word}${c === 1 ? "" : "s"}`;
  // Only while collapsed: open, the rows say this; collapsed, a hidden permission is a trap.
  const hidden = g.collapsed
    ? (sum.dirty ? `<span class="pfdirty" title="Uncommitted changes in this group"></span>` : "")
      + (sum.urgent ? `<span class="pfattn ${GCLASS[statusKey(sum.urgent)]}" title="${escAttr(`${sum.urgent.title || sum.urgent.project} needs you`)}">${glyphIcon(GLYPH[statusKey(sum.urgent)])}</span>` : "")
    : "";
  const count = sum.count
    ? `<span class="pfcount live" title="${escAttr(plural(sum.count, "session"))}">${sum.count}</span>`
    : `<span class="pfcount">${n}</span>`;
  const tip = `${g.name} · ${plural(n, "project")}${sum.count ? `, ${plural(sum.count, "session")}` : ""}`
    + ` · click to ${g.collapsed ? "expand" : "collapse"}`;
  return `<div class="pfhead" data-gtoggle="${escAttr(g.id)}" data-gid="${escAttr(g.id)}" title="${escAttr(tip)}">`
    + `<span class="pfchev"></span><span class="pfname">${esc(g.name)}</span>${hidden}${count}</div>`;
}
export const foldEmpty = () => `<div class="pfempty">Drag a project here</div>`;
// Until a project is pinned the rail's one door stands on its own; then the Projects ⋯ holds it (tour step 1).
export const firstAddRow = () =>
  `<button class="pfirst" data-add="1">${icon("plus", "solo")}<span>Add a project folder…</span></button>`;

// Shared with the mini-rail, the tray and the inspector pill; a new status must also go in tray.ts's SHAPE.
export const GLYPH: Record<string, string> = { attention: "◆", working: "●", thinking: "●", done: "✓", donebg: "⧗", idle: "○", error: "✕", ended: "·", background: "◐" };
// `donebg` keeps done's green: colour carries the urgency (it is still your turn), the shape the nuance.
export const GCLASS: Record<string, string> = { attention: "g-attn", working: "g-work", thinking: "g-work", done: "g-done", donebg: "g-done", idle: "g-idle", error: "g-error", ended: "g-ended", background: "g-bg" };
// Row wash while a finish highlight fades (./attn, `applyFlash`); an unlisted state falls back
// to done's green rather than unlit. A variable, not a class, so it cannot fight `g-*`'s pulse.
export const LIT_COLOR: Record<string, string> = {
  attention: "var(--st-attention)", error: "var(--st-error)", done: "var(--st-done)",
};
export const extWorking = (e: ExtSession) => !!e.status && !["idle", "sleeping", "done", ""].includes(e.status);

// Main is seeded by its path, the project's own key, so it wears the project header's accent.
const branchHue = (c: WtCluster) => accentFor(c.isMain ? c.key : (c.branch || c.key));
// ⌂ for the repo's own checkout (what the ⑃ dialog and "Open project folder" use), ⑃ for a worktree.
const clusterGlyph = (c: WtCluster) => (c.isMain ? "⌂" : "⑃");
// Five rows all reading "(detached)" name nothing; the folder is what tells them apart.
const clusterName = (c: WtCluster) => (c.branch === "(detached)" ? `${basename(c.key)}/` : c.branch);
const clusterTip = (c: WtCluster) => (c.isMain ? `${c.branch} · the project folder itself`
  : c.branch === "(detached)" ? `${clusterName(c)} · detached HEAD, on no branch` : c.branch);
const clusterChip = (c: WtCluster) =>
  `<span class="chip" style="--wtc:${branchHue(c)}" title="${escAttr(clusterTip(c))}">`
  + `<span class="fork">${glyphIcon(clusterGlyph(c))}</span><span class="lbl">${esc(clusterName(c))}</span></span>`;
// A shelved row sits outside every cluster, so it names its checkout the way a live row's chip does.
const dormantChip = (d: Restorable) => clusterChip({
  key: d.worktree ?? d.colorKey, branch: d.branch, isMain: !d.worktree, sessions: [], externals: [],
});

// Title, else the branch until Claude sets one; `nested` drops the ▶ a run group's header carries.
// The mark is kept apart so a row draws it as an icon while a menu head keeps the text.
type Label = { mark: string; text: string };
const rowParts = (s: Sess, nested: boolean): Label => s.kind === "task"
  ? { mark: nested ? "" : "▶", text: s.run?.label ?? "task" }
  : s.title ? { mark: "", text: s.title } : s.worktree ? { mark: "⑃", text: `${s.branch}` } : { mark: "", text: s.branch || "session" };
const pastParts = (d: Restorable): Label => d.title ? { mark: "", text: d.title }
  : d.worktree ? { mark: "⑃", text: `${d.branch}` } : { mark: "", text: d.branch || "session" };
const labelText = (l: Label) => (l.mark ? `${l.mark} ${l.text}` : l.text);
const labelHtml = (l: Label) => (l.mark ? glyphIcon(l.mark, "") : "") + esc(l.text);
export const rowLabel = (s: Sess, nested = false) => labelText(rowParts(s, nested));
export const pastLabel = (d: Restorable) => labelText(pastParts(d));
// A shell (❯) or terminal-only agent (») has no phase; a dot once exited. Tasks keep the status
// glyphs, since an exit code is a done/error phase. Exported with the labels above so a row's
// right-click menu (./projmenu) heads with the row's own words, not a second spelling of them.
export function rowGlyph(s: Sess): { glyph: string; cls: string } {
  const bare = s.kind === "shell" ? "❯" : isAgent(s) && !hasSessionState(s) ? "»" : "";
  const k = statusKey(s);
  return bare
    ? { glyph: s.phase === "ended" ? GLYPH.ended : bare, cls: s.phase === "ended" ? GCLASS.ended : "g-idle" }
    : { glyph: GLYPH[k], cls: GCLASS[k] };
}

// Sessions an agent started (start_session): a child names who started it, a parent counts the
// ones still open, and one in the middle of a chain is both. They sit in their own checkouts'
// clusters, so this is the only link.
function spawnTag(s: Sess): string {
  const by = s.spawnedBy ? sessions.get(s.spawnedBy) : undefined;
  const kids = [...sessions.values()].filter((x) => x.spawnedBy === s.id);
  const tips = [
    s.spawnedBy ? (by ? `Started by ${rowLabel(by)}` : "Started by an agent session that has closed") : "",
    kids.length ? `Started ${kids.length} session${kids.length === 1 ? "" : "s"}: ${kids.map((k) => rowLabel(k)).join(", ")}` : "",
  ].filter(Boolean);
  if (!tips.length) return "";
  return `<span class="sspawn" title="${escAttr(tips.join("\n"))}">${icon("bot")}${kids.length || ""}</span>`;
}

/** An agent offers a place in the atlas nobody has looked at yet; a click goes there and not to the session. */
function shownTag(s: Sess): string {
  const n = s.atlasShows?.filter((x) => !x.seen) ?? [];
  if (!n.length) return "";
  return `<span class="sshown" data-atlasshow="${s.id}" title="${escAttr(`Show in the atlas: ${n[0].note}${n.length > 1 ? `\nand ${n.length - 1} more` : ""}`)}">${icon("map")}${n.length > 1 ? n.length : ""}</span>`;
}

function sessionRow(s: Sess, chip?: WtCluster, nested = false): string {
  const { glyph, cls: gcls } = rowGlyph(s);
  const chipHtml = chip ? clusterChip(chip) : "";
  const fan = fanoutTally(s);
  // The row stays under the checkout it was launched in: its identity, and where --resume goes.
  const drift = s.drift
    ? `<span class="sdrift" title="${escAttr(`Writing to ${s.drift.dir}`)}">${icon("route")}${esc(s.drift.branch)}</span>`
    : s.home ? `<span class="sdrift tracked" title="${escAttr(`Started in ${s.home.workdir}`)}">from ${esc(s.home.branch || basename(s.home.workdir))}</span>` : "";
  const fanHtml = fan ? `<span class="sfan" title="${escAttr(`${fan.done} of ${fan.total} background agents done`)}">${fan.done}/${fan.total}</span>` : "";
  const load = sessLoad(s);
  // Empty on purpose: the figures move every poll and are patched in (./sidebar `applyLoads`),
  // or the row's markup would change every 4s and defeat #projects' innerHTML guard.
  // `data-sparts` says which halves ./sidebar `applyLoads` writes: p(rocesses), c(pu).
  const half = loadShown(rowPrefs, s.kind);
  const parts = (half.procs ? "p" : "") + (half.cpu ? "c" : "");
  const loadHtml = load && parts
    ? `<span class="sload" data-sload="${s.id}" data-sparts="${parts}" title="${escAttr(`Running ${nameList(branchLabels(load.work), 3)}. The inspector lists each process.`)}">${icon(half.cpu ? "cpu" : "box")}<b></b></span>`
    : "";
  // Inside the row's data-sel: the dispatcher's closest() lands on the tag first, and tiles the group again.
  const tiles = s.group ? stageMembers(s.group.id).length : 0;
  const grpHtml = s.group && tiles >= 2
    ? `<span class="sgrp" data-rungroup="${escAttr(s.group.id)}" title="${escAttr(`${s.group.label} · ${tiles} panes: show them side by side`)}">${icon("layoutGrid", "solo")}${tiles}</span>` : "";
  // One cell for every tag: `.srow`'s columns are fixed by CSS (`.o3` adds the fourth).
  const on = (t: RowTag, html: string) => (rowShown(rowPrefs, t, s.kind) ? html : "");
  const tags = on("drift", drift) + on("fanout", fanHtml) + on("group", grpHtml) + on("spawn", spawnTag(s))
    + shownTag(s) + loadHtml + on("checkout", chipHtml);
  const ctx = s.kind === "task" ? esc(taskStateText(s)) : s.ctxPct != null && rowShown(rowPrefs, "ctx", s.kind) ? Math.round(s.ctxPct) + "%" : "";
  return `<div class="srow${tags ? " o3" : ""}${s.drift ? " drifted" : ""} ${s.id === activeId ? "active" : ""}" data-sel="${s.id}" data-tipcard="s:${s.id}">
    <span class="sglyph ${gcls}">${glyphIcon(glyph)}</span>
    <span class="sbranch">${labelHtml(rowParts(s, nested))}</span>${tags ? `<span class="stags">${tags}</span>` : ""}
    <span class="sctx${s.kind === "task" ? "" : ctxShow(rowPrefs) === "hover" ? " pct hov" : " pct"}">${ctx}</span>
    <span class="sclose" data-close="${s.id}" title="Close session">${icon("x", "solo")}</span></div>`;
}
/** What a pane runs beyond itself, as of the last servers poll; null while nothing works. */
export const sessLoad = (s: Sess): PaneLoad | null =>
  s.procs && !ptyGone(s) ? paneLoad(s.procs.pane, isAgent(s), s.procs.cores) : null;

// One `dependsOn` launch as a block: the header carries the aggregate phase and tiles the
// members; the ▸ is its own hit target, since "show all" and "show the steps" differ.
function runGroupRow(it: Extract<RunItem, { kind: "group" }>, chip?: WtCluster): string {
  const open = !collapsedRuns.has(it.id);
  const gcls = GCLASS[it.phase] || "g-idle";
  const tiled = stageGroup === it.id;
  const failed = it.members.filter((m) => m.phase === "error").length;
  const done = it.members.filter((m) => m.run?.exitCode != null || m.phase === "ended").length;
  const tally = failed ? `${failed} failed` : done < it.members.length ? `${done}/${it.members.length}` : `${it.members.length} steps`;
  const chipHtml = chip
    ? `<span class="chip" style="--wtc:${branchHue(chip)}"><span class="fork">${icon("gitBranch", "solo")}</span><span class="lbl">${esc(chip.branch)}</span></span>`
    : "";
  const head = `<div class="rgrow${tiled ? " on" : ""}" data-rungroup="${escAttr(it.id)}"
      title="${escAttr(it.label)} · ${it.members.length} steps · open them side by side">
    <span class="rgtwist${open ? " open" : ""}" data-rgtoggle="${escAttr(it.id)}" title="${open ? "Collapse" : "Expand"} the steps">${icon("chevronRight", "solo")}</span>
    <span class="sglyph ${gcls}">${glyphIcon(GLYPH[it.phase] || GLYPH.idle)}</span>
    <span class="rgname" title="${escAttr(it.label)}">${esc(it.label)}</span>${chipHtml}
    <span class="rgtally${failed ? " bad" : ""}">${esc(tally)}</span>
    <span class="sclose rgredo" data-runagain="${escAttr(it.id)}" title="Stop this run and start the whole stack again">${icon("rotateCw", "solo")}</span>
    <span class="sclose" data-closerun="${escAttr(it.id)}" title="Close every pane in this run">${icon("x", "solo")}</span></div>`;
  const body = open ? `<div class="rgsteps">${it.members.map((m) => sessionRow(m, undefined, true)).join("")}</div>` : "";
  return `<div class="rgroup${tiled ? " on" : ""}${open ? " open" : ""}">${head}${body}</div>`;
}

// Every wtGroup mode goes through here, so a run group looks the same in all four.
function rows(list: Sess[], chipFor?: (s: Sess) => WtCluster | undefined): string {
  return foldRunGroups(list)
    .map((it) => it.kind === "group" ? runGroupRow(it, chipFor?.(it.members[0]))
      : it.kind === "split" ? splitRows(it, chipFor?.(it.s))
        : sessionRow(it.s, chipFor?.(it.s)))
    .join("");
}
// A session with shells split beside it: its own row, the shells nested under it like a chain's
// steps. No header and no fold: the row is the header, and a shell's row is a tile to focus.
function splitRows(it: Extract<RunItem, { kind: "split" }>, chip?: WtCluster): string {
  return `<div class="rgroup split${it.s.id === activeId ? " on" : ""}">${sessionRow(it.s, chip)}`
    + `<div class="rgsteps">${it.shells.map((m) => sessionRow(m, shellElsewhere(m, it.s) ?? undefined, true)).join("")}</div></div>`;
}

// subheader → ⑃ cluster headers, chip → flat rows with a branch chip, off/toplevel → flat; a
// single-checkout project is always flat. Only live checkouts appear; idle ones are peekBody's.
// `revs` are the open reviews this group draws (./grouping's `groupReviews`); one holds its checkout open.
export function groupBody(p: ProjGroup, revs: OpenReview[] = []): string {
  const revRows = (l: OpenReview[], chipFor?: (r: OpenReview) => WtCluster | undefined) => l.map((r) => reviewRow(r, chipFor?.(r))).join("");
  const flat = () => rows(p.sessions) + p.externals.map((e) => extRow(e)).join("") + revRows(revs);
  if (wtGroup === "subheader") {
    // `withEmpty`: idle checkouts count toward whether clustering is worth it, then leave the rows.
    const cl = clusterByWorktree(p, true);
    const placed = treeDormants(p)?.by;
    const rv = placeReviews(revs, cl);
    if (cl.length >= 2) return cl.filter((c) => clusterIsLive(c) || placed?.has(c.key) || rv.by.has(c.key)).map((c) => {
      const col = branchHue(c), n = c.sessions.length + c.externals.length;
      const body = rows(c.sessions) + c.externals.map((e) => extRow(e)).join("") + revRows(rv.by.get(c.key) ?? [])
        + (placed?.get(c.key) ?? []).map((d) => dormantRow(d, sentTag(d), true)).join("");
      // Mid-removal: the spinner is the only thing on screen saying so, and neither the ＋ nor
      // the menu may stay live, or a second right-click queues a second removal of one folder.
      const going = removingWt.has(c.key);
      // `data-root` is the repo root, the colorKey every session in the project groups by.
      const add = `<span class="wtadd" data-wtadd="${escAttr(c.key)}" data-proj="${escAttr(p.name)}" data-root="${escAttr(p.path)}"`
        + ` data-branch="${escAttr(c.branch)}" title="New session in ${escAttr(clusterName(c))}">${icon("plus", "solo")}</span>`;
      return `<div class="wthead${going ? " going" : ""}"${going ? ` aria-busy="true"` : ` ${wtMenuAttrs(p, c)}`}>`
        + (going ? `<span class="u-spin"></span>` : `<span class="wtglyph" style="color:${col}">${glyphIcon(clusterGlyph(c))}</span>`)
        + `<span class="wtname" style="color:${col}" title="${escAttr(going ? "removing this checkout…" : clusterTip(c))}">${esc(clusterName(c))}</span>`
        + `<span class="wtcount">${going || !n ? "" : n}</span>${going ? "" : add}</div>`
        + `<div class="wtsessions${going ? " going" : ""}" style="--wtc:${col}">${body}</div>`;
    }).join("") + revRows(rv.rest);
  } else if (wtGroup === "chip") {
    const cl = clusterByWorktree(p, true);
    if (cl.length >= 2) {
      const byKey = new Map(cl.map((c) => [c.key, c]));
      // Same key clusterByWorktree used, or a task pane in a subfolder gets no chip.
      return rows(p.sessions, (s) => byKey.get(checkoutOf(s, p.path)))
        + p.externals.map((e) => extRow(e, byKey.get(e.cwd || p.path))).join("")
        + revRows(revs, (r) => byKey.get(reviewCheckout(r) ?? ""));
    }
  }
  return flat();
}
// A pull request open for review: a row of its own, so a session and its review are one click apart.
function reviewRow(r: OpenReview, chip?: WtCluster): string {
  const m = reviewMirror();
  const on = m?.root === r.root && m.number === r.number;
  const tag = openReviewTag(r);
  const tip = `Review of #${r.number}${r.title ? ` · ${r.title}` : ""}${r.head ? ` · from ${r.head}` : ""}`;
  const attrs = `data-revroot="${escAttr(r.root)}" data-proj="${escAttr(r.name)}"`;
  return `<div class="srow revrow${chip ? " o3" : ""}${tag === "merged" || tag === "closed" ? " gone" : ""}${on ? " active" : ""}"`
    + ` data-review="${r.number}" ${attrs} title="${escAttr(tip)}">`
    + `<span class="sglyph">${icon("pullRequest", "solo")}</span>`
    + `<span class="sbranch"><span class="revnum">#${r.number}</span>${esc(r.title || "pull request")}</span>`
    + (chip ? `<span class="stags">${clusterChip(chip)}</span>` : "")
    + `<span class="past-tag">${esc(tag)}</span>`
    + `<span class="sclose" data-revclose="${r.number}" ${attrs} title="Close this review">${icon("x", "solo")}</span></div>`;
}
// Idle checkouts, revealed while the pointer rests on the group (./peek times it, ./sidebar
// drives it). Rendered whether or not open: hover must never be a render input, or it busts
// renderSidebar's byte-identical cache on every move. `peekStaysOpen` owns the already-open cases.
export function peekBody(p: ProjGroup, revs: OpenReview[] = []): string {
  // `toplevel` has nothing nested to reveal and `off` is the flat legacy mode.
  if (wtGroup !== "subheader" && wtGroup !== "chip") return "";
  const cl = clusterByWorktree(p, true);
  if (cl.length < 2) return "";
  const placed = treeDormants(p)?.by;
  // In chip mode a review's row names its checkout but does not hold it open.
  const held = wtGroup === "subheader" ? placeReviews(revs, cl).by : null;
  const vacant = cl.filter((c) => !clusterIsLive(c) && !placed?.has(c.key) && !held?.has(c.key));
  if (!vacant.length) return "";
  const open = peekStaysOpen(peekPrefs, vacant.length < cl.length);
  return `<div class="pgpeek${open ? " open" : ""}"><div class="pgpeek-in">`
    + vacant.map((c) => peekRow(p, c)).join("")
    + `</div></div>`;
}
// The whole row launches; same `data-wtadd`/`data-root` contract as the cluster header's ＋.
function peekRow(p: ProjGroup, c: WtCluster): string {
  const col = branchHue(c);
  // Dirty is the one state worth a git process per checkout; the rest is the ⑃ dialog's.
  const dirty = folderDirty(c.key)
    ? `<span class="pkdirty" title="Uncommitted changes in this checkout"></span>` : "";
  return `<div class="pkrow" data-wtadd="${escAttr(c.key)}" ${wtMenuAttrs(p, c)}`
    + ` title="${escAttr(`Start a session in ${clusterName(c)} · ${tilde(c.key)}`)}">`
    + `<span class="pkglyph" style="color:${col}">${glyphIcon(clusterGlyph(c))}</span>`
    + `<span class="pkname">${esc(clusterName(c))}</span>${dirty}`
    + `<span class="pkgo">${icon("plus", "solo")}</span></div>`;
}
// `data-wt` must be matched ahead of the `data-key` project menu (./projmenu): a checkout, not its repo.
export function wtMenuAttrs(p: ProjGroup, c: WtCluster): string {
  return `data-wt="${escAttr(c.key)}" data-root="${escAttr(p.path)}" data-proj="${escAttr(p.name)}"`
    + ` data-branch="${escAttr(c.branch)}"${c.isMain ? ` data-main="1"` : ""}`;
}
// Below the live rows, outside any cluster; one shape for shelved-now and last-run rows.
export function dormantRows(p: ProjGroup): string {
  const open = pastOpen.has(p.path);
  const f = foldPast(treeDormants(p)?.rest ?? p.dormants, open, pastMirrorId());
  const n = open ? f.earlier : f.hidden;
  const fold = !f.earlier ? "" : `<button class="pastfold${open ? " open" : ""}" data-pastfold="${escAttr(p.path)}" aria-expanded="${open}">`
    + `${icon("chevronRight", "solo")}<span>${open ? "Fold " : ""}${n} earlier session${n === 1 ? "" : "s"}</span></button>`;
  return f.shown.map((d) => dormantRow(d, sentTag(d))).join("") + fold + handedRows(p);
}
// Null unless shelved rows go under their ⑃ headers: the setting, subheader mode, and clusters to join.
function treeDormants(p: ProjGroup): ReturnType<typeof placeDormants> | null {
  if (!shelvedInTree || wtGroup !== "subheader" || !p.dormants.length) return null;
  const cl = clusterByWorktree(p, true);
  return cl.length >= 2 ? placeDormants(p, cl) : null;
}
// The newest send of this conversation still worth a word on its row (./handoff's rowText).
function sentTag(d: Restorable): { id: string; tag: string; lock: string | null; recall: boolean } | undefined {
  const rid = d.resumeId.toLowerCase();
  const r = handoffs.filter((x) => x.dir === "out" && x.resumeId.toLowerCase() === rid && !x.settled).sort((a, b) => b.at - a.at)[0];
  if (!r) return undefined;
  const t = rowText(r, Date.now());
  return { id: r.id, tag: t.tag, lock: handoffBusy(handoffs, d.resumeId), recall: t.actions.includes("takeback") || t.actions.includes("cancel") };
}
// `nested`: under its own ⑃ header, where a branch chip would repeat the header.
function dormantRow(d: Restorable, sent?: ReturnType<typeof sentTag>, nested = false): string {
  const out = !!sent?.lock;
  const busy = !out && dormantBusy(d);
  const when = relTime(d.lastActivity);
  const tip = out ? `${sent!.lock} · it can't be resumed here until then`
    : busy ? "This provider session is already running, so it cannot be resumed twice"
      : `Shelved · last active ${when} · click to look, then Resume to carry on`;
  const x = out
    ? (sent!.recall ? `<span class="sclose" data-handrecall="${escAttr(sent!.id)}" title="Take it back">${icon("undo2", "solo")}</span>` : "")
    : `<span class="sclose" data-forget="${d.id}" title="Take off the shelf; the conversation stays on disk">${icon("x", "solo")}</span>`;
  // Untitled, the label already is the branch.
  const chip = !nested && d.title && d.branch ? dormantChip(d) : "";
  return `<div class="srow pastrow${chip ? " o3" : ""}${busy ? " busy" : ""}${out ? " out" : ""} ${d.id === pastMirrorId() ? "active" : ""}" data-past="${d.id}" data-key="${escAttr(d.colorKey)}" title="${escAttr(tip)}">
    <span class="sglyph g-ended">${glyphIcon(out ? "⇢" : "·")}</span>
    <span class="sbranch">${labelHtml(pastParts(d))}</span>${chip ? `<span class="stags">${chip}</span>` : ""}
    <span class="past-tag">${esc(sent?.tag ?? (busy ? "busy" : when))}</span>
    ${x}</div>`;
}
function handedRows(p: ProjGroup): string {
  return handoffs.filter((r) => r.dir === "out" && r.state === "done" && r.settled && r.colorKey === p.path)
    .map((r) => handoffRowHtml(r, rowText(r, Date.now()).tag, r.title || "A session")).join("");
}
function extRow(e: ExtSession, chip?: WtCluster): string {
  const working = extWorking(e);
  const chipHtml = chip ? clusterChip(chip) : "";
  return `<div class="srow extrow${chip ? " o3e" : ""} ${e.session_id === extMirrorId() ? "active" : ""}" data-ext="${e.session_id}" data-key="${escAttr(e.cwd)}">
    <span class="sglyph ${working ? "g-work" : "g-idle"}">${glyphIcon(working ? GLYPH.working : GLYPH.idle)}</span>
    <span class="sbranch">${esc(e.name || basename(e.cwd))}</span>${chipHtml}
    <span class="ext-tag" title="Running outside Episko · Claude v${escAttr(e.version)} · pid ${e.pid}">ext</span>
    <span class="sjump" data-jump="${e.pid}" title="Jump to its terminal">${icon("externalLink", "solo")}</span></div>`;
}

/** A session row's hover card (./sesstip says what goes in it); trusted markup for ./dom's tip. */
export function sessCardHtml(f: TipFacts): string {
  return `<div class="tc-h">${esc(f.title)}</div><div class="tc-st">${esc(f.status)}</div>`
    + (f.warn ? `<div class="tc-warn">${esc(f.warn)}</div>` : "")
    + (f.lines.length ? `<dl class="tc-l">${f.lines.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "");
}
