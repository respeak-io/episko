// The cleanup sheet (#cuDlg): what the fleet session proposed to close, each with its reason,
// ticked to go. Nothing is closed unless the user confirms here; a refused item is shown with why
// and cannot be ticked. ./mcp builds the rows, ./fleetagent decides the words (docs/mcp.md § Fleet).

import { $ } from "./dom";
import { asking } from "./confirm";
import { dlog } from "./debug";
import { esc } from "./format";
import { ACTION_WORD, applyOrder, cleanupGoText, type CleanupOutcome, type CleanupRow } from "./fleetagent";

export interface SheetRow extends CleanupRow { apply: () => Promise<{ ok: boolean; note: string }> }
export interface SheetResult { outcomes: CleanupOutcome[] | null; kept: CleanupRow[] }

let rows: SheetRow[] = [];
let ticked = new Set<number>();
let busy = false;
let shown = false;
let aside = false; // put aside since the rows were last read
let reading = false;
let owner = "";
let reread: (() => Promise<SheetRow[]>) | null = null;
let settle: ((r: SheetResult) => void) | null = null;
let onChange: () => void = () => {};
/** Called whenever a proposal starts, is put aside or settles: the header's dot reads it. */
export function setCleanupHook(fn: () => void) { onChange = fn; }

export const cleanupOpen = (): boolean => settle !== null;
/** A proposal put aside with *Later*: still undecided, back through the palette's Fleet group. */
export const cleanupWaiting = (): boolean => settle !== null && !shown;
export const cleanupCount = (): number => rows.filter((r) => !r.refused).length;

/** Shows the sheet; settles once the user cleans up (outcomes) or closes it (null). `owner` is the
 *  proposing session and `again` reads the rows anew, for a sheet brought back after *Later*. */
export function openCleanup(by: string, list: SheetRow[], from: { owner: string; again: () => Promise<SheetRow[]> }): Promise<SheetResult> {
  if (settle) return Promise.reject(new Error("a cleanup sheet is already open"));
  rows = list;
  ticked = new Set(list.flatMap((r, i) => (r.refused ? [] : [i])));
  busy = false; aside = false;
  owner = from.owner; reread = from.again;
  $("cuTitle").textContent = `${by} proposes a cleanup`;
  const p = new Promise<SheetResult>((res) => { settle = res; });
  showCleanup();
  return p;
}

function setShown(on: boolean) {
  shown = on;
  $("cuDlg").classList.toggle("show", on);
  $("cuScrim").classList.toggle("show", on);
  onChange();
}
/** Brings a proposal put aside back in front; nothing when none waits. Hours may have passed, so
 *  its rows are read again: a session gone is refused, one now working says so. */
export async function showCleanup() {
  if (!settle || shown || reading) return;
  if (aside && reread) {
    reading = true;
    try {
      const fresh = await reread();
      ticked = new Set(fresh.flatMap((r, i) => (r.refused || !ticked.has(i) ? [] : [i])));
      rows = fresh;
    } catch (e) {
      dlog("warn", `cleanup rows could not be read again: ${e}`);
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
/** The proposing session left: nobody is there to answer, so the proposal ends as *Keep all*. */
export function dropCleanupOf(id: string) {
  if (settle && owner === id && !busy) finish({ outcomes: null, kept: rows });
}

function paint() {
  $("cuBody").innerHTML = rows.map((r, i) => {
    const on = ticked.has(i) && !r.refused;
    return `<label class="srv-item cu-item${on ? "" : " off"}">`
      + `<span class="srv-h"><input type="checkbox" data-cu="${i}"${on ? " checked" : ""}${r.refused ? " disabled" : ""}>`
      + `<span class="cu-act cu-${r.action}">${esc(ACTION_WORD[r.action])}</span><b>${esc(r.label)}</b></span>`
      + `<span class="cu-why">${esc(r.reason)}</span>`
      + (r.refused ? `<span class="cu-no">Can't: ${esc(r.refused)}</span>` : r.warn ? `<span class="cu-no">${esc(r.warn)}</span>` : "")
      + `</label>`;
  }).join("");
  const go = cleanupGoText(rows, ticked);
  const btn = $("cuGo") as HTMLButtonElement;
  btn.textContent = busy ? "Cleaning up…" : go || "Nothing ticked";
  btn.disabled = busy || !go;
}

function finish(r: SheetResult) {
  const s = settle;
  settle = null;
  setShown(false);
  s?.(r);
}

// One at a time, sessions before the worktrees they may sit in. Each in its own try: one item
// that throws must not leave the rest undone or the agent unanswered.
async function apply() {
  if (busy || !settle) return;
  busy = true;
  paint();
  const go = rows.map((r, i) => ({ r, i })).filter(({ r, i }) => ticked.has(i) && !r.refused).sort((a, b) => applyOrder(a.r, b.r));
  const outcomes: CleanupOutcome[] = [];
  for (const { r } of go) {
    try {
      const o = await r.apply();
      outcomes.push({ row: r, done: o.ok, note: o.note });
    } catch (e) {
      outcomes.push({ row: r, done: false, note: String(e) });
    }
  }
  finish({ outcomes, kept: rows.filter((r, i) => r.refused || !ticked.has(i)) });
}

const cancel = () => { if (!busy && settle) finish({ outcomes: null, kept: rows }); };
// Later decides nothing: the agent's call is left waiting as it would be on a slow answer.
const later = () => { if (!busy && settle) { aside = true; setShown(false); } };

$("cuBody").addEventListener("change", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLInputElement>("input[data-cu]");
  if (!el || busy) return;
  const i = Number(el.dataset.cu);
  el.checked ? ticked.add(i) : ticked.delete(i);
  paint();
});
$("cuGo").addEventListener("click", () => { void apply(); });
$("cuKeep").addEventListener("click", cancel);
$("cuLater").addEventListener("click", later);
$("cuScrim").addEventListener("click", later);
// Capture phase at module scope, like ./syncreview, so Esc closes this before main.ts sees it.
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !settle || !shown || asking()) return; // a question on top takes its own Esc
  e.preventDefault(); e.stopImmediatePropagation();
  later();
}, true);
