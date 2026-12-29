// Episko's model (docs/headless.md, docs/settings.md): who answers when Episko itself asks, as
// `cc-episko-model`, the APIs it may use as `cc-episko-apis`, and the backend an invoke carries.
// Asking a running session is never decided here: that runs on the session's own agent.

import { CODEX_ID } from "./providers/ids";

export type Tier = "quick" | "strong";
export type ApiFormat = "openai" | "anthropic";
/** One API Episko may ask. Its key lives in the keychain under `id` (api_keys.rs), never here.
 *  `context` is its model's window in tokens, for a server that does not report one. */
export interface ApiEntry { id: string; name: string; format: ApiFormat; baseUrl: string; quick: string; strong: string; context?: number }
/** `auto`, `claude`, `codex` (CODEX_ID), or `api:<entry id>`. */
export type ModelChoice = string;
/** Codex's model ids per tier, as `cc-episko-codex`; blank is Codex's own configured default. */
export interface CodexModels { quick: string; strong: string }
/** Whether Codex is installed (null before the agent list answers) and its model ids. */
export type CodexState = CodexModels & { found: boolean | null };
export const NO_CODEX: CodexState = { found: false, quick: "", strong: "" };
/** headless.rs's `BackendSpec`: what an invoke tells Rust to run on. */
export type BackendSpec =
  | { kind: "claude" }
  | { kind: typeof CODEX_ID; quick: string; strong: string }
  | { kind: "api"; entryId: string; format: ApiFormat; baseUrl: string; quick: string; strong: string; contextWindow?: number };
/** headless_window.rs's answer: the window a read plans for and where the number came from. */
export interface ApiWindow {
  tokens: number;
  server: "ollama" | "lmstudio" | null;
  basis: "running" | "numCtx" | "default" | "max" | "entry" | "assumed";
}

export const API_PREFIX = "api:";
export const MAX_APIS = 12;
export const FORMATS: { value: ApiFormat; label: string; base: string; sub: string }[] = [
  { value: "openai", label: "OpenAI-compatible", base: "https://api.openai.com/v1", sub: "OpenAI, OpenRouter, Ollama, LM Studio, vLLM and others: /chat/completions" },
  { value: "anthropic", label: "Anthropic", base: "https://api.anthropic.com", sub: "Anthropic's Messages API: /v1/messages" },
];
/** headless_window.rs's bounds for a window; a number outside them is no window. */
export const CONTEXT_MIN = 1_024, CONTEXT_MAX = 10_000_000;
/** Below this a read works in many small steps and may not fit a larger project at all. */
export const READ_WINDOW = 8_192;
export const TEST_PROMPT = "Reply with the one word: ready";
export const NO_MODEL = "No model for Episko: install Claude Code or Codex, or add an API under Settings › Model.";
/** The agents `login_state` called signed out; one it could not tell about is not in here. */
export type SignedOut = readonly string[];
/** Why nothing answers: a signed-out agent is one command away, a missing one is an install. */
export const noModelText = (claudeFound: boolean | null, out: SignedOut): string =>
  claudeFound !== false && out.includes("claude") ? "Claude Code is not signed in, so nothing can answer for Episko."
    : out.includes(CODEX_ID) ? "Codex is not signed in, so nothing can answer for Episko." : NO_MODEL;

// api_keys.rs's `valid_id`: the id is a keychain account and a file name.
export const validEntryId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const isFormat = (f: unknown): f is ApiFormat => f === "openai" || f === "anthropic";
const context = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= CONTEXT_MIN && v <= CONTEXT_MAX ? v : undefined;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function clampApis(raw: unknown): ApiEntry[] {
  const out: ApiEntry[] = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    const x = (e && typeof e === "object" ? e : {}) as Partial<Record<keyof ApiEntry, unknown>>;
    if (!validEntryId(x.id) || !isFormat(x.format) || out.some((o) => o.id === x.id)) continue;
    const entry: ApiEntry = { id: x.id, name: str(x.name, 60), format: x.format, baseUrl: str(x.baseUrl, 500), quick: str(x.quick, 200), strong: str(x.strong, 200) };
    const win = context(x.context);
    if (win) entry.context = win;
    if (!entry.name || urlProblem(entry.baseUrl)) continue;
    out.push(entry);
    if (out.length >= MAX_APIS) break;
  }
  return out;
}

