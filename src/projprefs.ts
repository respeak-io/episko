// A project's own answers to settings that are otherwise global (docs/settings.md § Project
// settings). Pure: the store, its repair, and resolving a project against the global value.
// Personal and local-only — every field here changes what runs or what is permitted.
import { AUTOFETCH_EVERY, type AutoFetchPrefs } from "./autofetch";
import { nfcPath } from "./format";
import { isShipLevel, isTidy, NOTE_MAX, type ShipLevel, type ShipRule, type Tidy } from "./shiplevel";
import { FLEET_FLAGS, type FleetFlag } from "./fleetauto";

/** An absent field is "follow Settings"; there is no stored value meaning the same thing. */
export interface ProjPref {
  perm?: Record<string, string>;   // provider → permission mode id
  fetch?: boolean;
  fetchEvery?: number;
  tools?: boolean;                 // the Episko MCP tools in a new Claude or Codex session (docs/mcp.md)
  unasked?: boolean;               // the Fleet agent starts sessions here without a question (./fleetauto)
  autoMode?: boolean;              // and what it starts here runs in auto mode
  notify?: boolean;                // and reports back to it
  ship?: ShipLevel;                // how far finished work goes here, and when its session is shelved (./ship)
  tidy?: Tidy;
  shipInto?: string;               // the branch it goes into; the trunk without one
  shipDeploy?: string;             // the task that deploys
  shipNote?: string;               // what a release means here, in the user's words
  maint?: boolean;                 // whether Maintenance reads this project (docs/maintenance.md § Switching it on)
  atlas?: false;                   // *Not for this project* on the Atlas tab (docs/atlas.md); there is nothing to say yes to
}
export type ProjPrefStore = Record<string, ProjPref>;

const isEvery = (n: unknown): n is number => (AUTOFETCH_EVERY as readonly number[]).includes(n as number);

function clampOne(v: unknown): ProjPref | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out: ProjPref = {};
  if (o.perm && typeof o.perm === "object" && !Array.isArray(o.perm)) {
    const perm = Object.fromEntries(Object.entries(o.perm).filter(([, m]) => typeof m === "string" && m));
    if (Object.keys(perm).length) out.perm = perm as Record<string, string>;
  }
  if (typeof o.fetch === "boolean") out.fetch = o.fetch;
  if (isEvery(o.fetchEvery)) out.fetchEvery = o.fetchEvery;
  if (typeof o.tools === "boolean") out.tools = o.tools;
  if (typeof o.maint === "boolean") out.maint = o.maint;
  if (isShipLevel(o.ship)) out.ship = o.ship;
  if (isTidy(o.tidy)) out.tidy = o.tidy;
  for (const f of ["shipInto", "shipDeploy", "shipNote"] as const) if (typeof o[f] === "string" && (o[f] as string).trim()) out[f] = (o[f] as string).trim().slice(0, NOTE_MAX);
  for (const f of FLEET_FLAGS) if (typeof o[f] === "boolean") out[f] = o[f] as boolean;
  if (o.atlas === false) out.atlas = false;
  return Object.keys(out).length ? out : null;
}

/** Whatever came off `cc-proj-prefs`, made safe; a project left with nothing set is dropped. */
export function clampProjPrefs(raw: unknown): ProjPrefStore {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ProjPrefStore = {};
  for (const [k, v] of Object.entries(raw)) {
    const p = clampOne(v);
    if (p) out[nfcPath(k)] = p;
  }
  return out;
}

export const permOverride = (s: ProjPrefStore, key: string, provider: string): string | undefined =>
  s[key]?.perm?.[provider];

/** The auto-fetch rule this project runs on: each half falls back to Settings on its own. */
export function fetchFor(global: AutoFetchPrefs, s: ProjPrefStore, key: string): AutoFetchPrefs {
  const p = s[key];
  return { enabled: p?.fetch ?? global.enabled, everyMs: p?.fetchEvery ?? global.everyMs };
}

export const toolsFor = (global: boolean, s: ProjPrefStore, key: string): boolean => s[key]?.tools ?? global;

/** Maintenance for a repo: the first of its keys (root, then each checkout) that answers, else Settings. */
export function maintFor(global: boolean, s: ProjPrefStore, keys: readonly string[]): boolean {
  for (const k of keys) if (s[k]?.maint !== undefined) return s[k].maint!;
  return global;
}

