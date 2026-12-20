// The proposal sheet (#cuDlg): what the fleet session proposed (a cleanup, agents for findings), each
// with its reason, ticked to go. Nothing happens unless the user confirms here; a refused row is shown
// with why and cannot be ticked. One sheet at a time, whichever kind (docs/mcp.md § Fleet).

import { $ } from "./dom";
import { asking } from "./confirm";
import { dlog } from "./debug";
import { esc } from "./format";
import { ACTION_WORD, applyOrder, cleanupGoText, type CleanupAction, type CleanupOutcome, type CleanupRow } from "./fleetagent";

export interface SheetItem { act: string; tone: "risk" | "quiet"; label: string; reason: string; where?: string; refused: string | null; warn?: string
  stamp?: string } // what the yes is about, when `warn` also holds figures that move by themselves
/** One kind of proposal's words. `wait`: the palette's card once it was put aside. */
export interface SheetKind {
  title: string; hint: string; keep: string; busy: string; danger: boolean;
  wait: { label: string; sub: (n: number) => string; glyph: string };
  go: (rows: readonly SheetItem[], ticked: ReadonlySet<number>) => string; // "" when nothing is ticked
}
/** `owner` is the proposing session; `again` reads the rows anew, in the same order, after *Later*. */
export interface SheetAsk<R, O> { kind: SheetKind; owner: string; again: () => Promise<R[]>; apply: (go: R[]) => Promise<O> }
export interface SheetDone<R, O> { done: O | null; kept: R[] }

let kind: SheetKind | null = null;
let apply: (go: SheetItem[]) => Promise<unknown> = async () => null;
let rows: SheetItem[] = [];
let ticked = new Set<number>();
let busy = false;
let applying = false; // past the last look: it runs to its end, whoever asked
let shown = false;
let aside = false; // put aside since the rows were last read
let reading = false;
let owner = "";
let reread: (() => Promise<SheetItem[]>) | null = null;
let settle: ((r: SheetDone<SheetItem, unknown>) => void) | null = null;
let onChange: () => void = () => {};
/** Called whenever a proposal starts, is put aside or settles: the header's dot reads it. */
export function setSheetHook(fn: () => void) { onChange = fn; }

export const sheetOpen = (): boolean => settle !== null;
/** A proposal put aside with *Later*: still undecided, back through this card in the palette's Fleet group. */
export function sheetWaiting(): { label: string; sub: string; glyph: string } | null {
  if (!settle || shown || !kind) return null;
  return { label: kind.wait.label, sub: kind.wait.sub(rows.filter((r) => !r.refused).length), glyph: kind.wait.glyph };
}

/** Shows the sheet; settles with what `apply` made of the ticked rows, or with null once it is closed. */
export function openSheet<R extends SheetItem, O>(list: R[], ask: SheetAsk<R, O>): Promise<SheetDone<R, O>> {
  if (settle) return Promise.reject(new Error("a proposal is already open"));
  kind = ask.kind;
  rows = list;
  ticked = new Set(list.flatMap((r, i) => (r.refused ? [] : [i])));
  busy = false; aside = false;
  owner = ask.owner; reread = ask.again;
  apply = (go) => ask.apply(go as R[]);
  $("cuIc").textContent = kind.danger ? "!" : "i"; // ./confirm's two glyphs
  $("cuTitle").textContent = kind.title;
  $("cuHint").textContent = kind.hint;
  $("cuKeep").textContent = kind.keep;
  $("cuGo").className = `cfm-btn ${kind.danger ? "danger" : "go"}`;
  $("cuDlg").className = `cfm srv ${kind.danger ? "k-warning" : "k-info"}`;
  const p = new Promise<SheetDone<SheetItem, unknown>>((res) => { settle = res; });
  void showSheet();
  return p as Promise<SheetDone<R, O>>;
}

export interface SheetRow extends CleanupRow, SheetItem { apply: () => Promise<{ ok: boolean; note: string }> }
/** A cleanup, as ./mcp read its rows. */
export const openCleanup = (by: string, list: SheetRow[], from: { owner: string; again: () => Promise<SheetRow[]> }): Promise<SheetDone<SheetRow, CleanupOutcome[]>> =>
  openSheet(list, { ...from, apply: cleanUp, kind: {
    title: `${by} proposes a cleanup`, hint: "Unticked ones stay as they are", keep: "Keep all", busy: "Cleaning up…", danger: true,
    go: (rs, t) => cleanupGoText(rs as SheetRow[], t),
    wait: { label: "Cleanup is waiting for you", sub: (n) => `${n} item${n === 1 ? "" : "s"} the Fleet agent proposed to close`, glyph: "⌫" },
  } });
/** How a cleanup's row is drawn, over what the agent asked for. */
export const cleanupItem = (action: CleanupAction): Pick<SheetItem, "act" | "tone"> =>
  ({ act: ACTION_WORD[action], tone: action === "close" || action === "remove_worktree" ? "risk" : "quiet" });

