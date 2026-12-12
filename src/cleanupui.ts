// The cleanup sheet (#cuDlg): what the fleet session proposed to close, each with its reason,
// ticked to go. Nothing is closed unless the user confirms here; a refused item is shown with why
// and cannot be ticked. ./mcp builds the rows, ./fleetagent decides the words (docs/mcp.md § Fleet).

import { $ } from "./dom";
import { esc } from "./format";
import { ACTION_WORD, applyOrder, cleanupGoText, type CleanupOutcome, type CleanupRow } from "./fleetagent";

export interface SheetRow extends CleanupRow { apply: () => Promise<{ ok: boolean; note: string }> }
export interface SheetResult { outcomes: CleanupOutcome[] | null; kept: CleanupRow[] }

let rows: SheetRow[] = [];
let ticked = new Set<number>();
let busy = false;
let settle: ((r: SheetResult) => void) | null = null;

export const cleanupOpen = (): boolean => settle !== null;

/** Shows the sheet; settles once the user cleans up (outcomes) or closes it (null). */
export function openCleanup(by: string, list: SheetRow[]): Promise<SheetResult> {
  if (settle) return Promise.reject(new Error("a cleanup sheet is already open"));
  rows = list;
  ticked = new Set(list.flatMap((r, i) => (r.refused ? [] : [i])));
  busy = false;
  $("cuTitle").textContent = `${by} proposes a cleanup`;
  paint();
  $("cuDlg").classList.add("show");
  $("cuScrim").classList.add("show");
  return new Promise((res) => { settle = res; });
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
  $("cuDlg").classList.remove("show");
  $("cuScrim").classList.remove("show");
  const s = settle;
  settle = null;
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

$("cuBody").addEventListener("change", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLInputElement>("input[data-cu]");
  if (!el || busy) return;
  const i = Number(el.dataset.cu);
  el.checked ? ticked.add(i) : ticked.delete(i);
  paint();
});
$("cuGo").addEventListener("click", () => { void apply(); });
$("cuCancel").addEventListener("click", cancel);
$("cuScrim").addEventListener("click", cancel);
// Capture phase at module scope, like ./syncreview, so Esc closes this before main.ts sees it.
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !settle) return;
  e.preventDefault(); e.stopImmediatePropagation();
  cancel();
}, true);
