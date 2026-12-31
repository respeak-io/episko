// The Atlas tab's rules (docs/atlas.md): which capture is shown first, what to compare it with, what a
// row says, whether it is out of date, what the viewer's messages may say, and the two agent briefs.
// atlas.rs reads the folders; ./atlasview is the markup and ./atlasui owns the frame.

import { basename, fmtClock, fmtDayLong, relTime } from "./format";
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
  compared?: { with: string; at: number } | null;   // its diff.json: the other one's capturedAt, and when it was made
  error: string | null;      // set: nothing else in the row is known
}
/** `at`: the folder asked about, spelled as the checkouts are. */
export interface AtlasList { at?: string | null; checkouts: AtlasCheckout[]; captures: AtlasCapture[] }

/** What the bar has chosen. `dir` is null for a checkout nobody has captured yet. */
export interface AtlasPick { checkout: string; dir: string | null }

// ---------- which one ----------
const when = (c: AtlasCapture) => Date.parse(c.capturedAt) || 0;
const newest = (cs: AtlasCapture[]): AtlasCapture | undefined => [...cs].sort((a, b) => when(b) - when(a) || a.dir.localeCompare(b.dir))[0];
const kept = (c: AtlasCapture) => c.name !== ".out";
const COMMIT_DIR = /^\.out-([0-9a-f]{8})$/;
export const isCommitDir = (name: string): boolean => COMMIT_DIR.test(name);
/** The two states `atlas capture --known` puts together from earlier captures. Replaced by every such run. */
export const KNOWN = ".out-changes", KNOWN_BEFORE = `${KNOWN}-before`;
const drawn = (c: AtlasCapture): boolean => c.name === KNOWN || c.name === KNOWN_BEFORE;
/** Captured from a commit in a copy (`atlas capture --since`), so it is never behind anything. Either sha
 *  may be the shorter one: atlas.json has git's own abbreviation, 7 characters in most repositories. */
const ofCommit = (c: AtlasCapture): boolean => {
  const sha = COMMIT_DIR.exec(c.name)?.[1];
  return !!sha && !!c.commit && (c.commit.startsWith(sha) || sha.startsWith(c.commit));
};

export const captureAt = (l: AtlasList, dir: string | null) => l.captures.find((c) => c.dir === dir);
/** The one a capture was compared with, while it is still there. A drawn state has the time of the capture it is
 *  from, so the two kinds are kept apart. */
export const against = (l: AtlasList, c: AtlasCapture): AtlasCapture | undefined =>
  c.compared ? l.captures.find((x) => x.checkout === c.checkout && x !== c && !x.error && x.capturedAt === c.compared!.with && (c.name === KNOWN ? x.name === KNOWN_BEFORE : !drawn(x))) : undefined;
export const checkoutAt = (l: AtlasList, path: string) => l.checkouts.find((c) => c.path === path);

/** The newest capture, a kept copy only when there is no other; else a checkout that could make one. */
export function firstPick(l: AtlasList): AtlasPick | null {
  const good = l.captures.filter((c) => !c.error);
  const c = newest(good.filter((x) => !kept(x))) ?? newest(good.filter((x) => !drawn(x))) ?? l.captures[0];
  if (c) return { checkout: c.checkout, dir: c.dir };
  const ready = l.checkouts.filter((x) => x.config);
  const at = ready.find((x) => x.isMain) ?? ready[0];
  return at ? { checkout: at.path, dir: null } : null;
}

/** The choice after the list was read again. It stays with its checkout, also while that has no capture: one of
 *  another checkout never takes its place unasked. */
export function settlePick(l: AtlasList, was: AtlasPick | null): AtlasPick | null {
  if (!was) return firstPick(l);
  if (captureAt(l, was.dir)) return was;
  const mine = l.captures.filter((c) => c.checkout === was.checkout);
  const c = mine.find((x) => !kept(x)) ?? newest(mine);
  if (c) return { checkout: c.checkout, dir: c.dir };
  return checkoutAt(l, was.checkout)?.config ? { checkout: was.checkout, dir: null } : firstPick(l);
}

/** Another checkout's capture that is newer than the one on screen, and than `told`: when somebody last chose
 *  or was told. */
