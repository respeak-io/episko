// The ⌘K palette's ranking: the prefix that scopes a query, the fuzzy match that scores
// a row, and the frecency that breaks ties. No DOM; ./palui builds and paints the groups.

import type { Sess } from "./types";
import { readObj } from "./store";
import { esc } from "./format";

export interface PalItem {
  kind: "session" | "launch" | "command" | "action" | "task" | "fallback" | "ask" | "new";
  key: string;                 // stable key for frecency (commands/launches)
  label: string; labelHtml: string; sub?: string;
  sw?: string; icon?: string; glyph?: string;
  shortcut?: string[];         // right-aligned kbd hint, e.g. ["⌘","1"]
  on?: boolean;                // the current choice: a check where the hint would go
  session?: Sess;              // present on session rows → enables the ⌘K action panel
  go?: string;                 // drawn as a card with this word as its button (the waiting cleanup, a setting to apply)
  accent?: boolean;            // that card in the accent colour: something you chose to do, not something waiting
  lead?: boolean;              // Enter starts here: the ask row when the search found nothing
  end?: string;                // plain figures at the row's right edge
  line?: PalLine;              // how the row reads where it gets a single line
  stay?: boolean;              // leads to another page of the palette instead of closing it
  score?: number;
  run: () => void;
}
export interface PalLine { title: string; proj: string; state: string; cls: string; ext?: boolean }

// Frecency: recency × frequency with a ~30-day half-life, for stable command/launch keys.
export const frecency: Record<string, { n: number; t: number }> = readObj<{ n: number; t: number }>("cc-frecency");
export function frecScore(key: string): number { const f = frecency[key]; return f ? f.n * Math.pow(0.5, (Date.now() - f.t) / 2592000000) : 0; }
export function bumpFrec(key: string) { if (!key || key.startsWith("session:")) return; const f = frecency[key] || { n: 0, t: 0 }; f.n++; f.t = Date.now(); frecency[key] = f; localStorage.setItem("cc-frecency", JSON.stringify(frecency)); }
// A deletion rather than a hidden flag: using the thing again earns the row back.
export function forgetFrec(key: string) {
  if (!(key in frecency)) return;
  delete frecency[key];
  localStorage.setItem("cc-frecency", JSON.stringify(frecency));
}

// Subsequence match; null = no match, higher = better (contiguous runs and word starts score up).
export function fuzzy(text: string, q: string): { score: number; html: string } | null {
  if (!q) return { score: 0, html: esc(text) };
  const tl = text.toLowerCase(), ql = q.toLowerCase();
  const hit: number[] = []; let ti = 0, score = 0, run = 0;
  for (const c of ql) {
    let found = -1;
    for (let k = ti; k < tl.length; k++) if (tl[k] === c) { found = k; break; }
    if (found === -1) return null;
    // Backslash too: subtitles carry native paths, so on Windows no segment would be a word start.
    const boundary = found === 0 || /[\s/\\·._-]/.test(text[found - 1]);
    run = found === ti ? run + 1 : 1;
    score += 1 + run + (boundary ? 4 : 0) - found * 0.02;
    hit.push(found); ti = found + 1;
  }
  const set = new Set(hit); let html = "";
  for (let k = 0; k < text.length; k++) html += set.has(k) ? `<b class="hit">${esc(text[k])}</b>` : esc(text[k]);
  return { score, html };
}
// Match the label, falling back to the sub (unhighlighted) so a path/status still filters.
export function scoreItem(it: PalItem, term: string): PalItem | null {
  const m = fuzzy(it.label, term);
  if (m) return { ...it, labelHtml: m.html, score: m.score };
  if (term && it.sub) { const s = fuzzy(it.sub, term); if (s) return { ...it, labelHtml: esc(it.label), score: s.score - 2 }; }
  return null;
}
export type PalMode = "all" | "cmd" | "sess" | "filter" | "ask";
export function parsePal(raw: string): { mode: PalMode; term: string } {
  const s = raw.replace(/^\s+/, "");
  if (s[0] === "?") return { mode: "ask", term: s.slice(1).trim() };
  if (s[0] === ">" || s[0] === "⟩") return { mode: "cmd", term: s.slice(1).trim() };
  if (s[0] === "@") return { mode: "sess", term: s.slice(1).trim() };
  if (s[0] === "/") return { mode: "filter", term: s.slice(1).trim() };
  return { mode: "all", term: s.trim() };
}

