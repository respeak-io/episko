// Display formatting: data in, string out. No DOM, no Tauri; see test/format.test.ts.

import { icon } from "./svgicons";

// ---------- paths & escaping ----------
let HOME = ""; // set by main.ts once the backend answers; until then `tilde` is a no-op
export function setHome(h: string) { HOME = h; }

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
// `esc` leaves `"` alone (right for text nodes); a value in a double-quoted attribute needs this.
export const escAttr = (s: string) => esc(s).replace(/"/g, "&quot;");
// Anchored, and only on a separator boundary: an unanchored replace turns
// `/Volumes/backup/Users/ada/x` into `/Volumes/backup~/x`, and a bare prefix would eat `~2`.
export const tilde = (p: string) =>
  HOME && (p === HOME || p.startsWith(`${HOME}/`) || p.startsWith(`${HOME}\\`)) ? `~${p.slice(HOME.length)}` : p;

// A confirmation's plain-text prose → the markup ./confirm paints: a blank line starts a
// paragraph, a run of bullet-led lines is a list, backticks are code. Escaped first.
export function dialogBody(text: string): string {
  const code = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  const BULLET = /^[ \t]*[•\-*][ \t]+/, NOTE = /^[ \t]+\S/;
  return text
    .split(/\r?\n[ \t]*\r?\n/)
    .map((para) => {
      const lines = para.split(/\r?\n/).filter((l) => l.trim());
      if (!lines.length) return "";
      // A list only when every line is a bullet or an indented note under one; a lead-in ("Held by:")
      // stays a paragraph. A note is the bullet's own small print: why, or where it came from.
      if (BULLET.test(lines[0]) && lines.every((l) => BULLET.test(l) || NOTE.test(l))) {
        const items: string[][] = [];
        for (const l of lines) if (BULLET.test(l)) items.push([l.replace(BULLET, "")]); else items[items.length - 1].push(l.trim());
        return `<ul>${items.map(([head, ...notes]) =>
          `<li>${code(head)}${notes.map((n) => `<span class="cfm-note">${code(n)}</span>`).join("")}</li>`).join("")}</ul>`;
      }
      return `<p>${lines.map((l) => code(l.trim())).join("<br>")}</p>`;
    })
    .join("");
}
// Text typed into a prompt as keystrokes: every C0/C1 control (ESC, DEL, CSI) becomes a space,
// so repo-controlled text can never carry a key sequence that submits the prefill.
export const typable = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ");
// Both separators, so a Windows path collapses to its leaf too.
export function basename(p: string) { const parts = p.replace(/[/\\]+$/, "").split(/[/\\]/); return parts[parts.length - 1] || p; }
// One spelling for a path compared by exact string: the macOS folder dialog hands back a
// decomposed umlaut (`o` + U+0308) where Claude, git and the backend's `norm_path` write the
// precomposed `ö`. Every path that enters from the OS or comes back off a `cc-` key takes it.
export const nfcPath = (p: string) => p.normalize("NFC");
// The same for a store keyed by path; two spellings of one key fold into the later one.
export function nfcKeys<T>(o: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [nfcPath(k), v])) as Record<string, T>;
}

// ---------- a pane's title, off the terminal's OSC ----------

// Claude Code's OSC title leads with a spinner frame (braille, U+2733, the quadrant circles).
// A missed frame parks in the sidebar as a glyph, so whole ranges are covered. A class
// *source* rather than a literal, because `titleDecor` concatenates the user's additions.
const TITLE_DECOR_CLASS = "\\s•·∙⋅●○◦◆◇✦✧★☆✨✩-✷✺-✽∗＊*⏺⬤⭐⠀-⣿◐-◗◴-◷\\uFE0F\\u200D";

// What the user added to that table, and whether it runs at all. `extra` only ever adds:
// a field that could subtract would give "my titles went strange" two possible causes.
export interface TitlePrefs {
  // Off shows the OSC title as sent. The folder-echo rule below is a different question.
  scrub: boolean;
  // `◐-◗ ◴-◷ ✦✧` — characters and `a-b` ranges, whitespace ignored, malformed input dropped
  // rather than thrown, since this is a field somebody is mid-typing in.
  extra: string;
}

export const TITLE_DEFAULTS: TitlePrefs = { scrub: true, extra: "" };
// Room for ~30 ranges. Bounded because the value is compiled into a RegExp.
export const TITLE_EXTRA_MAX = 120;

