// The image viewer's rules: zoom, pan, rotation, the order of a folder's pictures and what the
// status line says. Numbers in, numbers out; ./imgviewer owns the dialog (docs/markdown.md § Images).

export type Rot = 0 | 90 | 180 | 270;
export type ImgBg = "checker" | "dark" | "light";
export const IMG_BGS: ImgBg[] = ["checker", "dark", "light"];

/// Where the picture sits: its centre at (x, y) from the stage's centre, drawn at `scale`.
export interface View { scale: number; x: number; y: number; rot: Rot; flipX: boolean; flipY: boolean }
export interface Size { w: number; h: number }

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 64;
// The stops + and − walk; a wheel or a pinch zooms smoothly between them.
export const ZOOM_STOPS = [0.05, 0.1, 0.25, 1 / 3, 0.5, 2 / 3, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
const FIT_PAD = 24;

export const newView = (): View => ({ scale: 1, x: 0, y: 0, rot: 0, flipX: false, flipY: false });
export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(z) ? z : 1));

/// The picture's footprint once turned: a quarter turn swaps width and height.
export const turned = (img: Size, rot: Rot): Size => (rot % 180 ? { w: img.h, h: img.w } : img);

/// The scale that shows the whole picture. A small bitmap is drawn at its own size, never blown
/// up; a vector (`grow`) fills the stage, since it stays sharp at any size.
export function fitScale(img: Size, stage: Size, rot: Rot, grow = false): number {
  const t = turned(img, rot);
  if (t.w <= 0 || t.h <= 0) return 1;
  const room = { w: Math.max(1, stage.w - FIT_PAD * 2), h: Math.max(1, stage.h - FIT_PAD * 2) };
  return clampZoom(Math.min(grow ? Infinity : 1, room.w / t.w, room.h / t.h));
}

/// The next stop from `cur` in direction `dir`, strictly past it, so + from 110% lands on 150%.
export function stepZoom(cur: number, dir: 1 | -1): number {
  const eps = 1e-6;
  const hit = dir > 0 ? ZOOM_STOPS.find((z) => z > cur + eps) : [...ZOOM_STOPS].reverse().find((z) => z < cur - eps);
  return hit ?? (dir > 0 ? MAX_ZOOM : MIN_ZOOM);
}

/// A wheel delta as a zoom factor. A pinch arrives as a wheel with ctrlKey and much smaller deltas.
export const wheelFactor = (deltaY: number, pinch: boolean): number =>
  Math.exp(-Math.max(-300, Math.min(300, deltaY)) * (pinch ? 0.01 : 0.002));

/// A picture that fits the stage is centred on that axis; a larger one may be dragged until
/// its edge meets the stage's, never past it into empty room.
export function clampPan(v: View, img: Size, stage: Size): View {
  const t = turned(img, v.rot);
  const lim = (shown: number, room: number, at: number) => {
    const slack = (shown - room) / 2;
    return slack <= 0 ? 0 : Math.max(-slack, Math.min(slack, at));
  };
  return { ...v, x: lim(t.w * v.scale, stage.w, v.x), y: lim(t.h * v.scale, stage.h, v.y) };
}

/// Zooms to `next` keeping the stage point (px, py), measured from the centre, under the pointer.
export function zoomAt(v: View, next: number, px: number, py: number, img: Size, stage: Size): View {
  const s = clampZoom(next);
  const k = s / v.scale;
  return clampPan({ ...v, scale: s, x: px - (px - v.x) * k, y: py - (py - v.y) * k }, img, stage);
}

/// The CSS transform for a picture laid out at its own size, centred on the stage.
export function transformOf(v: View): string {
  const sx = v.scale * (v.flipX ? -1 : 1);
  const sy = v.scale * (v.flipY ? -1 : 1);
  return `translate(${round(v.x)}px, ${round(v.y)}px) rotate(${v.rot}deg) scale(${sx}, ${sy})`;
}
const round = (n: number): number => Math.round(n * 100) / 100;

