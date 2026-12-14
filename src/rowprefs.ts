// Which tags a sidebar session row draws beside its name (Settings › Sidebar). The rail is a fixed
// 232px, so every tag shown is name hidden; a hidden tag is still in the row's tooltip and the inspector.

export type RowTag = "ctx" | "procs" | "cpu" | "procs-agent" | "cpu-agent" | "checkout" | "drift" | "fanout" | "group" | "spawn";

export interface RowTagDef { id: RowTag; label: string; sub: string }

// Settings lists them in this order; the row's own order is fixed in ./sidebarview.
export const ROW_TAGS: readonly RowTagDef[] = [
  { id: "ctx", label: "Context used", sub: "How full an agent's context window is, at the row's right edge. A task keeps its state there either way." },
  { id: "procs", label: "Processes of tasks and shells", sub: "How many processes a task or shell runs beyond itself: a dev server, a build, a watcher." },
  { id: "cpu", label: "CPU of tasks and shells", sub: "How much of the machine those processes use." },
  { id: "procs-agent", label: "Processes of agent sessions", sub: "How many processes an agent has started that are still running, such as a dev server it brought up." },
  { id: "cpu-agent", label: "CPU of agent sessions", sub: "How much of the machine an agent's processes use." },
  { id: "checkout", label: "Checkout", sub: "The branch mark that opens to the branch's name on hover, in layouts that put sessions of several checkouts side by side." },
  { id: "drift", label: "Other checkout", sub: "The branch a session writes to when it is not the checkout it was started in." },
  { id: "fanout", label: "Background agents", sub: "How many of a session's background agents are done, as done/total." },
  { id: "group", label: "Run group", sub: "How many panes a task run tiles, and a click that shows them side by side." },
  { id: "spawn", label: "Started by an agent", sub: "That an agent started this session, or how many it started itself." },
];

const IDS = new Set<string>(ROW_TAGS.map((t) => t.id));

// Stores the hidden set, so a tag added later shows by default for existing users.
export interface RowPrefs { hidden: RowTag[] }

// An agent's processes are in its card and the inspector; on its row they cost the name.
export const DEFAULT_ROWS: RowPrefs = { hidden: ["procs-agent", "cpu-agent"] };

// Unknown ids are dropped: a renamed tag must not come back hidden for whoever hid its predecessor.
export function parseRowPrefs(raw: string | null): RowPrefs {
  if (!raw) return { hidden: [...DEFAULT_ROWS.hidden] };
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v?.hidden)) return { hidden: [...DEFAULT_ROWS.hidden] };
    const hidden = (v.hidden as unknown[]).filter((x): x is RowTag => typeof x === "string" && IDS.has(x));
    return { hidden: [...new Set(hidden)] };
  } catch { return { hidden: [...DEFAULT_ROWS.hidden] }; }
}

export const rowPrefsJson = (p: RowPrefs): string => JSON.stringify({ hidden: p.hidden });

export const rowShown = (p: RowPrefs, id: RowTag): boolean => !p.hidden.includes(id);

// Returns a new object so a caller cannot half-apply a change it then fails to persist.
export function toggleRowTag(p: RowPrefs, id: RowTag): RowPrefs {
  return rowShown(p, id) ? { hidden: [...p.hidden, id] } : { hidden: p.hidden.filter((x) => x !== id) };
}

export const isDefaultRows = (p: RowPrefs): boolean =>
  p.hidden.length === DEFAULT_ROWS.hidden.length && DEFAULT_ROWS.hidden.every((t) => p.hidden.includes(t));

/** Which halves of the process chip a row draws: an agent session answers to its own pair of switches. */
export function loadShown(p: RowPrefs, agent: boolean): { procs: boolean; cpu: boolean } {
  return agent
    ? { procs: rowShown(p, "procs-agent"), cpu: rowShown(p, "cpu-agent") }
    : { procs: rowShown(p, "procs"), cpu: rowShown(p, "cpu") };
}

export function isRowTag(x: string): x is RowTag { return IDS.has(x); }