export function clampTitlePrefs(p: Partial<TitlePrefs> | null | undefined): TitlePrefs {
  return {
    // `!== false`, like every shipped-on preference: an absent key lands on the default.
    scrub: p?.scrub !== false,
    extra: typeof p?.extra === "string" ? p.extra.slice(0, TITLE_EXTRA_MAX) : "",
  };
}

// `extra` as codepoint pairs, a single character being `[c, c]`. Exported because the
// settings preview shows what it *understood*: `◐-◗` is three characters and eight codepoints.
export function titleExtra(extra: string): [number, number][] {
  const cps = [...(extra || "")].map((c) => c.codePointAt(0)!);
  const out: [number, number][] = [];
  for (let i = 0; i < cps.length;) {
    // A separator, never a member: the built-in class already covers `\s`.
    if (/\s/u.test(String.fromCodePoint(cps[i]))) { i++; continue; }
    const dash = cps[i + 1] === 0x2d || cps[i + 1] === 0x2013 || cps[i + 1] === 0x2014;
    const end = cps[i + 2];
    if (dash && end !== undefined && !/\s/u.test(String.fromCodePoint(end))) {
      // Swap an inverted range rather than dropping it: `◗-◐` can only have meant the same
      // eight codepoints, and an empty result for a value that looks right diagnoses worst.
      out.push(cps[i] <= end ? [cps[i], end] : [end, cps[i]]);
      i += 3;
      continue;
    }
    out.push([cps[i], cps[i]]);
    i++;
  }
  return out;
}

// Every added codepoint is emitted as a `\u{…}` escape rather than as itself: `]`, `^`, `\`
// and `-` would otherwise change the *shape* of the class, and `-` is the range syntax this
// field invites people to type.
const decorRe = (added: string) => new RegExp(`^(?:[${TITLE_DECOR_CLASS}${added}]|\\u{1F31F})+`, "u");
// The built-in table alone, and the fallback when an addition will not compile.
const TITLE_DECOR = decorRe("");
const decorCache = new Map<string, RegExp>();
export function titleDecor(extra: string): RegExp {
  const hit = decorCache.get(extra);
  if (hit) return hit;
  const u = (c: number) => `\\u{${c.toString(16)}}`;
  const added = titleExtra(extra).map(([a, b]) => (a === b ? u(a) : `${u(a)}-${u(b)}`)).join("");
  let re = TITLE_DECOR;
  // The escaping makes a failure unlikely; the alternative to a fallback is a pane that
  // stops updating, since this runs on every title change.
  if (added) { try { re = decorRe(added); } catch { re = TITLE_DECOR; } }
  // Bounded: the key is a text field, so Settings recompiles on every keystroke.
  if (decorCache.size > 32) decorCache.clear();
  decorCache.set(extra, re);
  return re;
}

// Claude's lead glyph says whether its REPL is busy: a spinner frame, or ✳ once it waits on you.
// Null for a title with neither. Built-in table only; the user's additions are about stripping.
export function titleBusy(t: string | undefined): boolean | null {
  const lead = TITLE_DECOR.exec(t ?? "")?.[0].trim() ?? "";
  if (!lead) return null;
  return !lead.startsWith("✳");
}

// The OSC auto-summary, unless it is just the folder we already show. Takes three fields
// rather than a `Sess` to keep ./format free of a types.ts import.
export function cleanTitle(
  t: string,
  s: { title: string; workdir: string; project: string },
  prefs: TitlePrefs = TITLE_DEFAULTS,
): string {
  const raw = t || "";
  const x = (prefs.scrub ? raw.replace(titleDecor(prefs.extra), "") : raw).trim();
  if (!x) return s.title;
  if (x === s.workdir || x === tilde(s.workdir) || x === s.project || x === basename(s.workdir)) return "";
  return x;
}

// Elide from the middle: CSS can only cut the tail, and with worktrees the tail is the answer.
export function elidePath(p: string, max = 44): string {
  if (p.length <= max) return p;
  const sep = p.includes("\\") && !p.includes("/") ? "\\" : "/";
  const parts = p.split(sep);
  if (parts.length < 4) return p; // no middle to drop; the CSS ellipsis is the backstop
  const tail = parts.slice(-2).join(sep);
  // An absolute path splits with an empty first segment; `parts[0] || sep` would yield `//…/x`.
  const head = parts[0] === "" ? sep + (parts[1] ?? "") : parts[0];
  const short = `${head}${sep}…${sep}${tail}`;
  return short.length < p.length ? short : p;
}