// One at a time, sessions before the worktrees they may sit in. Each in its own try: one item
// that throws must not leave the rest undone or the agent unanswered.
async function cleanUp(go: SheetRow[]): Promise<CleanupOutcome[]> {
  const out: CleanupOutcome[] = [];
  for (const r of [...go].sort(applyOrder)) {
    try {
      const o = await r.apply();
      out.push({ row: r, done: o.ok, note: o.note });
    } catch (e) {
      out.push({ row: r, done: false, note: String(e) });
    }
  }
  return out;
}

function setShown(on: boolean) {
  shown = on;
  $("cuDlg").classList.toggle("show", on);
  $("cuScrim").classList.toggle("show", on);
  onChange();
}
/** Brings a proposal put aside back in front; nothing when none waits. Hours may have passed, so
 *  its rows are read again: a session gone is refused, one now working says so. */
export async function showSheet() {
  if (!settle || shown || reading) return;
  if (aside && reread) {
    reading = true;
    try {
      const fresh = await reread();
      ticked = new Set(fresh.flatMap((r, i) => (r.refused || !ticked.has(i) ? [] : [i])));
      rows = fresh;
    } catch (e) {
      dlog("warn", `proposal rows could not be read again: ${e}`);
      ticked.clear(); // nothing goes on rows that could not be checked unless ticked anew
    } finally {
      reading = false;
    }
    if (!settle) return;
    aside = false;
  }
  paint();
  setShown(true);
}
/** The proposing session left: nobody is there to answer, so the proposal ends as declined. */
export function dropSheetOf(id: string) {
  if (settle && owner === id && !applying) finish({ done: null, kept: rows });
}

function paint() {
  $("cuBody").innerHTML = rows.map((r, i) => {
    const on = ticked.has(i) && !r.refused;
    return `<label class="srv-item cu-item${on ? "" : " off"}">`
      + `<span class="srv-h"><input type="checkbox" data-cu="${i}"${on ? " checked" : ""}${r.refused ? " disabled" : ""}>`
      + `<span class="cu-act cu-${r.tone}">${esc(r.act)}</span><b>${esc(r.label)}</b></span>`
      + `<span class="cu-why">${esc(r.reason)}</span>` + (r.where ? `<span class="cu-why mono">${esc(r.where)}</span>` : "")
      + (r.refused ? `<span class="cu-no">Can't: ${esc(r.refused)}</span>` : r.warn ? `<span class="cu-no">${esc(r.warn)}</span>` : "")
      + `</label>`;
  }).join("");
  const go = kind?.go(rows, ticked) ?? "";
  const btn = $("cuGo") as HTMLButtonElement;
  btn.textContent = busy ? kind?.busy ?? "" : go || "Nothing ticked";
  btn.disabled = busy || !go;
}

function finish(r: SheetDone<SheetItem, unknown>) {
  const s = settle;
  settle = null;
  setShown(false);
  s?.(r);
}

async function confirm() {
  if (busy || !settle) return;
  busy = true;
  paint();
  // The sheet may have stood there for an hour: a ticked row that means something else by now is shown
  // again instead of carried out.
  const mine = settle, same = await still(mine);
  if (settle !== mine) return; // its session closed meanwhile, which ended the proposal
  if (!same) { busy = false; paint(); return; }
  applying = true;
  const done = await apply(rows.filter((r, i) => ticked.has(i) && !r.refused)).finally(() => { applying = false; });
  finish({ done, kept: rows.filter((r, i) => r.refused || !ticked.has(i)) });
}

const means = (r: SheetItem) => `${r.refused ?? ""}\n${r.stamp ?? r.warn ?? ""}`;
async function still(mine: typeof settle): Promise<boolean> {
  if (!reread) return true;
  let moved = true;
  try {
    const fresh = await reread();
    if (settle !== mine) return false;
    moved = fresh.some((r, i) => ticked.has(i) && means(r) !== means(rows[i]));
    rows = fresh;
    ticked = new Set([...ticked].filter((i) => !fresh[i].refused));
  } catch (e) {
    dlog("warn", `proposal rows could not be read again: ${e}`);
  }
  if (moved) $("cuHint").textContent = "Something changed meanwhile. Look again, then confirm";
  return !moved;
}

const cancel = () => { if (!busy && settle) finish({ done: null, kept: rows }); };
// Later decides nothing: the agent's call is left waiting as it would be on a slow answer.
const later = () => { if (!busy && settle) { aside = true; setShown(false); } };

$("cuBody").addEventListener("change", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLInputElement>("input[data-cu]");
  if (!el || busy) return;
  const i = Number(el.dataset.cu);
  el.checked ? ticked.add(i) : ticked.delete(i);
  paint();
});
$("cuGo").addEventListener("click", () => { void confirm(); });
$("cuKeep").addEventListener("click", cancel);
$("cuLater").addEventListener("click", later);
$("cuScrim").addEventListener("click", later);
// Capture phase at module scope, like ./syncreview, so Esc closes this before main.ts sees it.
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !settle || !shown || asking()) return; // a question on top takes its own Esc
  e.preventDefault(); e.stopImmediatePropagation();
  later();
}, true);