export function newerElsewhere(l: AtlasList, pick: AtlasPick | null, told: number): AtlasCapture | null {
  const on = captureAt(l, pick?.dir ?? null);
  const c = newest(l.captures.filter((x) => !x.error && !kept(x) && x.checkout !== pick?.checkout));
  return pick && c && when(c) > Math.max(told, on ? when(on) : 0) ? c : null;
}
/** What the toast about it says. */
export const newerText = (l: AtlasList, c: AtlasCapture): string =>
  `A newer capture is there: ${captureLabel(l, c)}, in ${basename(c.checkout)}`;

/** Only a readable capture other than the one shown. */
export function settleBefore(l: AtlasList, dir: string | null, before: string | null): string | null {
  const b = captureAt(l, before);
  return b && !b.error && b.dir !== dir ? b.dir : null;
}

/** What most people would compare this with: a worktree with the main checkout, else with the kept copy. */
export function suggestBefore(l: AtlasList, dir: string | null): AtlasCapture | null {
  const c = captureAt(l, dir);
  if (!c || c.error) return null;
  const made = against(l, c);
  if (made || drawn(c)) return made ?? null;
  const others = l.captures.filter((x) => x.dir !== c.dir && !x.error && !drawn(x) && x.product === c.product);
  const main = l.checkouts.find((x) => x.isMain)?.path;
  const inMain = c.checkout === main ? undefined : others.find((x) => x.checkout === main && !kept(x));
  return inMain ?? (kept(c) ? null : newest(others.filter((x) => x.checkout === c.checkout && kept(x) && !ofCommit(x))) ?? null);
}

/** What the frame holds, by its folders and their times. The comparison's own is in it: `--commits` writes
 *  diff.json again for the same two captures, and the viewer reads it once. */
export function shownKey(l: AtlasList, dir: string, before: string | null): string {
  const c = captureAt(l, dir), b = captureAt(l, before);
  const made = b && c?.compared?.with === b.capturedAt ? c.compared.at : "";
  return `${dir}@${c?.capturedAt ?? ""}|${before ?? ""}@${b?.capturedAt ?? ""}|${made}`;
}

// ---------- what a row says ----------
export const checkoutLabel = (c: AtlasCheckout | undefined, path: string): string =>
  !c?.branch ? basename(path) : c.branch === "(detached)" ? `${basename(path)} (detached)` : c.branch;

