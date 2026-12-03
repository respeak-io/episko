// The Maintenance setup dialog's markup: which projects it reads and what it may ask.
// Data in, string out: ./maintsetupui owns #mtsDlg, its listener and its guard.
import { esc, escAttr } from "./format";
import type { SendGroup, SetupScope } from "./maintsetup";

export interface SetupRow { root: string; name: string; path: string }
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
const line = (title: string, sub: string) => `<span class="mts-l"><b>${esc(title)}</b><span class="mts-sub">${esc(sub)}</span></span>`;

/** Why the main button cannot go yet, or "" when it can. */
export function setupBlocked(v: Pick<SetupView, "scope" | "chosen" | "groups">): string {
  if (v.scope === "some" && !v.chosen.size) return "Tick at least one project, or switch Maintenance off";
  if (!v.groups.some((g) => g.on)) return "Tick at least one kind of source, or switch Maintenance off";
  return "";
}

export function maintSetupHtml(v: SetupView): string {
  const projects = v.scope !== "some" ? ""
    : v.projects.length
      ? `<div class="hand-gs mts-projs" role="group" aria-label="Projects to read">${v.projects.map((p) =>
        choice("checkbox", `proj|${p.root}`, v.chosen.has(p.root), line(p.name, p.path))).join("")}</div>`
      : `<p class="mts-fine">No project yet. Add one from the sidebar, then tick it here or in its own settings.</p>`;
  const groups = v.groups.map((r) => choice("checkbox", `grp|${r.g.cost}`, r.on,
    `<span class="mts-l"><b>${esc(r.g.label)}</b><span class="mts-when">${esc(r.g.when)}</span>`
    + `<span class="mts-sub">${esc(r.g.sub)}${r.partial ? " Some of these are skipped in Settings › Maintenance." : ""}</span></span>`,
    `Sources: ${r.sources.join(", ")}`)).join("");
  const why = setupBlocked(v);
  return `<p class="mts-lead">Maintenance shows what goes stale while nobody looks, for every project at once: failing CI,
      security advisories, outdated dependencies, unreleased work, forgotten branches, production checks and open issues.</p>
    <p class="mts-lead">${v.on ? "Change which projects it reads and what it may ask." : "It reads nothing until you switch it on here."}</p>
    <div class="hand-sec"><span class="label">Projects</span></div>
    <div class="hand-gs" role="radiogroup" aria-label="Projects">
      ${choice("radio", "scope|all", v.scope === "all", line("All projects", "Every project in the sidebar, and each one you add later"))}
      ${choice("radio", "scope|some", v.scope === "some", line("Only the projects I tick", "Each one can also be switched in its own settings"))}
    </div>${projects}
    <div class="hand-sec"><span class="label">What it may ask</span></div>
    <div class="hand-gs" role="group" aria-label="What it may ask">${groups}</div>
    <p class="mts-fine">This machine only: none of it syncs, since it decides what leaves this machine. Settings › Maintenance has every source one by one.</p>
    <div class="cfm-foot"><span class="cfm-hint"></span>${btn("later", v.on ? "Cancel" : "Not now", "ghost")}`
    + (v.on ? btn("off", "Switch off", "ghost") : "")
    + btn("go", v.on ? "Save" : "Switch on", "go", why) + `</div>`;
}
