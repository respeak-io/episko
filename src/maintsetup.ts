// Switching Maintenance on: which projects it reads, what it may ask, and the header's offer
// until somebody answers. Nothing is read before that answer, since some sources leave the
// machine. Pure: ./maintsetupui owns the dialog (docs/maintenance.md § Switching it on).

import { SOURCES, type Cost, type MaintPrefs } from "./maintsources";
import { maintFor, withMaint, type ProjPrefStore } from "./projprefs";

/** One class of sources as the dialog offers it: where its questions go, and when they are asked. */
export interface SendGroup { cost: Cost; label: string; when: string; sub: string }

// Ordered from nothing-leaves to your own servers; the words are the dialog's.
export const SEND_GROUPS: readonly SendGroup[] = [
  { cost: "local", label: "This machine", when: "every check",
    sub: "Branches, tags, the changelog and SARIF files, read from the checkout. Nothing leaves." },
  { cost: "forge", label: "Your GitHub or GitLab account", when: "every check",
    sub: "CI runs, security alerts, update bots, releases, issues and pull requests, read as you." },
  { cost: "public", label: "Public services", when: "on a click",
    sub: "OSV.dev, endoflife.date, the npm and crates registries and RDAP. Each receives package, runtime or domain names and never a path. OSV.dev also gets each package's version." },
  { cost: "tool", label: "Audit tools", when: "on a click",
    sub: "npm, pnpm and cargo audit, run in the project's folder." },
  { cost: "remote", label: "Your servers", when: "on Check prod",
    sub: "Your addresses, ssh and Sentry, for the hosts and tokens you allow one by one." },
];

export const groupSources = (cost: Cost): string[] => SOURCES.filter((s) => s.cost === cost).map((s) => s.id);

/** A group is on while any of its sources is read; one switched off source by source stays a partial yes. */
export const groupOn = (off: readonly string[], cost: Cost): boolean => groupSources(cost).some((id) => !off.includes(id));
export const groupPartial = (off: readonly string[], cost: Cost): boolean =>
  groupOn(off, cost) && groupSources(cost).some((id) => off.includes(id));

/** The skip list after the dialog: a group switched off skips all of its sources, one switched back on
 *  from fully off reads all of them again, and one left on keeps the sources Settings skipped by hand. */
export function offAfter(prevOff: readonly string[], send: readonly Cost[]): string[] {
  const out = new Set(prevOff.filter((id) => !SOURCES.some((s) => s.id === id)));
  for (const s of SOURCES) {
    const keep = send.includes(s.cost) && (groupOn(prevOff, s.cost) ? !prevOff.includes(s.id) : true);
    if (!keep) out.add(s.id);
  }
  return [...out];
}

/** One repo as Maintenance names it, with every key a project setting may sit under. */
export interface SetupProject { root: string; name: string; keys: string[] }

/** Whether Maintenance reads this repo: its own project setting first, else the global answer. */
export const maintOnFor = (p: MaintPrefs, s: ProjPrefStore, keys: readonly string[]): boolean =>
  maintFor(p.on === true, s, keys);

/** Whether any project is read, which is what keeps the board, its tabs and the header chip. */
export const maintAnyOn = (p: MaintPrefs, s: ProjPrefStore): boolean =>
  p.on === true || Object.values(s).some((x) => x.maint === true);

/** The header's offer: until the setup is answered, a project is switched on by hand, or its × is pressed. */
export const offerSetup = (p: MaintPrefs, s: ProjPrefStore): boolean =>
  p.on === null && !p.promoHidden && !maintAnyOn(p, s);

export type SetupScope = "all" | "some";
export interface SetupChoice { scope: SetupScope; projects: string[]; send: Cost[] } // `projects`: roots

/** What the dialog opens on: the answer standing now. With nothing read it offers every project, and
 *  a first setup every group too; after that the groups are what Settings left. */
export function setupInitial(p: MaintPrefs, s: ProjPrefStore, projects: readonly SetupProject[]): SetupChoice {
  const none = !maintAnyOn(p, s), first = none && p.on === null;
  const scope: SetupScope = none || p.on === true ? "all" : "some";
  const on = projects.filter((x) => none || maintOnFor(p, s, x.keys)).map((x) => x.root);
  const send = SEND_GROUPS.map((g) => g.cost).filter((c) => first || groupOn(p.off, c));
  return { scope, projects: on, send };
}

/** The dialog's answer as stores: `on` is the global half, and `some` names each chosen repo by its root.
 *  A project switched off by hand stays off under `all`; under `some` only the chosen ones keep a say. */
export function applySetup(p: MaintPrefs, s: ProjPrefStore, projects: readonly SetupProject[], c: SetupChoice): { prefs: MaintPrefs; proj: ProjPrefStore } {
  let proj = s;
  for (const x of projects) {
    for (const k of x.keys) {
      if (c.scope === "all" ? proj[k]?.maint === true : k !== x.root || !c.projects.includes(x.root)) proj = withMaint(proj, k, null);
    }
    if (c.scope === "some" && c.projects.includes(x.root)) proj = withMaint(proj, x.root, true);
  }
  return { prefs: { ...p, on: c.scope === "all", off: offAfter(p.off, c.send) }, proj };
}

/** Settings' switch off, or the dialog's: every project's own yes goes too, so off means nothing is read. */
export function switchOff(p: MaintPrefs, s: ProjPrefStore): { prefs: MaintPrefs; proj: ProjPrefStore } {
  let proj = s;
  for (const [k, v] of Object.entries(s)) if (v.maint !== undefined) proj = withMaint(proj, k, null);
  return { prefs: { ...p, on: false }, proj };
}
