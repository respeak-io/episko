// The settings an agent may propose to change (docs/settings.md § Agents): generated from
// Settings' own table, minus a denylist that is checked here and again when a change is applied.
// Ask Episko offers a change as a card, the Fleet agent asks through `set_setting`; the user's
// click or yes applies it, through the same setter a click in Settings uses.

export interface SetValue { value: string; label: string }
export interface SetEntry {
  key: string;          // what an offer or the agent names: the row's `set` verb, a cadence's, or a panel's id
  tab: string; tabLabel: string; row: string; label: string;
  store?: string;       // the cc- key behind it
  kind: "switch" | "choice";
  panel?: string;       // a panel's own switch, flipped through that panel's setter
  values: SetValue[];
  read: () => string;
}

/** The part of a Settings control this reads; settings.ts's own types fit it. */
export interface RegControl {
  kind: string; id?: string; set?: string; key?: string; label: string;
  active?: () => string; on?: () => unknown; disabled?: () => boolean;
  segs?: () => SetValue[];
  cadence?: { set: string; label: string; active: () => string; segs: () => SetValue[] };
}
export interface RegTab { id: string; label: string; controls: () => RegControl[] }

/**
 * cc- keys no agent changes: the tools agents get and what they may start, how much they may do
 * unasked, and whatever holds a credential, reaches another machine or picks the build.
 */
export const DENY_KEYS = [
  "cc-agent-tools", "cc-agent-spawn", "cc-fleet-auto", "cc-perm-modes", "cc-perm-mode", "cc-proj-prefs", "cc-claude-accounts",
  "cc-episko-apis", "cc-memory-sync", "cc-maint-prefs", "cc-update-channel",
] as const;
export const DENY_KEY_PATTERN = /^cc-sync-/; // sync's own keys, a pattern so ./sync's key scan does not read it as one
/** `set` verbs denied as well, since one cc- key can also hold harmless rows; a trailing `:` is a prefix. */
export const DENY_SETS = ["agenttools", "spawn:", "fleetauto:", "permmode:", "plugin:", "introspect", "md:remote", "maint:", "channel"] as const;
const WHY_DENIED = "what tools agents get, what they may start and do unasked, permission modes, sync, accounts, keys and what runs a project's own code stay the user's to set in Settings.";

const setDenied = (k: string) => DENY_SETS.some((d) => (d.endsWith(":") ? k.startsWith(d) : k === d));
const keyDenied = (k: string) => (DENY_KEYS as readonly string[]).includes(k) || DENY_KEY_PATTERN.test(k);
/** True for a row an agent may never change, named by its verb or by its cc- key. */
export const denied = (key: string, store?: string): boolean => setDenied(key) || keyDenied(key) || (!!store && keyDenied(store));

const ON_OFF: SetValue[] = [{ value: "on", label: "On" }, { value: "off", label: "Off" }];
const onOff = (b: boolean) => (b ? "on" : "off");
const values = (segs: SetValue[]): SetValue[] => segs.map((s) => ({ value: s.value, label: s.label }));

/**
 * One entry per control whose value is a pick from a list: a seg, a toggle, a toggle's cadence,
 * and each panel's own switch (`panels`, by kind). Text fields, steppers, lists of items, actions
 * and credentials have no entry, and neither has a switch that is disabled right now.
 */
export function registryOf(tabs: RegTab[], panels: Record<string, () => boolean>): SetEntry[] {
  const out: SetEntry[] = [];
  for (const t of tabs) {
    for (const c of t.controls()) {
      const row = c.id ?? c.set ?? c.kind;
      const base = { tab: t.id, tabLabel: t.label, row, store: c.key };
      const panel = panels[c.kind];
      if (panel) out.push({ ...base, key: row, label: c.label, kind: "switch", panel: c.kind, values: ON_OFF, read: () => onOff(panel()) });
      else if (c.kind === "toggle" && c.set && c.on && !c.disabled?.()) {
        const on = c.on;
        out.push({ ...base, key: c.set, label: c.label, kind: "switch", values: ON_OFF, read: () => onOff(!!on()) });
      } else if ((c.kind === "seg" || c.kind === "wtpreview") && c.segs && c.active) {
        out.push({ ...base, key: c.set ?? row, label: c.label, kind: "choice", values: values(c.segs()), read: c.active });
      }
      const cad = c.kind === "toggle" ? c.cadence : undefined;
      if (cad) out.push({ ...base, key: cad.set, label: `${c.label} · ${cad.label}`, kind: "choice", values: values(cad.segs()), read: cad.active });
    }
  }
  return out.filter((e) => !denied(e.key, e.store));
}

export const valueLabel = (e: SetEntry, v: string): string => e.values.find((x) => x.value === v)?.label ?? v;

// A switch takes the words an agent is likely to send; a choice its value, or a label naming one option.
function normValue(e: SetEntry, raw: unknown): string | null {
  const s = typeof raw === "boolean" ? onOff(raw) : typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : null;
  if (s === null) return null;
  if (e.kind === "switch") {
    const l = s.toLowerCase();
    return ["on", "true", "1", "yes"].includes(l) ? "on" : ["off", "false", "0", "no"].includes(l) ? "off" : null;
  }
  if (e.values.some((x) => x.value === s)) return s;
  const named = e.values.filter((x) => x.label.toLowerCase() === s.toLowerCase());
  return named.length === 1 ? named[0].value : null;
}

/** `miss`: a key or value Episko does not know, worth answering with the whole list. */
export type SetCheck = { ok: true; entry: SetEntry; value: string } | { ok: false; reason: string; miss: boolean };
export type SetOutcome = { ok: true; entry: SetEntry; from: string; to: string } | { ok: false; reason: string; miss: boolean };

/** A proposed change against the registry: denied first, then the key, then the value. */
export function checkSet(reg: SetEntry[], key: unknown, value: unknown): SetCheck {
  const k = typeof key === "string" ? key.trim() : "";
  if (!k) return { ok: false, miss: true, reason: "A change names a setting's `key`." };
  const e = reg.find((x) => x.key === k);
  if (denied(k, e?.store)) return { ok: false, miss: false, reason: `"${k}" is not a setting an agent may change: ${WHY_DENIED}` };
  if (!e) return { ok: false, miss: true, reason: `No setting "${k}".` };
  const v = normValue(e, value);
  if (v === null) return { ok: false, miss: true, reason: `${JSON.stringify(value ?? null)} is not a value of "${k}" (${e.label}); it takes ${e.values.map((x) => x.value).join(", ")}.` };
  return { ok: true, entry: e, value: v };
}

/** Every setting an agent may change, one per line: what a miss is answered with. */
export function allowedText(reg: SetEntry[]): string {
  const opt = (x: SetValue) => (x.label.toLowerCase() === x.value.toLowerCase() ? x.value : `${x.value} (${x.label})`);
  return ["Settings you may change, as key · where: values; now:",
    ...reg.map((e) => `${e.key} · ${e.tabLabel} › ${e.label}: ${e.values.map(opt).join(" | ")}; now ${e.read()}`)].join("\n");
}