/** A match worth Enter: about three points a character, what a run of the term inside a word earns. */
export const goodMatch = (score: number, term: string) => score >= 3 * term.replace(/\s+/g, "").length;
const wordCount = (term: string) => term.split(/\s+/).filter(Boolean).length;
/**
 * Whether the palette's Ask Episko row leads: for a question of `words` words or more, or when
 * nothing matched well. Otherwise it trails the matches, so a setting's name still offers the
 * setting first.
 */
export function askLeads(term: string, best: number | null, words: number): boolean {
  return wordCount(term) >= words || best == null || !goodMatch(best, term);
}
/**
 * Whether Enter asks: when nothing matched, or a sentence matched only as scattered letters. A
 * short term's weak match keeps Enter, since that is how an abbreviation matches.
 */
export function askOnEnter(term: string, best: number | null, words: number): boolean {
  return best == null || (wordCount(term) >= words && !goodMatch(best, term));
}

/**
 * Where the selection starts: the ask row when it holds the `lead`, else the best match, never a
 * change waiting for Apply or a row that starts a session. With only the ask row and those, it is
 * the ask row.
 */
export function defaultSel(flat: readonly PalItem[]): number {
  const lead = flat.findIndex((it) => it.lead);
  if (lead >= 0) return lead;
  const i = flat.findIndex((it) => it.kind !== "ask" && it.kind !== "new" && !it.accent);
  return i >= 0 ? i : Math.max(0, flat.findIndex((it) => it.kind !== "new"));
}

/** The opening page's few sessions: lowest rank first, the latest first within one. */
export function homeRows<T extends { rank: number; at: number }>(rows: readonly T[], max: number): T[] {
  return [...rows].sort((a, b) => a.rank - b.rank || b.at - a.at).slice(0, max);
}

export interface Box { x: number; y: number; w: number; h: number }
export type Dir = "up" | "down" | "left" | "right";
/**
 * The arrow keys where rows sit side by side: the nearest row that way, or the same one at an edge.
 * Up and down stay in the column; left and right take whatever lies closest in height.
 */
export function stepSel(boxes: readonly Box[], cur: number, dir: Dir): number {
  const c = boxes[cur];
  if (!c) return 0;
  const vert = dir === "up" || dir === "down", back = dir === "up" || dir === "left";
  const span = (b: Box, v: boolean): [number, number] => (v ? [b.y, b.y + b.h] : [b.x, b.x + b.w]);
  const [c0, c1] = span(c, vert), [s0, s1] = span(c, !vert);
  let best = cur, cost = Infinity;
  boxes.forEach((b, i) => {
    const [b0, b1] = span(b, vert), [t0, t1] = span(b, !vert);
    const ahead = back ? c0 - b1 : b0 - c1, aside = Math.max(0, t0 - s1, s0 - t1);
    if (i === cur || ahead < -1 || (vert && aside > 0)) return;
    const v = ahead + aside * 4 + Math.abs(t0 - s0) * 0.01;
    if (v < cost) { cost = v; best = i; }
  });
  return best;
}

/**
 * Typed free text can start a session on it: one without a project, and one in `here` (the
 * project on screen, if any). They go after the matches and the ask row (docs/sessions.md).
 */
export function startRows(term: string, mode: PalMode, here: string | null, run: (where: "loose" | "here") => void): PalItem[] {
  if (mode !== "all" || !term) return [];
  const first = `opens with “${term}” as its first prompt`;
  const rows: PalItem[] = [{
    kind: "new", key: "", label: "New session without project", labelHtml: esc("New session without project"),
    sub: `in your home folder · asks before every command · ${first}`, glyph: "＋", run: () => run("loose"),
  }];
  if (here) rows.push({ kind: "new", key: "", label: `New session in ${here}`, labelHtml: `New session in <b>${esc(here)}</b>`, sub: `this project · ${first}`, glyph: "＋", run: () => run("here") });
  return rows;
}
