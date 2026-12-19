// The conversation outline: the prompts you sent, listed as anchors back into the pane's
// scrollback. Rules only — ./terminal owns the anchors and ./inspectorview draws the rows.
// In memory only, like a tool payload: a prompt is conversation and never reaches storage.

import type { Prompt, Relay } from "./types";

export interface OutlinePrefs {
  enabled: boolean;
  // Rendered lines a folded row shows. The fold is CSS line-clamp, so a wrapped one-liner
  // and a five-line prompt cost the same height, which is what the rail's width needs.
  lines: number;
  hover: boolean; // resting on a row unfolds it
}

export const OUTLINE_DEFAULTS: OutlinePrefs = { enabled: true, lines: 3, hover: true };
export const OUTLINE_LINES = [1, 2, 3, 5];
export const OUTLINE_SHOW = 6; // rows before the list folds; the rest are one click away

export function clampOutlinePrefs(p: Partial<OutlinePrefs> | null | undefined): OutlinePrefs {
  const lines = Number(p?.lines);
  return {
    enabled: p?.enabled !== false,
    lines: OUTLINE_LINES.includes(lines) ? lines : OUTLINE_DEFAULTS.lines,
    hover: p?.hover !== false,
  };
}

// A memory bound, not a display one: a pane's scrollback runs out long before this, and a
// row whose anchor has gone is still worth reading.
export const PROMPT_CAP = 200;
const TEXT_CAP = 4000; // as ./toolio caps a payload, and for the same reason

export function cleanPrompt(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const t = raw.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > TEXT_CAP ? t.slice(0, TEXT_CAP) + "…" : t;
}

/** The single line a tooltip or a folded row falls back to: your words before any paste. */
export function promptLabel(text: string): string {
  const prose = promptParts(text).find((x) => x.kind === "text");
  const first = (prose?.kind === "text" ? prose.text : promptFlat(text)).split("\n").find((l) => l.trim()) ?? "";
  return first.length > 120 ? first.slice(0, 120) + "…" : first;
}

// ---------- tagged blocks inside a question: a paste, a pasted <system-reminder>, a file ----------

export interface PromptBlock { name: string; attrs: [string, string][]; tag: string; body: string; cut: boolean }
export type PromptPart = { kind: "text"; text: string } | { kind: "block"; block: PromptBlock };

