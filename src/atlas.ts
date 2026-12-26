// The Atlas tab's rules (docs/atlas.md): which capture is shown first, what to compare it with, what a
// row says, whether it is out of date, what the viewer's messages may say, and the two agent briefs.
// atlas.rs reads the folders; ./atlasview is the markup and ./atlasui owns the frame.

import { basename, relTime } from "./format";
import type { MenuGroup, MenuItem } from "./menu";
import type { NavDir, Place } from "./nav";
import type { Runnable, Sess } from "./types";

export interface AtlasCheckout { path: string; branch: string | null; isMain: boolean; head: string | null; config: boolean }
export interface AtlasCapture {
  dir: string; checkout: string;
  name: string;              // `.out`, or `.out-<name>` for a copy somebody kept
  product: string; capturedAt: string;
  commit: string | null; branch: string | null;
  behind: number | null;     // commits the checkout has that the capture has not
  screens: number; stories: number; failed: string[];
  error: string | null;      // set: nothing else in the row is known
}
export interface AtlasList { checkouts: AtlasCheckout[]; captures: AtlasCapture[] }

/** What the bar has chosen. `dir` is null for a checkout nobody has captured yet. */
export interface AtlasPick { checkout: string; dir: string | null }

// ---------- which one ----------
const when = (c: AtlasCapture) => Date.parse(c.capturedAt) || 0;
const newest = (cs: AtlasCapture[]): AtlasCapture | undefined => [...cs].sort((a, b) => when(b) - when(a) || a.dir.localeCompare(b.dir))[0];
const kept = (c: AtlasCapture) => c.name !== ".out";

export const captureAt = (l: AtlasList, dir: string | null) => l.captures.find((c) => c.dir === dir);
export const checkoutAt = (l: AtlasList, path: string) => l.checkouts.find((c) => c.path === path);

/** The newest capture, a kept copy only when there is no other; else a checkout that could make one. */
export function firstPick(l: AtlasList): AtlasPick | null {
  const good = l.captures.filter((c) => !c.error);
  const c = newest(good.filter((x) => !kept(x))) ?? newest(good) ?? l.captures[0];
  if (c) return { checkout: c.checkout, dir: c.dir };
  const ready = l.checkouts.filter((x) => x.config);
  const at = ready.find((x) => x.isMain) ?? ready[0];
  return at ? { checkout: at.path, dir: null } : null;
}

/** The choice after the list was read again: kept while it exists, and a first capture takes its place. */
export function settlePick(l: AtlasList, was: AtlasPick | null): AtlasPick | null {
  if (!was) return firstPick(l);
  if (captureAt(l, was.dir)) return was;
  const mine = l.captures.filter((c) => c.checkout === was.checkout);
  const c = mine.find((x) => !kept(x)) ?? newest(mine);
  if (c) return { checkout: c.checkout, dir: c.dir };
  return was.dir === null && checkoutAt(l, was.checkout)?.config ? was : firstPick(l);
}

/** Only a readable capture other than the one shown. */
export function settleBefore(l: AtlasList, dir: string | null, before: string | null): string | null {
  const b = captureAt(l, before);
  return b && !b.error && b.dir !== dir ? b.dir : null;
}

/** What most people would compare this with: a worktree with the main checkout, else with the kept copy. */
export function suggestBefore(l: AtlasList, dir: string | null): AtlasCapture | null {
  const c = captureAt(l, dir);
  if (!c || c.error) return null;
  const others = l.captures.filter((x) => x.dir !== c.dir && !x.error && x.product === c.product);
  const main = l.checkouts.find((x) => x.isMain)?.path;
  const inMain = c.checkout === main ? undefined : others.find((x) => x.checkout === main && !kept(x));
  return inMain ?? (kept(c) ? null : newest(others.filter((x) => x.checkout === c.checkout && kept(x))) ?? null);
}

// ---------- what a row says ----------
export const checkoutLabel = (c: AtlasCheckout | undefined, path: string): string =>
  !c?.branch ? basename(path) : c.branch === "(detached)" ? `${basename(path)} (detached)` : c.branch;

export function captureLabel(l: AtlasList, c: AtlasCapture): string {
  const at = checkoutLabel(checkoutAt(l, c.checkout), c.checkout);
  return kept(c) ? `${at} · ${c.name.slice(".out-".length)}` : at;
}

export interface Age { level: "ok" | "old" | "unknown"; text: string }

/** A capture against the checkout it lies in: `old` only when git counted commits after it. */
export function ageOf(c: AtlasCapture, head: string | null | undefined): Age {
  if (!c.commit || !head) return { level: "unknown", text: "no commit noted" };
  if (c.commit.startsWith(head) || head.startsWith(c.commit)) return { level: "ok", text: "up to date" };
  if (c.behind) return { level: "old", text: `${c.behind} commit${c.behind === 1 ? "" : "s"} since` };
  return { level: "unknown", text: c.behind === 0 ? `of a later commit, ${c.commit}` : `of ${c.commit}, which is not here` };
}
export const ageHere = (l: AtlasList, c: AtlasCapture): Age => ageOf(c, checkoutAt(l, c.checkout)?.head);

