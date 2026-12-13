// Maintenance's manifest as TypeScript: the seven facets, the sources and markers both sides read
// from ./maintmanifest.json, and which of them a mode may run. No DOM, no Tauri, and no vendor
// named here: a new adapter is a manifest row (docs/maintenance.md).

import manifest from "./maintmanifest.json";

export const FACETS = ["ci", "security", "deps", "release", "git", "prod", "work"] as const;
export type Facet = (typeof FACETS)[number];

export const COSTS = ["local", "forge", "public", "tool", "remote"] as const;
export type Cost = (typeof COSTS)[number];

// The closed vocabulary `sees`/`blind` may use; maint.rs's MAINT_CAPS mirrors it, and a test holds them.
export const MAINT_CAPS = [
  "ci.default-branch",
  "ci.per-workflow",
  "ci.failing-since",
  "ci.disabled",
  "ci.external",
  "ci.other-branches",
  "ci.reruns",
  "ci.per-test",
  "git.unpushed",
  "git.local-only",
  "git.merged",
  "git.gone",
  "git.branch-age",
  "git.worktree-age",
  "git.squash-merged",
  "rel.unreleased",
  "rel.last",
  "rel.published",
  "rel.changelog",
  "rel.deployed",
  "sec.dependency",
  "sec.code",
  "sec.secret",
  "sec.runtime",
  "deps.update-prs",
  "deps.pr-checks",
  "deps.latest",
  "deps.transitive",
  "work.issues",
  "work.prs",
  "work.review-requested",
  "prod.status",
  "prod.cert",
  "prod.host",
  "prod.domain",
  "prod.errors",
  "prod.errors-new",
  "prod.error-trace",
] as const;
export type MaintCap = (typeof MAINT_CAPS)[number];

export type Mode = "scan" | "explicit";

export interface FacetDef { id: Facet; label: string; none: string }
export interface SourceDef {
  id: string; facet: Facet; label: string; cost: Cost;
  forge: string[]; detect: string[]; sees: MaintCap[]; blind: MaintCap[];
  sends: string | null; // what a public source sends; maint.rs refuses a public one without it
  settings: string | null; // the forge page that switches it on, `{path}` the repository's
  queue: boolean; // the dashboard's queue lists its issues and pull requests
  token: TokenDef | null; // a credential Episko seals for it (Settings › Maintenance)
}
/** A service token as Settings › Maintenance offers it, all data: `host` the default slot, `page` where one is
 *  made (`{host}` filled), `scopes` what a read needs. maint.rs refuses a row it could not use. */
export interface TokenDef { id: string; label: string; host: string; page: string; scopes: string[] }
export interface MarkerDef { facet: Facet; label: string; forge: string[]; detect: string[] }
export interface BotDef { id: string; logins: string[]; branch: string; dashboard: string | null; config: string[] }

/** Which public sources this machine may call, which it skips, and which `[deploy]` hosts it may ssh
 *  to (none until ticked here: a teammate's commit never chooses where this machine connects).
 *  `on` is null until the setup was answered, which reads as off; `promoHidden` is the header offer's ×. */
export interface MaintPrefs { public: string[]; off: string[]; hosts: string[]; on: boolean | null; promoHidden: boolean }
export const MAINT_PREFS_DEFAULT: MaintPrefs = { public: [], off: [], hosts: [], on: null, promoHidden: false };

const among = <T extends string>(all: readonly T[], v: string, what: string): T => {
  if (!(all as readonly string[]).includes(v)) throw new Error(`maintmanifest.json: unknown ${what} ${JSON.stringify(v)}`);
  return v as T;
};

/** A misspelt capability must fail, not quietly drop a line from the coverage card. */
export function capsOf(list: readonly string[]): MaintCap[] {
  return list.map((c) => among(MAINT_CAPS, c, "capability"));
}

export const FACET_DEFS: readonly FacetDef[] = FACETS.map((id, i) => {
  const f = manifest.facets[i];
  if (manifest.facets.length !== FACETS.length || f?.id !== id) {
    throw new Error("maintmanifest.json: facets must be the seven, in card order");
  }
  return { id, label: f.label, none: f.none };
});

export const SOURCES: readonly SourceDef[] = Object.entries(manifest.sources).map(([id, s]) => ({
  id, facet: among(FACETS, s.facet, "facet"), label: s.label, cost: among(COSTS, s.cost, "cost"),
  forge: s.forge, detect: s.detect, sees: capsOf(s.sees), blind: capsOf(s.blind),
  sends: "sends" in s && typeof s.sends === "string" ? s.sends : null,
  settings: "settings" in s && typeof s.settings === "string" ? s.settings : null,
  queue: "queue" in s && s.queue === true,
  token: "token" in s && s.token ? { ...s.token, scopes: [...s.token.scopes] } : null,
}));

export const MARKERS: readonly MarkerDef[] = manifest.markers.map((m) => ({
  facet: among(FACETS, m.facet, "facet"), label: m.label, forge: m.forge, detect: m.detect,
}));

export const BOTS: readonly BotDef[] = manifest.bots.map((b) => ({
  id: b.id, logins: b.logins, branch: b.branch, dashboard: b.dashboard ?? null, config: b.config,
}));

const BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

/** For a report off the wire, whose id may be one this build does not know. */
export const findSource = (id: string): SourceDef | null => BY_ID.get(id) ?? null;

export function sourceDef(id: string): SourceDef {
  const d = BY_ID.get(id);
  if (!d) throw new Error(`${id} is not a maintenance source`);
  return d;
}

export const facetDef = (f: Facet): FacetDef => FACET_DEFS[FACETS.indexOf(f)];

/** The sentence every door to a public source carries: who receives what, and that nothing else leaves. */
export const disclosure = (s: SourceDef): string | null =>
  s.sends ? `${s.label} receives ${s.sends}. Nothing else leaves this machine.` : null;
export const facetSources = (f: Facet): SourceDef[] => SOURCES.filter((s) => s.facet === f);

/** Every token kind a source reads with, once each: Settings › Maintenance draws a control per kind. */
export const tokenKinds = (): TokenDef[] =>
  [...new Map(SOURCES.flatMap((s) => s.token ? [[s.token.id, s.token] as const] : [])).values()];
/** That control's row id, which a Coverage row's token door opens Settings on. */
export const tokenRow = (kind: string) => `tok-${kind}`;

// maint.rs's `permitted`, mirrored for the buttons. Rust refuses on its own; this only decides what to offer.
export function permitted(cost: Cost, mode: Mode, publicOk: boolean): boolean {
  if (cost === "local" || cost === "forge") return true;
  if (cost === "public") return mode === "explicit" || publicOk;
  return mode === "explicit";
}

/** The detected sources a mode may run on this machine, in detection order. */
export function runnable(det: { sources: readonly string[] }, prefs: Pick<MaintPrefs, "public" | "off">, mode: Mode): string[] {
  return det.sources.filter((id) => {
    const d = BY_ID.get(id);
    return !!d && !prefs.off.includes(id) && permitted(d.cost, mode, prefs.public.includes(id));
  });
}