// A tag counts only alone on its line, so `<div>` mid-sentence stays prose.
const OPEN_TAG = /^\s*<([A-Za-z][\w.:-]*)((?:\s[^<>]*)?)>\s*$/;
const CLOSE_TAG = /^\s*<\/([A-Za-z][\w.:-]*)(?:\s[^<>]*)?>\s*$/; // Claude Code repeats the id on the close
const ATTR = /([\w.:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
const FENCE = /^\s*(```|~~~)/;
const trimNl = (s: string) => s.replace(/^\n+|\n+$/g, "");

function openTag(line: string): RegExpExecArray | null {
  const m = OPEN_TAG.exec(line);
  return m && !m[2].trimEnd().endsWith("/") ? m : null;
}

function closeAt(lines: readonly string[], from: number, name: string): number {
  let depth = 0;
  for (let j = from; j < lines.length; j++) {
    if (openTag(lines[j])?.[1] === name) depth++;
    else if (CLOSE_TAG.exec(lines[j])?.[1] === name && depth-- === 0) return j;
  }
  return -1;
}

/**
 * A question as prose and tagged blocks. A block needs its close, except the last one in a
 * text cleanPrompt cut short (its `…` is the mark). Nothing inside a code fence opens one.
 */
export function promptParts(text: string): PromptPart[] {
  if (!text.includes("<")) return text ? [{ kind: "text", text }] : [];
  const lines = text.split("\n");
  const out: PromptPart[] = [];
  let prose: string[] = [];
  let fenced = false;
  const flush = () => { const t = trimNl(prose.join("\n")); if (t) out.push({ kind: "text", text: t }); prose = []; };
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) fenced = !fenced;
    const m = fenced ? null : openTag(lines[i]);
    const end = m ? closeAt(lines, i + 1, m[1]) : -1;
    const cut = !!m && end < 0 && i < lines.length - 1 && text.endsWith("…");
    if (!m || (end < 0 && !cut)) { prose.push(lines[i]); continue; }
    flush();
    const stop = end < 0 ? lines.length : end;
    const body = lines.slice(i + 1, stop).join("\n");
    const attrs = [...m[2].matchAll(ATTR)].map((a): [string, string] => [a[1], a[2] ?? a[3] ?? ""]);
    out.push({ kind: "block", block: { name: m[1], attrs, tag: lines[i].trim(), body: trimNl(cut ? body.replace(/…$/, "") : body), cut } });
    i = stop;
  }
  flush();
  return out;
}

/** `pasted_content` → "Pasted content". */
export function blockLabel(name: string): string {
  const s = name.replace(/[_-]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function linesText(b: PromptBlock): string {
  const n = b.body ? b.body.split("\n").length : 0;
  return `${n}${b.cut ? "+" : ""} line${n === 1 ? "" : "s"}`;
}

/** One line per block, for the surfaces too narrow to fold one open. */
export function promptFlat(text: string): string {
  if (!text.includes("</") && !text.endsWith("…")) return text;
  return promptParts(text).map((x) => (x.kind === "text" ? x.text : `[${blockLabel(x.block.name)} · ${linesText(x.block)}]`)).join("\n");
}

// Turns Claude submits as `user` that nobody typed: a slash command's echo, a `!` shell line,
// an image's sidecar, the notification a background task finished. `UserPromptSubmit` fires for
// these as if you had pressed Enter, so both paths drop them — and only at the START of a
// message, since a `<system-reminder>` pasted INTO a real question leaves it a real question.
const ENVELOPES = [
  "<command-name>", "<command-message>", "<command-args>", "<local-command-stdout>",
  "<local-command-caveat>", "<system-reminder>", "<task-notification>",
  "<bash-input>", "<bash-stdout>", "<bash-stderr>",
  "Caveat: The messages below were generated by the user", "[Request interrupted by user",
  "[Image: ", // what a pasted image files beside the question; `[Image #1] …` IS the question
];
export const isEnvelope = (text: string): boolean => ENVELOPES.some((e) => text.startsWith(e));

// A turn another agent submitted. Listed, since the conversation answered it, but as theirs:
// the frame comes off so the row says who sent what. The transcript adds a preamble the hook lacks.
const RELAY_HEAD = /^(?:Another Claude session sent a message[^:\n]*:\n)?<(agent-message|cross-session-message)\b([^>]*)>\n?/;
const HANDBACK = "[Subagent hand-back]";
const attr = (attrs: string, k: string) => new RegExp(`(?:^|\\s)${k}="([^"]*)"`).exec(attrs)?.[1] ?? "";

export function parseRelay(text: string): { relay: Relay; body: string } | null {
  const m = RELAY_HEAD.exec(text);
  if (!m) return null;
  const kind = m[1] === "agent-message" ? "agent" : "session";
  const from = attr(m[2], "from");
  let body = text.slice(m[0].length).replace(new RegExp(`\\s*</${m[1]}>\\s*$`), "");
  const report = body.startsWith(HANDBACK);
  if (report) { // the harness's warning, then the report indented two columns so it cannot forge a frame
    const at = body.indexOf("\n", body.indexOf("The report follows:"));
    body = (at < 0 ? "" : body.slice(at + 1)).replace(/^ {2}/gm, "");
  }
  const name = attr(m[2], "from-name") || (kind === "agent" ? `agent ${from.slice(0, 7)}` : "another session");
  return { relay: { kind, from, name, report }, body: body.trim() };
}

/** What a list draws for one message: the relay's own words when it is one, else the text as typed. */
export function promptFrom(text: string): { text: string; relay?: Relay } {
  const r = parseRelay(text);
  return r ? { text: r.body || "(empty message)", relay: r.relay } : { text };
}

// The outline's rows, oldest first. Only your questions are numbered, and a run of relays (a
// fan-out's agents reporting back one after another) folds into one row, so they cannot bury them.
export type OutlineItem =
  | { kind: "ask"; p: Prompt; n: number }
  | { kind: "relay"; p: Prompt }
  | { kind: "relays"; id: string; ps: Prompt[] }
  | { kind: "compact"; p: Prompt };

export function outlineItems(list: readonly Prompt[]): OutlineItem[] {
  const out: OutlineItem[] = [];
  let n = 0;
  for (let i = 0; i < list.length;) {
    const p = list[i];
    if (p.compact) { out.push({ kind: "compact", p }); i++; continue; }
    if (!p.relay) { out.push({ kind: "ask", p, n: ++n }); i++; continue; }
    let j = i;
    while (j < list.length && list[j].relay) j++;
    out.push(j - i > 1 ? { kind: "relays", id: p.id, ps: list.slice(i, j) } : { kind: "relay", p });
    i = j;
  }
  return out;
}

let seq = 0;
// Guards a resend of one submit (Codex reports a message twice, started and completed),
// never asking the same thing twice on purpose: a repeat a turn later is its own entry.
const REPEAT_MS = 1500;

/** Returns the entry so the caller can anchor it; null when there is nothing to list. */
export function notePrompt(list: Prompt[], raw: unknown, now: number): Prompt | null {
  const clean = cleanPrompt(raw);
  if (!clean || isEnvelope(clean)) return null;
  const { text, relay } = promptFrom(clean);
  const last = list[list.length - 1];
  if (last && last.text === text && now - last.at < REPEAT_MS) return null;
  const p: Prompt = { id: `p${++seq}`, text, at: now, ...(relay && { relay }) };
  list.push(p);
  if (list.length > PROMPT_CAP) list.splice(0, list.length - PROMPT_CAP);
  return p;
}

// The agent's closing message for a turn, filed under the question it answered: what the
// Questions sheet shows beside it once the REPL has compacted the conversation away. A queued
// prompt means this Stop is the previous turn's, so it belongs one entry back. The latest
// word wins: a background task's report-back answers inside the same question.
const ANSWER_CAP = 12_000;
export function noteAnswer(list: Prompt[], raw: unknown, queued: boolean): Prompt | null {
  const t = cleanPrompt(typeof raw === "string" && raw.length > ANSWER_CAP ? raw.slice(0, ANSWER_CAP) : raw);
  // A compaction is no turn of its own: what the agent says after one answers the question it was on.
  const asks = list.filter((x) => !x.compact);
  const p = asks.length ? asks[asks.length - (queued ? 2 : 1)] : queued ? undefined : list[list.length - 1];
  if (!t || !p) return null;
  p.answer = t;
  return p;
}

// SessionStart fires for all four; only `clear` starts an empty conversation on a cleared
// screen. /compact and /resume carry on, and their prompts are still up in the scrollback.
export const clearsOutline = (source: unknown): boolean => String(source ?? "") === "clear";

// ---------- a resumed pane: the questions are in the transcript, not in its hooks ----------

/** One provider history message, as ./providers hands it over. */
export interface SeedMsg { role: string; text: string; at?: string | null; compact?: boolean }

// ---------- a compaction: the summary Claude carried on from ----------
// What wraps it is addressed to the model (the tools it had, "resume directly"), so it comes off,
// and `1. Primary Request and Intent:` becomes the heading it is. The format is Claude Code's,
// so a variant this misses is shown whole rather than lost.
const COMPACT_CAP = 40_000; // usage.rs sends this much
const CMP_TAGS = [
  /<system-reminder>[\s\S]*?<\/system-reminder>/g,
  /<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>/g,
  /<artifact-content-authored-by-others\/>/g,
];
const CMP_LEAD = ["This session is being continued from a previous conversation", "The summarized conversation included", "Summary:"];
const CMP_TAIL = [
  "If you need specific details from before compaction", "Continue the conversation from where it left off",
  "Please continue the conversation from where", "The messages after this summary are",
];
const CMP_SECTION = /^\d{1,2}\. (\S.{0,79}):$/;

export function compactSummary(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let t = raw.replace(/\r\n?/g, "\n");
  for (const re of CMP_TAGS) t = t.replace(re, "");
  const out: string[] = [];
  for (const line of t.split("\n").map((l) => l.trimEnd())) {
    const s = line.trim();
    if (CMP_TAIL.some((m) => s.startsWith(m))) break;
    if (!out.some(Boolean) && CMP_LEAD.some((m) => s.startsWith(m))) continue;
    const sec = CMP_SECTION.exec(line);
    out.push(sec ? `### ${sec[1]}` : line);
  }
  const body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return body.length > COMPACT_CAP ? body.slice(0, COMPACT_CAP) + "…" : body;
}

/**
 * Everything the transcript holds predates this pane, so restored entries go in front of
 * whatever it has already recorded. An assistant message answers the question before it. Runs once: a second read would list the lot twice, and
 * no dedupe can tell that from a question genuinely asked twice.
 */
export function seedPrompts(list: Prompt[], msgs: readonly SeedMsg[]): Prompt[] {
  if (list.some((p) => p.restored)) return [];
  const restored: Prompt[] = [];
  for (const m of msgs) {
    if (m.role === "assistant") { noteAnswer(restored, m.text, false); continue; }
    if (m.role !== "user") continue;
    const ms = m.at ? Date.parse(m.at) : NaN;
    const at = Number.isFinite(ms) ? ms : 0;
    if (m.compact) {
      restored.push({ id: `p${++seq}`, text: compactSummary(m.text), at, restored: true, compact: true });
      continue;
    }
    const clean = cleanPrompt(m.text);
    if (!clean || isEnvelope(clean)) continue;
    const { text, relay } = promptFrom(clean);
    restored.push({ id: `p${++seq}`, text, at, restored: true, ...(relay && { relay }) });
  }
  list.unshift(...restored);
  if (list.length > PROMPT_CAP) list.splice(0, list.length - PROMPT_CAP);
  return restored;
}

// ---------- finding a question in a pane's scrollback ----------
// The address is the text, not a coordinate: the submit hook fires when you press Enter, and
// the REPL commits the line afterwards, above where the cursor then was (docs/sessions.md).

/** A terminal row, read as prose: the REPL's own marker (`❯` today, `>` before) is not the question. */
export const normLine = (raw: string): string =>
  raw.replace(/\s+/g, " ").replace(/^[\s>❯│┃|]+/, "").trim();

export interface PromptKey { key: string; strict: boolean }
const KEY_MAX = 60; // enough to be this question rather than a similar one
const KEY_SHORT = 24; // the retry, for a REPL that wrapped the message narrower than KEY_MAX
const KEY_MIN = 12; // under this an `includes` is a coin toss, so the row must START with the key

const asKey = (key: string): PromptKey => ({ key, strict: key.length < KEY_MIN });

/** What to look for, longest first: a row the REPL wrapped itself holds only the start of it. */
export function promptKeys(text: string): PromptKey[] {
  const first = (text.split("\n").map(normLine).find(Boolean) ?? "").slice(0, KEY_MAX);
  if (!first) return [];
  return first.length > KEY_SHORT ? [asKey(first), asKey(first.slice(0, KEY_SHORT))] : [asKey(first)];
}

export const lineHasPrompt = (line: string, k: PromptKey): boolean =>
  k.strict ? line.startsWith(k.key) : line.includes(k.key);

// How far a screen moved between two readings, in rows: positive when content moved DOWN (a
// page back), negative when it moved UP (a page forward), 0 when nothing did — the far end —
// and null when too little lines up to say. Both directions, or the rows that never move
// (separators, composer, footer) outvote a page forward and read as the far end (that shipped).
const ANCHORS = 4; // matching rows before a shift is a reading rather than a coincidence

export function screenShift(before: readonly string[], after: readonly string[]): number | null {
  let best = 0, bestAt: number | null = null;
  for (let d = 1 - before.length; d < after.length; d++) {
    let n = 0;
    for (let i = Math.max(0, -d); i < before.length && i + d < after.length; i++) {
      if (before[i].trim() && before[i] === after[i + d]) n++;
    }
    if (n > best) { best = n; bestAt = d; }
  }
  return best >= ANCHORS ? bestAt : null;
}

/**
 * Which end to page in from: the live end, unless this list starts where the conversation does
 * (a fresh pane always; a resumed one once the seed has restored what came before) — and then
 * the question's own clock, since rows pile up with time, not with questions (docs/sessions.md).
 */
export function huntFromTop(list: readonly Prompt[], p: Prompt, now: number, resumed: boolean): boolean {
  const start = list[0];
  if (resumed && !start?.restored) return false; // this list begins after the conversation did
  if (!p.at || !start?.at) return list.indexOf(p) < list.length / 2; // no clock to measure with
  return p.at - start.at < now - p.at;
}

// ---------- searching the Questions sheet ----------
// Matched against the raw text, read the way it renders: a backtick or a `**` would otherwise
// split a phrase the reader sees whole. Every term must hit; where is the snippet's business.

const plain = (s: string): string =>
  s.replace(/^#{1,6}[ \t]+/gm, "").replace(/[`*]+/g, "").replace(/\s+/g, " ").trim();

/** The box, as terms: lowercased words, with a "quoted run" held together as one. */
export function searchTerms(raw: string): string[] {
  const out: string[] = [];
  for (const m of raw.toLowerCase().matchAll(/"([^"]*)"?|(\S+)/g)) {
    const t = plain(m[1] ?? m[2] ?? "");
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

const haystack = (p: Prompt): string => plain(`${p.relay?.name ?? ""}\n${p.text}\n${p.answer ?? ""}`).toLowerCase();

export const promptHits = (p: Prompt, terms: readonly string[]): boolean => {
  if (!terms.length) return true;
  const h = haystack(p);
  return terms.every((t) => h.includes(t));
};

/** Every term at once, longest first so a phrase wins over a word inside it; a space spans any whitespace. */
export function hitPattern(terms: readonly string[]): RegExp | null {
  if (!terms.length) return null;
  const alt = [...terms].sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"));
  return new RegExp(alt.join("|"), "gi");
}

export interface HitSnippet { where: "question" | "answer" | "summary"; text: string }
const SNIP_BEFORE = 24;
const SNIP_AFTER = 90; // the rail clips it anyway; this is enough to read past the hit

/** Why a row matched when its one-line label does not show it: the stretch around that term. */
export function hitSnippet(p: Prompt, terms: readonly string[]): HitSnippet | null {
  const label = p.compact ? "" : plain(promptLabel(p.text)).toLowerCase(); // a compaction's row says only that
  const t = terms.find((x) => !label.includes(x));
  if (!t) return null;
  const re = hitPattern([t])!;
  const where = p.compact ? "summary" : "question";
  for (const [w, src] of [[where, p.text], ["answer", p.answer ?? ""]] as const) {
    const s = plain(src.split("\n").filter((l) => !openTag(l) && !CLOSE_TAG.test(l)).join("\n")); // a paste's frame is not prose
    re.lastIndex = 0;
    const m = re.exec(s);
    if (!m) continue;
    let from = Math.max(0, m.index - SNIP_BEFORE);
    if (from > 0) from = s.indexOf(" ", from) + 1 || from; // start on a word
    if (from > m.index) from = m.index;
    const to = Math.min(s.length, m.index + m[0].length + SNIP_AFTER);
    return { where: w, text: `${from > 0 ? "…" : ""}${s.slice(from, to)}${to < s.length ? "…" : ""}` };
  }
  return null;
}
