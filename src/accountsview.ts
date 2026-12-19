// Settings › Accounts as markup: the setup-token accounts in priority order with their last
// figures, the keychain items not yet listed, and the two ways to add one; Settings › Maintenance's
// service tokens per kind; and Settings › Model's APIs. Data in, string out; ./settings owns the
// element, ./actions every verb (docs/accounts.md).
import { esc, escAttr } from "./format";
import { icon } from "./svgicons";
import type { AcctReading, ClaudeAcct } from "./accounts";
import type { AcctCheck, MaintTokenCheck } from "./state";
import type { TokenDef } from "./maintsources";
import { FORMATS, formatOf, modelsOf, windowText, windowWarning, type ApiEntry, type ApiFormat, type ApiWindow, type CodexModels } from "./eskmodel";

/** `blocked`: why a launch skips it (no token in the keychain, or its last Check failed). */
export interface AcctRow { acct: ClaudeAcct; reading: AcctReading | null; full: boolean; check?: AcctCheck; next: boolean; blocked?: string }
export interface AcctPanel { rows: AcctRow[]; found: string[]; login: string | null; draft: { name: string; token: string }; external: boolean; now: number }

const left = (resetS: number | null, now: number) => {
  if (resetS == null) return "";
  const m = Math.max(0, Math.round((resetS * 1000 - now) / 60_000));
  return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const ago = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

function figures(r: AcctReading | null, now: number): string {
  if (!r || (r.h5 == null && r.d7 == null)) return `<span class="sync-dim">no reading yet</span>`;
  const win = (name: string, pct: number | null, reset: number | null) => {
    if (pct == null) return "";
    const past = reset != null && reset * 1000 <= now;
    return `${name} <b>${past ? 0 : Math.round(pct)}%</b>${!past && reset != null ? ` <span class="sync-dim">${icon("refreshCw")}${left(reset, now)}</span>` : ""}`;
  };
  return [win("5h", r.h5, r.h5Reset), win("7d", r.d7, r.d7Reset)].filter(Boolean).join(`<span class="sync-dim"> · </span>`);
}

function row(r: AcctRow, i: number, n: number, now: number): string {
  const l = escAttr(r.acct.label);
  const c = r.check;
  const state = c?.busy ? `<span class="sync-dim">checking…</span>`
    : c && !c.ok ? `<span class="acct-bad" title="${escAttr(c.error ?? "")}">${icon("x")}${esc(c.error ?? "failed")}</span>`
      : c ? `<span class="sync-dim">${icon("check")}worked ${ago(now - c.at)}</span>` : "";
  const tag = !r.acct.on ? `<span class="acct-tag">off</span>`
    : r.blocked ? `<span class="acct-tag full" title="New sessions skip it until this is fixed">${esc(r.blocked)}</span>`
    : r.full ? `<span class="acct-tag full">full</span>`
      : r.next ? `<span class="acct-tag next">next session</span>` : "";
  return `<div class="acct-row${r.acct.on ? "" : " off"}">
    <span class="acct-n">${i + 1}</span>
    <div class="acct-main"><div class="acct-l"><span class="mono">${esc(r.acct.label)}</span>${tag}</div>
      <div class="acct-f">${figures(r.reading, now)}${state ? ` <span class="sync-dim">·</span> ${state}` : ""}</div></div>
    <div class="acct-btns">
      <button class="set-fbtn" data-setacct="up|${l}" title="Earlier in the order"${i === 0 ? " disabled" : ""}>${icon("arrowUp", "solo")}</button>
      <button class="set-fbtn" data-setacct="down|${l}" title="Later in the order"${i === n - 1 ? " disabled" : ""}>${icon("arrowDown", "solo")}</button>
      <button class="set-freset" data-setacct="check|${l}"${c?.busy ? " disabled" : ""} title="One short Haiku turn: proves the token and reads its limits">Check</button>
      <button class="sw${r.acct.on ? " on" : ""}" data-setacct="toggle|${l}" role="switch" aria-checked="${r.acct.on}" title="${r.acct.on ? "Skip this account" : "Use this account"}"></button>
      <button class="set-fbtn" data-setacct="remove|${l}" title="Remove, and delete its token from this machine">${icon("x", "solo")}</button>
    </div>
  </div>`;
}

const sect = (title: string, body: string, hint = "") =>
  `<div class="sync-sec"><div class="sync-st">${title}</div>${hint ? `<div class="thint">${hint}</div>` : ""}${body}</div>`;

export function accountsPanelHtml(p: AcctPanel): string {
  const login = p.login ? `the account you're logged in to (${esc(p.login)})` : "the account you're logged in to";
  const list = p.rows.length
    ? p.rows.map((r, i) => row(r, i, p.rows.length, p.now)).join("")
    : `<div class="thint">None yet, so every session starts on ${login}.</div>`;
  const ext = p.external ? `<div class="thint">New sessions open in an external terminal, which always uses ${login}: a token there would end up in its scrollback.</div>` : "";
  const found = p.found.length ? sect("In your keychain",
    `<div class="sync-pchips">${p.found.map((f) => `<button class="sync-pchip" data-setacct="add|${escAttr(f)}" title="Add ${escAttr(f)} at the end of the order">${icon("plus")}${esc(f)}</button>`).join("")}</div>`,
    `Tokens stored under <span class="mono">episko-claude-token</span> that aren't in the order yet.`) : "";
  const d = p.draft;
  const add = sect("Add an account", `
    <label class="tlabel" for="acct-name">Name</label>
    <input id="acct-name" class="tfield mono" type="text" spellcheck="false" autocomplete="off" data-acctfield="name" placeholder="max20" value="${escAttr(d.name)}">
    <div class="trow-end"><button class="set-abtn" data-setacct="setup">Sign in with claude setup-token</button></div>
    <details class="sync-sent"${d.token ? " open" : ""}><summary>Paste a token instead</summary>
      <input id="acct-token" class="tfield mono" type="password" spellcheck="false" autocomplete="off" data-acctfield="token" placeholder="sk-ant-oat01-…" value="${escAttr(d.token)}">
      <div class="thint">The whole token, both lines of it if your terminal wrapped it.</div>
      <div class="trow-end"><button class="set-abtn" data-setacct="paste">Save and check</button></div>
    </details>`,
    `Signing in opens a shell with <span class="mono">claude setup-token</span> typed in. Press Enter and sign in as that account in the browser; Episko reads the token off the screen, keeps it in your keychain and closes the shell.`);
  return `<div class="titlebox syncbox">
    ${sect("In this order", list + ext, `A new session starts on the first account that is on and not full. When every one is full, it starts on ${login}. A session never changes account while it runs.`)}
    ${found}
    ${add}
  </div>`;
}

/** Settings › Maintenance's tokens of one kind: each saved host with its last check, and the add form. */
export interface TokRow { host: string; check?: MaintTokenCheck }
// `sends`: every click that sends a saved token (./maint tokenSends), the one sentence the Settings row says too.
export interface TokPanel { def: TokenDef; rows: TokRow[]; listed: boolean; draft: { host: string; token: string }; now: number; sends: string }

function tokRow(p: TokPanel, r: TokRow): string {
  const at = `${escAttr(p.def.id)}|${escAttr(r.host)}`, c = r.check;
  const who = c?.who ? ` as ${esc(c.who)}` : "";
  const state = c?.busy ? `<span class="sync-dim">checking…</span>`
    : c?.error ? `<span class="acct-bad" title="${escAttr(c.error)}">${icon("x")}${esc(c.error)}</span>`
    : c && !c.ok ? `<span class="acct-bad">${icon("x")}known${who}, missing ${esc(c.missing.join(", "))}</span>`
    : c ? `<span class="sync-dim">${icon("check")}works${who} · ${ago(p.now - c.at)}</span>` : "";
  return `<div class="acct-row">
    <div class="acct-main"><div class="acct-l"><span class="mono">${esc(r.host)}</span></div>
      ${state ? `<div class="acct-f">${state}</div>` : ""}</div>
    <div class="acct-btns">
      <button class="set-freset" data-settok="check|${at}"${c?.busy ? " disabled" : ""} title="One read of the host's own API root: proves the token and lists its scopes">Check</button>
      <button class="set-fbtn" data-settok="remove|${at}" title="Forget it, and delete it from this machine">${icon("x", "solo")}</button>
    </div>
  </div>`;
}

export function maintTokensHtml(p: TokPanel): string {
  const list = p.rows.length ? p.rows.map((r) => tokRow(p, r)).join("")
    : `<div class="thint">${p.listed ? `None saved, so Maintenance asks no ${esc(p.def.label)} host.` : "Reading this machine's keychain…"}</div>`;
  const page = p.def.page.replace("{host}", p.draft.host.trim() || p.def.host);
  const id = escAttr(p.def.id), d = p.draft;
  const add = sect("Add a token", `
    <label class="tlabel" for="tok-host-${id}">Host</label>
    <input id="tok-host-${id}" class="tfield mono" type="text" spellcheck="false" autocomplete="off" data-tokkind="${id}" data-tokfield="host" placeholder="${escAttr(p.def.host)}" value="${escAttr(d.host)}">
    <label class="tlabel" for="tok-val-${id}">Token</label>
    <input id="tok-val-${id}" class="tfield mono" type="password" spellcheck="false" autocomplete="off" data-tokkind="${id}" data-tokfield="token" value="${escAttr(d.token)}">
    <div class="thint">Make one at <span class="mono">${esc(page)}</span> with the scopes <span class="mono">${esc(p.def.scopes.join(", "))}</span>.</div>
    <div class="trow-end"><button class="set-abtn" data-settok="save|${id}|">Save and check</button></div>`);
  return `<div class="titlebox syncbox">
    ${sect("Saved here", list, esc(p.sends))}
    ${add}
  </div>`;
}

/** Settings › Model's APIs: each with its key's state and last Test, and the add or edit form. */
export interface ApiRow { entry: ApiEntry; keyed: boolean; chosen: boolean; test?: { ok: boolean; text: string; at: number; busy?: boolean; window?: ApiWindow | null } }
export interface ApiDraft { id: string; name: string; format: ApiFormat; baseUrl: string; quick: string; strong: string; context: string; key: string }
export interface ApiPanel { rows: ApiRow[]; listed: boolean; draft: ApiDraft; now: number }

function apiRow(r: ApiRow, now: number): string {
  const id = escAttr(r.entry.id), t = r.test;
  const state = t?.busy ? `<span class="sync-dim">testing…</span>`
    : t && !t.ok ? `<span class="acct-bad" title="${escAttr(t.text)}">${icon("x")}${esc(t.text)}</span>`
    : t ? `<span class="sync-dim">${icon("check")}answered “${esc(t.text.slice(0, 60))}” · ${ago(now - t.at)}</span>` : "";
  const key = r.keyed ? "key saved" : "no key";
  const w = t && !t.busy ? t.window : null, small = w ? windowWarning(w) : null;
  const win = w ? `<div class="acct-f${small ? " acct-warn" : ""}">${small ? icon("triangleAlert") : ""}${esc(windowText(w))}${small ? `. ${esc(small)}` : ""}</div>` : "";
  return `<div class="acct-row">
    <div class="acct-main"><div class="acct-l"><span>${esc(r.entry.name)}</span>${r.chosen ? `<span class="acct-tag next">in use</span>` : ""}</div>
      <div class="acct-f"><span class="sync-dim">${esc(formatOf(r.entry.format).label)} · <span class="mono">${esc(r.entry.baseUrl)}</span> · ${esc(key)}</span></div>
      <div class="acct-f"><span class="sync-dim mono">${esc(modelsOf(r.entry))}</span></div>
      ${state ? `<div class="acct-f">${state}</div>` : ""}${win}</div>
    <div class="acct-btns">
      <button class="set-freset" data-setesk="test|${id}"${t?.busy ? " disabled" : ""} title="Asks the quick model for one word: proves the address, the key and the model. Then asks how much the model for the rest can read at once">Test</button>
      <button class="set-fbtn" data-setesk="edit|${id}" title="Change it in the form below">${icon("pencil", "solo")}</button>
      <button class="set-fbtn" data-setesk="remove|${id}" title="Remove, and delete its key from this machine">${icon("x", "solo")}</button>
    </div>
  </div>`;
}

export function apisPanelHtml(p: ApiPanel): string {
  const d = p.draft, editing = p.rows.find((r) => r.entry.id === d.id);
  const list = p.rows.length ? p.rows.map((r) => apiRow(r, p.now)).join("")
    : `<div class="thint">No API added. Without one, Episko asks Claude Code when it is installed.</div>`;
  const fmt = `<div class="set-seg" role="radiogroup" aria-label="Format">${FORMATS.map((f) =>
    `<button class="set-segb${f.value === d.format ? " on" : ""}" data-setesk="fmt|${f.value}" title="${escAttr(f.sub)}" aria-pressed="${f.value === d.format}">${esc(f.label)}</button>`).join("")}</div>`;
  const field = (id: string, name: keyof ApiDraft, label: string, ph: string, type = "text") =>
    `<label class="tlabel" for="${id}">${label}</label><input id="${id}" class="tfield mono" type="${type}" spellcheck="false" autocomplete="off" data-eskfield="${name}" placeholder="${escAttr(ph)}" value="${escAttr(String(d[name]))}">`;
  const keyPh = editing?.keyed ? "Saved for this server. Type a new one to replace it" : "None needed for a server on this machine";
  const form = sect(editing ? `Edit ${esc(editing.entry.name)}` : "Add an API", `
    <div class="tlabel">Format</div>${fmt}
    ${field("esk-name", "name", "Name", "Work OpenAI")}
    ${field("esk-url", "baseUrl", "Base URL", formatOf(d.format).base)}
    ${field("esk-quick", "quick", "Model for quick jobs", "a model id")}
    ${field("esk-strong", "strong", "Model for the rest", "a model id, or the same one")}
    ${field("esk-ctx", "context", "Context window (tokens)", "blank: what the server says, else 32,768")}
    <div class="thint">How much the model for the rest reads at once. Ollama and LM Studio say it themselves, and their number wins; fill it in for a hosted API, such as 200000. A read of a project sends at most half of it per request.</div>
    ${field("esk-key", "key", "Key", keyPh, "password")}
    <div class="thint">The key is kept in this machine's keychain and sent only to this base URL; over plain http, only to a server on this machine. A base URL moved to another server deletes it.</div>
    <div class="trow-end">${editing ? `<button class="set-freset" data-setesk="cancel">Cancel</button>` : ""}<button class="set-abtn" data-setesk="save">Save and test</button></div>`);
  return `<div class="titlebox syncbox">
    ${sect("Added here", p.listed || !p.rows.length ? list : `<div class="thint">Reading this machine's keychain…</div>${list}`)}
    ${form}
  </div>`;
}

/** Settings › Model's Codex ids: a blank one is Codex's own configured default. */
export function codexPanelHtml(d: CodexModels): string {
  const field = (id: string, name: "cxquick" | "cxstrong", label: string, value: string) =>
    `<label class="tlabel" for="${id}">${label}</label><input id="${id}" class="tfield mono" type="text" spellcheck="false" autocomplete="off" data-eskfield="${name}" placeholder="blank: Codex's own default" value="${escAttr(value)}">`;
  return `<div class="titlebox syncbox">${sect("Codex's models", `
    ${field("esk-cxq", "cxquick", "Model for quick jobs", d.quick)}
    ${field("esk-cxs", "cxstrong", "Model for the rest", d.strong)}
    <div class="thint">A model id as Codex names it, such as one from <span class="mono">codex</span>'s /model list.</div>
    <div class="trow-end"><button class="set-abtn" data-setesk="cxsave">Save</button></div>`)}</div>`;
}
