// The project commit-graph panel: the dialog, the IPC and the scroll; ./graph does the
// layout. Never read a whole history: one page of PAGE commits at a time, and nothing
// runs until the project menu row is clicked (docs/commit-graph.md).

import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { $, dropScrim, toast } from "./dom";
import { basename, esc, escAttr, tilde } from "./format";
import { icon, keyCap } from "./svgicons";
import {
  capturedIn, inSpan, laneColor, layoutGraph, lineTip, rangeOf, refChips, refChipsHtml, rowSvg, shortRel, spanNeedsMore,
  type GraphCommit, type GraphLayout, type GraphMark, type GraphRange,
} from "./graph";

const PAGE = 60; // commits per page; enough to fill a window at 26px a row, one git call
const PREFETCH_PX = 240; // distance from the bottom at which the next page is fetched
// Cap on the graph+chips block, so a deep graph can't squeeze every subject to nothing;
// LEFT_COL_SHARE bounds it by the panel's width too (the one collapse step measured in JS).
const LEFT_COL_MAX = 380;
const LEFT_COL_SHARE = 0.42;
// Paging to a marked span: how far past it to keep reading, and the ceiling that keeps the
// promise never to read a whole history. ./graph's `spanNeedsMore` applies both.
const MARK_SLACK_MS = 2 * 86_400_000;
const MARK_CAP = 8 * PAGE;

type Scope = "all" | "head";
type Page = { commits: GraphCommit[]; more: boolean };
const EMPTY_LAYOUT: GraphLayout = { rows: [], lanes: 0 };

let root = "";              // the project folder the panel is scoped to
let label = "";
let scope: Scope = "all";   // reset on every open; "this branch" is a narrowing, not a setting
let commits: GraphCommit[] = [];
let layout: GraphLayout = EMPTY_LAYOUT;
let more = false;
let loading = false;
let settled = false; // any page back yet; without it the first paint would say "No commits yet"
let err: string | null = null;
let sel: string | null = null; // selected sha, for the detail strip
let other: string | null = null; // the other end of a range (Shift+click, Shift+arrow)
let open1: string | null = null; // full-message overlay, by sha; closing it leaves `sel` alone
// Messages by sha, fetched when the overlay opens (a page field had to be length-capped)
// and cached so ↑/↓ doesn't re-ask git.
const msgs = new Map<string, string>();
let seq = 0; // bumped on open, rescope, refresh and close; a page from an older seq is dropped
// A span to light up, carried in from the dashboard's ribbon. It survives a rescope and a
// refresh — it is why the panel was opened — and only an open or a clear replaces it.
let mark: GraphMark | null = null;
let marked = false; // the span has been paged to and shown once; ↻ and a rescope hunt again

export let graphOpen = false;

// The atlas is ./atlasui's and arrives as a hook. `hasAtlas`: only then is there a button.
export interface GraphHost {
  hasAtlas: (dir: string) => Promise<boolean>;
  atlas: (from: HTMLElement, dir: string, name: string, c: GraphCommit, range: GraphRange | null) => void;
  /** Commits somebody captured, with what to say about each. */
  captured: (dir: string) => Promise<Map<string, string>>;
}
let host: GraphHost = { hasAtlas: async () => false, atlas: () => {}, captured: async () => new Map() };
export function setGraphHost(h: GraphHost) { host = h; }
let atlas = false;
let shots = new Map<string, string>();

// ---------- opening & loading ----------

export async function openGraph(dir: string, name: string, span: GraphMark | null = null) {
  root = dir;
  mark = span;
  label = name || basename(dir);
  scope = "all";
  graphOpen = true;
  atlas = false;
  shots = new Map();
  void host.hasAtlas(dir).then((has) => { if (has && graphOpen && root === dir) { atlas = true; render(); void readShots(); } });
  reset();
  $("scrim").classList.add("show");
  $("graphDlg").classList.add("show");
  $("graphTitle").textContent = label;
  $("graphPath").textContent = tilde(dir);
  $("graphBody").focus(); // so ↑/↓ reach the panel, not the terminal underneath
  render();
  await loadMore();
}

async function readShots() {
  const dir = root, got = await host.captured(dir);
  if (graphOpen && root === dir) { shots = got; render(); }
}

