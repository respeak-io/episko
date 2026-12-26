// The Atlas tab: its captures, the bar's verbs and the host half of project-atlas's viewer, which runs
// in one static iframe that a repaint never touches (docs/atlas.md). ./atlas decides, ./atlasview draws,
// ./dashboard owns the tab. The only reader of data-atl* and the only caller of the atlas_* commands.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  atlasPlace, atlasTask, beforeMenu, captureAt, captureMenu, captureRun, checkoutAt, checkoutLabel, frameUrl, isAtlasRun, pickOf,
  settleBefore, settlePick, setupBrief, updateBrief, viewerMsg, type AtlasList, type AtlasPick, type CaptureRun,
} from "./atlas";
import { atlasBarHtml, atlasNoteHtml, type AtlasNote, type AtlasTask } from "./atlasview";
import { dlog } from "./debug";
import { $, toast } from "./dom";
import { closeMenu, openMenu } from "./menu";
import type { NavDir, Place } from "./nav";
import { sessions } from "./state";
import { discoverTasks, execCmd, isUnderway } from "./tasks";
import { runRunnable } from "./taskui";
import type { Runnable, Sess } from "./types";

export interface AtlasHost {
  launch: (project: string, workdir: string, opts: { colorKey: string; worktree?: string | null; branch?: string }) => Promise<string | null>;
  prefill: (sid: string, text: string) => void;
  setActive: (id: string) => void;
  goNav: (dir: NavDir) => void;
  closeMenus: () => void;     // the app's own popovers, which a click into the frame cannot reach
  openTab: (project: string, root: string) => void;
  tabChanged: () => void;     // whether the project has an atlas is known now, or changed
  render: () => void;
}
let host: AtlasHost = {
  launch: async () => null, prefill: () => {}, setActive: () => {}, goNav: () => {}, closeMenus: () => {}, openTab: () => {}, tabChanged: () => {}, render: () => {},
};
export function setAtlasHost(h: AtlasHost) { host = h; }

// ---------- state: one project's, and what it left behind ----------
let root = "", name = "";
let here = false;                    // a checkout has a capture or a config: the tab exists
let list: AtlasList | null = null;   // null: not read yet
let fault = "";                      // why the list or the server gave nothing
let pick: AtlasPick | null = null;
let before: string | null = null;
let hash = "";                       // where the viewer stands
let found: { checkout: string; task: Runnable | null } | null = null; // the `atlas` task of the checkout last asked
let looked = false;                  // the tab was opened here, so a finished capture is read at once
// An answer to an older question is dropped. Two counters: a choice made while the list is read must
// not cost us the new list.
let reads = 0, opens = 0;
// Another project replaces the frame; what was chosen there is kept, so coming back finds it.
const left = new Map<string, { pick: AtlasPick | null; before: string | null; hash: string }>();

// What the frame holds. `key` names the folders and their capture times, so only a new capture reloads.
interface Shown { url: string; key: string; origin: string; ready: boolean; at: string }
let shown: Shown | null = null;
let going = false;                   // a load of ours is under way

const frame = () => $("atlasFrame") as HTMLIFrameElement;
// Never another checkout's while the answer for this one is out: a task carries its folder.
const task = (): Runnable | null => found && found.checkout === pick?.checkout ? found.task : null;
export const atlasHere = (r: string): boolean => here && r === root;
/** For back/forward: the tab, the viewer's step, and exactly where it stood. */
export const atlasAt = (): Place => atlasPlace(hash);

// ---------- which project ----------
/** The dashboard shows `r` now. `sure` comes from back/forward: it had an atlas a moment ago. */
export function enterAtlas(project: string, r: string, sure = false): void {
  name = project;
  if (r !== root) {
    if (root) left.set(root, { pick, before, hash });
    reads++; opens++;
    drop();
    root = r; here = false; list = null; fault = ""; found = null; looked = false;
    ({ pick, before, hash } = left.get(r) ?? { pick: null, before: null, hash: "" });
  }
  if (sure) here = true;
  void seek();
}

// Files looked up and none read (atlas.rs), so opening a project stays cheap.
async function seek(): Promise<void> {
  const r = root;
  const now = await invoke<boolean>("atlas_here", { dir: r }).catch((e) => { dlog("warn", `atlas: ${e}`); return false; });
  if (r !== root || now === here) return;
  here = now;
  host.tabChanged();
}

// ---------- reading and showing ----------
/** Somebody looks at the tab. */
export function lookAtlas(): void {
  looked = true;
  void read();
}

async function read(again = false): Promise<void> {
  const mine = ++reads;
  let l: AtlasList;
  try { l = await invoke<AtlasList>("atlas_list", { dir: root }); }
  catch (e) {
    if (mine === reads) failed(`${e}`);
    return;
  }
  if (mine !== reads) return;
  list = l;
  pick = settlePick(l, pick);
  before = settleBefore(l, pick?.dir ?? null, before);
  await show(again);
}