// ---------- emoji as an icon ----------

// One emoji, or null. Codepoints rather than `.length`: a family is seven of them and a flag
// two, so a character budget would cut one in half. Whitespace inside means two icons, not one.
export function normEmoji(raw: string): string | null {
  const t = raw.trim();
  const cps = [...t];
  if (!cps.length || cps.length > 12 || /\s/.test(t)) return null;
  // A typed word would render as a word; two ASCII characters (`:)`, a letter) are fine.
  return cps.length > 2 && /^[\x20-\x7e]+$/.test(t) ? null : t;
}

// An emoji as an image, the trick a page uses for an emoji favicon. Every surface that paints
// a project icon takes a URL, so going through one keeps them all on a single code path.
// The baseline scales WITH the size about the box centre (50 + 31/90 * size), or the glyph
// slides off it: an emoji's ink fills its em box, so at 90 it reached the viewBox edge and a
// 15px rounded icon clipped it. EM_SIZE inset it; the two must move together.
const EM_SIZE = 76;
export function emojiDataUri(em: string): string {
  const font = "Apple Color Emoji,Segoe UI Emoji,Noto Color Emoji,sans-serif";
  const base = +(50 + (31 / 90) * EM_SIZE).toFixed(2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">`
    + `<text x="50" y="${base}" font-size="${EM_SIZE}" text-anchor="middle" font-family="${font}">${esc(em)}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// ---------- a person ----------

// Two letters for an avatar: the first letter of the first two words, else the first two of a
// single one. Split on anything that is not a letter or digit, so `dependabot[bot]` and
// `ada.lovelace` initial as cleanly as a name with a space in it. Codepoints, never `[0]`.
export function initials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return "";
  const first = [...words[0]];
  return (words.length > 1 ? first[0] + [...words[1]][0] : first.slice(0, 2).join("")).toUpperCase();
}

// ---------- colour ----------

/** A stable hue per name, for an avatar or a label: nothing to store, and the same person or
 *  label keeps its colour everywhere. */
export function nameHue(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 62% 68%)`;
}

export function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  const to = (x: number) => Math.round(255 * x).toString(16).padStart(2, "0");
  return `#${to(f(0))}${to(f(8))}${to(f(4))}`;
}