export function closeGraph() {
  graphOpen = false;
  mark = null;
  open1 = null;
  renderCommit();
  seq++;
  loading = false;
  commits = [];
  layout = EMPTY_LAYOUT;
  $("graphDetail").innerHTML = "";   // the Atlas menu may still be on its way to a button in here
  $("graphDlg").classList.remove("show");
  dropScrim();
}

function reset() {
  seq++;
  msgs.clear();
  commits = [];
  layout = EMPTY_LAYOUT;
  more = false;
  loading = false;
  settled = false;
  err = null;
  sel = null;
  other = null;
  marked = false;   // `mark` itself is deliberately kept: a rescope re-hunts the same span
  $("graphBody").scrollTop = 0;
}

async function loadMore() {
  if (!graphOpen || loading) return;
  loading = true;
  const my = seq;
  render(); // paint the "loading" foot before the call, not after it
  try {
    const page = await invoke<Page>("git_graph", { workdir: root, skip: commits.length, limit: PAGE, scope });
    if (my !== seq) return; // closed, rescoped or refreshed while git was working
    commits = commits.concat(page.commits);
    more = page.more;
    err = null;
  } catch (e) {
    if (my !== seq) return;
    err = String(e);
    more = false;
  } finally {
    if (my === seq) {
      loading = false;
      settled = true;
      render();
      // A marked span is usually below the first page, so page down to it rather than leave
      // the panel sitting on HEAD with nothing lit. ./graph owns both stop conditions.
      if (mark && !marked && more && spanNeedsMore(commits, mark, MARK_SLACK_MS, MARK_CAP)) {
        void loadMore();
      } else {
        if (mark && !marked) { marked = true; revealMark(); }
        // A tall window can hold more than one page with no scroll to trigger the next; top up.
        const body = $("graphBody");
        if (more && !loading && body.scrollHeight <= body.clientHeight) void loadMore();
      }
    }
  }
}

async function rescope(s: Scope) {
  if (s === scope) return;
  scope = s;
  reset();
  render();
  await loadMore();
}

async function refresh() {
  reset();
  if (atlas) void readShots();
  render();
  await loadMore();
}

// ---------- painting ----------

function render() {
  if (!graphOpen) return;
  layout = layoutGraph(commits);
  $("graphSub").innerHTML = err
    ? `<span class="g-err">${esc(err)}</span>`
    : `${commits.length}${more ? "+" : ""} commit${commits.length === 1 ? "" : "s"}`
      + ` · <span class="g-dim">${scope === "all" ? "all refs" : "this branch"}</span>`
      + markChip();
  $("graphScope").innerHTML = (["all", "head"] as Scope[])
    .map((s) => `<button class="gseg-b ${s === scope ? "on" : ""}" data-gscope="${s}">${s === "all" ? "All branches" : "This branch"}</button>`)
    .join("");

  const range = rangeOf(commits, sel, other);
  const rows = layout.rows.map((r) => {
    const chips = refChips(r.c.refs);
    const head = chips.some((x) => x.kind === "head");
    // Eight lane colours only, so the node's tooltip is the one place a line (and a merge) is named.
    const tip = escAttr(lineTip(r));
    // Graph and chips share one cell, so the chips sit against the graph's actual silhouette.
    const hit = mark && inSpan(r.c, mark) ? " hit" : "";
    const on = r.c.sha === sel || (range !== null && r.c.sha === other), shot = shots.get(r.c.sha);
    return `<div class="grow${on ? " on" : range?.between.has(r.c.sha) ? " mid" : ""}${hit}" data-gsha="${r.c.sha}" role="option" aria-selected="${on}">`
      + `<span class="gleft">`
      + `<span class="gcol" data-tip="${tip}">${rowSvg(r, { head })}</span>`
      + `<span class="grefs">${refChipsHtml(chips)}</span></span>`
      + `<span class="gsubj" data-tip="${escAttr(r.c.subject)}">${esc(r.c.subject) || "<em>no subject</em>"}</span>`
      + (!shots.size ? "" : shot ? `<span class="gshot" role="img" aria-label="${escAttr(shot)}" data-tip="${escAttr(shot)}">${icon("camera")}</span>` : `<span></span>`)
      + `<span class="gsha">${esc(r.c.short)}</span>`
      + `<span class="gwho">${esc(r.c.author)}</span>`
      + `<span class="gwhen" data-tip="${escAttr(r.c.rel)}"><span class="w-l">${esc(r.c.rel)}</span><span class="w-s">${esc(shortRel(r.c.rel))}</span></span>`
      + `</div>`;
  }).join("");

  $("graphBody").innerHTML = rows
    ? `<div class="grows${shots.size ? " shots" : ""}" role="listbox" aria-multiselectable="true" aria-label="Commits">${rows}</div>${footHtml()}`
    : `<div class="diff-empty">${!settled || loading ? "Reading history…" : err ? esc(err) : "No commits yet."}</div>`;
  $("graphDetail").innerHTML = detailHtml();
  sizeLeftColumn();
  if (open1) renderCommit(); // a page landing under the overlay may fill in its parents
}