/// The picture's pixel under stage point (px, py) from the centre, or null off the picture:
/// the transform above, undone step by step.
export function pixelAt(v: View, img: Size, px: number, py: number): { x: number; y: number } | null {
  let u = px - v.x;
  let w = py - v.y;
  const a = (-v.rot * Math.PI) / 180;
  [u, w] = [u * Math.cos(a) - w * Math.sin(a), u * Math.sin(a) + w * Math.cos(a)];
  u = u / v.scale * (v.flipX ? -1 : 1) + img.w / 2;
  w = w / v.scale * (v.flipY ? -1 : 1) + img.h / 2;
  const x = Math.floor(u + 1e-9);
  const y = Math.floor(w + 1e-9);
  return x < 0 || y < 0 || x >= img.w || y >= img.h ? null : { x, y };
}

/// A quarter turn, clockwise for 1; the picture comes back to the centre.
export function rotate(v: View, dir: 1 | -1): View {
  const rot = (((v.rot + dir * 90) % 360) + 360) % 360 as Rot;
  return { ...v, rot, x: 0, y: 0 };
}
/// A mirror across the screen's axis, whatever the turn: swap which flag a quarter turn makes it.
export function flip(v: View, axis: "h" | "v"): View {
  const across = (axis === "h") === (v.rot % 180 === 0);
  return across ? { ...v, flipX: !v.flipX } : { ...v, flipY: !v.flipY };
}

// ---------- the folder ----------

/// `drawn`: the reader already showed it whole, under its own cap, so a size isn't needed for a thumbnail.
export interface ImgEntry { path: string; bytes: number; mtime?: number; drawn?: boolean }