// Mutations return a new store, so state.ts's setter stays an assignment.
function put(s: ProjPrefStore, key: string, next: ProjPref): ProjPrefStore {
  const out = { ...s };
  const clean = clampOne(next);
  if (clean) out[key] = clean; else delete out[key];
  return out;
}

/** `null` clears the override, which is the only way back to following Settings. */
export function withPerm(s: ProjPrefStore, key: string, provider: string, mode: string | null): ProjPrefStore {
  const perm = { ...s[key]?.perm };
  if (mode) perm[provider] = mode; else delete perm[provider];
  return put(s, key, { ...s[key], perm });
}

export function withFetch(s: ProjPrefStore, key: string, patch: { fetch?: boolean | null; fetchEvery?: number | null }): ProjPrefStore {
  const next: ProjPref = { ...s[key] };
  if (patch.fetch !== undefined) { if (patch.fetch === null) delete next.fetch; else next.fetch = patch.fetch; }
  if (patch.fetchEvery !== undefined) { if (patch.fetchEvery === null) delete next.fetchEvery; else next.fetchEvery = patch.fetchEvery; }
  return put(s, key, next);
}

export function withTools(s: ProjPrefStore, key: string, on: boolean | null): ProjPrefStore {
  const next: ProjPref = { ...s[key] };
  if (on === null) delete next.tools; else next.tools = on;
  return put(s, key, next);
}

export function withMaint(s: ProjPrefStore, key: string, on: boolean | null): ProjPrefStore {
  const next: ProjPref = { ...s[key] };
  if (on === null) delete next.maint; else next.maint = on;
  return put(s, key, next);
}

export function withFleetFlag(s: ProjPrefStore, key: string, f: FleetFlag, on: boolean | null): ProjPrefStore {
  const next: ProjPref = { ...s[key] };
  if (on === null) delete next[f]; else next[f] = on;
  return put(s, key, next);
}

export type ShipPatch = { [K in "ship" | "tidy" | "shipInto" | "shipDeploy" | "shipNote"]?: ProjPref[K] | null };
export function withShip(s: ProjPrefStore, key: string, patch: ShipPatch): ProjPrefStore {
  const next = Object.fromEntries(Object.entries({ ...s[key], ...patch }).filter(([, v]) => v !== null && v !== undefined));
  return put(s, key, next);
}
export const shipRule = (g: Pick<ShipRule, "level" | "tidy">, s: ProjPrefStore, key: string): ShipRule => {
  const p = s[key];
  return { level: p?.ship ?? g.level, tidy: p?.tidy ?? g.tidy, into: p?.shipInto ?? "", deploy: p?.shipDeploy ?? "", note: p?.shipNote ?? "" };
};

/** Auto mode for what the Fleet agent starts here, unless the project pinned a mode and did not ask for auto itself. */
export const fleetRunsAuto = (global: boolean, s: ProjPrefStore, key: string, provider: string): boolean =>
  s[key]?.autoMode ?? (global && !permOverride(s, key, provider));

/** The Atlas tab is offered to every project until somebody says it is not for this one. */
export const atlasOffered = (s: ProjPrefStore, key: string): boolean => s[key]?.atlas !== false;

export function withAtlas(s: ProjPrefStore, key: string, offered: boolean): ProjPrefStore {
  const next: ProjPref = { ...s[key] };
  if (offered) delete next.atlas; else next.atlas = false;
  return put(s, key, next);
}

export type OverrideKind = "perm" | "fetch" | "tools" | "maint" | "ship" | "tidy" | FleetFlag;

/** The projects that answer this one themselves, so a global row can say who ignores it. */
export function overriders(s: ProjPrefStore, kind: OverrideKind, provider = ""): string[] {
  return Object.entries(s).filter(([, p]) => kind === "perm" ? !!p.perm?.[provider]
    : kind === "tools" ? p.tools !== undefined
    : kind === "maint" ? p.maint !== undefined
    : kind !== "fetch" ? p[kind] !== undefined
    : p.fetch !== undefined || p.fetchEvery !== undefined).map(([k]) => k);
}