// The span, its count and the way out of it. The count is of what is LOADED, so it is honest
// while the hunt is still paging; it can also outrun the ribbon's bar, because this panel is
// all refs and `git_log_days` counts `--branches`. The scope toggle beside it says so.
function markChip(): string {
  if (!mark) return "";
  const n = commits.filter((c) => inSpan(c, mark!)).length;
  const hunting = !marked && more;
  return ` · <span class="g-mk"><span class="g-mk-l">${esc(mark.label)}</span>`
    + `<b>${hunting ? "…" : n}</b>`
    + `<button class="g-mk-x" data-gmark="clear" data-tip="Stop highlighting ${escAttr(mark.label)}">${icon("x", "solo")}</button></span>`;
}

// Bring the newest commit of the span to the top of the scroller. `block: "start"` and not
// "nearest": the span is a run of rows, and the point is to see the run, not its first row.
function revealMark(): void {
  if (!mark) return;
  const first = commits.find((c) => inSpan(c, mark!));
  if (!first) { toast(`Nothing on ${mark.label} in this graph`); return; }
  $("graphBody").querySelector<HTMLElement>(`.grow[data-gsha="${first.sha}"]`)
    ?.scrollIntoView({ block: "start" });
}

// Pin every row's graph+chips block to the widest one's width, capped. Each row is its own
// grid, so an `auto` track would stagger per row; measuring graph and chips as one block
// keeps a wide graph and wide chips from costing width where they don't co-occur.
function sizeLeftColumn() {
  const list = $("graphBody").querySelector<HTMLElement>(".grows");
  if (!list) return;
  // Reset, measure and pin in one synchronous pass, so no frame paints at `auto`.
  list.style.setProperty("--gleft-w", "auto");
  let max = 0;
  for (const el of list.querySelectorAll<HTMLElement>(".gleft")) max = Math.max(max, el.offsetWidth);
  const cap = Math.min(LEFT_COL_MAX, Math.round($("graphDlg").clientWidth * LEFT_COL_SHARE));
  list.style.setProperty("--gleft-w", Math.min(max, cap) + "px");
}

function footHtml(): string {
  if (loading) return `<div class="gmore"><span class="g-dim">Reading history…</span></div>`;
  if (err) return `<div class="gmore"><span class="g-err">${esc(err)}</span></div>`;
  if (!more) return `<div class="gmore"><span class="g-dim">· the beginning of history ·</span></div>`;
  // Both on purpose: scroll prefetch is the everyday path; the button shows it's a page, not the repo.
  return `<div class="gmore"><button class="gmore-b" data-gmore="1">Load ${PAGE} more</button></div>`;
}

/** Which button a menu was asked from: the strip is drawn again meanwhile, and its selection may be another one. */
const atlasKey = (c: GraphCommit, r: GraphRange | null) => r ? `${r.from.sha}..${r.to.sha}` : c.sha;