function failed(why: string): void {
  fault = why;
  dlog("warn", `atlas: ${why}`);
  host.render();
}

async function choose(p: AtlasPick | null, b: string | null): Promise<void> {
  if (!list) return;
  pick = p;
  before = settleBefore(list, p?.dir ?? null, b);
  await show();
}

const stamp = (l: AtlasList, dir: string | null) => `${dir ?? ""}@${captureAt(l, dir)?.capturedAt ?? ""}`;

async function show(again = false): Promise<void> {
  const mine = ++opens;
  fault = "";   // of the choice before this one
  host.render();
  const l = list, p = pick, r = root;
  if (!l || !p) { drop(); host.render(); return; }
  void findTask(p.checkout, mine);
  const c = captureAt(l, p.dir);
  if (!c || c.error) { drop(); host.render(); return; }
  const key = `${stamp(l, c.dir)}|${stamp(l, before)}`;
  if (shown?.key === key && !again) return;
  try {
    const url = await invoke<string>("atlas_open", { dir: r, atlas: c.dir, before, outside: false });
    if (mine !== opens) { close(url); return; }
    // The old one stays on screen until the new one is there; about:blank in between could win the race.
    if (shown) close(shown.url);
    shown = { url, key, origin: new URL(url).origin, ready: false, at: hash };
    navigate();
  } catch (e) {
    if (mine !== opens) return;
    drop();
    failed(`${e}`);
    return;
  }
  host.render();
}

async function findTask(checkout: string, mine: number): Promise<void> {
  const t = atlasTask(await discoverTasks(checkout, root, true));
  if (mine !== opens) return;
  found = { checkout, task: t };
  host.render();
}

// `replace`, not `src`: a history entry of its own would let the browser's Back leave this capture.
function navigate(): void {
  going = true;
  shown!.at = hash;
  shown!.ready = false;
  frame().contentWindow?.location.replace(frameUrl(shown!.url, theme(), hash));
}
const close = (url: string) => { void invoke("atlas_close", { url }).catch((e) => dlog("warn", `atlas: close: ${e}`)); };
function drop(): void {
  if (!shown) return;
  close(shown.url);
  shown = null;
  frame().contentWindow?.location.replace("about:blank");
}

// The emptied frame is ours to read; the viewer's origin is not, and the browser says so by throwing.
function blank(): boolean {
  try { return frame().contentWindow?.location.href === "about:blank"; } catch { return false; }
}

const theme = (): "light" | "dark" => getComputedStyle(document.documentElement).colorScheme === "light" ? "light" : "dark";

// ---------- painting ----------
const painted = new Map<string, string>();
function paint(id: string, html: string): void {
  if (painted.get(id) === html) return;
  painted.set(id, html);
  $(id).innerHTML = html;
}

const taskNow = (): AtlasTask | null => { const t = task(); return t && { cmd: execCmd(t), blocked: t.blocked }; };
function runNow(): CaptureRun | null {
  const t = task();
  return pick && captureRun(sessions.values(), pick.checkout, !!t && isUnderway(t.id, pick.checkout));
}
const busy = (run: CaptureRun | null): boolean => !!run && run.state !== "failed";
/** From the dashboard's own pass, while the tab is up. Reads nothing. */
export function paintAtlas(): void {
  const run = runNow(), t = taskNow();
  paint("atlasBar", list && pick ? atlasBarHtml({ list, pick, before, task: t, run }) : "");
  const n = noteNow(busy(run), t);
  $("atlasNote").hidden = !n;
  frame().hidden = !!n;
  if (n) paint("atlasNote", atlasNoteHtml(n));
}

function noteNow(running: boolean, t: AtlasTask | null): AtlasNote | null {
  if (fault) return { kind: "failed", what: fault };
  if (!list) return { kind: "reading" };
  if (!pick) return { kind: "gone" };
  const c = captureAt(list, pick.dir);
  if (c?.error) return { kind: "broken", error: c.error };
  if (!c) return { kind: "empty", at: checkoutLabel(checkoutAt(list, pick.checkout), pick.checkout), task: t, running };
  return shown ? null : { kind: "reading" };
}

// ---------- the bar ----------
/** True when the click was the bar's. */
export function atlasClick(t: HTMLElement): boolean {
  const menu = t.closest<HTMLElement>("[data-atlmenu]");
  if (menu) { openPicker(menu); return true; }
  const against = t.closest<HTMLElement>("[data-atlwith]");
  if (against) { void choose(pick, against.dataset.atlwith!); return true; }
  const act = t.closest<HTMLElement>("[data-atlact]")?.dataset.atlact;
  if (!act) return false;
  if (act === "capture") capture();
  else if (act === "pane") { const run = runNow(); if (run?.id) host.setActive(run.id); }
  else if (act === "agent") void update();
  else if (act === "browser") void outside();
  else if (act === "reload") { void read(true); void seek(); }
  return true;
}

