// What Ask Episko searches (docs/ask.md): the user guide and the design notes, cut at their
// headings, plus the settings rows and palette commands the frontend hands in, ranked by BM25.
// No DOM; ./palui asks and paints. The guide is bundled whole; the notes load on first use.

import { slugify } from "./markdown";

export type ChunkKind = "guide" | "doc" | "setting" | "command";
export interface Chunk {
  id: string;              // unique, and what an answer's `sources` name
  kind: ChunkKind;
  title: string;           // the section heading, or the row's label
  where: string;           // its chip: "Docs · Fleet", "Settings › Launching"
  text: string;
  weight: number;          // the user guide outranks the developer notes
  path?: string;           // a document's bundled path (`bundledDoc`)
  slug?: string;           // the heading the reader jumps to
  target?: string;         // `setting:<tab>/<row>` or `cmd:<id>`
}

export const WEIGHT: Record<ChunkKind, number> = { guide: 1, doc: 0.6, setting: 1, command: 1 };
/** Where a bundled document lives for the reader: never a real path, so it cannot shadow one. */
export const DOC_ROOT = "/episko/";

// ---------- terms ----------

const STOP = new Set((
  "a an the and or of to in on at for by with from as is are be was it its this that these those i you we "
  + "my your me do does did can could how what where when which who why not no yes if then so into there "
  + "der die das den dem des ein eine einen einem einer und oder zu im in am an auf für mit von wie was wo "
  + "wann warum ich du wir mein meine dein deine kann können ist sind gibt es nicht kein keine man mir mich "
  + "bekomme bekommen will möchte"
).split(" "));

// German words a question is likely to use, read as the English the docs are written in.
const GLOSSARY: Record<string, string> = {
  einstellung: "setting", einstellungen: "setting", sitzung: "session", sitzungen: "session",
  verlauf: "history", kosten: "cost", projekt: "project", projekte: "project", ordner: "folder",
  zweig: "branch", zweige: "branch", aufgabe: "task", aufgaben: "task", berechtigung: "permission",
  berechtigungen: "permission", rechner: "machine", maschine: "machine", synchronisieren: "sync",
  tastenkürzel: "shortcut", tastatur: "key", farbe: "color", schrift: "font", ton: "sound", töne: "sound",
  hauptagent: "fleet", agenten: "agent", befehl: "command", befehle: "command",
  seitenleiste: "sidebar", leiste: "sidebar", ausblenden: "hide", verstecken: "hide", blende: "hide",
  anzeigen: "show", ändern: "change", ändere: "change", einstellen: "setting", sprache: "language", hilfe: "help",
  löschen: "delete", entfernen: "remove", aufräumen: "cleanup", benachrichtigung: "notification",
  benachrichtigungen: "notification", aufmerksamkeit: "attention", sicherheit: "security", wartung: "maintenance",
  hintergrund: "background", fenster: "window", größe: "size", konto: "account", konten: "account",
  schlüssel: "key", modell: "model", wechseln: "switch", verschieben: "move", fortsetzen: "resume",
  starten: "start", öffnen: "open", schließen: "close", suchen: "search", frage: "ask", fragen: "ask",
};
// Words for the agent that oversees the others; Episko calls it the Fleet agent.
const FLEET_WORDS = new Set(["orchestrator", "orchestrate", "supervisor", "coordinator", "overseer", "hauptagent"]);

const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w);

/** Lower-cased words with stop words dropped, German mapped to the docs' English, plurals folded. */
export function terms(s: string): string[] {
  const raw = s.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const out: string[] = [];
  raw.forEach((w, i) => {
    if (FLEET_WORDS.has(w) || (w === "main" && raw[i + 1]?.startsWith("agent"))) out.push("fleet");
    if (STOP.has(w)) return;
    out.push(stem(GLOSSARY[w] ?? w));
  });
  return out;
}

// ---------- chunks ----------

const inlinePlain = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "").trim();

/**
 * One chunk per heading down to `###`, each holding the text up to the next. Slugs are the
 * reader's (`slugify` over every heading in order), so a source chip lands on its section.
 */
export function chunkMarkdown(path: string, raw: string, kind: "guide" | "doc", label: string): Chunk[] {
  const out: Chunk[] = [];
  const seen = new Map<string, number>();
  let fence = false;
  let doc = "";
  let cur: { title: string; slug: string; lines: string[] } = { title: "", slug: "", lines: [] };
  const flush = () => {
    const text = cur.lines.join("\n").trim();
    const title = cur.title || doc;
    if (!text && !cur.title) return;
    out.push({
      id: `${kind}:${path}#${cur.slug}`, kind, title, where: `${label} · ${title || path}`, text,
      weight: WEIGHT[kind], path: DOC_ROOT + path, slug: cur.slug,
    });
  };
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) { cur.lines.push(line); continue; }
    const text = inlinePlain(h[2]);
    const slug = slugify(text, seen);
    if (h[1].length > 3) { cur.lines.push(text); continue; }
    flush();
    if (h[1].length === 1 && !doc) doc = text;
    cur = { title: text, slug, lines: [] };
  }
  flush();
  return out;
}

