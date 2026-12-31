// Ask Episko (docs/ask.md): the prompt, the schema an answer fills, and the allowlists an offer is
// checked against. A model only names a target; ./palui runs it, and only from these lists.

import type { Chunk, Hit } from "./askindex";
import { excerpt } from "./askindex";
import type { BackendSpec } from "./eskmodel";
import type { TourNeed } from "./tour";

export type OfferKind = "open" | "point" | "run" | "set";
/** `value`: a `set` offer's new value; the user's click applies it, never the answer. */
export interface Offer { kind: OfferKind; target: string; label: string; value?: string }
export type Target = Offer;
export interface Answer { answer: string; offers: Offer[]; sources: Chunk[] }

/** Words that make a question of the palette's free text; fewer still ask on Tab. */
export const ASK_WORDS = 3;
export const MAX_OFFERS = 3;
export const PROMPT_BUDGET = 9000;   // characters of excerpts; the whole prompt stays far below argv's limits anyway
const PER_HIT = 1800;
export const MAX_HITS = 6;

/** Palette commands an offer may run: they open or show something and change nothing. */
export const RUN_OK = [
  "cmd:fleetagent", "cmd:fleet", "cmd:usage", "cmd:hist", "cmd:histall",
  "cmd:files", "cmd:run", "cmd:tasks", "cmd:insp", "cmd:rail",
] as const;

/** Extra words a command is found by, for questions that name it differently. */
export const CMD_WORDS: Record<string, string> = {
  "cmd:fleetagent": "The main agent that oversees every project: it asks your sessions what is open, starts new sessions in their own worktrees, proposes a cleanup, and proposes agents for what Maintenance found. Orchestrator, coordinator.",
  "cmd:fleetnew": "Start the Fleet agent over with an empty conversation, a second or another one. There is one at a time; the old conversation stays on the shelf.",
  "cmd:fleet": "Every project on one screen: live sessions, branches, what needs you.",
  "cmd:usage": "Cost, spend, money, tokens and limits per project and session.",
  "cmd:hist": "Resume or reopen an old conversation in this project.",
  "cmd:histall": "Resume or reopen an old conversation from any project.",
  "cmd:files": "Open a file, search files, explorer.",
  "cmd:run": "Run a script, a test, a build, a dev server.",
  "cmd:atlas": "Screenshots of every page and screen, a sitemap, user flows and stories, and a visual comparison of two versions. Starts an agent with a brief, or opens the project's Atlas tab if it has one.",
  "cmd:tasks": "Add, edit or hide the tasks a project runs.",
  "cmd:insp": "Show or hide the panel on the right with context, files and tools.",
  "cmd:rail": "Show or hide the project list on the left.",
  "cmd:loose": "A session in your home folder for something that belongs to no project, like cleaning up the disk. It asks before every command.",
};

/** Where the no-answer page sends you: Settings' Model tab, on the choice itself. */
export const MODEL_SETTING = { tab: "model", row: "eskmodel" } as const;

/** Views an `open` offer may name. */
export const VIEWS = {
  "view:fleet": "All projects, the fleet dashboard",
  "view:maint": "Maintenance, what needs care in every project",
  "view:maint-security": "Maintenance › Security, advisories and findings in every project",
  "view:usage": "Usage & spend",
  "view:history": "Session history, every project",
  "view:settings": "Settings",
} as const;
export type ViewId = keyof typeof VIEWS;
export const isView = (t: string): t is ViewId => t in VIEWS;

/** What a `point` offer may light: always-mounted controls. The copy is ours, never the model's. */
/** `open`: a click on it only opens something, so the spotlight may offer to click it. */
export interface PointTarget { id: string; sel: string; title: string; body: string; needs?: TourNeed[]; open?: true }
export const POINTS: PointTarget[] = [
  { id: "search", sel: "#kbar", open: true, title: "Ask Episko or search", body: "The Fleet agent's door. Opened empty, the palette shows the fleet on top; a dot on the icon says the Fleet agent is working, something finished, or something waits for you. Start with ? to ask a question." },
  { id: "new-session", sel: "#btnNew", title: "New session", body: "Starts an agent in the project on the stage, in the repo itself, a new worktree or a branch." },
  { id: "run", sel: "#btnRun", title: "Run", body: "Runs a task or script from this project in its own pane." },
  { id: "projects", sel: "#projects", needs: ["rail"], title: "Projects", body: "Every project and its sessions. The glyph and colour of a row say whether it works, finished, or waits for you." },
  { id: "needs-you", sel: "#attnBadge", title: "Needs you", body: "Counts the sessions waiting for you. Click it to pick one." },
  { id: "caffeinate", sel: "#caf", title: "Keep the machine awake", body: "Stops the machine from sleeping while sessions run." },
  { id: "history", sel: "#moreBtn", open: true, title: "Session history", body: "In this menu: History, all projects lists every past conversation; pick one to resume it. Shelve all sessions and Maintenance are here too." },
  { id: "settings", sel: "#setBtn", open: true, title: "Settings", body: "Every setting on one page, with a search at the top." },
  { id: "cost", sel: "#fCostSeg", open: true, title: "Today's spend", body: "What today cost so far; click it for the split by project and session." },
  { id: "usage", sel: "#fUsageSeg", open: true, title: "Usage limits", body: "How much of the plan's limits is used; click it for the detail." },
];

