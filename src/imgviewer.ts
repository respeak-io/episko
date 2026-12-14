// The image viewer: an image path opened anywhere in the app shows here, zoomed and panned in
// place, with ←/→ through its folder (or through the document it came from). Owns #imgDlg;
// ./imgview owns the rules. Pictures arrive as data URIs, never a file URL (docs/markdown.md § Images).

import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { $, dropScrim, toast } from "./dom";
import { basename, esc, tilde } from "./format";
import { icon } from "./svgicons";
import {
  bytesLabel, clampPan, fitScale, flip, IMG_BGS, isVectorPath, kindLabel, newView, PIXELATE_AT, pixelAt, placeIn, rotate,
  samePath, stepIndex, stepZoom, transformOf, uriBytes, wheelFactor, zoomAt, zoomLabel,
  type ImgBg, type ImgEntry, type Size, type View,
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
const stage = () => $("imgStage");
const stageSize = (): Size => ({ w: stage().clientWidth, h: stage().clientHeight });

/// Opens `path`. `set` is the walk ←/→ takes, in its order (a document's pictures); without
/// one it is the picture's folder, listed once the first picture is already showing.
export async function openImage(path: string, set?: string[]) {
  if (!open) backTo = document.activeElement as HTMLElement | null;
  open = true;
  if (set?.length) {
    const i = set.findIndex((p) => samePath(p, path));
    list = (i < 0 ? [path, ...set] : set).map((p) => ({ path: p, bytes: -1 }));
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
    message(`Couldn't show this image.<br><span>${esc(String(err).replace(/^EncodingError: /, ""))}</span>`);
    return;
  }
  clearTimeout(slow);
  if (my !== gen) return;
  const img = pic();
  img.src = uri;
  // An SVG with no width or height has no size of its own; give it a square to fill.
  nat = { w: probe.naturalWidth || 512, h: probe.naturalHeight || 512 };
  Object.assign(img.style, { width: `${nat.w}px`, height: `${nat.h}px`, marginLeft: `${-nat.w / 2}px`, marginTop: `${-nat.h / 2}px` });
  if (list[at]?.path === e.path && list[at].bytes < 0) list[at] = { ...list[at], bytes: uriBytes(uri) };
  drawn = true;
  message("");
  view = newView();
  fit();
  paint();
  preload();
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
  const img = pic();
  img.style.transform = transformOf(view);
  img.classList.toggle("px", view.scale >= PIXELATE_AT);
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
    view.rot ? `turned ${view.rot}°` : "",
  ].filter(Boolean);
  const px = pointed ? `<span class="img-px">${pointed.x}, ${pointed.y}</span>` : "";
  const html = bits.map((b) => `<span>${esc(b)}</span>`).join(`<span class="img-dot">·</span>`) + px;
  const foot = $("imgFoot");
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
  else if (id === "copy") writeText(path).then(() => toast("Path copied")).catch(() => toast("copy failed"));
  else if (id === "reveal") invoke("reveal_file", { path }).catch((e) => toast(String(e)));
  else if (id === "open") invoke("open_file", { path }).catch((e) => toast(String(e)));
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
$("imgPrev").innerHTML = icon("chevronLeft", "solo");
$("imgNext").innerHTML = icon("chevronRight", "solo");

$("imgDlg").addEventListener("click", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-imgtool]");
  if (el?.dataset.imgtool) void tool(el.dataset.imgtool);
});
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
  b: () => void tool("bg"), Escape: closeImgViewer,
};
$("imgDlg").addEventListener("keydown", (ev) => {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const run = KEYS[ev.key];
  if (!run) return;
  ev.preventDefault();
  ev.stopPropagation();
  run();
});
