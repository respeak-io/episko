// The Maintenance setup dialog (#mtsDlg): opened from the header's offer, Settings › Maintenance
// and an empty board. Holds the draft until Switch on; ./maintsetup decides what it stores and
// ./actions stores it (docs/maintenance.md § Switching it on).
import { $, dropScrim } from "./dom";
import { tilde } from "./format";
import { groupPartial, groupSources, SEND_GROUPS, setupInitial, type SetupChoice, type SetupScope } from "./maintsetup";
import { maintAny, maintPrefs, maintProjectList } from "./maintscan";
import { findSource, type Cost } from "./maintsources";
import { maintSetupHtml, setupBlocked, type SetupView } from "./maintsetupview";
import { projPrefs } from "./state";
import { realProjects } from "./grouping";
import { iconFor } from "./icons";

export interface MaintSetupHost {
  save: (c: SetupChoice) => void; // ./actions: both stores, then renderAll
  off: () => void;
  after: () => void; // switched on: the board, which is the first ask
}
let host: MaintSetupHost = { save: () => {}, off: () => {}, after: () => {} };
export function setMaintSetupHost(h: MaintSetupHost) { host = h; }

interface Draft { scope: SetupScope; chosen: Set<string>; send: Set<Cost> }
let draft: Draft | null = null;
let last = "";
export const maintSetupOpen = (): boolean => draft !== null;

export function openMaintSetup(): void {
  const c = setupInitial(maintPrefs, projPrefs, maintProjectList());
  draft = { scope: c.scope, chosen: new Set(c.projects), send: new Set(c.send) };
  last = "";
  $("scrim").classList.add("show");
  $("mtsDlg").classList.add("show");
  paint();
}

export function closeMaintSetup(): void {
  if (!draft) return;
  draft = null;
  $("mtsDlg").classList.remove("show");
  dropScrim();
}

function view(d: Draft): SetupView {
  const accent = new Map(realProjects().map((p) => [p.repoRoot ?? p.path, p.accent]));
  const projects = maintProjectList().map((p) => ({
    root: p.root, name: p.name, path: tilde(p.root), icon: iconFor(p.root), accent: accent.get(p.root) ?? "var(--muted-2)",
  })).sort((a, b) => a.name.localeCompare(b.name));
  const groups = SEND_GROUPS.map((g) => ({
    // A group left on keeps the sources Settings skipped one by one (./maintsetup offAfter), so it says so.
    g, on: d.send.has(g.cost), partial: d.send.has(g.cost) && groupPartial(maintPrefs.off, g.cost),
    sources: groupSources(g.cost).map((id) => findSource(id)?.label ?? id),
  }));
  return { on: maintAny(), scope: d.scope, projects, chosen: d.chosen, groups };
}

function paint(): void {
  if (!draft) return;
  const html = maintSetupHtml(view(draft));
  if (html === last) return;   // a rewrite between mousedown and mouseup drops the click
  last = html;
  $("mtsBody").innerHTML = html;
}

function act(verb: string, val: string): void {
  const d = draft;
  if (!d) return;
  if (verb === "scope") {
    // From "all" the chips stay lit, so the pick starts from everything rather than from nothing.
    if (val === "some" && d.scope === "all" && !d.chosen.size) d.chosen = new Set(maintProjectList().map((p) => p.root));
    d.scope = val === "some" ? "some" : "all";
  }
  else if (verb === "proj" && d.scope === "all") { // every chip is lit: a click picks all but this one
    d.scope = "some";
    d.chosen = new Set(maintProjectList().map((p) => p.root).filter((r) => r !== val));
  }
  else if (verb === "proj") { if (!d.chosen.delete(val)) d.chosen.add(val); }
  else if (verb === "pick") d.chosen = new Set(val === "all" ? maintProjectList().map((p) => p.root) : []);
  else if (verb === "grp") { const c = val as Cost; if (!d.send.delete(c)) d.send.add(c); }
  else if (verb === "later") { closeMaintSetup(); return; }
  else if (verb === "off") { closeMaintSetup(); host.off(); return; }
  else if (verb === "go") {
    const v = view(d);
    if (setupBlocked(v)) return;
    const choice: SetupChoice = { scope: d.scope, projects: [...d.chosen], send: [...d.send] };
    const was = maintAny();
    closeMaintSetup();
    host.save(choice);
    if (!was && maintAny()) host.after();
    return;
  }
  paint();
}

$("mtsClose").addEventListener("click", closeMaintSetup);
$("mtsBody").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-mts]");
  if (!b || (b as HTMLButtonElement).disabled) return;
  const raw = b.dataset.mts!, i = raw.indexOf("|");
  act(i < 0 ? raw : raw.slice(0, i), i < 0 ? "" : raw.slice(i + 1));
});