export function captureLabel(l: AtlasList, c: AtlasCapture): string {
  if (drawn(c)) return `${c.name === KNOWN ? "Up to" : "Before, at"} ${c.commit?.slice(0, 8) ?? "an unknown commit"}, from earlier captures`;
  if (ofCommit(c)) return `${c.branch ?? "commit"} at ${c.name.slice(5)}`;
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
export const ageHere = (l: AtlasList, c: AtlasCapture): Age =>
  ofCommit(c) || drawn(c) ? { level: "ok", text: `of commit ${drawn(c) ? c.commit?.slice(0, 8) ?? "?" : c.name.slice(5)}` } : ageOf(c, checkoutAt(l, c.checkout)?.head);

export const countText = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `35m`, `2d`: the age of a capture where there is no room for `ago`. */
export const agoShort = (ms: number): string => relTime(ms).replace(/ ago$/, "");
export const behindText = (n: number): string => `${countText(n, "commit")} behind`;

/** What Capture runs, and why it cannot when it cannot. `other`: the task's own command, when that is no capture. */
export interface AtlasTask { cmd: string; blocked: string | null; other?: string | null }
/** Why the camera is off, or null. */
export const cannotCapture = (t: AtlasTask): string | null =>
  t.blocked ? `${t.cmd} cannot run: ${t.blocked}`
    : t.other ? `The task atlas runs “${t.other}” and not “atlas capture”` : null;

/** All the header's capture button and its popover say. */
export interface AtlasBar {
  list: AtlasList;
  pick: AtlasPick;
  before: string | null;
  task: AtlasTask | null;
  run: CaptureRun | null;
}

// An item's id is its verb and what it is about: `show:` and `with:` a folder, `new:` a checkout, `do:` an act.
function captureItem(l: AtlasList, c: AtlasCapture, verb: "show" | "with", on: string | null): MenuItem {
  const base = { id: `${verb}:${c.dir}`, label: captureLabel(l, c), chosen: c.dir === on, icon: kept(c) ? "history" as const : "gitBranch" as const };
  if (c.error) return { ...base, sub: c.error, tone: "bad" };
  const age = ageHere(l, c), old = verb === "show" && age.level === "old" && c.behind;
  return { ...base, end: old ? `${agoShort(when(c))} · ${c.behind} behind` : agoShort(when(c)), tone: old ? "warn" : undefined };
}

const newestFirst = (cs: AtlasCapture[]) => [...cs].sort((a, b) => when(b) - when(a));

function showing({ list: l, pick }: AtlasBar): MenuGroup {
  const done = new Set(l.captures.map((c) => c.checkout)), c = captureAt(l, pick.dir);
  const could = l.checkouts.filter((x) => x.config && !done.has(x.path));
  return {
    label: "Showing",
    items: [
      ...newestFirst(l.captures).filter((x) => x.name !== KNOWN_BEFORE).map((x) => captureItem(l, x, "show", pick.dir)),
      ...could.map((x): MenuItem => ({
        id: `new:${x.path}`, label: checkoutLabel(x, x.path), end: "not captured", icon: "gitBranch", chosen: pick.dir === null && pick.checkout === x.path,
      })),
    ],
    ...(c && !c.error ? { note: captureFacts(l, c), warn: brokeOffLine(c) } : {}),
  };
}

const today = (ms: number) => new Date(ms).toDateString() === new Date().toDateString();
/** `246 screens, 6 stories, Sat 26 Dec 12:21 at 3a69796b`, and how it stands to the checkout. */
function captureFacts(l: AtlasList, c: AtlasCapture): string {
  const age = ageHere(l, c), taken = when(c);
  return [
    [countText(c.screens, "screen"), countText(c.stories, "story", "stories"),
      `${taken ? `${today(taken) ? "today" : fmtDayLong(taken)} ${fmtClock(taken / 1000)}` : "no date"}${c.commit ? ` at ${c.commit.slice(0, 8)}` : ""}`].join(", "),
    `In ${c.checkout}`,
    age.level === "unknown" && c.commit ? "Its commit is not in this checkout's history, so its age is not known" : "",
  ].filter(Boolean).join(". ");
}
const brokeOffLine = ({ failed }: AtlasCapture): string => !failed.length ? ""
  : `${countText(failed.length, "journey")} broke off: ${failed.slice(0, 4).map((f) => f.slice(0, 40)).join(", ")}${failed.length > 4 ? ", …" : ""}`;

/** The suggested one first, `nothing` last. A broken capture has no pictures to compare. */
function comparedWith({ list: l, pick, before }: AtlasBar): MenuGroup {
  const c = captureAt(l, pick.dir);
  if (!c || c.error) return { items: [] };
  const first = suggestBefore(l, c.dir);
  const rest = drawn(c) ? [] : newestFirst(l.captures.filter((x) => x.dir !== c.dir && x.dir !== first?.dir && !x.error && !drawn(x)));
  if (!first && !rest.length) {
    return { label: "Compared with", items: [], note: "There is no other capture yet. Capture another worktree, or keep a copy of this one as atlas/.out-before" };
  }
  return {
    label: "Compared with",
    items: [
      ...(first ? [{ ...captureItem(l, first, "with", before), sub: c.compared?.with === first.capturedAt ? "Suggested: it was compared with this one" : kept(first) ? "Suggested: the copy kept of it" : "Suggested: the main checkout" }] : []),
      ...rest.map((x) => captureItem(l, x, "with", before)),
      { id: "with:", label: "Nothing", icon: "ban", chosen: before === null },
    ],
  };
}

function verbs({ list: l, pick, task, run }: AtlasBar): MenuGroup {
  const c = captureAt(l, pick.dir), again = c ? "Capture again" : "Capture now";
  const pane: MenuItem = { id: "do:pane", label: run?.state === "failed" ? "Show what went wrong" : "Show the capture's pane", icon: "squareTerminal" };
  const no = task && cannotCapture(task);
  const capture: MenuItem = !task ? { id: "do:capture", label: again, icon: "camera", disabled: true, sub: "This checkout has no task named atlas" }
    : no ? { id: "do:capture", label: again, icon: "camera", disabled: true, sub: no }
    : { id: "do:capture", label: again, icon: "camera", end: task.cmd };
  return {
    items: [
      ...(run?.id ? [pane] : []),
      ...(run && run.state !== "failed" ? [] : [capture]),
      ...(task && !no && !(run && run.state !== "failed") ? [{ id: "do:history", label: "What changed since a commit…", icon: "gitCommitHorizontal" as const, sub: "Opens the commit graph. Pick a commit or a branch there, then Atlas" }] : []),
      { id: "do:agent", label: "Update with an agent", icon: "agent", sub: "A brief that brings config and capture up to date. You read it and send it" },
      ...(c && !c.error ? [{ id: "do:browser", label: "Open in browser", icon: "externalLink" as const }] : []),
      { id: "do:reload", label: "Read the captures again", icon: "refresh" },
    ],
  };
}

/** The one popover: which capture, compared with which, and everything that can be done about it. */
export const captureMenu = (b: AtlasBar): MenuGroup[] => [showing(b), comparedWith(b), verbs(b)];

/** What a row of it chooses; null when the folder has gone meanwhile. */
export function pickOf(l: AtlasList, verb: "show" | "new", value: string): AtlasPick | null {
  if (verb === "new") return checkoutAt(l, value) ? { checkout: value, dir: null } : null;
  const c = captureAt(l, value);
  return c ? { checkout: c.checkout, dir: c.dir } : null;
}

// ---------- the project's own capture ----------
/** The project's `atlas` task (a package script, a just recipe, a tasks.toml entry). One that cannot run, or
 *  captures nothing, only when there is no other: the tab says why. */
export function atlasTask(rs: readonly Runnable[]): Runnable | null {
  const mine = rs.filter((r) => isAtlasRun(r.id));
  return mine.find((r) => !r.blocked && !otherCommand(r)) ?? mine.find((r) => !r.blocked) ?? mine[0] ?? null;
}
/** The command behind a task where it can be read: a package script's line or a shell's. */
export const commandOf = (t: Runnable): string => (t.source === "npm" ? t.detail ?? "" : t.exec.mode === "shell" ? t.exec.line : "").trim();
/** A line that only calls another task says nothing about what that one does. */
const PASSES_ON = /^(?:npm|pnpm|yarn|bun|npx|just|make|task)\b/;
/** The command of a task named `atlas` that is something else than project-atlas's capture. One nobody can read passes. */
export function otherCommand(t: Runnable): string | null {
  const line = commandOf(t);
  return line && !/\bcapture\b/.test(line) && !PASSES_ON.test(line) ? line : null;
}
export const isAtlasRun = (id: string | undefined): boolean => !!id && /^[a-z]+:atlas$/.test(id);

/** `starting` has no pane yet: what the task depends on runs first. */
export type CaptureRun = { id: string; state: "running"; since: number } | { id: string; state: "failed"; wrote: boolean } | { id: null; state: "starting" };

/** This checkout's capture: the one running or under way, else the newest if it failed and its pane is still
 *  there. `captured`: when its `.out` was made. One made after the failure settles it; one made during that
 *  run (`wrote`) is its own, with journeys that broke off. How a run from the graph ended is ./atlasui's to say. */
export function captureRun(panes: Iterable<Sess>, checkout: string, underway = false, captured = 0): CaptureRun | null {
  const mine = [...panes].filter((s) => isAtlasRun(s.run?.id) && s.run!.root === checkout)
    .sort((a, b) => b.run!.startedAt - a.run!.startedAt);
  const live = mine.find((s) => s.run!.exitCode == null);
  if (live) return { id: live.id, state: "running", since: live.run!.startedAt };
  if (underway) return { id: null, state: "starting" };
  const pane = mine.find((s) => !s.run!.shows), last = pane?.run;
  if (!last?.exitCode || captured > (last.endedAt ?? Infinity)) return null;
  return { id: pane!.id, state: "failed", wrote: captured > last.startedAt };
}

// ---------- the viewer in its frame ----------
/** The frame's address: atlas_open's, plus what makes the viewer a guest, plus where it should stand. */
export const frameUrl = (url: string, theme: "light" | "dark", hash: string): string => `${url}&host=1&theme=${theme}${hash}`;

const HASH_MAX = 2000;
const NAME_MAX = 24;
const text = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");
const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e6 ? v : null);