function openPicker(at: HTMLElement): void {
  const l = list;
  if (!l) return;
  if (at.dataset.atlmenu === "capture") {
    openMenu(at, { title: "Captures", sub: name, groups: captureMenu(l, pick), onPick: (id) => { void choose(pickOf(l, id), before); } });
  } else {
    openMenu(at, { title: "Compare with", sub: "What changed since then", groups: beforeMenu(l, pick?.dir ?? null, before), onPick: (id) => { void choose(pick, id || null); } });
  }
}

// In the checkout on screen, whatever Settings › Tasks says about the folder: its config, its output.
function capture(): void {
  const t = task();
  if (!t || !pick || !list || busy(runNow())) return;   // two runs would write one folder
  const co = checkoutAt(list, pick.checkout), branch = co?.branch ?? "";
  runRunnable(t, name, { colorKey: root, worktree: co?.isMain === false ? branch : null, branch, discoveredIn: pick.checkout, ownCwd: true, focus: false });
}

async function update(): Promise<void> {
  if (!pick || !list) return;
  const co = checkoutAt(list, pick.checkout), branch = co?.branch ?? "";
  const text = updateBrief({ list, pick, cmd: taskNow()?.cmd ?? null });
  await start(name, pick.checkout, text, { colorKey: root, worktree: co?.isMain === false ? branch : null, branch });
}

// Typed, never sent: the two places Episko presses Enter stay two (CLAUDE.md).
async function start(project: string, dir: string, text: string, opts: Parameters<AtlasHost["launch"]>[2]): Promise<void> {
  const sid = await host.launch(project, dir, opts);
  if (typeof sid !== "string") return;   // the launch already toasted
  host.prefill(sid, text);
  toast("Started and prefilled. Read it, then press Enter");
}

async function outside(): Promise<void> {
  if (!pick?.dir) return;
  try { await openUrl(await invoke<string>("atlas_open", { dir: root, atlas: pick.dir, before, outside: true }) + hash); }
  catch (e) { toast(`Could not open it: ${e}`); }
}

/** ⌘K's way in: a project that has an atlas opens it, any other gets an agent with a brief. */
export async function setupAtlas(project: string, r: string): Promise<void> {
  if (await invoke<boolean>("atlas_here", { dir: r }).catch(() => false)) {
    host.openTab(project, r);
    toast("This project has an atlas already");
    return;
  }
  await start(project, r, setupBrief(), { colorKey: r });
}

/** A task's pane ended: a capture, whoever started it, may have written a new atlas. */
export function atlasRunEnded(s: Sess): void {
  if (!isAtlasRun(s.run?.id) || s.colorKey !== root) return;
  void seek();
  if (looked) void read();
}

// ---------- the frame ----------
/** Back/forward's way to a place in the viewer. */
export function goAtlas(to: string): void {
  hash = to;   // at once: the pass that records the place must see the one we go to
  if (shown?.ready) say({ type: "go", hash: to || "#map" });
}
function say(m: object): void {
  if (shown) frame().contentWindow?.postMessage({ atlas: 1, ...m }, shown.origin);
}

export function wireAtlas(): void {
  window.addEventListener("message", (e) => {
    if (!shown || e.source !== frame().contentWindow || e.origin !== shown.origin) return;
    const m = viewerMsg(e.data);
    if (m?.type === "ready") {
      shown.ready = true;
      say({ type: "theme", theme: theme() });
      if (hash !== shown.at) goAtlas(hash);   // Back was pressed while it loaded
    } else if (m?.type === "hash" && shown.ready) {
      if (m.hash === hash) return;
      hash = m.hash;
      host.render();   // the pass records the step
    } else if (m?.type === "step") {
      host.goNav(m.dir);
    } else if (m?.type === "key") {
      // As if pressed here: every listener on the window sees it, the capture-phase ones too.
      frame().dispatchEvent(new KeyboardEvent("keydown", { ...m.init, bubbles: true, cancelable: true }));
    }
  });
  // The browser's Back inside the frame can reach a document of an address that is closed by now.
  frame().addEventListener("load", () => {
    if (blank()) return;
    if (going) going = false;
    else if (shown) navigate();
  });
  // A click into the frame is no click here; that the focus went there is all this window hears.
  window.addEventListener("blur", () => {
    if (document.activeElement !== frame()) return;
    closeMenu();
    host.closeMenus();
  });
}
