// The image viewer: an image path opened anywhere in the app shows here, zoomed and panned in
// place, with ←/→ through its folder (or through the document it came from). Owns #imgDlg;
// ./imgview owns the rules. Pictures arrive as data URIs, never a file URL (docs/markdown.md § Images).

import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { $, dropScrim, IS_MAC, toast } from "./dom";
import { basename, esc, escAttr, tilde } from "./format";
import { icon } from "./svgicons";
import {
  advance, bytesLabel, clampPan, fitScale, flip, frameLabel, IMG_BGS, isVectorPath, kindLabel, mayAnimate, newView, PIXELATE_AT,
  pixelAt, placeIn, rotate, samePath, SPEEDS, speedLabel, stepIndex, stepSpeed, stepZoom, thumbWay, totalMs, transformOf, uriBytes,
  wheelFactor, zoomAt, zoomLabel, type ImgBg, type ImgEntry, type Size, type View,
} from "./imgview";
import { mdPrefs } from "./state";
import type { MdPrefs } from "./markdown";

let open = false;
let list: ImgEntry[] = [];
let at = 0;
let view: View = newView();
let fitted = true;
let nat: Size = { w: 0, h: 0 };
let drawn = false;     // the current picture decoded and on the stage
let gen = 0;           // a read that lands after the next picture was asked for is dropped
let pointer: { px: number; py: number } | null = null; // over the stage, from its centre
let pointed: { x: number; y: number } | null = null;    // the picture's pixel under it
let backTo: HTMLElement | null = null;

// Neighbours are read ahead, so → is instant; the budget keeps a folder of photos from pinning RAM.
const cache = new Map<string, string>();
let cacheBytes = 0;
const CACHE_BUDGET = 160 * 1024 * 1024;
const PRELOAD_MAX = 16 * 1024 * 1024;

// Persisting belongs to actions.ts, which imports this module: main.ts sets the saver.
let savePrefs: (p: MdPrefs) => void = () => {};
export function setImgPrefsSaver(f: (p: MdPrefs) => void) { savePrefs = f; }

export const imgViewerOpen = (): boolean => open;

const pic = () => $("imgPic") as HTMLImageElement;
const cv = () => $("imgCv") as HTMLCanvasElement;
const stage = () => $("imgStage");
const stageSize = (): Size => ({ w: stage().clientWidth, h: stage().clientHeight });

/// Opens `path`. `set` is the walk ←/→ takes, in its order (a document's pictures); without
/// one it is the picture's folder, listed once the first picture is already showing.
export async function openImage(path: string, set?: string[]) {
  if (!open) backTo = document.activeElement as HTMLElement | null;
  open = true;
  if (set?.length) {
    const i = set.findIndex((p) => samePath(p, path));
    const walk = set.map((p) => ({ path: p, bytes: -1, drawn: true }));
    list = i < 0 ? [{ path, bytes: -1 }, ...walk] : walk;
    at = Math.max(0, i);
  } else {
    list = [{ path, bytes: -1 }];
    at = 0;
    void listFolder(path);
  }
  $("scrim").classList.add("show");
  $("imgDlg").classList.add("show");
  $("imgDlg").focus({ preventScroll: true }); // ←/→ and +/− reach the viewer, not a pane behind it
  paintBg();
  await show();
}

export function closeImgViewer() {
  if (!open) return;
  open = false;
  gen++;
  list = [];
  drawn = false;
  stopAnim();
  dropStrip();
  cache.clear(); // up to CACHE_BUDGET of strings, not worth holding for the app's lifetime
  cacheBytes = 0;
  pic().removeAttribute("src");
  $("imgDlg").classList.remove("show");
  dropScrim();
  if (backTo?.isConnected) backTo.focus({ preventScroll: true });
  backTo = null;
}