function rangeHtml(r: GraphRange): string {
  const { from, to, between, line } = r;
  const end = (c: GraphCommit) => `<button class="gp" data-gsha="${esc(c.sha)}" data-tip="${escAttr(c.subject)}">${esc(c.short)}</button>`;
  const n = between.size;
  return `<div class="gd-l1"><span class="gd-subj">${n} commit${n === 1 ? "" : "s"}${line ? "" : " since they parted"}, up to: ${esc(to.subject)}</span></div>`
    + `<div class="gd-l2">${line ? `${end(from)}<span class="gd-sep">→</span>${end(to)}` : `${end(to)}<span class="g-dim">since it parted from</span>${end(from)}`}`
    + (shots.size ? `<span class="g-dim">${capturedIn(r, (s) => shots.has(s))}</span>` : "")
    + (atlas ? `<button class="gd-b gatl" data-gatlas="${esc(atlasKey(to, r))}" data-tip="${line ? "What changed between them on the app's screens" : "What the later one changed on the app's screens since they parted"}">${icon("map")}Atlas</button>` : "")
    + `<button class="gd-b gswap" data-gone="1">${icon("x")}One commit</button></div>`;
}

function detailHtml(): string {
  const range = rangeOf(commits, sel, other);
  if (range) return rangeHtml(range);
  const c = commits.find((x) => x.sha === sel);
  if (!c) return `<span class="g-dim">Pick a commit to see its branch, author and parents. ${keyCap("⏎")} opens the whole message, ${keyCap("⇧")} and a click on a second one picks all between.</span>`;
  const when = c.unix > 0 ? new Date(c.unix * 1000).toLocaleString() : "";
  const parents = c.parents.length
    ? c.parents.map((p) => {
      const known = commits.some((x) => x.sha === p);
      // A parent past the loaded frontier isn't a row yet: say so rather than offer a dead click.
      return known
        ? `<button class="gp" data-gsha="${p}" data-tip="Jump to this parent">${esc(p.slice(0, 7))}</button>`
        : `<span class="gp gp-off" data-tip="Not loaded yet; load more to reach it">${esc(p.slice(0, 7))}</span>`;
    }).join("")
    : `<span class="g-dim">root</span>`;
  const row = layout.rows.find((r) => r.c.sha === c.sha);
  const lane = row
    ? `<span class="gd-lane" data-tip="${escAttr(lineTip(row))}" style="--lc:${laneColor(row.line)}">`
      + `${row.label ? `on ${esc(row.label.name)}` : "no branch on this line"}`
      + `${row.merged.length ? ` · merges ${esc(row.merged.join(", "))}` : ""}</span>`
    : "";
  // A summary only: the full sha and the body live in the overlay. The short sha IS the copy button.
  return `<div class="gd-l1">${refChipsHtml(refChips(c.refs, 99))}`
    + `<span class="gd-subj" data-tip="${escAttr(c.subject)}">${esc(c.subject)}</span></div>`
    + `<div class="gd-l2">${lane}<span class="gd-sep">·</span><span>${esc(c.author)}</span>`
    + `<span class="g-dim">${esc(when)}</span><span class="gd-sep">·</span>`
    + `<button class="gd-sha-b" data-gcopy="${esc(c.sha)}" data-tip="Copy the full sha\n${esc(c.sha)}">${icon("copy")}${esc(c.short)}</button>`
    + `<span class="gd-par">parents ${parents}</span>`
    // Shares the `gswap` footprint with the overlay's close button, so closing lands under the pointer.
    + (atlas ? `<button class="gd-b gatl" data-gatlas="${esc(c.sha)}" data-tip="What it changed on the app's screens">${icon("map")}Atlas</button>` : "")
    + `<button class="gd-b gswap" data-gopen="${esc(c.sha)}" data-tip="Show the whole commit (⏎)">`
    + `${icon("arrowUpRight")}Full message</button></div>`;
}

