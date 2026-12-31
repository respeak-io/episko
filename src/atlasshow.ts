// `show_in_atlas`: an agent offers one place in the project's atlas, and the user opens it or does not
// (docs/mcp.md § Showing something in the atlas). What is asked for, where that is, and what is answered;
// ./atlasui reads the capture and goes there.

import { ageHere, captureLabel, suggestBefore, type AtlasCapture, type AtlasList } from "./atlas";
import { pathKey } from "./fleetagent";
import type { MenuGroup } from "./menu";

/** One offer, kept with the session that made it. */
export interface AtlasShow { note: string; dir: string; checkout: string; before: string | null; hash: string; what: string; seen: boolean }

export interface AtlasNamed { id: string; title: string; steps?: string[] }
export interface AtlasNames { screens: AtlasNamed[]; stories: AtlasNamed[] }

type View = "screen" | "map" | "changes";
export interface ShowArgs { note: string; screen: string; story: string; step: number; view: View; device: string; capture: string; against: string }

export const SHOWS_MAX = 8;
const NOTE_MAX = 90;
const oneLine = (v: unknown, max: number): string => {
  const s = typeof v === "string" ? v.replace(/[\p{C}\s]+/gu, " ").trim() : "";
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

/** The call's arguments, or why they are none. */
export function showArgs(a: Record<string, unknown>): ShowArgs | string {
  const note = oneLine(a.note, NOTE_MAX), screen = oneLine(a.screen, 200), story = oneLine(a.story, 200);
  if (!note) return "show_in_atlas needs a `note`: what to look at there, in a few words.";
  const against = oneLine(a.compare_with, 200), view = a.view ?? (against ? "changes" : "screen");
  if (view !== "screen" && view !== "map" && view !== "changes") return "`view` is `screen`, `map` or `changes`.";
  if (screen && story) return "Name either a `screen` or a `story`.";
  if (against && (story || view !== "changes")) return "`compare_with` goes with `view: \"changes\"`, for a `screen` or for all of them.";
  if (!screen && !story && view === "screen") return "Name a `screen` or a `story`, or take `view: \"changes\"` or `\"map\"` for all of it.";
  const step = Number.isInteger(a.step) && (a.step as number) > 0 ? a.step as number : 1;
  return { note, screen, story, step, view, device: oneLine(a.device, 60), capture: oneLine(a.capture, 200), against };
}

/** The capture of the checkout the agent works in (`own`); else another one, which the answer then says. */
export function captureFor(l: AtlasList, dir: string): { c: AtlasCapture; own: boolean } | null {
  const good = l.captures.filter((c) => !c.error), at = pathKey(l.at ?? dir);
  // One checkout may lie inside another (.claude/worktrees): the nearest around the folder, else the project's
  // folder below it.
  const all = l.checkouts.map((c) => pathKey(c.path)).sort((a, b) => a.length - b.length);
  const home = all.filter((p) => at === p || at.startsWith(`${p}/`)).pop() ?? all.find((p) => p.startsWith(`${at}/`));
  const mine = good.filter((c) => pathKey(c.checkout) === home);
  const main = l.checkouts.find((c) => c.isMain)?.path;
  const live = (cs: AtlasCapture[]): AtlasCapture | undefined => cs.find((c) => c.name === ".out") ?? cs[0];
  const own = live(mine), c = own ?? live(good.filter((x) => x.checkout === main)) ?? live(good);
  return c ? { c, own: !!own } : null;
}

/** A capture by what a person or git calls it: its folder's name, a branch, a commit. `home`'s own come first. */
export function captureNamed(l: AtlasList, want: string, home: string): AtlasCapture | string {
  const good = l.captures.filter((c) => !c.error).sort((a, b) => Number(b.checkout === home) - Number(a.checkout === home));
  const sha = /^[0-9a-f]{7,40}$/i.test(want) ? want.toLowerCase() : "";
  const c = good.find((x) => x.name === want || x.name === `.out-${want}`)
    ?? good.find((x) => x.name === ".out" && l.checkouts.find((o) => o.path === x.checkout)?.branch === want)
    ?? good.find((x) => sha && x.commit && (x.commit.toLowerCase().startsWith(sha) || sha.startsWith(x.commit.toLowerCase())));
  return c ?? `No capture "${want}". There are:\n${good.slice(0, 12).map((x) => `- ${x.name}, commit ${x.commit ?? "unknown"}: ${oneLine(captureLabel(l, x), 120)}`).join("\n")}\nA state nobody captured: \`atlas capture --since <commit>\`.`;
}

// Letters shared at the start of a word count most: ids are made of words.
function near(all: readonly AtlasNamed[], want: string, n = 12): string {
  const words = want.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  const score = (x: AtlasNamed) => { const s = `${x.id} ${x.title}`.toLowerCase(); return words.filter((w) => s.includes(w)).length; };
  const close = all.map((x) => [score(x), x] as const).filter(([s]) => s).sort((a, b) => b[0] - a[0]).map(([, x]) => x);
  const some = (close.length ? close : all).slice(0, n);
  const rest = all.length - some.length;
  return `${close.length ? "Close to it" : "It has"}:\n${some.map((x) => `- ${oneLine(x.id, 120)}: ${oneLine(x.title, 80)}`).join("\n")}${rest > 0 ? `\n(${rest} more in atlas.json)` : ""}`;
}

/** Where in the viewer that is, or an answer that names what there is instead. */
export function showPlace(names: AtlasNames, a: ShowArgs): { hash: string; what: string } | string {
  const devices = [...new Set(names.screens.map((x) => x.id.split("--").pop()!))];
  if (a.device && !devices.includes(a.device)) return `No device "${a.device}" in this capture. It has: ${devices.map((d) => oneLine(d, 60)).join(", ")}.`;
  if (!a.story && !a.screen) {
    const all = a.view === "changes" ? "all changes" : "the map";
    return { hash: `#${a.view}${a.device ? `?${new URLSearchParams({ device: a.device })}` : ""}`, what: a.device ? `${all}, ${a.device}` : all };
  }
  if (a.story) {
    const s = names.stories.find((x) => x.id === a.story);
    if (!s) return names.stories.length ? `No story "${a.story}" in this capture. ${near(names.stories, a.story)}` : "This capture has no stories; show a `screen` instead.";
    const steps = s.steps?.length ?? 0;
    if (steps && a.step > steps) return `The story "${s.id}" has ${steps} steps.`;
    return { hash: `#stories/${encodeURIComponent(s.id)}${a.step > 1 ? `?at=${a.step}` : ""}`, what: `story ${s.title || s.id}, step ${a.step}` };
  }
  // A bare screen is shown on its first device, as the viewer does.
  const s = names.screens.find((x) => x.id === a.screen) ?? names.screens.find((x) => a.device ? x.id === `${a.screen}--${a.device}` : x.id.startsWith(`${a.screen}--`));
  if (!s) return `No screen "${a.screen}" in this capture. ${near(names.screens, a.screen)}\nA new screen has to be added to atlas/atlas.config.mjs and captured first.`;
  const view = a.view === "screen" ? "screens" : a.view;
  return { hash: `#${view}?${new URLSearchParams({ at: s.id })}`, what: `${a.view === "changes" ? "changes on " : ""}${s.title || s.id}${a.view === "map" ? " on the map" : ""}` };
}

/** What `changes` compares with; null when there is nothing. */
export const showBefore = (l: AtlasList, c: AtlasCapture): string | null => suggestBefore(l, c.dir)?.dir ?? null;

/** The newest first; the same place offered again takes the old one's row. */
export const withShow = (all: readonly AtlasShow[], s: AtlasShow): AtlasShow[] =>
  [s, ...all.filter((x) => x.hash !== s.hash || x.dir !== s.dir || x.before !== s.before)].slice(0, SHOWS_MAX);

/** The header button's menu, once there is more than one. */
export const showsMenu = (all: readonly AtlasShow[]): MenuGroup[] => [{
  label: "Shown in the atlas",
  items: all.map((s, i) => ({ id: String(i), label: s.note, sub: s.what, icon: "map" as const })),
}];

/** Told to the agent: that nothing has opened, and how old what it offers is. */
export function shownText(l: AtlasList, { c, own }: { c: AtlasCapture; own: boolean }, s: AtlasShow): string {
  const age = ageHere(l, c);
  return [
    `Offered: ${s.what}. The user has a button for it at this session; it has not been opened for them.`,
    own ? "" : `It is from the capture of ${captureLabel(l, c)}, because your checkout has none of its own. Your changes are not in it.`,
    s.before ? `Compared with ${s.before.split(/[\\/]/).pop()}.` : "",
    age.level === "old" ? `The capture is ${age.text}: if you changed this screen since, capture again and offer it anew.`
      : "Changes that are not captured yet do not show.",
  ].filter(Boolean).join(" ");
}