async function listFolder(path: string) {
  let got: ImgEntry[];
  try { got = await invoke<ImgEntry[]>("list_images", { path }); }
  catch { return; } // an unreadable folder still shows the one picture
  if (!open || list.length !== 1 || list[0].path !== path) return;
  const bytes = list[0].bytes;
  ({ list, at } = placeIn(got, path));
  if (list[at].bytes < 0) list[at] = { ...list[at], bytes };
  paintChrome();
  preload();
}

async function go(d: 1 | -1) {
  if (list.length < 2) return;
  at = stepIndex(at, list.length, d);
  await show();
}

function remember(path: string, uri: string) {
  if (cache.has(path)) { cache.delete(path); cache.set(path, uri); return; }
  cache.set(path, uri);
  cacheBytes += uriBytes(uri);
  for (const [k, v] of cache) {
    if (cacheBytes <= CACHE_BUDGET || k === path) break;
    cache.delete(k);
    cacheBytes -= uriBytes(v);
  }
}

async function show() {
  const e = list[at];
  if (!e) return;
  const my = ++gen;
  drawn = false;
  stopAnim();
  paintChrome();
  const slow = setTimeout(() => { if (my === gen) message("Reading…"); }, 150);
  let uri = cache.get(e.path);
  // Decoded off the page and swapped in with its size in one go: no frame at the old size.
  const probe = new Image();
  try {
    if (!uri) uri = await invoke<string>("read_image", { path: e.path });
    if (my !== gen) return;
    remember(e.path, uri);
    probe.src = uri;
    await probe.decode();
  } catch (err) {
    if (my !== gen) return;
    clearTimeout(slow);
    pic().removeAttribute("src");
    message(`Couldn't show this image.<span>${esc(String(err).replace(/^EncodingError: /, ""))}</span>`
      + `<button class="img-open" type="button" data-imgtool="open">${icon("externalLink")}Open it in its default app</button>`);
    return;
  }
  clearTimeout(slow);
  if (my !== gen) return;
  pic().src = uri;
  // An SVG with no width or height has no size of its own; give it a square to fill.
  nat = { w: probe.naturalWidth || 512, h: probe.naturalHeight || 512 };
  for (const el of [pic(), cv()]) {
    Object.assign(el.style, { width: `${nat.w}px`, height: `${nat.h}px`, marginLeft: `${-nat.w / 2}px`, marginTop: `${-nat.h / 2}px` });
  }
  if (list[at]?.path === e.path && list[at].bytes < 0) list[at] = { ...list[at], bytes: uriBytes(uri) };
  drawn = true;
  message("");
  view = newView();
  fit();
  paint();
  preload();
  if (mayAnimate(e.path)) void loadAnim(e.path, my);
}

function preload() {
  if (list.length < 2) return;
  const near = new Set([stepIndex(at, list.length, 1), stepIndex(at, list.length, -1)]);
  for (const i of near) {
    const e = list[i];
    if (i === at || cache.has(e.path) || e.bytes > PRELOAD_MAX) continue;
    invoke<string>("read_image", { path: e.path }).then((u) => { if (open) remember(e.path, u); }).catch(() => {});
  }
}

function message(html: string) {
  $("imgMsg").innerHTML = html;
  $("imgMsg").classList.toggle("err", html.includes("img-open"));
  stage().classList.toggle("drawn", !html);
}

function fit() {
  view = { ...view, scale: fitScale(nat, stageSize(), view.rot, isVectorPath(list[at]?.path ?? "")), x: 0, y: 0 };
  fitted = true;
}

function setScale(next: number, px = 0, py = 0) {
  if (!drawn) return;
  view = zoomAt(view, next, px, py, nat, stageSize());
  fitted = false;
  paint();
}

