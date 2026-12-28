// Settings › Code hosts as markup: the Forgejo and Gitea hosts set up here, what each last said,
// and the form that adds or changes one. Data in, string out; ./settings owns the element and
// ./actions every verb (docs/forges.md).
import { esc, escAttr } from "./format";
import { icon } from "./svgicons";
import type { HostInfo } from "./forge";

export interface ForgeDraft { url: string; ssh: string; token: string }
export interface ForgeCheck { busy?: boolean; error: string | null }
export interface ForgePanel {
  hosts: HostInfo[]; checks: Record<string, ForgeCheck>;
  draft: ForgeDraft; busy: boolean; err: string | null;
  listErr?: string | null; // the stored list could not be read, which is not an empty one
}

/** The address as it was meant: https unless it says otherwise, no trailing slash; "" for none. */
export function webAddress(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    return /^https?:$/.test(u.protocol) ? u.href.replace(/\/+$/, "") : "";
  } catch { return ""; }
}

const hostName = (webUrl: string) => webUrl.replace(/^https?:\/\//, "");

function row(h: HostInfo, c?: ForgeCheck): string {
  const u = escAttr(h.web_url);
  const who = h.login ? `signed in as <b>${esc(h.login)}</b>`
    : h.has_token ? "a token is saved, but it has not worked yet"
      : "no token: public repositories only, and nothing can be written";
  const state = c?.busy ? `<span class="sync-dim">checking…</span>`
    : c?.error ? `<span class="acct-bad" title="${escAttr(c.error)}">${icon("x")}${esc(c.error)}</span>`
      : c ? `<span class="sync-dim">${icon("check")}answered</span>` : "";
  return `<div class="acct-row">
    <div class="acct-main"><div class="acct-l"><span class="mono">${esc(hostName(h.web_url))}</span><span class="acct-tag">${esc(`${h.label} ${h.version}`.trim())}</span>${
      /^http:/i.test(h.web_url) ? `<span class="acct-tag full" title="Reached over http://, so nothing on the way is encrypted">not encrypted</span>` : ""}</div>
      <div class="acct-f fg-f">${who}${h.ssh_hosts.length ? ` <span class="sync-dim">· ssh ${esc(h.ssh_hosts.join(", "))}</span>` : ""}${state ? ` <span class="sync-dim">·</span> ${state}` : ""}</div></div>
    <div class="acct-btns">
      <button class="set-freset" data-setforge="check|${u}"${c?.busy ? " disabled" : ""} title="Ask it again for its version and who the token belongs to">Check</button>
      <button class="set-freset" data-setforge="edit|${u}" title="Change its ssh names or its token">Change</button>
      <button class="set-fbtn" data-setforge="forget|${u}" title="Remove, and delete its token from this machine">${icon("x", "solo")}</button>
    </div>
  </div>`;
}

const sect = (title: string, body: string, hint = "") =>
  `<div class="sync-sec"><div class="sync-st">${title}</div>${hint ? `<div class="thint">${hint}</div>` : ""}${body}</div>`;

export function forgesPanelHtml(p: ForgePanel): string {
  const d = p.draft;
  const known = p.hosts.find((h) => h.web_url === webAddress(d.url));
  const list = p.listErr ? `<div class="sync-err">${esc(p.listErr)}</div>` : p.hosts.length ? p.hosts.map((h) => row(h, p.checks[h.web_url])).join("")
    : `<div class="thint">None yet. A project on Forgejo or Gitea shows its git half only until its host is added here.</div>`;
  const form = `
    <label class="tlabel" for="fg-url">Web address</label>
    <input id="fg-url" class="tfield mono" type="text" spellcheck="false" autocomplete="off" data-forgefield="url"
      placeholder="https://codeberg.org" value="${escAttr(d.url)}">
    <label class="tlabel" for="fg-ssh">SSH host names <span class="sync-dim">optional</span></label>
    <input id="fg-ssh" class="tfield mono" type="text" spellcheck="false" autocomplete="off" data-forgefield="ssh"
      placeholder="ssh.example.com" value="${escAttr(d.ssh)}">
    <div class="thint">Only when your remotes use another name for ssh than for the web. Separate several with commas.</div>
    <label class="tlabel" for="fg-token">Access token <span class="sync-dim">optional</span></label>
    <input id="fg-token" class="tfield mono" type="password" spellcheck="false" autocomplete="off" data-forgefield="token"
      placeholder="${known?.has_token ? "leave empty to keep the saved one" : ""}" value="${escAttr(d.token)}">
    <div class="thint">Give it <span class="mono">read:user</span>, <span class="mono">write:issue</span> and
      <span class="mono">write:repository</span>, plus <span class="mono">read:organization</span> if your labels belong to an
      organisation. With <span class="mono">read:</span> alone you can look but not answer, claim or merge. It is kept in
      this machine's secret store and never shown again.</div>
    ${p.err ? `<div class="sync-err">${esc(p.err)}</div>` : ""}
    <div class="trow-end fg-acts">
      <button class="set-freset" data-setforge="page" title="Opens the host's token page in your browser">Create a token…</button>
      ${known?.has_token ? `<button class="set-freset" data-setforge="notoken|${escAttr(known.web_url)}">Remove its token</button>` : ""}
      <button class="set-abtn" data-setforge="save"${p.busy ? " disabled" : ""}>${p.busy ? "Checking…" : "Save and check"}</button>
    </div>`;
  return `<div class="titlebox syncbox">
    ${sect("Set up here", list, `GitHub is not in this list: it goes through the <span class="mono">gh</span> command line tool and its logins.`)}
    ${sect(known ? `Change ${esc(hostName(known.web_url))}` : "Add a host", form)}
  </div>`;
}
