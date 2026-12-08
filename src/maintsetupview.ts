// The Maintenance setup dialog's markup: which projects it reads and what it may ask.
// Data in, string out: ./maintsetupui owns #mtsDlg, its listener and its guard.
import { esc, escAttr } from "./format";
import type { SendGroup, SetupScope } from "./maintsetup";
import { maintSampleHtml } from "./maintview";

export interface SetupRow { root: string; name: string; path: string; icon: string | null; accent: string }
export interface SetupGroupRow { g: SendGroup; on: boolean; partial: boolean; sources: string[] }
export interface SetupView {
  on: boolean; // some project is read now: the button saves, and Switch off means something
  scope: SetupScope; projects: SetupRow[]; chosen: ReadonlySet<string>; groups: SetupGroupRow[];
}

const btn = (verb: string, label: string, cls: string, why = "") =>
  `<button class="cfm-btn ${cls}" type="button" data-mts="${escAttr(verb)}"${why ? ` disabled title="${escAttr(why)}"` : ""}>${esc(label)}</button>`;
// The send sheet's choice row (./handoffview): a button, so Enter and Space work, holding the tick.
const choice = (role: "radio" | "checkbox", verb: string, on: boolean, body: string, tip = "") =>
  `<button class="hand-g" type="button" role="${role}" aria-checked="${on}" data-mts="${escAttr(verb)}"${tip ? ` title="${escAttr(tip)}"` : ""}>
    <span class="brck${role === "radio" ? " rd" : ""}${on ? " on" : ""}" aria-hidden="true"></span>${body}</button>`;

/** Why the main button cannot go yet, or "" when it can. */
export function setupBlocked(v: Pick<SetupView, "scope" | "chosen" | "groups">): string {
  if (v.scope === "some" && !v.chosen.size) return "Tick at least one project, or switch Maintenance off";
  if (!v.groups.some((g) => g.on)) return "Tick at least one kind of source, or switch Maintenance off";
  return "";
}

// A project is a chip: its face and name, the path on hover. Under "all" every chip is lit, and a
// click on one starts a pick of everything but it (./maintsetupui).
const face = (p: SetupRow) => p.icon ? `<img class="picon" src="${escAttr(p.icon)}" alt="" />`
  : `<span class="mts-ini" style="background:${escAttr(p.accent)}">${esc(p.name.slice(0, 1))}</span>`;
const chip = (p: SetupRow, on: boolean) =>
  `<button class="mts-chip${on ? " on" : ""}" type="button" role="checkbox" aria-checked="${on}" data-mts="proj|${escAttr(p.root)}" title="${escAttr(p.path)}">`
  + `${face(p)}<span class="nm">${esc(p.name)}</span></button>`;
const scopeOpt = (s: SetupScope, on: boolean, title: string, sub: string) =>
  `<button class="seg-opt${on ? " on" : ""}" type="button" role="radio" aria-checked="${on}" data-mts="scope|${s}">`
  + `<span class="seg-l">${esc(title)}</span><span class="mts-sub">${esc(sub)}</span></button>`;

export function maintSetupHtml(v: SetupView): string {
  const all = v.scope === "all", n = all ? v.projects.length : v.chosen.size;
  const bulk = all || !v.projects.length ? "" : `<span class="mts-bulk"><button class="aslink" type="button" data-mts="pick|all">All</button>`
    + `<button class="aslink" type="button" data-mts="pick|none">None</button></span>`;
  const projects = v.projects.length
    ? `<div class="mts-wall${all ? " all" : ""}" role="group" aria-label="Projects to read">${v.projects.map((p) => chip(p, all || v.chosen.has(p.root))).join("")}</div>`
    : `<p class="mts-fine">No project yet. Add one from the sidebar, then tick it here or in its own settings.</p>`;
  const groups = v.groups.map((r) => choice("checkbox", `grp|${r.g.cost}`, r.on,
    `<span class="mts-l"><b>${esc(r.g.label)}</b><span class="mts-when">${esc(r.g.when)}</span>`
    + `<span class="mts-sub">${esc(r.g.sub)}${r.partial ? " Some of these are skipped in Settings › Maintenance." : ""}</span></span>`,
    `Sources: ${r.sources.join(", ")}`)).join("");
  const why = setupBlocked(v);
  return `<p class="mts-lead">Maintenance shows what goes stale while nobody looks, for every project at once: failing CI,
      security advisories, outdated dependencies, unreleased work, forgotten branches, production checks and open issues.</p>
    <div class="mts-peek" inert aria-hidden="true"><span class="mts-peek-l">Example</span><div class="mts-peek-in">${maintSampleHtml()}</div></div>
    <p class="mts-lead">${v.on ? "Change which projects it reads and what it may ask." : "It reads nothing until you switch it on here."}</p>
    <div class="hand-sec"><span class="label">Projects</span><span class="mts-n">${n} of ${v.projects.length}</span>${bulk}</div>
    <div class="mts-scope" role="radiogroup" aria-label="Projects">
      ${scopeOpt("all", all, "All projects", "Every project in the sidebar, and each one you add later")}
      ${scopeOpt("some", !all, "Only the ones I pick", "Each one can also be switched in its own settings")}
    </div>${projects}
    <div class="hand-sec"><span class="label">What it may ask</span></div>
    <div class="hand-gs mts-gs" role="group" aria-label="What it may ask">${groups}</div>
    <p class="mts-fine">This machine only: none of it syncs, since it decides what leaves this machine. Settings › Maintenance has every source one by one.</p>
    <div class="cfm-foot"><span class="cfm-hint"></span>${btn("later", v.on ? "Cancel" : "Not now", "ghost")}`
    + (v.on ? btn("off", "Switch off", "ghost") : "")
    + btn("go", v.on ? "Save" : "Switch on", "go", why) + `</div>`;
}