const base = (p: string): string => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/// A folder's pictures in the order a file manager lists them: `shot-2` before `shot-10`.
export function sortImages<T extends { path: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => collator.compare(base(a.path), base(b.path)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/// One path, two spellings (a pane's `/`, the backend's `\`): equal when they name one file.
const slashed = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");
export function samePath(a: string, b: string): boolean {
  return slashed(a) === slashed(b) || slashed(a).toLowerCase() === slashed(b).toLowerCase();
}

/// `path`'s index in `paths`, its exact spelling first: on a case-sensitive disk `Shot.png` is not `shot.png`.
export function findPath(paths: string[], path: string): number {
  const exact = paths.findIndex((p) => slashed(p) === slashed(path));
  return exact >= 0 ? exact : paths.findIndex((p) => samePath(p, path));
}

/// The opened picture's place in its folder; one the listing missed (cap, a race) is put back.
export function placeIn(list: ImgEntry[], path: string): { list: ImgEntry[]; at: number } {
  const sorted = sortImages(list);
  const at = findPath(sorted.map((e) => e.path), path);
  if (at >= 0) return { list: sorted, at };
  const all = sortImages([...sorted, { path, bytes: -1 }]);
  return { list: all, at: all.findIndex((e) => e.path === path) };
}

/// Previous/next, round the end: the last picture's → is the first.
export const stepIndex = (at: number, n: number, d: 1 | -1): number => (n <= 0 ? 0 : (((at + d) % n) + n) % n);

// ---------- what it says ----------

export const zoomLabel = (scale: number): string => {
  const pct = scale * 100;
  return `${pct < 10 ? Math.round(pct * 10) / 10 : Math.round(pct)}%`;
};

export function bytesLabel(n: number): string {
  if (!(n >= 0)) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/// A file's kind from its name: what the status line calls it.
export function kindLabel(path: string): string {
  const ext = extOf(path);
  return JPEG.includes(ext) ? "JPEG" : ext === "tif" ? "TIFF" : ext.toUpperCase();
}
const JPEG = ["jpg", "jpeg", "jfif", "pjpeg", "pjp"];

/// Pixels past this zoom are drawn as squares, not smoothed, so a single pixel can be read.
export const PIXELATE_AT = 4;

export const isVectorPath = (p: string): boolean => extOf(p) === "svg";

/// The rough size of a data URI's payload, for the cache's budget.
export const uriBytes = (uri: string): number => Math.floor(Math.max(0, uri.length - uri.indexOf(",") - 1) * 3 / 4);

// ---------- formats ----------

// A `#` or `?` is cut only after the file name: a folder such as `C#` is part of the path.
const extOf = (p: string): string => /\.([a-z0-9]+)(?:[#?][^/\\]*)?$/i.exec(p)?.[1].toLowerCase() ?? "";

/// Every file the viewer opens; mirrors `way_of` in imaging.rs. HEIC and JPEG XL draw on macOS only.
export const IMG_EXTS = [
  "png", "apng", ...JPEG, "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "heif", "jxl",
  "tif", "tiff", "tga", "qoi", "ppm", "pgm", "pbm", "pam", "pnm",
];
/// The ones imaging.rs decodes, so thumbnails itself (`host_decodes`).
export const HOST_EXTS = ["png", "apng", ...JPEG, "gif", "webp", "bmp", "ico", "tif", "tiff", "tga", "qoi", "ppm", "pgm", "pbm", "pam", "pnm"];
export const isImageFile = (p: string): boolean => IMG_EXTS.includes(extOf(p));

/// Where a strip thumbnail comes from: made small by the host, or drawn small by the webview
/// from the whole file (a vector, AVIF, HEIC), which only a modest file is worth.
export type ThumbWay = "host" | "webview" | "none";
const WEBVIEW_THUMB_MAX = 8 * 1024 * 1024;
export function thumbWay(path: string, bytes: number, drawn = false): ThumbWay {
  const ext = extOf(path);
  if (HOST_EXTS.includes(ext)) return "host";
  return IMG_EXTS.includes(ext) && (drawn || (bytes >= 0 && bytes <= WEBVIEW_THUMB_MAX)) ? "webview" : "none";
}

/// The kinds that can hold more than one frame; imaging.rs says whether this one does.
export const mayAnimate = (p: string): boolean => ["gif", "png", "apng", "webp"].includes(extOf(p));

// ---------- animation ----------

/// A frame's time on screen as browsers play it: 10 ms or less is taken as 100 ms.
export const frameMs = (ms: number): number => (ms > 10 ? ms : 100);
export const startOf = (delays: number[], i: number): number => delays.slice(0, i).reduce((t, d) => t + frameMs(d), 0);
export const totalMs = (delays: number[]): number => startOf(delays, delays.length);

/// Playback from frame `i`, `into` ms into it, moved on by `dt` ms; it loops. A long gap (a
/// hidden window) skips whole loops rather than walking every frame.
export function advance(delays: number[], i: number, into: number, dt: number): { i: number; into: number } {
  const n = delays.length;
  if (n < 2) return { i: 0, into: 0 };
  let t = into + Math.max(0, dt);
  const total = totalMs(delays);
  if (t > total) t %= total;
  while (t >= frameMs(delays[i])) {
    t -= frameMs(delays[i]);
    i = (i + 1) % n;
  }
  return { i, into: t };
}

export const SPEEDS = [0.25, 0.5, 1, 2, 4];
export function stepSpeed(cur: number, dir: 1 | -1): number {
  const at = SPEEDS.indexOf(cur);
  return SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (at < 0 ? SPEEDS.indexOf(1) : at) + dir))];
}
export const speedLabel = (s: number): string => `${s}×`;

const secs = (ms: number): string => `${(ms / 1000).toFixed(2)} s`;
/// The scrubber's readout: which frame, and where in the loop.
export const frameLabel = (delays: number[], i: number): string =>
  `${i + 1} / ${delays.length} · ${secs(startOf(delays, i))} / ${secs(totalMs(delays))}`;