/** Anything else reads as Auto: a stored value from a later build must not decide what runs. */
export function clampChoice(raw: unknown): ModelChoice {
  if (raw === "claude" || raw === CODEX_ID) return raw;
  if (typeof raw === "string" && raw.startsWith(API_PREFIX) && validEntryId(raw.slice(API_PREFIX.length))) return raw;
  return "auto";
}

/** Why a base URL cannot be used, or null. headless_api.rs checks again, and decides about keys. */
export function urlProblem(url: string): string | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return "The base URL is an address starting with https://"; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "The base URL starts with https:// or http://";
  if (u.username || u.password || u.search || u.hash) return "The base URL is an address alone: no user name, password, ? or #";
  return null;
}

/** Whether two base URLs reach the same server (scheme, host, port); a saved key stays with one. */
export function sameServer(a: string, b: string): boolean {
  try { return new URL(a.trim()).origin === new URL(b.trim()).origin; } catch { return false; }
}

const MODEL_ID = /^[A-Za-z0-9._:/@+\-[\]]{1,200}$/;
const modelId = (v: unknown): string => { const m = str(v, 200); return MODEL_ID.test(m) ? m : ""; };

/** A stored `cc-episko-codex`, narrowed: an id that could not be sent reads as Codex's default. */
export function clampCodex(raw: unknown): CodexModels {
  const x = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { quick: modelId(x.quick), strong: modelId(x.strong) };
}