/// The picture and what changes with it every frame: transform, zoom readout, status line.
function paint() {
  const t = transformOf(view);
  for (const el of [pic(), cv()]) {
    el.style.transform = t;
    el.classList.toggle("px", view.scale >= PIXELATE_AT);
  }
  $("imgZoom").textContent = drawn ? zoomLabel(view.scale) : "";
  pointed = pointer && drawn ? pixelAt(view, nat, pointer.px, pointer.py) : null;
  for (const b of $("imgTools").querySelectorAll<HTMLElement>("[data-imgtool]")) {
    const t = b.dataset.imgtool;
    b.classList.toggle("on", drawn && ((t === "fit" && fitted) || (t === "actual" && !fitted && Math.abs(view.scale - 1) < 1e-6)
      || (t === "fliph" && (view.rot % 180 ? view.flipY : view.flipX)) || (t === "flipv" && (view.rot % 180 ? view.flipX : view.flipY))));
  }
  paintFoot();
}

function paintFoot() {
  const e = list[at];
  if (!e) return;
  const bits = [
    list.length > 1 ? `${at + 1} of ${list.length}` : "",
    drawn ? `${nat.w} × ${nat.h}` : "",
    bytesLabel(e.bytes),
    kindLabel(e.path),
    anim ? `${anim.delays.length} frames · ${(totalMs(anim.delays) / 1000).toFixed(2)} s` : animNote,
    view.rot ? `turned ${view.rot}°` : "",
  ].filter(Boolean);
  const px = pointed ? `<span class="img-px">${pointed.x}, ${pointed.y}</span>` : "";
  const html = bits.map((b) => `<span>${esc(b)}</span>`).join(`<span class="img-dot">·</span>`) + px;
  const foot = $("imgInfo");
  if (foot.innerHTML !== html) foot.innerHTML = html;
}

/// The header and the arrows: once per picture.
function paintChrome() {
  const e = list[at];
  if (!e) return;
  $("imgTitle").textContent = basename(e.path);
  $("imgSub").textContent = tilde(e.path);
  const many = list.length > 1;
  $("imgPrev").hidden = !many;
  $("imgNext").hidden = !many;
  paintStrip();
  paint();
}

function paintBg() {
  stage().dataset.bg = mdPrefs.imgBg;
  const b = $("imgTools").querySelector<HTMLElement>('[data-imgtool="bg"]');
  if (b) b.title = `Background: ${BG_LABEL[mdPrefs.imgBg]} (B)`;
}
const BG_LABEL: Record<ImgBg, string> = { checker: "checks", dark: "dark", light: "light" };

async function tool(id: string) {
  const path = list[at]?.path;
  if (!path) return;
  const c = stageSize();
  if (id === "zoomin") setScale(stepZoom(view.scale, 1));
  else if (id === "zoomout") setScale(stepZoom(view.scale, -1));
  else if (id === "actual") setScale(1);
  else if (id === "fit") { fit(); paint(); }
  else if (id === "rotl" || id === "rotr") {
    view = rotate(view, id === "rotr" ? 1 : -1);
    if (fitted) fit(); else view = clampPan(view, nat, c);
    paint();
  }
  else if (id === "fliph" || id === "flipv") { view = flip(view, id === "fliph" ? "h" : "v"); paint(); }
  else if (id === "bg") {
    savePrefs({ ...mdPrefs, imgBg: IMG_BGS[(IMG_BGS.indexOf(mdPrefs.imgBg) + 1) % IMG_BGS.length] });
    paintBg();
  }
  else if (id === "strip") { savePrefs({ ...mdPrefs, imgStrip: !mdPrefs.imgStrip }); paintStrip(); }
  else if (id === "play") togglePlay();
  else if (id === "fprev" || id === "fnext") stepFrame(id === "fnext" ? 1 : -1);
  else if (id === "speed") setSpeed(1, true);
  else if (id === "copy") writeText(path).then(() => toast("Path copied")).catch(() => toast("copy failed"));
  else if (id === "reveal") invoke("reveal_file", { path }).catch((e) => toast(String(e)));
  else if (id === "open") invoke("open_file", { path }).catch((e) => toast(String(e)));
}

// ---------- animation: imaging.rs's frames on the canvas, so they can be stepped and scrubbed ----------