// One commit in full, over the list rather than replacing the dialog, so Esc steps back
// to the graph (why graphEscape exists instead of main.ts calling closeGraph).
function renderCommit() {
  const el = $("graphCommit");
  const c = commits.find((x) => x.sha === open1);
  if (!c) { el.hidden = true; el.innerHTML = ""; return; }
  const row = layout.rows.find((r) => r.c.sha === c.sha);
  // Until the whole message lands, the subject alone shows, so the overlay never opens empty.
  const msg = msgs.get(c.sha);
  const body = msg === undefined ? undefined : msg.slice(c.subject.length).trim();
  const when = c.unix > 0 ? new Date(c.unix * 1000).toLocaleString() : "";
  const parents = c.parents.length
    ? c.parents.map((p) => {
      const known = commits.some((x) => x.sha === p);
      return known
        ? `<button class="gp" data-gsha="${p}" data-gjump="1" data-tip="Jump to this parent">${esc(p.slice(0, 12))}</button>`
        : `<span class="gp gp-off" data-tip="Not loaded yet; load more to reach it">${esc(p.slice(0, 12))}</span>`;
    }).join("")
    : `<span class="g-dim">none (root commit)</span>`;
  el.hidden = false;
  el.innerHTML = `<div class="gco-head">`
    + `<code class="gco-sha">${esc(c.sha)}</code>`
    + `<button class="gd-b" data-gcopy="${esc(c.sha)}">${icon("copy")}Sha</button>`
    + `<button class="gd-b" data-gcopymsg="1">${icon("copy")}Message</button>`
    + `<span class="gco-sp"></span>`
    + `<button class="diff-x" data-gclose1="1" data-tip="Back to the graph (Esc)">${icon("x", "solo")}</button></div>`
    + `<div class="gco-body">`
    + `<div class="gco-refs">${refChipsHtml(refChips(c.refs, 99))}</div>`
    + `<h3 class="gco-subj">${esc(c.subject)}</h3>`
    + (body === undefined
      ? `<div class="gco-nobody">Reading the message…</div>`
      : body
        ? `<pre class="gco-msg">${esc(body)}</pre>`
        : `<div class="gco-nobody">No message body; the subject is the whole commit message.</div>`)
    + `</div>`
    + `<div class="gco-meta">`
    + `<span><b>${esc(c.author)}</b></span><span class="g-dim">${esc(when)}</span>`
    + (row ? `<span class="gd-lane" style="--lc:${laneColor(row.line)}" data-tip="${escAttr(lineTip(row))}">`
      + `${row.label ? `on ${esc(row.label.name)}` : "no branch on this line"}`
      + `${row.merged.length ? ` · merges ${esc(row.merged.join(", "))}` : ""}</span>` : "")
    + `<span class="gco-sp"></span><span class="gd-par">parents ${parents}</span>`
    // A second close at the bottom right, where the pointer is when you finish reading.
    + `<button class="gd-b gswap gco-x2" data-gclose1="1" data-tip="Back to the graph (Esc)">${icon("x")}Close</button>`
    + `</div>`;
}

function openCommit(sha: string | null) {
  if (!sha) return;
  open1 = sha;
  renderCommit();
  $("graphCommit").focus();
  if (!msgs.has(sha)) void loadMessage(sha);
}

async function loadMessage(sha: string) {
  try {
    msgs.set(sha, await invoke<string>("git_commit_message", { workdir: root, sha }));
  } catch (e) {
    // Cache the failure too: a broken object store must not be re-asked on every ↑/↓.
    msgs.set(sha, `${commits.find((c) => c.sha === sha)?.subject ?? ""}\n\ncouldn't read this message: ${String(e)}`);
  }
  if (open1 === sha) renderCommit();
}
function closeCommit() {
  open1 = null;
  renderCommit();
  $("graphBody").focus();
}
export function graphEscape() {
  if (open1) { closeCommit(); return; }
  closeGraph();
}

function select(sha: string | null, reveal = false) {
  sel = sha;
  other = null;
  render();
  if (reveal && sha) $("graphBody").querySelector<HTMLElement>(`.grow[data-gsha="${sha}"]`)?.scrollIntoView({ block: "nearest" });
}

function extend(sha: string) {
  if (!sel) { select(sha); return; }
  other = sha === sel ? null : sha;
  render();
  $("graphBody").focus({ preventScroll: true });   // Shift's mousedown is held back, and the focus with it
  $("graphBody").querySelector<HTMLElement>(`.grow[data-gsha="${sha}"]`)?.scrollIntoView({ block: "nearest" });
}

function step(delta: number, further = false) {
  const rows = layout.rows;
  if (!rows.length) return;
  const at = rows.findIndex((r) => r.c.sha === (other ?? sel));
  const next = at < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + delta));
  if (further) extend(rows[next].c.sha); else select(rows[next].c.sha, true);
}