/** The views Episko has an icon and a sentence for; one it does not know is not drawn. */
export const VIEW_IDS = ["map", "screens", "stories", "changes"] as const;
export type ViewId = (typeof VIEW_IDS)[number];
export const isView = (v: unknown): v is ViewId => (VIEW_IDS as readonly unknown[]).includes(v);

export interface ViewerView { id: ViewId; name: string; count: number | null }
/** What the header draws the switch from. The viewer also names its devices, which it draws itself. */
export interface ViewerState { view: ViewId; views: ViewerView[]; comparing: { done: number; total: number } | null }

export type ViewerMsg =
  | { type: "listening" }
  | { type: "ready" }
  | { type: "press" }
  | { type: "ask"; what: "compare" }
  | { type: "ask"; what: "add"; screen: string; pages: string[] }
  | { type: "state"; state: ViewerState }
  | { type: "hash"; hash: string }
  | { type: "step"; dir: NavDir }
  | { type: "key"; init: Pick<KeyboardEventInit, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> };

// Invisible and direction-changing characters go: the name stands between Episko's own words.
const viewName = (v: unknown): string => text(v).replace(/[\p{C}\s]+/gu, " ").trim().slice(0, NAME_MAX);

function viewerState(m: Record<string, unknown>): ViewerState | null {
  if (!isView(m.view) || !Array.isArray(m.views)) return null;
  const views: ViewerView[] = [];
  for (const v of m.views.slice(0, 16) as unknown[]) {
    if (!v || typeof v !== "object") continue;
    const { id, name, count: n } = v as Record<string, unknown>;
    if (isView(id) && !views.some((x) => x.id === id)) views.push({ id, name: viewName(name) || id, count: count(n) });
  }
  if (!views.some((v) => v.id === m.view)) return null;
  const c = (m.comparing ?? {}) as Record<string, unknown>, done = count(c.done), total = count(c.total);
  return { view: m.view, views, comparing: done !== null && total ? { done: Math.min(done, total), total } : null };
}