/** A setting an agent may change (./setreg), with its value now; its row is `<tab>/<row>`. */
export interface SetRow { key: string; tab: string; row: string; label: string; tabLabel: string; values: { value: string; label: string }[]; current: string }

/** Everything this question's answer may offer, each with the label the model sees. */
export function allowedTargets(hits: Hit[], cmds: { key: string; label: string }[], sessions: { id: string; label: string }[], sets: SetRow[] = []): Target[] {
  const out: Target[] = POINTS.map((p) => ({ kind: "point", target: p.id, label: p.title }));
  for (const [id, label] of Object.entries(VIEWS)) out.push({ kind: "open", target: id, label });
  for (const h of hits) if (h.chunk.kind === "setting" && h.chunk.target) out.push({ kind: "open", target: h.chunk.target, label: `${h.chunk.where} › ${h.chunk.title}` });
  // A change only for the rows this question found, and only to a value other than the one set.
  for (const h of hits) {
    for (const s of sets) {
      if (h.chunk.kind !== "setting" || h.chunk.target !== `setting:${s.tab}/${s.row}`) continue;
      for (const v of s.values) if (v.value !== s.current) out.push({ kind: "set", target: s.key, value: v.value, label: `Settings › ${s.tabLabel} › ${s.label} → ${v.label}` });
    }
  }
  for (const s of sessions.slice(0, 12)) out.push({ kind: "open", target: `session:${s.id}`, label: s.label });
  for (const c of cmds) if ((RUN_OK as readonly string[]).includes(c.key)) out.push({ kind: "run", target: c.key, label: c.label });
  return out;
}

export const ASK_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string" },
    offers: {
      type: "array", maxItems: MAX_OFFERS,
      items: {
        type: "object",
        properties: { kind: { type: "string", enum: ["open", "point", "run", "set"] }, target: { type: "string" }, value: { type: "string" }, label: { type: "string" } },
        // Every property required: OpenAI strict structured outputs refuse an optional one.
        required: ["kind", "target", "value", "label"], additionalProperties: false,
      },
    },
    sources: { type: "array", items: { type: "string" } },
  },
  required: ["answer", "offers", "sources"], additionalProperties: false,
};

const ANSWER_MAX = 3000;
export interface Turn { q: string; a: string }

/** A target as the prompt lists it, and as an offer must copy it. */
export const targetLine = (t: Target): string => `${t.kind} ${t.target}${t.value != null ? ` ${t.value}` : ""} : ${t.label}`;

/** One session as the NOW section lists it. */
export interface NowSess { project: string; title: string; state: string }
export interface NowFacts {
  screen: string;      // what the stage shows
  projects: number;
  needs: number;       // sessions waiting for the user
  open: NowSess[]; external: NowSess[]; shelved: NowSess[];
  maint?: { project: string; n: number }[]; // findings that need someone, from the last checks
}
const flatten = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
/** What Episko shows this moment, so "what is running?" has an answer no document holds. */
export function nowText(f: NowFacts): string {
  const list = (head: string, all: NowSess[], max: number) => all.length ? [
    `${head}: ${all.length}`,
    ...all.slice(0, max).map((s) => `- ${flatten(s.project, 60)} · ${flatten(s.title, 80)} · ${flatten(s.state, 60)}`),
    ...(all.length > max ? [`- and ${all.length - max} more`] : []),
  ] : [`${head}: none`];
  return [
    `On screen: ${flatten(f.screen, 160)}`,
    `Projects: ${f.projects}. Sessions waiting for the user: ${f.needs}.`,
    ...list("Sessions open in Episko", f.open, 12),
    ...list("Claude Code sessions running outside Episko", f.external, 8),
    ...list("Shelved sessions, stopped and ready to resume", f.shelved, 6),
    ...(f.maint?.length ? [`Maintenance, as of its last checks, needs someone in: ${[...f.maint].sort((a, b) => b.n - a.n).slice(0, 12).map((m) => `${flatten(m.project, 60)} (${m.n})`).join(", ")}${f.maint.length > 12 ? ` and ${f.maint.length - 12} more projects` : ""}`] : []),
  ].join("\n");
}

const SMALL_WINDOW = 4096; // tokens; what Ollama loads a model with unless told otherwise
/** Characters of excerpts that fit the model: a server on this machine cuts an overlong prompt without a word. */
export function askBudget(b: BackendSpec): number {
  if (b.kind !== "api") return PROMPT_BUDGET;
  const local = /^https?:\/\/(localhost|127\.|\[::1\])/i.test(b.baseUrl);
  const tokens = b.contextWindow ?? (local ? SMALL_WINDOW : null);
  return tokens == null ? PROMPT_BUDGET : Math.min(PROMPT_BUDGET, Math.max(1500, Math.round(tokens * 1.75) - 5000));
}