export interface SettingRow { tab: string; row: string; label: string; hint: string; tabLabel: string }
export const settingChunks = (rows: SettingRow[]): Chunk[] => rows.map((r) => ({
  id: `setting:${r.tab}/${r.row}`, kind: "setting", title: r.label, where: `Settings › ${r.tabLabel}`,
  text: `${r.label}. ${r.hint} Settings › ${r.tabLabel}.`, weight: WEIGHT.setting, target: `setting:${r.tab}/${r.row}`,
}));

export interface CommandRow { key: string; label: string; words?: string }
export const commandChunks = (cmds: CommandRow[]): Chunk[] => cmds.map((c) => ({
  id: c.key, kind: "command", title: c.label, where: `Command · ${c.label.split(" · ")[0]}`,
  text: `${c.label}. ${c.words ?? ""}`.trim(), weight: WEIGHT.command, target: c.key,
}));

// ---------- the bundled documents ----------

const GUIDES = import.meta.glob<string>("../userdocs/en/**/*.md", { query: "?raw", import: "default", eager: true });
// The notes are 700KB; a lazy glob keeps them out of the startup bundle until someone asks.
const NOTES = import.meta.glob<string>("../docs/*.md", { query: "?raw", import: "default" });

const texts = new Map<string, string>();
const rel = (k: string) => k.replace(/^\.\.\//, "");
let docsP: Promise<Chunk[]> | null = null;

/** Every bundled document, chunked; read once. */
export function loadDocs(): Promise<Chunk[]> {
  docsP ??= (async () => {
    const out: Chunk[] = [];
    for (const [k, raw] of Object.entries(GUIDES)) {
      texts.set(DOC_ROOT + rel(k), raw);
      out.push(...chunkMarkdown(rel(k), raw, "guide", "Guide"));
    }
    const notes = await Promise.all(Object.entries(NOTES).map(async ([k, load]) => [k, await load()] as const));
    for (const [k, raw] of notes) {
      texts.set(DOC_ROOT + rel(k), raw);
      out.push(...chunkMarkdown(rel(k), raw, "doc", "Docs"));
    }
    return out;
  })();
  return docsP;
}

/** A bundled document's text for the reader, once `loadDocs` has run; null for any other path. */
export const bundledDoc = (path: string): string | null => texts.get(path) ?? null;

// ---------- ranking ----------

export interface Index { chunks: Chunk[]; tf: Map<string, number>[]; len: number[]; df: Map<string, number>; avg: number }
export interface Hit { chunk: Chunk; score: number }

export function buildIndex(chunks: Chunk[]): Index {
  const df = new Map<string, number>();
  const tf: Map<string, number>[] = [];
  const len: number[] = [];
  for (const c of chunks) {
    // The heading counts three times: it is what the section is about.
    const t = terms(`${c.title} ${c.title} ${c.title} ${c.text}`);
    const m = new Map<string, number>();
    for (const w of t) m.set(w, (m.get(w) ?? 0) + 1);
    for (const w of m.keys()) df.set(w, (df.get(w) ?? 0) + 1);
    tf.push(m);
    len.push(t.length);
  }
  const avg = len.reduce((a, b) => a + b, 0) / Math.max(1, len.length);
  return { chunks, tf, len, df, avg };
}

const K1 = 1.2, B = 0.75;
/** BM25 over the chunk's terms, times its kind's weight; the best `k`, nothing that scored 0. */
export function search(ix: Index, query: string, k = 8): Hit[] {
  const q = [...new Set(terms(query))];
  const n = ix.chunks.length;
  const hits: Hit[] = [];
  ix.chunks.forEach((c, i) => {
    let s = 0;
    for (const w of q) {
      const f = ix.tf[i].get(w);
      if (!f) continue;
      const d = ix.df.get(w) ?? 0;
      const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
      s += idf * (f * (K1 + 1)) / (f + K1 * (1 - B + B * ix.len[i] / ix.avg));
    }
    if (s > 0) hits.push({ chunk: c, score: s * c.weight });
  });
  return hits.sort((a, b) => b.score - a.score).slice(0, k);
}

let built: { sig: string; ix: Index } | null = null;
/** The index over the documents plus `extra` (settings, commands), rebuilt only when those change. */
export async function askIndex(extra: Chunk[]): Promise<Index> {
  const docs = await loadDocs();
  const sig = extra.map((c) => `${c.id}\u0000${c.title}`).join("\u0001");
  if (built?.sig !== sig) built = { sig, ix: buildIndex([...docs, ...extra]) };
  return built.ix;
}

/** The paragraphs of `text` that share most words with the question, in order, up to `max` characters. */
export function excerpt(text: string, query: string, max: number): string {
  if (text.length <= max) return text;
  const q = new Set(terms(query));
  const paras = text.split(/\n\s*\n|\n(?=\s*[-*] )/).map((p, i) => ({ p: p.trim(), i, s: terms(p).filter((w) => q.has(w)).length }));
  const keep = new Set<number>();
  let used = 0;
  for (const x of [...paras].sort((a, b) => b.s - a.s || a.i - b.i)) {
    if (!x.p || used + x.p.length > max) continue;
    keep.add(x.i);
    used += x.p.length + 2;
  }
  const out = paras.filter((x) => keep.has(x.i)).map((x) => x.p).join("\n\n");
  return out || text.slice(0, max);
}