export const countText = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function captureItem(l: AtlasList, c: AtlasCapture, on: string | null, lead = ""): MenuItem {
  const age = ageHere(l, c), base = { id: c.dir, label: captureLabel(l, c), mark: c.dir === on ? "✓" : undefined };
  if (c.error) return { ...base, sub: c.error, tone: "bad" };
  const sub = [lead, relTime(when(c)), countText(c.screens, "screen"), age.level === "ok" ? "" : age.text].filter(Boolean).join(" · ");
  return { ...base, sub, tone: age.level === "old" ? "warn" : undefined };
}

const FRESH = "new:"; // a row of the capture menu that stands for a checkout, not for a folder

/** The capture menu: what there is, newest first, then the checkouts that could make one. */
export function captureMenu(l: AtlasList, pick: AtlasPick | null): MenuGroup[] {
  const done = new Set(l.captures.map((c) => c.checkout));
  return [
    { items: [...l.captures].sort((a, b) => when(b) - when(a)).map((c) => captureItem(l, c, pick?.dir ?? null)) },
    {
      label: "Not captured yet",
      items: l.checkouts.filter((c) => c.config && !done.has(c.path)).map((c) => ({
        id: FRESH + c.path, label: checkoutLabel(c, c.path), sub: c.path,
        mark: pick?.dir === null && pick.checkout === c.path ? "✓" : undefined,
      })),
    },
  ];
}
export function pickOf(l: AtlasList, id: string): AtlasPick | null {
  if (id.startsWith(FRESH)) return { checkout: id.slice(FRESH.length), dir: null };
  const c = captureAt(l, id);
  return c ? { checkout: c.checkout, dir: c.dir } : null;
}

/** The compare menu: none, the suggested one, the rest. A broken capture has no pictures to compare. */
export function beforeMenu(l: AtlasList, dir: string | null, before: string | null): MenuGroup[] {
  const first = suggestBefore(l, dir);
  const rest = l.captures.filter((c) => c.dir !== dir && c.dir !== first?.dir && !c.error).sort((a, b) => when(b) - when(a));
  return [
    { items: [{ id: "", label: "Nothing", mark: before === null ? "✓" : undefined }] },
    { items: first ? [captureItem(l, first, before, "suggested")] : [] },
    { items: rest.map((c) => captureItem(l, c, before)) },
  ];
}

// ---------- the project's own capture ----------
/** The project's `atlas` task (a package script, a just recipe, a tasks.toml entry). One that cannot run
 *  only when there is no other: its `blocked` is the reason the tab gives. */
export function atlasTask(rs: readonly Runnable[]): Runnable | null {
  const mine = rs.filter((r) => isAtlasRun(r.id));
  return mine.find((r) => !r.blocked) ?? mine[0] ?? null;
}
export const isAtlasRun = (id: string | undefined): boolean => !!id && /^[a-z]+:atlas$/.test(id);

/** `starting` has no pane yet: what the task depends on runs first. */
export type CaptureRun = { id: string; state: "running" | "failed" } | { id: null; state: "starting" };

/** This checkout's capture: the one running or under way, else the newest if it failed and its pane is still there. */
export function captureRun(panes: Iterable<Sess>, checkout: string, underway = false): CaptureRun | null {
  const mine = [...panes].filter((s) => isAtlasRun(s.run?.id) && s.run!.root === checkout)
    .sort((a, b) => b.run!.startedAt - a.run!.startedAt);
  const live = mine.find((s) => s.run!.exitCode == null);
  if (live) return { id: live.id, state: "running" };
  if (underway) return { id: null, state: "starting" };
  return mine[0]?.run!.exitCode ? { id: mine[0].id, state: "failed" } : null;
}

// ---------- the viewer in its frame ----------
/** The frame's address: atlas_open's, plus what makes the viewer a guest, plus where it should stand. */
export const frameUrl = (url: string, theme: "light" | "dark", hash: string): string => `${url}&host=1&theme=${theme}${hash}`;

const HASH_MAX = 2000;
const text = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");

export type ViewerMsg =
  | { type: "ready" }
  | { type: "hash"; hash: string }
  | { type: "step"; dir: NavDir }
  | { type: "key"; init: Pick<KeyboardEventInit, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> };