export function askPrompt(question: string, hits: Hit[], targets: Target[], now: string, earlier?: Turn, budget = PROMPT_BUDGET): string {
  const q = question.trim().slice(0, 500);
  let used = 0;
  const parts: string[] = [];
  for (const h of hits.slice(0, MAX_HITS)) {
    const room = Math.min(PER_HIT, budget - used);
    if (room < 200) break;
    const body = excerpt(h.chunk.text, q, room);
    used += body.length;
    parts.push(`[${h.chunk.id}] ${h.chunk.where}\n${body}`);
  }
  return [
    "You answer questions about Episko, a desktop app that runs many coding-agent sessions side by side.",
    "Answer only from what is below: NOW is what Episko shows this moment, CONTROLS what is on its window, EXCERPTS its documentation.",
    "A question about what is open, running, waiting or on screen is answered from NOW.",
    "If none of it covers the question, say in one sentence what you do not know and name one thing about Episko you can help with instead.",
    "The user never sees these sections, so do not mention them or say that something was provided.",
    "Answer in the language of the question, in two to five short sentences of plain text; `code` and **bold** are allowed.",
    "Name a setting as Settings › Tab and its row's label.",
    `Offer at most ${MAX_OFFERS} next steps, each copied exactly from ALLOWED TARGETS (kind and target), with a short label in the question's language.`,
    "Use point to show where something is, open for a setting, view or session, run for a command. Offer nothing rather than a weak match.",
    "Use set, with its target and value, only when the question asks to change that setting; the user still has to apply it. Every other offer has value \"\".",
    "In sources, list the ids of the excerpts you used.",
    "",
    `QUESTION: ${q}`,
    ...(earlier ? ["", `EARLIER QUESTION: ${earlier.q.slice(0, 500)}`, `EARLIER ANSWER: ${earlier.a.slice(0, 1500)}`] : []),
    "",
    "NOW:",
    now,
    "",
    "CONTROLS:",
    ...POINTS.map((p) => `- ${p.title}: ${p.body}`),
    "",
    "EXCERPTS:",
    parts.join("\n\n") || "(none matched)",
    "",
    "ALLOWED TARGETS:",
    ...targets.map(targetLine),
    "",
    `Now answer, from the sections above only. QUESTION: ${q}`, // a window too small drops the start
  ].join("\n");
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "", b: "", f: "" };
/**
 * The `answer` text in a reply still being written: raw JSON, open at its end, maybe fenced or
 * behind a sentence. "" until it starts. An escape cut in half waits for its other half.
 */
export function partialAnswer(raw: string): string {
  const at = /"answer"\s*:\s*"/.exec(raw);
  if (!at) return "";
  let out = "";
  for (let i = at.index + at[0].length; i < raw.length && raw[i] !== '"'; i++) {
    if (raw[i] !== "\\") { out += raw[i]; continue; }
    const c = raw[++i];
    if (c === undefined) break;
    if (c !== "u") { out += ESCAPES[c] ?? c; continue; }
    const hex = raw.slice(i + 1, i + 5);
    if (!/^[0-9a-f]{4}$/i.test(hex)) break;
    out += String.fromCharCode(parseInt(hex, 16));
    i += 4;
  }
  return closeMarks(out.replace(/[\ud800-\udbff]$/, "").trim().slice(0, ANSWER_MAX));
}
/** Bold or code still open is closed for now, so its marks never flash up as text. */
function closeMarks(s: string): string {
  let t = s.replace(/(^|[^*])\*$/, "$1");
  for (const m of ["`", "**"]) {
    const parts = t.split(m);
    if (parts.length % 2 === 0) t = parts[parts.length - 1] ? t + m : t.slice(0, -m.length);
  }
  return t;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** The model's answer, narrowed: an offer outside `targets` is dropped, a source must be a hit. */
export function readAnswer(json: unknown, targets: Target[], hits: Hit[]): Answer | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  const answer = str(o.answer, ANSWER_MAX);
  if (!answer) return null;
  const offers: Offer[] = [];
  for (const x of Array.isArray(o.offers) ? o.offers : []) {
    const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const t = targets.find((a) => a.kind === r.kind && a.target === r.target && (a.value == null || a.value === r.value));
    if (!t || offers.some((f) => f.kind === t.kind && f.target === t.target)) continue;
    offers.push({ kind: t.kind, target: t.target, label: str(r.label, 80) || t.label, ...(t.value != null ? { value: t.value } : {}) });
    if (offers.length >= MAX_OFFERS) break;
  }
  const ids = new Set(Array.isArray(o.sources) ? o.sources.filter((s): s is string => typeof s === "string") : []);
  const sources = hits.map((h) => h.chunk).filter((c) => ids.has(c.id)).slice(0, 4);
  return { answer, offers, sources };
}

/** The question and answer as one line for the Fleet agent's prompt; typed there, never sent. */
export function fleetPrefill(t: Turn): string {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  return `I asked Episko "${flat(t.q).slice(0, 300)}" and it answered: ${flat(t.a).slice(0, 1200)} `;
}
