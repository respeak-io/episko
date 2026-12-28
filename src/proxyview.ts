// Settings › Network as markup: where connections go, the manual proxy's fields, what is in force,
// the test's answers, and what no setting here can reach. Data in, string out; ./settings owns the
// element and ./actions every verb (docs/network.md).
import { esc, escAttr } from "./format";
import { icon } from "./svgicons";
import type { ProxyProbe, ProxyStatus } from "./forge";

export interface NetDraft { mode: ProxyStatus["mode"]; url: string; bypass: string }
export interface NetPanel {
  st: ProxyStatus | null; draft: NetDraft; dirty: boolean;
  busy: "save" | "test" | null; err: string | null; probes: ProxyProbe[] | null;
}

/** The folded row's one line. */
export function proxySummary(st: ProxyStatus | null): string {
  if (!st) return "…";
  if (st.error) return "Blocked";
  if (st.mode === "manual") return st.url.replace(/^http:\/\//, "");
  return st.inherited.length ? "From the environment" : "No proxy";
}

const sect = (title: string, body: string, hint = "") =>
  `<div class="sync-sec"><div class="sync-st">${title}</div>${hint ? `<div class="thint">${hint}</div>` : ""}${body}</div>`;

function inForce(st: ProxyStatus | null): string {
  if (!st) return `<div class="thint">Reading the setting…</div>`;
  const warn = st.warnings.map((w) => `<div class="net-warn">${icon("triangleAlert")}${esc(w)}</div>`).join("");
  if (st.error) return `<div class="sync-err">${esc(st.error)}</div>${warn}`;
  if (st.mode === "manual") {
    return `<div class="thint">Episko's own connections and whatever it starts go through <span class="mono">${esc(st.url)}</span>. This
      computer itself is always reached directly${st.bypass ? `, and so is <span class="mono">${esc(st.bypass)}</span>` : ""}.
      A proxy that cannot be reached means no connection, never a direct one.</div>${warn}`;
  }
  const vars = st.inherited.length
    ? `<div class="net-vars mono">${st.inherited.map((v) => `<div>${esc(v.name)}=${esc(v.value)}</div>`).join("")}</div>
       <div class="thint">Episko was started with these, and git, <span class="mono">gh</span>, agents and tasks inherit them.</div>`
    : `<div class="thint">Episko was started with no proxy variables, so what it starts connects directly. An app opened from
       the Finder or the Start menu does not see what your shell exports.</div>`;
  return `${vars}<div class="thint">In this mode sync always connects directly, and updates follow the system's own proxy setting.</div>${warn}`;
}

const probe = (p: ProxyProbe) => `<div class="net-probe"><span class="${p.ok ? "net-ok" : "acct-bad"}">${icon(p.ok ? "check" : "x")}</span>
  <span class="mono">${esc(p.target)}</span><span class="acct-tag">${p.via === "proxy" ? "through the proxy" : "direct"}</span>
  <span class="net-d">${esc(p.detail)}</span></div>`;

// What a setting made of environment variables cannot reach, said where the setting is.
const UNCOVERED = [
  "Sessions, shells and tasks that are already open. They keep what they were started with.",
  `An agent's own <span class="mono">ssh</span>, in any pane. Episko's fetch, pull and push over ssh do go through the proxy.`,
  "A program that ignores the proxy variables.",
  `A proxy set per address in your git config (<span class="mono">http.&lt;url&gt;.proxy</span>), which git puts first.`,
  "Your browser, Docker, and plain windows of another terminal app.",
];

export function networkPanelHtml(p: NetPanel): string {
  const d = p.draft, manual = d.mode === "manual";
  const mode = (id: NetDraft["mode"], label: string) =>
    `<button class="sync-seg${d.mode === id ? " on" : ""}" data-setnet="mode|${id}" role="radio" aria-checked="${d.mode === id}">${label}</button>`;
  const fields = manual ? `
    <label class="tlabel" for="net-url">Proxy address</label>
    <input id="net-url" class="tfield mono" type="text" spellcheck="false" autocomplete="off" data-netfield="url"
      placeholder="http://proxy.example.com:3128" value="${escAttr(d.url)}">
    <div class="thint">An <span class="mono">http://</span> address without a login: a password here could be read by every
      pane, script and transcript. If yours asks for one, or is SOCKS or <span class="mono">https://</span>, run a local relay
      such as cntlm or px and give its address.</div>
    <label class="tlabel" for="net-bypass">Connect directly to <span class="sync-dim">optional</span></label>
    <input id="net-bypass" class="tfield mono" type="text" spellcheck="false" autocomplete="off" data-netfield="bypass"
      placeholder=".corp.example.com, 192.168.1.20" value="${escAttr(d.bypass)}">
    <div class="thint">Host names, <span class="mono">.domains</span> and addresses, separated by commas, without ports.</div>` : "";
  return `<div class="titlebox syncbox">
    <div class="sync-segs net-mode" role="radiogroup" aria-label="Proxy">${mode("env", "From the environment")}${mode("manual", "This proxy")}</div>
    ${fields}
    ${p.err ? `<div class="sync-err">${esc(p.err)}</div>` : ""}
    <div class="trow-end fg-acts">${p.dirty ? `<span class="sync-dim">not saved yet</span>` : ""}
      <button class="set-freset" data-setnet="test"${p.busy ? " disabled" : ""} title="Tries GitHub and every code host you set up, with the saved setting">${p.busy === "test" ? "Testing…" : "Test"}</button>
      <button class="set-abtn" data-setnet="save"${p.busy ? " disabled" : ""}>${p.busy === "save" ? "Saving…" : "Save"}</button></div>
    ${p.probes ? sect("The test", p.probes.map(probe).join("") || `<div class="thint">Nothing to try.</div>`) : ""}
    ${sect("In force now", inForce(p.st))}
    ${manual || p.st?.mode === "manual" ? sect("Not covered", `<ul class="net-not">${UNCOVERED.map((u) => `<li>${u}</li>`).join("")}</ul>`) : ""}
  </div>`;
}