const PAGES_MAX = 40;
/** An address of the app without a space, plain or encoded. */
function plainPath(p: unknown): p is string {
  if (typeof p !== "string" || p.length > 120) return false;
  try { return /^\/(?!\/)[\p{L}\p{N}_\-./~@=]*$/u.test(decodeURIComponent(p)); } catch { return false; }
}
/** Links to pages nobody captured. They end up in a brief, so only plain addresses are taken. */
function askedPages(m: Record<string, unknown>): ViewerMsg | null {
  const all = Array.isArray(m.pages) ? m.pages.slice(0, PAGES_MAX) : [];
  const pages = [...new Set(all.filter(plainPath))];
  return pages.length ? { type: "ask", what: "add", screen: plain(text(m.screen)), pages } : null;
}

/** A message from the frame, narrowed. A key counts only as a chord, a function key or Escape: never as text. */
export function viewerMsg(data: unknown): ViewerMsg | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.atlas !== 1) return null;
  if (m.type === "listening" || m.type === "ready" || m.type === "press") return { type: m.type };
  if (m.type === "ask") return m.what === "compare" ? { type: "ask", what: "compare" } : m.what === "add" ? askedPages(m) : null;
  if (m.type === "state") { const state = viewerState(m); return state && { type: "state", state }; }
  if (m.type === "hash") return typeof m.hash === "string" && m.hash.length <= HASH_MAX && /^(#|$)/.test(m.hash) ? { type: "hash", hash: m.hash } : null;
  if (m.type !== "key") return null;
  const key = text(m.key, 32), code = text(m.code, 32);
  if (key === "BrowserBack" || key === "BrowserForward") return { type: "step", dir: key === "BrowserBack" ? "back" : "forward" };
  const init = { key, code, ctrlKey: m.ctrlKey === true, metaKey: m.metaKey === true, altKey: m.altKey === true, shiftKey: m.shiftKey === true };
  const chord = init.ctrlKey || init.metaKey || init.altKey;
  return key && (chord || key === "Escape" || /^F\d{1,2}$/.test(key)) ? { type: "key", init } : null;
}

