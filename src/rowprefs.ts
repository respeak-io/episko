// Which tags a sidebar session row draws beside its name (Settings › Sidebar), per kind of row. The
// rail is a fixed 232px, so every tag shown is name hidden; a hidden one is still in the hover card.

import type { SessKind } from "./types";

export type RowTag = "ctx" | "procs" | "cpu" | "checkout" | "drift" | "fanout" | "group" | "spawn";
/** One tag on one kind of row, `tag:kind`: the unit a switch turns off. */
export type RowCell = `${RowTag}:${SessKind}`;

// `kinds`: the rows the tag can appear on at all, so Settings offers no chip that would change nothing.
export interface RowTagDef { id: RowTag; label: string; sub: string; kinds: readonly SessKind[] }

export const ROW_KINDS: readonly { id: SessKind; label: string }[] = [
  { id: "agent", label: "Agents" }, { id: "task", label: "Tasks" }, { id: "shell", label: "Shells" },
];

// Settings lists them in this order; the row's own order is fixed in ./sidebarview.
export const ROW_TAGS: readonly RowTagDef[] = [
  { id: "ctx", label: "Context used", sub: "How full the context window is, at the row's right edge. A task keeps its state there either way.", kinds: ["agent"] },
  { id: "procs", label: "Processes", sub: "How many processes a pane runs beyond itself: a dev server, a build, a watcher.", kinds: ["agent", "task", "shell"] },
  { id: "cpu", label: "CPU", sub: "How much of the machine those processes use.", kinds: ["agent", "task", "shell"] },
  { id: "checkout", label: "Checkout", sub: "The branch mark that opens to the branch's name on hover, in layouts that put several checkouts side by side.", kinds: ["agent", "task", "shell"] },
  { id: "drift", label: "Other checkout", sub: "The branch a session writes to when it is not the checkout it was started in.", kinds: ["agent"] },
  { id: "fanout", label: "Background agents", sub: "How many of a session's background agents are done, as done/total.", kinds: ["agent"] },
  { id: "group", label: "Started together", sub: "How many panes a Maintenance session started at once, and a click that shows them side by side.", kinds: ["agent"] },
  { id: "spawn", label: "Started by an agent", sub: "That an agent started this session, or how many it started itself.", kinds: ["agent"] },
];

/** The tags Settings switches per kind of row; the context figure is a choice of its own (`ctxShow`). */
export const SWITCH_TAGS: readonly RowTagDef[] = ROW_TAGS.filter((t) => t.id !== "ctx");
export const ROW_CELLS: readonly RowCell[] = ROW_TAGS.flatMap((t) => t.kinds.map((k): RowCell => `${t.id}:${k}`));
const CELLS = new Set<string>(ROW_CELLS);
export const isRowCell = (x: string): x is RowCell => CELLS.has(x);

// Stores the hidden set, so a tag or kind added later shows by default for existing users.
// `ctx: "hover"` narrows a shown context figure to the open row and the one under the pointer.
export interface RowPrefs { hidden: RowCell[]; ctx?: "hover" }

export type CtxShow = "always" | "hover" | "off";
export const CTX_SHOWS: readonly { id: CtxShow; label: string; sub: string }[] = [
  { id: "always", label: "Always", sub: "On every row" },
  { id: "hover", label: "On hover", sub: "On the open row and the one under the pointer, so names get the room" },
  { id: "off", label: "Off", sub: "Only in the inspector and the row's hover card" },
];
export const ctxShow = (p: RowPrefs): CtxShow => (!rowShown(p, "ctx", "agent") ? "off" : p.ctx ?? "always");
export function withCtx(p: RowPrefs, v: CtxShow): RowPrefs {
  const hidden = p.hidden.filter((x) => x !== "ctx:agent");
  return v === "off" ? { hidden: [...hidden, "ctx:agent"] } : v === "hover" ? { hidden, ctx: "hover" } : { hidden };
}

// An agent's processes are in its card and the inspector; on its row they cost the name. The CPU
// figure moves on every row, so it waits to be asked for.
export const DEFAULT_ROWS: RowPrefs = { hidden: ["procs:agent", "cpu:agent", "cpu:task", "cpu:shell"] };
const defaults = (): RowPrefs => ({ hidden: [...DEFAULT_ROWS.hidden] });

// Unknown cells are dropped: a renamed tag must not come back hidden for whoever hid its predecessor.
export function parseRowPrefs(raw: string | null): RowPrefs {
  if (!raw) return defaults();
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v?.hidden)) return defaults();
    const hidden = (v.hidden as unknown[]).filter((x): x is RowCell => typeof x === "string" && isRowCell(x));
    return { hidden: [...new Set(hidden)], ...(v.ctx === "hover" ? { ctx: "hover" as const } : {}) };
  } catch { return defaults(); }
}

export const rowPrefsJson = (p: RowPrefs): string => JSON.stringify(p.ctx ? { hidden: p.hidden, ctx: p.ctx } : { hidden: p.hidden });

export const rowShown = (p: RowPrefs, tag: RowTag, kind: SessKind): boolean => !p.hidden.includes(`${tag}:${kind}`);

// Returns a new object so a caller cannot half-apply a change it then fails to persist.
export function toggleRowCell(p: RowPrefs, cell: RowCell): RowPrefs {
  return { ...p, hidden: p.hidden.includes(cell) ? p.hidden.filter((x) => x !== cell) : [...p.hidden, cell] };
}

/** The switched-off cells of SWITCH_TAGS, so neither row in Settings reports the other's change as its own. */
export const tagsHidden = (p: RowPrefs): RowCell[] => p.hidden.filter((c) => c !== "ctx:agent");
export const isDefaultRows = (p: RowPrefs): boolean =>
  tagsHidden(p).length === DEFAULT_ROWS.hidden.length && DEFAULT_ROWS.hidden.every((c) => p.hidden.includes(c));

/** Which halves of the process chip a row of this kind draws. */
export const loadShown = (p: RowPrefs, kind: SessKind) => ({ procs: rowShown(p, "procs", kind), cpu: rowShown(p, "cpu", kind) });
