// The ⋯ menus: the top bar's "More", the stage header's "More for this session" and the rail's "Projects". Verbs
// only, each still reachable elsewhere (docs/native-ui.md § The ⋯ menus). Pure.

import type { MenuGroup } from "./menu";

export type TopMoreId = "history" | "shelveAll" | "maint" | "keys";
export type StageMoreId = "terminal" | "history" | "shelve" | "copyPath" | "reveal";

export interface TopMoreIn {
  /** A project is on the stage, so ⌘⇧H opens History scoped to it, not this row's all projects. */
  scoped: boolean;
  historyKey: string; // comboText of the binding; "" when unbound or switched off
}

export function topMoreSpec(i: TopMoreIn): MenuGroup[] {
  return [
    { items: [{ id: "history", label: "History, all projects", kbd: i.scoped ? undefined : i.historyKey || undefined }] },
    { items: [{ id: "shelveAll", label: "Shelve all sessions…" }] },
    { items: [{ id: "maint", label: "Maintenance" }, { id: "keys", label: "Keyboard shortcuts" }] },
  ];
}

export interface StageMoreIn {
  /** The project pane, the fleet or a review: the pane has its own Terminal and History, or no one project. */
  bare: boolean;
  cwd: boolean;   // a folder the verbs act on (activeCwd)
  path: boolean;  // the header names a folder (setHeadPath)
  shelve: boolean; // canShelve of the session on stage
  keys: { terminal: string; history: string; reveal: string };
}

const k = (s: string) => s || undefined;

export function stageMoreSpec(i: StageMoreIn): MenuGroup[] {
  const here = !i.bare && i.cwd;
  return [
    { items: [
      ...(here ? [
        { id: "terminal", label: "Open a terminal here", kbd: k(i.keys.terminal) },
        { id: "history", label: "History of this project", kbd: k(i.keys.history) },
      ] : []),
      ...(i.shelve ? [{ id: "shelve", label: "Shelve this session" }] : []),
    ] },
    { items: i.path ? [
      { id: "copyPath", label: "Copy the folder path" },
      ...(i.cwd ? [{ id: "reveal", label: "Reveal the folder", kbd: k(i.keys.reveal) }] : []),
    ] : [] },
  ];
}

/** The ⋯ is drawn only when its menu would hold something. */
export const stageMoreShown = (i: StageMoreIn): boolean => stageMoreSpec(i).some((g) => g.items.length > 0);

export type ProjMoreId = `sort:${string}` | "newGroup" | "addFolder" | "collapseAll" | "expandAll";

export interface ProjMoreIn {
  sort: string;
  sorts: readonly { id: string; label: string }[];
  /** How many project groups are open and how many folded: each fold-all row only where it changes something. */
  open: number;
  folded: number;
}

/** The ⋯ beside the PROJECTS heading. Sort order is a ticked group, since ./menu has no submenus. */
export function projMoreSpec(i: ProjMoreIn): MenuGroup[] {
  return [
    { label: "Sort order", items: i.sorts.map((s) => ({ id: `sort:${s.id}`, label: s.label, checked: s.id === i.sort })) },
    { items: [{ id: "newGroup", label: "New group…" }, { id: "addFolder", label: "Add a project folder…" }] },
    { items: [
      ...(i.open ? [{ id: "collapseAll", label: "Collapse all groups" }] : []),
      ...(i.folded ? [{ id: "expandAll", label: "Expand all groups" }] : []),
    ] },
  ];
}