interface AnimInfo { width: number; height: number; delays: number[] }
interface Anim { frames: ImageBitmap[]; delays: number[]; i: number; into: number; playing: boolean; last: number; raf: number }
let anim: Anim | null = null;
let animNote = ""; // why a moving picture plays as the webview plays it, unstepped
let speed = 1;

// imaging.rs holds one animation: a load waits out the last one's close, or the two take each other's frames.
let animChain: Promise<void> = Promise.resolve();

/// The `<img>` plays it meanwhile; once every frame is here the canvas takes over from frame 1.
function loadAnim(path: string, my: number): Promise<void> {
  const run = animChain.then(() => (my === gen ? loadAnimNow(path, my) : undefined));
  animChain = run.catch(() => {});
  return run;
}

async function loadAnimNow(path: string, my: number) {
  let info: AnimInfo | null;
  try { info = await invoke<AnimInfo | null>("anim_open", { path }); }
  catch (err) {
    if (my === gen && String(err).includes("too long")) { animNote = "too long to step through"; paintFoot(); }
    return;
  }
  if (!info) return;
  const frames: ImageBitmap[] = [];
  const drop = () => { for (const f of frames) f.close(); };
  try {
    for (let i = 0; i < info.delays.length && my === gen; i++) {
      const buf = await invoke<ArrayBuffer>("anim_frame", { path, index: i });
      frames.push(await createImageBitmap(new ImageData(new Uint8ClampedArray(buf), info.width, info.height)));
    }
  } catch { drop(); return; }
  finally { await invoke("anim_close", { path }).catch(() => {}); }
  if (my !== gen || info.width !== nat.w || info.height !== nat.h) { drop(); return; }
  Object.assign(cv(), { width: info.width, height: info.height });
  anim = { frames, delays: info.delays, i: 0, into: 0, playing: true, last: performance.now(), raf: 0 };
  drawFrame();
  stage().classList.add("anim");
  $("imgAnim").hidden = false;
  ($("imgScrub") as HTMLInputElement).max = String(frames.length - 1);
  paintAnim();
  paintFoot();
  anim.raf = requestAnimationFrame(tick);
}

function stopAnim() {
  animNote = "";
  if (!anim) return;
  cancelAnimationFrame(anim.raf);
  for (const f of anim.frames) f.close();
  anim = null;
  stage().classList.remove("anim");
  $("imgAnim").hidden = true;
}

function drawFrame() {
  const ctx = cv().getContext("2d");
  if (!anim || !ctx) return;
  ctx.clearRect(0, 0, cv().width, cv().height);
  ctx.drawImage(anim.frames[anim.i], 0, 0);
}

function tick(now: number) {
  if (!anim?.playing) return;
  const was = anim.i;
  const next = advance(anim.delays, anim.i, anim.into, (now - anim.last) * speed);
  Object.assign(anim, next, { last: now });
  if (anim.i !== was) { drawFrame(); paintAnim(); }
  anim.raf = requestAnimationFrame(tick);
}

function paintAnim() {
  if (!anim) return;
  ($("imgScrub") as HTMLInputElement).value = String(anim.i);
  $("imgFrame").textContent = frameLabel(anim.delays, anim.i);
  $("imgSpeed").textContent = speedLabel(speed);
  const play = $("imgAnim").querySelector<HTMLElement>('[data-imgtool="play"]');
  const shows = anim.playing ? "pause" : "play";
  if (play && play.dataset.shows !== shows) {
    Object.assign(play, { innerHTML: icon(shows, "solo"), title: anim.playing ? "Pause (Space)" : "Play (Space)" });
    play.dataset.shows = shows;
  }
}

function togglePlay() {
  if (!anim) return;
  anim.playing = !anim.playing;
  cancelAnimationFrame(anim.raf);
  if (anim.playing) { anim.last = performance.now(); anim.raf = requestAnimationFrame(tick); }
  paintAnim();
}

