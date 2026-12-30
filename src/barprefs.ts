// Which controls stand in the top bar, the session header and beside PROJECTS (`cc-bars`; Settings ›
// Header buttons, or right-click the bar). Each stays in its ⋯ either way, so hiding one loses nothing
// (docs/native-ui.md § The ⋯ menus). Pure; ./barsui draws it.

import type { ViewGroup } from "./inspcards";

export type BarId = "top" | "stage" | "rail";
export type BarItem = "top:history" | "top:shelveAll" | "top:maint"
  | "stage:path" | "stage:history" | "stage:terminal" | "stage:shelve" | "stage:names"
  | "rail:sort" | "rail:newGroup" | "rail:addFolder";

export interface BarItemDef { id: BarItem; label: string; hint: string } // `hint`: Settings' sentence for the switch
export interface BarDef { id: BarId; label: string; hint: string; where: string; aliases: string[]; items: readonly BarItemDef[] }

// Menu and Settings order; the bar's own order is fixed in index.html.
export const BARS: readonly BarDef[] = [
  { id: "top", label: "Buttons in the top bar", hint: "What stands beside ⋯ and Settings at the top of the window.", where: "the top bar",
    aliases: ["header", "title bar", "history", "sign off", "shelve all", "maintenance", "chip"], items: [
      { id: "top:history", label: "History, all projects", hint: "Every past conversation, in any project." },
      { id: "top:shelveAll", label: "Shelve all sessions", hint: "Puts the whole fleet away in one go, after asking what to keep." },
      { id: "top:maint", label: "Maintenance while all is quiet", hint: "Off, its chip shows only while a project needs something or a check is running." },
    ] },
  { id: "stage", label: "What the session header shows", hint: "Beside a session's name, ▶ Run and ＋ Session.", where: "the session header",
    aliases: ["header", "toolbar", "path", "folder", "history", "terminal", "shelve", "run", "labels", "icons"], items: [
      { id: "stage:path", label: "Folder path", hint: "Click it to copy. Off, hover the project's name to see it." },
      { id: "stage:history", label: "History of this project", hint: "Reopens a past session of the project on screen." },
      { id: "stage:terminal", label: "Terminal", hint: "Opens a plain terminal in the session's folder." },
      { id: "stage:shelve", label: "Shelve this session", hint: "Stops it and keeps it in the sidebar to resume later." },
      { id: "stage:names", label: "Names on the buttons", hint: "Writes History, Terminal and Run beside their icons." },
    ] },
  { id: "rail", label: "Buttons beside Projects", hint: "What stands at the top of the sidebar.", where: "the Projects heading",
    aliases: ["sidebar", "sort", "group", "add project", "folder"], items: [
      { id: "rail:sort", label: "Sort order", hint: "Each click takes the next order." },
      { id: "rail:newGroup", label: "New group", hint: "Names a group to put projects in." },
      { id: "rail:addFolder", label: "Add a project folder", hint: "Opens the folder picker." },
    ] },
];

const ITEMS = BARS.flatMap((b) => b.items);
const IDS = new Set<string>(ITEMS.map((i) => i.id));
export const isBarItem = (x: unknown): x is BarItem => typeof x === "string" && IDS.has(x);
export const barDef = (id: BarId): BarDef => BARS.find((b) => b.id === id)!;

// Hidden is stored, not shown: nothing stored is an install that had these buttons, and it keeps them.
export interface BarPrefs { hidden: BarItem[] }
/** What a fresh install starts with: every bar tidy, its verbs in the ⋯. */
export const FRESH_BARS: BarPrefs = { hidden: ITEMS.map((i) => i.id) };

export function parseBarPrefs(raw: string | null): BarPrefs {
  try {
    const v = JSON.parse(raw ?? "null");
    return { hidden: Array.isArray(v?.hidden) ? [...new Set((v.hidden as unknown[]).filter(isBarItem))] : [] };
  } catch { return { hidden: [] }; }
}
export const barPrefsJson = (p: BarPrefs): string => JSON.stringify({ hidden: p.hidden });
export const barShown = (p: BarPrefs, id: BarItem): boolean => !p.hidden.includes(id);
export const barHidden = (p: BarPrefs, bar: BarId): BarItem[] => p.hidden.filter((x) => x.startsWith(`${bar}:`));

// A new object, so a caller cannot half-apply a change it then fails to persist.
export const toggleBarItem = (p: BarPrefs, id: BarItem): BarPrefs =>
  ({ hidden: barShown(p, id) ? [...p.hidden, id] : p.hidden.filter((x) => x !== id) });

/** The bar's right-click menu: what stands in it, then the way to Settings (./inspcards' kinds). */
export function barMenuSpec(p: BarPrefs, bar: BarId): ViewGroup[] {
  const w = barDef(bar).where.replace(/^the /, "");
  return [
    { label: `${w[0].toUpperCase()}${w.slice(1)} shows`, items: barDef(bar).items.map((i) => ({ id: `show:${i.id}`, label: i.label, kind: "show", checked: barShown(p, i.id) })) },
    { items: [{ id: "settings", label: "Header button settings…", kind: "open" }] },
  ];
}

export function barHiddenToast(id: BarItem): string {
  const bar = BARS.find((b) => b.items.some((i) => i.id === id))!;
  return `${bar.items.find((i) => i.id === id)!.label} hidden. Right-click ${bar.where} or Settings › Header buttons brings it back.`;
}