/** A message from the frame, narrowed. A key counts only as a chord, a function key or Escape: never as text. */
export function viewerMsg(data: unknown): ViewerMsg | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.atlas !== 1) return null;
  if (m.type === "ready") return { type: "ready" };
  if (m.type === "hash") return typeof m.hash === "string" && m.hash.length <= HASH_MAX && /^(#|$)/.test(m.hash) ? { type: "hash", hash: m.hash } : null;
  if (m.type !== "key") return null;
  const key = text(m.key, 32), code = text(m.code, 32);
  if (key === "BrowserBack" || key === "BrowserForward") return { type: "step", dir: key === "BrowserBack" ? "back" : "forward" };
  const init = { key, code, ctrlKey: m.ctrlKey === true, metaKey: m.metaKey === true, altKey: m.altKey === true, shiftKey: m.shiftKey === true };
  const chord = init.ctrlKey || init.metaKey || init.altKey;
  return key && (chord || key === "Escape" || /^F\d{1,2}$/.test(key)) ? { type: "key", init } : null;
}

/** The viewer's address as a place for back/forward: a view, a story and an open screen are steps; the
 *  filter, the search and what is marked on the map only ride along (./nav). */
export function atlasPlace(hash: string): Place {
  const [path, query] = hash.replace(/^#/, "").split("?");
  const screen = new URLSearchParams(query ?? "").get("screen");
  return { tab: "atlas", sub: `${path || "map"}${screen ? `?screen=${screen}` : ""}`, hash };
}

// ---------- briefs ----------
const DOCS = "The manual is docs/capture.md in the package (node_modules/project-atlas/docs/); if there is a project-atlas skill, use it.";

// atlas.json came with the repository and the brief is read as the user's own words, so nothing of it
// gets in that could hold a sentence: a sha, a branch and a journey's id have no spaces.
const sha = (v: string | null) => (v && /^[0-9a-f]{4,64}$/i.test(v) ? v : "");
const plain = (v: string | null) => (v && /^[\p{L}\p{N}_][\p{L}\p{N}_./#@+-]{0,99}$/u.test(v) ? v : "");

function brokeOff(failed: string[]): string {
  if (!failed.length) return "";
  const ids = failed.filter((f) => plain(f)).slice(0, 12);
  const some = ids.length ? ` (${ids.join(", ")}${ids.length < failed.length ? ", …" : ""})` : "";
  return `${countText(failed.length, "journey")} broke off in it${some}; its atlas.json lists them under "failed". Find out why.`;
}

export interface UpdateBrief { list: AtlasList; pick: AtlasPick; cmd: string | null } // cmd: the project's own atlas task

/** Prefilled, never sent. */
export function updateBrief({ list, pick, cmd }: UpdateBrief): string {
  const c = captureAt(list, pick.dir), at = checkoutAt(list, pick.checkout);
  const age = c && !c.error ? ageHere(list, c) : null;
  const commit = sha(c?.commit ?? null), branch = plain(c?.branch ?? null), taken = c && when(c);
  return [
    "Bring this project's atlas up to date: the captured map of its screens (project-atlas), described by atlas/atlas.config.mjs.",
    at && !at.config ? "This checkout has a capture but no atlas/atlas.config.mjs: find out how it was made first, and ask me if you cannot." : "",
    c?.error ? `Episko cannot read the last capture: atlas/${plain(c.name.slice(1)) ? c.name : ".out*"}/atlas.json is broken or in a format it does not know. Find out which.`
      : c ? `The last capture is of ${commit || "an unknown commit"}${branch ? ` on ${branch}` : ""}${taken ? `, taken ${new Date(taken).toISOString().slice(0, 10)}` : ""}, with ${countText(c.screens, "screen")}${age?.level === "old" ? `; ${age.text}` : ""}.`
      : "Nothing has been captured in this checkout yet.",
    brokeOff(c?.failed ?? []),
    commit && age?.level === "old" ? `Read what changed since (git log and git diff ${commit}..HEAD) and list the screens and ways through the app that are new, different or gone.` : "Compare the config with the app's routes and list the screens and ways through it that are missing or gone.",
    `Then change the config's screens, journeys and stories to match, and capture with \`${cmd ?? "pnpm exec atlas capture"}\`.`,
    "Read the lines with ! at the end of the run and look at some of the pictures before you call it done.",
    `Change only the config, not the app. Keep atlas/.out*/ out of git, and commit nothing before I have seen it. ${DOCS}`,
  ].filter(Boolean).join(" ");
}

export const setupBrief = (): string => [
  "Set up an atlas for this project with project-atlas: a script opens the running app in a real browser, photographs every screen and records which button leads where. Episko shows the result in the project's Atlas tab.",
  "Check first that `pnpm exec atlas --help` (or this project's package manager) answers. If it does not, the package is not installed: tell me and ask where to get it, it may not be on npm.",
  DOCS,
  "Read how the app starts, its routes, its roles and any end-to-end test setup. Then write atlas/atlas.config.mjs with a server of its own on a free port and test data only, never a real account or a shared database.",
  "Start with a few screens and one journey, capture, look at the pictures, then add the rest.",
  "Add a package script named atlas that runs `atlas capture`, so Episko can offer it as a button, and put atlas/.out*/ into .gitignore.",
  "Show me the config before you commit anything.",
].join(" ");