/** Why Codex's two ids cannot be saved, or null; both may be blank. */
export function codexProblem(m: CodexModels): string | null {
  return [m.quick, m.strong].map((v) => v.trim()).some((v) => v && !MODEL_ID.test(v)) ? "A model id has no spaces or quotes in it" : null;
}
/** The Context window field as typed: blank is none, else a whole number of tokens or a problem. */
export function contextOf(typed: string): { context?: number; problem: string | null } {
  const t = typed.replace(/[\s,.'_]/g, "");
  if (!t) return { problem: null };
  const n = /^\d+$/.test(t) ? context(Number(t)) : undefined;
  return n ? { context: n, problem: null } : { problem: `The context window is a whole number of tokens from ${fmtN(CONTEXT_MIN)} to ${fmtN(CONTEXT_MAX)}, or blank` };
}
const fmtN = (n: number) => n.toLocaleString("en-US");

const SERVER = { ollama: "Ollama", lmstudio: "LM Studio" } as const;
/** Test's line about the window: `Context: 4,096 tokens (Ollama, loaded)`. */
export function windowText(w: ApiWindow): string {
  const how = { running: "loaded", numCtx: "its num_ctx", default: "not loaded, so its default", max: "not loaded, so a guess",
    entry: "from Context window", assumed: "assumed: the server does not say" }[w.basis];
  return `Context: ${fmtN(w.tokens)} tokens (${w.server ? `${SERVER[w.server]}, ` : ""}${how})`;
}

/** What a window too small for reading a project needs, or null. */
export function windowWarning(w: ApiWindow): string | null {
  if (w.tokens >= READ_WINDOW) return null;
  const fix = w.server === "ollama" ? "Raise it with PARAMETER num_ctx 16384 in a Modelfile, or OLLAMA_CONTEXT_LENGTH=16384 where the Ollama server starts"
    : w.server === "lmstudio" ? "Load the model in LM Studio with a context length of 16,384 or more"
    : "Use a model with a larger window, or set its real size as Context window";
  return `Small for reading a project: Describe and Propose take many small steps at ${fmtN(w.tokens)} tokens, and may not fit. ${fix}.`;
}

/** Why an entry cannot be saved, or null: a name, an address and at least one model id. */
export function entryProblem(e: Pick<ApiEntry, "name" | "baseUrl" | "quick" | "strong">): string | null {
  if (!e.name.trim()) return "Name the API";
  const url = urlProblem(e.baseUrl);
  if (url) return url;
  const ids = [e.quick, e.strong].map((m) => m.trim()).filter(Boolean);
  if (!ids.length) return "Give at least one model id";
  if (ids.some((m) => !MODEL_ID.test(m))) return "A model id has no spaces or quotes in it";
  return null;
}

/** A fresh id no entry has, `api-` and six base-36 characters. */
export function newEntryId(taken: string[], rand: () => number = Math.random): string {
  for (;;) {
    const id = `api-${Math.floor(rand() * 36 ** 6).toString(36).padStart(6, "0")}`;
    if (!taken.includes(id)) return id;
  }
}

export const specOf = (e: ApiEntry): BackendSpec =>
  ({ kind: "api", entryId: e.id, format: e.format, baseUrl: e.baseUrl, quick: e.quick, strong: e.strong, ...(e.context ? { contextWindow: e.context } : {}) });

const codexSpec = (c: CodexModels): BackendSpec => ({ kind: CODEX_ID, quick: c.quick, strong: c.strong });

/**
 * The backend a job runs on, or null (the caller says so). Auto: Claude, then Codex, then the
 * first API; a removed API reads as Auto. A null `found` (not probed yet) counts as found for an
 * explicit choice; Auto takes Codex only once it is known to be there. A signed-out CLI is missing.
 */
export function resolveBackend(choice: ModelChoice, apis: ApiEntry[], claudeFound: boolean | null, codex: CodexState = NO_CODEX, out: SignedOut = []): BackendSpec | null {
  const hasClaude = claudeFound !== false && !out.includes("claude"), codexOut = out.includes(CODEX_ID);
  if (choice === "claude") return hasClaude ? { kind: "claude" } : null;
  if (choice === CODEX_ID) return codex.found !== false && !codexOut ? codexSpec(codex) : null;
  const picked = choice.startsWith(API_PREFIX) ? apis.find((a) => a.id === choice.slice(API_PREFIX.length)) : undefined;
  if (picked) return specOf(picked);
  if (hasClaude) return { kind: "claude" };
  if (codex.found && !codexOut) return codexSpec(codex);
  return apis[0] ? specOf(apis[0]) : null;
}

/** What a resolved backend is called on the page. */
export function backendLabel(b: BackendSpec | null, apis: ApiEntry[]): string {
  if (!b) return "nothing";
  if (b.kind === "claude") return "Claude Code";
  if (b.kind === CODEX_ID) return "Codex";
  return apis.find((a) => a.id === b.entryId)?.name ?? "an API";
}

/** The picker's options, each saying what it runs on now; Codex is one while it is installed. */
export function modelOptions(apis: ApiEntry[], claudeFound: boolean | null, codex: CodexState = NO_CODEX, out: SignedOut = []): { value: string; label: string; sub: string }[] {
  const auto = resolveBackend("auto", apis, claudeFound, codex, out);
  const claudeOut = claudeFound !== false && out.includes("claude");
  const autoSub = !auto ? (out.length ? "Nothing to use yet: nobody is signed in and no API is added" : "Nothing to use yet: Claude Code and Codex are not installed and no API is added")
    : auto.kind === "claude" ? "Claude Code, since it is installed"
    : `${backendLabel(auto, apis)}, since Claude Code is not ${claudeOut ? "signed in" : "installed"}`;
  return [
    { value: "auto", label: "Auto", sub: autoSub },
    { value: "claude", label: "Claude Code", sub: claudeFound === false ? "Not installed on this machine" : claudeOut ? "Not signed in: claude auth login" : "Haiku for quick jobs, Sonnet for the rest" },
    ...(codex.found !== false ? [{ value: CODEX_ID, label: "Codex", sub: out.includes(CODEX_ID) ? "Not signed in: codex login" : codexModelsText(codex) }] : []),
    ...apis.map((a) => ({ value: API_PREFIX + a.id, label: a.name, sub: `${formatOf(a.format).label} · ${modelsOf(a)}` })),
  ];
}

/** Codex's ids in words; a blank one is Codex's own default, never the other id. */
export function codexModelsText(c: CodexModels): string {
  const q = c.quick.trim(), s = c.strong.trim();
  if (!q && !s) return "Codex's own default model for every job";
  return q === s ? `${q} for every job` : `${q || "its default"} for quick jobs, ${s || "its default"} for the rest`;
}

export const formatOf = (f: ApiFormat) => FORMATS.find((x) => x.value === f) ?? FORMATS[0];
export function modelsOf(a: Pick<ApiEntry, "quick" | "strong">): string {
  const q = a.quick.trim(), s = a.strong.trim();
  return q && s && q !== s ? `${q} for quick jobs, ${s} for the rest` : q || s;
}