// ---------- durations ----------
export function relTime(ms: number): string {
  const d = Date.now() - ms;
  if (!(ms > 0) || d < 0) return "—";
  const m = Math.round(d / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
export function fmtDur(ms: number) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m ${String(ss).padStart(2, "0")}s`;
}
export function fmtClock(ts: number): string { return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
/** A calendar day with no year: the band's ribbon and every tooltip on it. `ms`, not seconds. */
export const fmtDay = (ms: number) => new Date(ms).toLocaleDateString([], { day: "numeric", month: "short" });
/** The same day with its weekday, for a heading: "which day was that" is half the question. */
export const fmtDayLong = (ms: number) =>
  new Date(ms).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
// The dashboard band's floor, said the way a person would: a clock time while the visit is
// still this week, a date once it isn't. `ms`, unlike `fmtClock`'s seconds.
export function fmtSince(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  return now - ms < 6 * 86_400_000
    ? `${d.toLocaleDateString([], { weekday: "short" })} ${fmtClock(ms / 1000)}`
    : fmtDay(ms);
}
// Until an epoch-seconds target — "2h 10m" / "3d 4h"; the weekly window can be days out.
export function fmtUntil(ts: number): string {
  const s = Math.max(0, Math.floor(ts - Date.now() / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
// A span in seconds — "2h 10m" / "3d 4h" / "45m"; fmtUntil for a duration rather than a target.
export function fmtSpan(sec: number): string {
  sec = Math.max(0, Math.round(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
export function fmtDwell(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}:${String(ss).padStart(2, "0")}`;
}
export function fmtLatency(ms: number): string { return ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms"; }
// Binary units, labelled as such; one decimal on MiB/s because 1.2 vs 4.8 is the range being read.
export function fmtRate(bps: number): string {
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KiB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MiB/s`;
}
export function fmtMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GiB` : `${mb.toFixed(0)} MiB`;
}
export function fmtShort(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

// Headers for the tool-call sheet; minutes wide, unlike ./history's day buckets. `ms` is an age.
export function ageBucket(ms: number): string {
  const m = ms / 60000;
  if (m < 1) return "Just now";
  if (m < 5) return "Last 5 minutes";
  if (m < 30) return "Last 30 minutes";
  if (m < 60) return "Last hour";
  return "Earlier";
}

// ---------- inline charts ----------
// Fixed intrinsic size keeps the endpoint dot round; `lo`/`hi` pin the domain so the curve
// shows absolute fill, not just shape.
export function sparkline(vals: number[], opts: { lo?: number; hi?: number } = {}): string {
  const w = 108, h = 24, pad = 3;
  if (vals.length < 2) return "";
  const lo = opts.lo ?? Math.min(...vals);
  let hi = opts.hi ?? Math.max(...vals);
  if (hi <= lo) hi = lo + 1;
  const n = vals.length;
  const px = (i: number) => (i / (n - 1)) * (w - pad);
  const py = (v: number) => h - pad - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (h - pad * 2);
  const pts = vals.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
  const line = "M" + pts.join(" L");
  const area = `${line} L${px(n - 1).toFixed(1)},${h} L0,${h} Z`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}"><path class="spk-a" d="${area}"></path><path class="spk-l" d="${line}"></path><circle class="spk-d" cx="${px(n - 1).toFixed(1)}" cy="${py(vals[n - 1]).toFixed(1)}" r="2.1"></circle></svg>`;
}

/** One bar's geometry: `h` in px, `cls` the modifier its element carries. */
export interface Bar { h: number; cls: string }

// A day is a count, so a ribbon of days is bars: a line drawn between two counts invents the
// days in between, and over thirty points it reads as one story where the truth is a dozen
// quiet days. A zero keeps a stub, or the row reads as "nothing recorded"; `lit` is how many
// of the newest bars wear the accent and `cap` is the row's height. Geometry only — the markup
// is the view's, since a column is a click target dispatch.test.ts must be able to read.
export function barRow(vals: number[], lit = 0, cap = 24): Bar[] {
  const hi = Math.max(1, ...vals);
  const from = vals.length - lit;
  return vals.map((n, i) => ({
    h: n === 0 ? 3 : Math.round(3 + (n / hi) * (cap - 3)),
    cls: n === 0 ? "nil" : i >= from ? "lit" : "",
  }));
}

// ---------- money & tokens (the usage panel) ----------
export const uUsd = (n: number) => n >= 10000 ? "$" + (n / 1000).toFixed(1) + "k" : "$" + Math.round(n).toLocaleString();
export const uUsd2 = (n: number) => "$" + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const uTok = (n: number) => n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(0) + "K" : String(Math.round(n));
export function uDelta(cur: number, prev: number): string {
  if (prev <= 0) return `<span class="u-delta u-muted">new</span>`;
  const pct = Math.round((cur - prev) / prev * 100);
  return `<span class="u-delta"><span class="u-arw">${icon(pct >= 0 ? "trendingUp" : "trendingDown", "solo")}</span><b>${Math.abs(pct)}%</b>&nbsp;vs&nbsp;prev</span>`;
}

// ---------- macOS permission checks (Settings › Privacy) ----------
// TCC's own service names, spelled as the dialogs and System Settings spell them. Anything
// unlisted is un-camelled rather than dropped: a name we don't know is still a name.
const TCC_LABEL: Record<string, string> = {
  SystemPolicyAppData: "Data from other apps",
  SystemPolicyAllFiles: "Full disk access",
  SystemPolicyDesktopFolder: "Desktop folder",
  SystemPolicyDocumentsFolder: "Documents folder",
  SystemPolicyDownloadsFolder: "Downloads folder",
  SystemPolicyNetworkVolumes: "Network volumes",
  SystemPolicyRemovableVolumes: "Removable volumes",
  SystemPolicySysAdminFiles: "Administrative files",
  AppleEvents: "Controlling other apps",
  DeveloperTool: "Developer tools",
  ListenEvent: "Input monitoring",
  PostEvent: "Sending keystrokes",
  Accessibility: "Accessibility",
  ScreenCapture: "Screen recording",
  Microphone: "Microphone",
  Camera: "Camera",
  AddressBook: "Contacts",
  Calendar: "Calendar",
  Photos: "Photos",
};
export const tccLabel = (service: string) =>
  TCC_LABEL[service] ?? service.replace(/([a-z])([A-Z])/g, "$1 $2");