// ---------- the panel's own wiring ----------

$("graphClose").addEventListener("click", closeGraph);
$("graphRefresh").addEventListener("click", () => { void refresh(); });
$("graphScope").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-gscope]");
  if (b) void rescope(b.dataset.gscope as Scope);
});
// Its own listener: the subtitle is not in the list/strip/overlay loop below, so a branch
// added there for this chip would never fire.
$("graphSub").addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("[data-gmark]")) return;
  mark = null; marked = false;
  render();
});
// One delegated handler for list, strip and overlay: a parent chip carries the same data-gsha a row does.
for (const id of ["graphBody", "graphDetail", "graphCommit"]) {
  $(id).addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const copy = t.closest<HTMLElement>("[data-gcopy]");
    if (copy) {
      const sha = copy.dataset.gcopy!;
      writeText(sha).then(() => toast("Sha copied")).catch(() => toast(sha));
      return;
    }
    if (t.closest("[data-gcopymsg]")) {
      const c = commits.find((x) => x.sha === open1);
      const text = (open1 && msgs.get(open1)) || c?.subject || "";
      writeText(text).then(() => toast("Message copied")).catch(() => toast("copy failed"));
      return;
    }
    if (t.closest("[data-gclose1]")) { closeCommit(); return; }
    if (t.closest("[data-gmore]")) { void loadMore(); return; }
    const shot = t.closest<HTMLElement>("[data-gatlas]"), range = shot && rangeOf(commits, sel, other);
    const of = shot && (range?.to ?? commits.find((x) => x.sha === shot.dataset.gatlas));
    if (of) { host.atlas(shot!, root, label, of, range); return; }
    if (t.closest("[data-gone]")) { select(sel); return; }
    const opener = t.closest<HTMLElement>("[data-gopen]");
    if (opener) { openCommit(opener.dataset.gopen!); return; }
    const row = t.closest<HTMLElement>("[data-gsha]");
    if (!row) return;
    if (id === "graphBody" && (e as MouseEvent).shiftKey) { extend(row.dataset.gsha!); return; }
    // A parent chip in the strip or the overlay jumps; a row toggles its selection.
    if (row.dataset.gjump) { select(row.dataset.gsha!, true); closeCommit(); return; }
    // Out of a range, the one clicked stays: only a commit picked alone is let go by a second click.
    select(row.dataset.gsha === sel && !other ? null : row.dataset.gsha!, id !== "graphBody");
  });
}
// Shift+click would mark the text between the two rows.
$("graphBody").addEventListener("mousedown", (e) => { if (e.shiftKey) e.preventDefault(); });
// The left block's cap is a share of the panel's width, so a resize has to re-measure it.
window.addEventListener("resize", () => { if (graphOpen) sizeLeftColumn(); });
// ↑/↓ keep working while a commit is open, so messages can be read one commit at a time.
$("graphCommit").addEventListener("keydown", (e) => {
  if (!open1) return;
  if (e.key === "ArrowDown") { e.preventDefault(); step(1); openCommit(sel); }
  else if (e.key === "ArrowUp") { e.preventDefault(); step(-1); openCommit(sel); }
});
$("graphBody").addEventListener("dblclick", (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>("[data-gsha]");
  if (row) openCommit(row.dataset.gsha!);
});
// Prefetch near the bottom; loadMore's own guards keep a fast scroll from stacking requests.
$("graphBody").addEventListener("scroll", () => {
  if (!graphOpen || loading || !more) return;
  const b = $("graphBody");
  if (b.scrollHeight - b.scrollTop - b.clientHeight < PREFETCH_PX) void loadMore();
});
// Stopped here, so arrow keys never reach the terminal or the sidebar underneath.
$("graphBody").addEventListener("keydown", (e) => {
  if (!graphOpen) return;
  if (e.key === "ArrowDown") { e.preventDefault(); step(1, e.shiftKey); }
  else if (e.key === "ArrowUp") { e.preventDefault(); step(-1, e.shiftKey); }
  else if (e.key === "Home") { e.preventDefault(); if (layout.rows.length) select(layout.rows[0].c.sha, true); }
  else if (e.key === "Enter" && sel) { e.preventDefault(); openCommit(other ?? sel); }
});
