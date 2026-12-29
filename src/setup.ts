// The first-run setup's rules: its steps, the draft it holds until the end, what that draft
// changes, and where a folder's remote points. No DOM or Tauri; ./setupui drives, ./setupview
// words it, ./setupscenes draws it (docs/setup.md).

import type { HostSetup } from "./forge";
import type { Cost } from "./maintsources";
import type { SoundPrefs } from "./sound";
import { BACKEND_AGENTS } from "./providers/signin";
import type { WtGroup } from "./state";
import type { Chapter } from "./tour";

// ---------- the agents (their commands and names are ./providers/signin's) ----------

export type LoginWord = "missing" | "in" | "out" | "unknown";
/** Whether a session on it would get anywhere: only a clear no counts, a check that cannot tell does not. */
export const usable = (s: LoginWord): boolean => s === "in" || s === "unknown";

/** Who writes the day summaries: the first of Episko's own backends that can, never another agent. */
export const writerOf = (state: (id: string) => LoginWord): string | null => BACKEND_AGENTS.find((id) => usable(state(id))) ?? null;

/** Modes that take every check away stay in Settings; one already chosen is still shown. */
const LOUD = ["dontAsk", "bypass", "bypassPermissions"];
export const offeredModes = <M extends { id: string }>(modes: readonly M[], now: string): M[] =>
  modes.filter((m) => !LOUD.includes(m.id) || m.id === now);

// ---------- the draft ----------

export type SoundPick = "always" | "away" | "off";
export const soundPick = (p: SoundPrefs): SoundPick => (p.enabled ? p.when : "off");
export const withSound = (p: SoundPrefs, s: SoundPick): SoundPrefs =>
  (s === "off" ? { ...p, enabled: false } : { ...p, enabled: true, when: s });

export const STEPS = ["Agent", "Permissions", "Views", "Sessions", "Project", "Tour"] as const;
export const LAST = STEPS.length - 1, PROJECT_STEP = 4;

/** Kept in memory until the end, so leaving halfway changes nothing. */
export interface Draft {
  agent: string;
  modes: Record<string, string>; // per provider, only what was picked
  maint: boolean; asks: Cost[];
  sums: boolean;
  group: WtGroup;
  sound: SoundPick;
  tours: string[];
}

/** What the end stores: only answers on a step that was seen, and only those that differ. */
export interface Changes {
  agent?: string; modes: [string, string][];
  maint?: { on: boolean; asks: Cost[] };
  sums?: boolean; group?: WtGroup; sound?: SoundPick;
}
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** `answered`: Maintenance has had an answer before. Until then "off" is one too, or its offer comes back. */
export function changes(was: Draft, now: Draft, seen: ReadonlySet<number>, answered: boolean): Changes {
  const out: Changes = { modes: [] };
  if (seen.has(0) && now.agent !== was.agent) out.agent = now.agent;
  if (seen.has(1)) out.modes = Object.entries(now.modes).filter(([p, m]) => was.modes[p] !== m);
  if (seen.has(2)) {
    if (!answered || now.maint !== was.maint || (now.maint && !same(now.asks, was.asks))) out.maint = { on: now.maint, asks: now.asks };
    if (now.sums !== was.sums) out.sums = now.sums;
  }
  if (seen.has(3)) {
    if (now.group !== was.group) out.group = now.group;
    if (now.sound !== was.sound) out.sound = now.sound;
  }
  return out;
}

/** One question of Maintenance's on or off. The last one going takes Maintenance with it. */
export function toggleAsk(d: Draft, c: Cost, all: readonly Cost[]): Draft {
  const asks = d.asks.includes(c) ? d.asks.filter((x) => x !== c) : [...d.asks, c];
  return asks.length ? { ...d, asks } : { ...d, maint: false, asks: [...all] };
}

/** A chapter on or off: the required one comes along with any other, and takes them all when it goes. */
export function toggleTour(tours: readonly string[], id: string, chapters: readonly Pick<Chapter, "id" | "required">[]): string[] {
  const req = chapters.filter((c) => c.required).map((c) => c.id), has = tours.includes(id);
  if (req.includes(id)) return has ? [] : [...tours, id];
  return has ? tours.filter((t) => t !== id) : [...new Set([...req, ...tours, id])];
}

/** `mins` as the manifest writes it ("90s", "3 min") in seconds, and the sum back in words. */
export function secsOf(mins: string): number {
  const n = parseFloat(mins);
  return Number.isFinite(n) ? n * (/s$/.test(mins.trim()) ? 1 : 60) : 0;
}
export const totalMins = (chapters: readonly Pick<Chapter, "mins">[]): string =>
  `${Math.round(chapters.reduce((n, c) => n + secsOf(c.mins), 0) / 6) / 10} min`;

// ---------- the project's code host ----------

/** What the folder's remote asks for: nothing, a sign-in, a tool, or a token of its own. */
export type Place =
  | { kind: "reading" }
  | { kind: "plain" }                                  // not a git repository
  | { kind: "alone" }                                  // a repository with no remote
  | { kind: "in"; host: string; label: string }
  | { kind: "gh"; missing: boolean }                   // GitHub, but gh is signed out or not there
  | { kind: "token"; host: string; setup: HostSetup }  // a host Episko does not know yet
  | { kind: "other"; host: string };                   // nothing here can read it

export interface PlaceFacts {
  origin: string | null; host: string | null;
  forge?: { kind: string; label: string; host: string } | null;
}
export function placeOf(f: PlaceFacts | null, git: boolean, gh: LoginWord, setup: HostSetup | null): Place {
  if (!f) return { kind: "reading" };
  if (!git) return { kind: "plain" };
  if (!f.origin) return { kind: "alone" };
  const host = f.forge?.host || f.host || "";
  if (f.forge?.kind === "github" || /^(www\.)?github\.com$/i.test(host)) {
    return usable(gh) ? { kind: "in", host: "github.com", label: "GitHub" } : { kind: "gh", missing: gh === "missing" };
  }
  if (f.forge) return { kind: "in", host, label: f.forge.label };
  return setup && !/gitlab|bitbucket|dev\.azure/i.test(host) ? { kind: "token", host, setup } : { kind: "other", host };
}
/** Joined to its host: nothing more to ask for. */
export const placed = (p: Place): boolean => p.kind === "in";
export const needsHost = (p: Place): boolean => p.kind === "gh" || p.kind === "token";

/** Why a proxy address cannot be saved, or null; proxy.rs checks again. */
export const proxyProblem = (url: string): string | null =>
  /^http:\/\/[^@\s/]+:\d+\/?$/.test(url.trim()) ? null : "It has to start with http://, end in a port, and carry no login.";