/// A step or a scrub holds the picture on that frame.
function showFrame(i: number) {
  if (!anim) return;
  if (anim.playing) togglePlay();
  const n = anim.frames.length;
  Object.assign(anim, { i: ((i % n) + n) % n, into: 0 });
  drawFrame();
  paintAnim();
}
const stepFrame = (d: 1 | -1) => { if (anim) showFrame(anim.i + d); };

function setSpeed(dir: 1 | -1, round: boolean) {
  speed = round ? SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] : stepSpeed(speed, dir);
  paintAnim();
}

// ---------- the strip: a thumbnail per picture in the walk, loaded as it scrolls into view ----------

const THUMB_PX = 192;   // the long side asked for: a 96 px box on a 2× screen
const THUMBS_MAX = 600; // object URLs kept between openings, oldest let go first
const thumbs = new Map<string, string>();
// Size and time are in the key: an agent rewriting `screenshot.png` must not keep its old thumbnail.
const thumbKey = (e: ImgEntry): string => `${e.path}\n${e.bytes}\n${e.mtime ?? ""}`;
const thumbEls = new Map<string, HTMLElement>();
let stripFor: ImgEntry[] | null = null;
let wanted: ImgEntry[] = [];
let busy = 0;
let io: IntersectionObserver | null = null;
const strip = () => $("imgStrip");

function paintStrip() {
  const many = list.length > 1;
  const on = many && mdPrefs.imgStrip;
  $("imgDlg").classList.toggle("strip", on);
  const b = $("imgStripBtn");
  b.hidden = !many;
  b.classList.toggle("on", on);
  b.title = on ? "Hide the thumbnails (T)" : "Show the thumbnails (T)";
  if (!on) return;
  if (stripFor !== list) buildStrip();
  strip().querySelector(".img-th.on")?.classList.remove("on");
  const cur = strip().children[at] as HTMLElement | undefined;
  cur?.classList.add("on");
  cur?.scrollIntoView({ block: "nearest", inline: "center" });
}

function buildStrip() {
  stripFor = list;
  io?.disconnect();
  wanted = [];
  thumbEls.clear();
  strip().innerHTML = list.map((e, i) => `<button class="img-th" type="button" data-imgat="${i}" data-kind="${escAttr(kindLabel(e.path))}"`
    + ` title="${escAttr(basename(e.path))}"><img alt="" draggable="false"></button>`).join("");
  io = new IntersectionObserver((seen) => {
    for (const s of seen) {
      if (!s.isIntersecting) continue;
      io?.unobserve(s.target);
      const e = list[Number((s.target as HTMLElement).dataset.imgat)];
      if (e && stripFor === list) wanted.push(e);
    }
    pump();
  }, { root: strip(), rootMargin: "0px 300px" });
  [...strip().children].forEach((el, i) => {
    thumbEls.set(list[i].path, el as HTMLElement);
    const url = thumbs.get(thumbKey(list[i]));
    if (url) setThumb(el as HTMLElement, url); else io?.observe(el);
  });
}

function setThumb(el: HTMLElement, url: string | null) {
  const img = el.querySelector("img");
  if (url && img) img.src = url; else el.classList.add("none");
}

function pump() {
  while (busy < 3 && wanted.length) {
    const e = wanted.pop()!; // the latest scrolled to first
    const forList = stripFor;
    busy++;
    const land = (url: string | null) => {
      const el = stripFor === forList ? thumbEls.get(e.path) : undefined;
      if (el) setThumb(el, url);
    };
    makeThumb(e).then((url) => { if (url) keepThumb(thumbKey(e), url); land(url); }, () => land(null))
      .finally(() => { busy--; pump(); });
  }
}