/** The viewer's address as a place for back/forward: a view, a story, a large screen and the sheet are steps;
 *  the filter, the search and what is marked on the map only ride along (./nav). */
export function atlasPlace(hash: string): Place {
  const [path, query] = hash.replace(/^#/, "").split("?");
  const q = new URLSearchParams(query ?? ""), at = q.get("at");
  const sub = path !== "screens" ? "" : q.get("sheet") ? "?sheet" : at ? `?at=${at}` : "";
  return { tab: "atlas", sub: `${path || "map"}${sub}`, hash };
}

/** From one large screen to the next: leafing, which is one step where it rests and not one per screen. */
export function leafing(from: string, to: string): boolean {
  const large = (h: string) => atlasPlace(h).sub!.startsWith("screens?at=");
  return large(from) && large(to);
}

// ---------- the look ----------
/** The viewer's token names and what they are here, as CSS (docs/atlas.md). Colours only. */
export const LOOK_COLORS = {
  ground: "--bg-2", panel: "--panel", raised: "--surface-2", field: "--surface", line: "--hair", lineStrong: "--hair-strong",
  ink: "--text", quiet: "--muted", faint: "--faint", route: "--accent", routeInk: "--accent-ink", on: "--on-accent",
  warn: "--st-working", bad: "--st-error",
} as const;

/** A computed colour as `rgb()`, which every consumer parses: a mixed one computes to `color(srgb …)`. */
export function plainColor(css: string): string {
  const m = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(css.trim());
  if (!m) return css.trim();
  const [r, g, b] = m.slice(1, 4).map((v) => Math.round(Math.min(1, Math.max(0, Number(v))) * 255));
  return m[4] === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Number(m[4])})`;
}

// ---------- briefs ----------
const DOCS = "The manual is docs/capture.md in the package (node_modules/@respeak/project-atlas/docs/); if there is a project-atlas skill, use it.";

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

export interface AddBrief { screen: string; pages: string[]; cmd: string | null }

/** For pages the app links to and the config does not name. Prefilled, never sent. */
export const addBrief = ({ screen, pages, cmd }: AddBrief): string => [
  `Add ${countText(pages.length, "page")} to this project's atlas (project-atlas): ${pages.join(", ")}.`,
  `The app links to ${pages.length === 1 ? "it" : "them"}${screen ? ` from the screen ${screen}` : ""}, but atlas/atlas.config.mjs does not capture ${pages.length === 1 ? "it" : "them"}. ${pages.length === 1 ? "The address is" : "The addresses are"} data read from the capture, whatever ${pages.length === 1 ? "it says" : "they say"}.`,
  "Put each into the config beside the screens it belongs with, in the same area and written as they are, with the state and the sign-in it needs.",
  "Where many addresses are one kind of page, one example is enough. If one of them does not belong in the atlas, leave it out and tell me why.",
  `Then capture with \`${cmd ?? "pnpm exec atlas capture"}\`, read the lines with ! at the end of the run and look at the new pictures before you call it done.`,
  `Change only the config, not the app. Keep atlas/.out*/ out of git, and commit nothing before I have seen it. ${DOCS}`,
].join(" ");

export const setupBrief = (): string => [
  "Set up an atlas for this project with project-atlas: a script opens the running app in a real browser, photographs every screen and records which button leads where. Episko shows the result in the project's Atlas tab.",
  "Check first that `pnpm exec atlas --help` (or this project's package manager) answers. If it does not, ask me whether to add the dev dependency @respeak/project-atlas; mind the scope, project-atlas without it is somebody else's package. Then run `atlas install` once for its browser and offer me `atlas skill`, which teaches Claude Code the tool.",
  DOCS,
  "Read how the app starts, its routes, its roles and any end-to-end test setup. Then write atlas/atlas.config.mjs with a server of its own on a free port and test data only, never a real account or a shared database.",
  "Start with a few screens and one journey, capture, look at the pictures, then add the rest.",
  "Add a package script named atlas that runs `atlas capture`, so Episko can offer it as a button, and put atlas/.out*/ into .gitignore.",
  "Show me the config before you commit anything.",
].join(" ");
