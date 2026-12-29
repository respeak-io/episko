// Which inspector cards show and which are folded (`cc-insp-cards`), the one "Inspector shows"
// menu, and the plan's window. View state only: every setting stays in Settings (docs/native-ui.md
// § Inspector cards). Pure; ./state reads the key through ./store.

import type { Todo } from "./types";

export type CardId = "branch" | "procs" | "questions" | "plan" | "context";

export interface CardDef {
  id: CardId;
  label: string;
  hint: string;   // Settings' sentence for the switch
  sub?: string;   // the menu's second line
  foldable: boolean;
}

// Menu and Settings order. Status and the act cards are absent on purpose: they never hide.
export const CARDS: readonly CardDef[] = [
  { id: "branch", label: "Branch and working set", hint: "The branch, what is uncommitted, and fetch, pull and push.", foldable: false },
  { id: "procs", label: "Processes", hint: "What the pane runs and what it started, each with its figures.", foldable: true },
  { id: "questions", label: "Your questions", hint: "Your prompts, newest first; click one to jump back to it.", foldable: true },
  { id: "plan", label: "Plan", hint: "The agent's todo list, around the step it is on.", sub: "only while the agent keeps a plan", foldable: true },
  { id: "context", label: "Context", hint: "Every file the agent touched, or its last tool calls.", foldable: true },
];
const IDS = new Set<string>(CARDS.map((c) => c.id));
export const FOLDABLE: readonly CardId[] = CARDS.filter((c) => c.foldable).map((c) => c.id);
export const cardLabel = (id: CardId) => CARDS.find((c) => c.id === id)!.label;
export const isCardId = (x: unknown): x is CardId => typeof x === "string" && IDS.has(x);

// Hidden is stored, not shown, so a card added later shows for everyone (as ./footprefs does).
export interface InspCards { hidden: CardId[]; folded: CardId[] }

const ids = (v: unknown, keep: (id: CardId) => boolean = () => true): CardId[] =>
  Array.isArray(v) ? [...new Set(v.filter(isCardId).filter(keep))] : [];

/** `raw` null is a key never written: `cc-outline.enabled === false` then carries over as a hidden Your questions. */
export function parseInspCards(raw: Record<string, unknown> | null, outlineOn: boolean): InspCards {
  if (!raw) return { hidden: outlineOn ? [] : ["questions"], folded: [] };
  return { hidden: ids(raw.hidden), folded: ids(raw.folded, (id) => FOLDABLE.includes(id)) };
}

export const inspCardsJson = (p: InspCards) => JSON.stringify({ hidden: p.hidden, folded: p.folded });
export const cardShown = (p: InspCards, id: CardId) => !p.hidden.includes(id);
export const cardFolded = (p: InspCards, id: CardId) => p.folded.includes(id);

// Each returns a new object, so a caller cannot half-apply a change it then fails to persist.
export function toggleCardShown(p: InspCards, id: CardId): InspCards {
  return { ...p, hidden: cardShown(p, id) ? [...p.hidden, id] : p.hidden.filter((x) => x !== id) };
}
export function toggleCardFold(p: InspCards, id: CardId): InspCards {
  if (!FOLDABLE.includes(id)) return p;
  return { ...p, folded: cardFolded(p, id) ? p.folded.filter((x) => x !== id) : [...p.folded, id] };
}
export const foldEvery = (p: InspCards, fold: boolean): InspCards => ({ ...p, folded: fold ? [...FOLDABLE] : [] });

/** "Unfold every card" once every foldable card that shows is folded; a hidden one has no say. */
export function everyFolded(p: InspCards): boolean {
  const shown = FOLDABLE.filter((id) => cardShown(p, id));
  return shown.length > 0 && shown.every((id) => cardFolded(p, id));
}

// ---------- the one menu ----------
// `kind` is what an item does. A number, a choice or a behaviour switch belongs in Settings,
// so a kind outside these four is a test failure (test/inspcards.test.ts).
export type ViewItemKind = "copy" | "show" | "fold" | "open";
export interface ViewItem { id: string; label: string; kind: ViewItemKind; sub?: string; checked?: boolean }
export interface ViewGroup { label?: string; items: ViewItem[] }

export function inspMenuSpec(p: InspCards, selection: boolean): ViewGroup[] {
  const all = everyFolded(p);
  return [
    { items: selection ? [{ id: "copy", label: "Copy", kind: "copy" }] : [] },
    { label: "Inspector shows", items: CARDS.map((c) => ({ id: `show:${c.id}`, label: c.label, sub: c.sub, kind: "show", checked: cardShown(p, c.id) })) },
    { items: [
      { id: all ? "unfold" : "fold", label: all ? "Unfold every card" : "Fold every card", kind: "fold" },
      { id: "settings", label: "Inspector settings…", kind: "open" },
    ] },
  ];
}

export const hiddenToast = (label: string) =>
  `${label} hidden. Right-click the inspector or Settings › Inspector brings it back.`;

// ---------- the plan's window ----------
// Done steps before the live one fold into one line; the live step and up to NEXT after it show.
const NEXT = 3;
export interface PlanWindow { done: number; rows: Todo[]; more: number; windowed: boolean }

export function planWindow(todos: readonly Todo[], all: boolean): PlanWindow {
  let at = todos.findIndex((t) => t.status === "in_progress");
  if (at < 0) at = todos.findIndex((t) => t.status !== "completed");
  if (at < 0) at = todos.length;
  const before = todos.slice(0, at);
  const done = before.filter((t) => t.status === "completed").length;
  const shown = [...before.filter((t) => t.status !== "completed"), ...todos.slice(at, at + 1 + NEXT)];
  const more = Math.max(0, todos.length - at - 1 - NEXT);
  const windowed = done > 0 || more > 0;
  if (all) return { done: 0, rows: [...todos], more: 0, windowed };
  return { done, rows: shown, more, windowed };
}