async function makeThumb(e: ImgEntry): Promise<string | null> {
  const way = thumbWay(e.path, e.bytes, e.drawn);
  if (way === "none") return null;
  if (way === "host") return URL.createObjectURL(new Blob([await invoke<ArrayBuffer>("image_thumb", { path: e.path, size: THUMB_PX })]));
  // A vector, AVIF or HEIC: the webview decodes the whole file and draws it small.
  const im = new Image();
  im.src = cache.get(e.path) ?? await invoke<string>("read_image", { path: e.path });
  await im.decode();
  const w = im.naturalWidth || THUMB_PX, h = im.naturalHeight || THUMB_PX;
  const k = THUMB_PX / Math.max(w, h);
  const c = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
  c.getContext("2d")?.drawImage(im, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok));
  return blob ? URL.createObjectURL(blob) : null;
}

function keepThumb(key: string, url: string) {
  const old = thumbs.get(key);
  if (old && old !== url) URL.revokeObjectURL(old);
  thumbs.delete(key);
  thumbs.set(key, url);
  for (const [k, v] of thumbs) {
    if (thumbs.size <= THUMBS_MAX) break;
    thumbs.delete(k);
    URL.revokeObjectURL(v);
  }
}

function dropStrip() {
  io?.disconnect();
  io = null;
  wanted = [];
  stripFor = null;
  thumbEls.clear();
  strip().innerHTML = "";
  $("imgDlg").classList.remove("strip");
}

// ---------- wiring (once, at import) ----------

const tb = (id: string, inner: string, tip: string) =>
  `<button class="mdr-tool" type="button" data-imgtool="${id}" title="${tip}">${inner}</button>`;
const gap = `<span class="img-gap"></span>`;
$("imgTools").innerHTML = tb("zoomout", icon("zoomOut", "solo"), "Zoom out (−)")
  + `<span class="img-zoom" id="imgZoom"></span>`
  + tb("zoomin", icon("zoomIn", "solo"), "Zoom in (+)")
  + tb("fit", icon("maximize", "solo"), "Fit to the window (0)")
  + tb("actual", "1:1", "Actual size (1)")
  + gap + tb("rotl", icon("rotateCcw", "solo"), "Turn left (Shift+R)")
  + tb("rotr", icon("rotateCw", "solo"), "Turn right (R)")
  + tb("fliph", icon("flipHorizontal", "solo"), "Mirror left to right (H)")
  + tb("flipv", icon("flipVertical", "solo"), "Mirror top to bottom (V)")
  + tb("bg", icon("contrast", "solo"), "Background (B)")
  + gap + tb("copy", icon("copy", "solo"), "Copy the path")
  + tb("reveal", icon("folderOpen", "solo"), "Show it in its folder")
  + tb("open", icon("externalLink", "solo"), "Open it in its default app");
$("imgScrub").insertAdjacentHTML("beforebegin", tb("play", icon("pause", "solo"), "Pause (Space)")
  + tb("fprev", icon("skipBack", "solo"), "Previous frame (,)") + tb("fnext", icon("skipForward", "solo"), "Next frame (.)"));
$("imgFrame").insertAdjacentHTML("afterend", `<button class="mdr-tool img-speed" type="button" id="imgSpeed" data-imgtool="speed" title="Speed ([ and ])"></button>`);
$("imgStripBtn").innerHTML = icon("panelBottom", "solo");
$("imgPrev").innerHTML = icon("chevronLeft", "solo");
$("imgNext").innerHTML = icon("chevronRight", "solo");

$("imgDlg").addEventListener("click", (ev) => {
  const t = ev.target as HTMLElement;
  const el = t.closest<HTMLElement>("[data-imgtool]");
  if (el?.dataset.imgtool) void tool(el.dataset.imgtool);
  const th = t.closest<HTMLElement>("[data-imgat]");
  const i = Number(th?.dataset.imgat);
  if (th && i !== at && list[i]) { at = i; void show(); }
  // Back to the dialog, so Space plays rather than pressing the button again.
  if (t.closest("button")) $("imgDlg").focus({ preventScroll: true });
});
$("imgScrub").addEventListener("input", (ev) => showFrame(Number((ev.target as HTMLInputElement).value)));
strip().addEventListener("wheel", (ev) => {
  if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
  ev.preventDefault();
  strip().scrollLeft += ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
}, { passive: false });
$("imgPrev").addEventListener("click", () => { void go(-1); });
$("imgNext").addEventListener("click", () => { void go(1); });
$("imgClose").addEventListener("click", closeImgViewer);

// From the stage's centre, which is where the picture's own centre sits at (0, 0).
const fromCentre = (ev: MouseEvent) => {
  const r = stage().getBoundingClientRect();
  return { px: ev.clientX - r.left - r.width / 2, py: ev.clientY - r.top - r.height / 2 };
};

stage().addEventListener("wheel", (ev) => {
  ev.preventDefault();
  const { px, py } = fromCentre(ev);
  const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
  setScale(view.scale * wheelFactor(dy, ev.ctrlKey), px, py);
}, { passive: false });

let drag: { id: number; sx: number; sy: number; vx: number; vy: number } | null = null;
stage().addEventListener("pointerdown", (ev) => {
  if (ev.button !== 0 || !drawn || (ev.target as HTMLElement).closest("button")) return;
  drag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y };
  stage().setPointerCapture(ev.pointerId);
  stage().classList.add("grabbing");
});
let queued = false;
stage().addEventListener("pointermove", (ev) => {
  pointer = fromCentre(ev);
  if (drag && ev.pointerId === drag.id) {
    view = clampPan({ ...view, x: drag.vx + ev.clientX - drag.sx, y: drag.vy + ev.clientY - drag.sy }, nat, stageSize());
  }
  if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paint(); }); }
});
const endDrag = (ev: PointerEvent) => {
  if (!drag || ev.pointerId !== drag.id) return;
  drag = null;
  stage().classList.remove("grabbing");
};
stage().addEventListener("pointerup", endDrag);
stage().addEventListener("pointercancel", endDrag);
stage().addEventListener("pointerleave", () => { pointer = null; paint(); });
stage().addEventListener("dblclick", (ev) => {
  if (!drawn || (ev.target as HTMLElement).closest("button")) return;
  if (!fitted && Math.abs(view.scale - 1) < 1e-6) { fit(); paint(); return; }
  const { px, py } = fromCentre(ev);
  setScale(1, px, py);
});

new ResizeObserver(() => {
  if (!open || !drawn) return;
  if (fitted) fit(); else view = clampPan(view, nat, stageSize());
  paint();
}).observe(stage());

// The viewer's keys stop here, so a pane or main.ts's own Esc chain never sees them.
const KEYS: Record<string, () => void> = {
  ArrowLeft: () => void go(-1), ArrowRight: () => void go(1), PageUp: () => void go(-1), PageDown: () => void go(1),
  "+": () => void tool("zoomin"), "=": () => void tool("zoomin"), "-": () => void tool("zoomout"),
  "0": () => void tool("fit"), "1": () => void tool("actual"), f: () => void tool("fit"),
  r: () => void tool("rotr"), R: () => void tool("rotl"), h: () => void tool("fliph"), v: () => void tool("flipv"),
  b: () => void tool("bg"), t: () => void tool("strip"), Escape: closeImgViewer,
  " ": togglePlay, ",": () => stepFrame(-1), ".": () => stepFrame(1), "[": () => setSpeed(-1, false), "]": () => setSpeed(1, false),
};
$("imgDlg").addEventListener("keydown", (ev) => {
  // Option (macOS) or AltGr is how many layouts type `[` and `]`: that is the key, not a chord.
  const typed = ev.key.length === 1 && (ev.getModifierState("AltGraph") || (IS_MAC && ev.altKey && !ev.ctrlKey));
  if (ev.metaKey || (!typed && (ev.ctrlKey || ev.altKey))) return;
  if ((ev.target as HTMLElement).id === "imgScrub" && ev.key.startsWith("Arrow")) return; // the scrubber's own steps
  const run = KEYS[ev.key];
  if (!run) return;
  ev.preventDefault();
  ev.stopPropagation();
  run();
});
