// One popover menu for the whole app: it owns the element, where it sits, the keyboard and how
// it goes away; a caller owns only what is in it. Separators are STRUCTURAL — a rule between two
// groups drawn by CSS — so a menu cannot put a line beside nothing, which a row list carrying its
// own `null` separators can and did. No Back row either: a popover is dismissed, not navigated
// out of, and the thing it belonged to is still on screen behind it.

import { $ } from "./dom";
import { esc, escAttr } from "./format";
import { glyphIcon, icon, type IconName } from "./svgicons";

export interface MenuItem {
  id: string;
  label: string;
  sub?: string;
  /** Colours `sub` for a count that needs you: red broken, amber drifting; anything else stays muted. */
  tone?: "bad" | "warn";
  /** Leading slot: a tick for the chosen one, a glyph for anything else. */
  mark?: string;
  /** The same slot by the icon's name, for a row whose icon has no glyph; `chosen` puts the tick over it. */
  icon?: IconName;
  /** Set at all, the row is one of several to choose from, and says to a screen reader which one it is. */
  chosen?: boolean;
  /** Said at the right end: an age, a command. `tone` colours it when there is no `sub`. */
  end?: string;
  /** Inline SVG markup (./providers/logos), NOT a url and NOT escaped — a fixed table, never user text. */
  logo?: string;
  /** A project's own mark after the leading slot: its icon url, else its initial on its accent. */
  avatar?: { icon: string | null; accent: string; name: string };
  /** Shown, never picked — the reason a row is here is usually the point (`not on PATH`). */
  disabled?: boolean;
  danger?: boolean;
  /** A view toggle: role=menuitemcheckbox, its tick drawn in the leading slot. */
  checked?: boolean;
  /** The verb's shortcut, drawn at the right: read from its binding (comboText), never spelt. */
  kbd?: string;
}

/** A group with no items and no `note` is dropped, so a caller may build one unconditionally.
 *  `note` is a line under the rows, for facts about them that nobody can pick; `warn` one that is not good. */
export interface MenuGroup { label?: string; items: MenuItem[]; note?: string; warn?: string }

export interface MenuSpec {
  /** Empty draws no head: the groups name themselves, as in a surface's "shows" menu. */
  title?: string;
  sub?: string;
  /** The swatch beside the title; omit for a menu that is not about one project. */
  accent?: string;
  groups: MenuGroup[];
  onPick: (id: string) => void;
  /** The item the arrow keys start from, e.g. the card a right-click landed on. */
  initial?: string;
  /** The accessible name of a menu with no title, e.g. a ⋯ button's "More". */
  label?: string;
  /** Wider, opening from the control's right edge, its `sub`s wrapping. For a control in the right corner. */
  wide?: boolean;
  /** The button it hangs from, by selector (a repaint may replace the node): a press there is left to the
   *  caller, who closes on it, instead of closing here and opening again on the click. */
  owner?: string;
  onClose?: () => void;
}

let spec: MenuSpec | null = null;
let live: MenuItem[] = [];   // pickable items only, in view order, for the arrow keys
let cursor = -1;

const el = () => $("menuPop");

export const menuOpen = () => !el().hidden;
let anchor: HTMLElement | null = null;
/** Open and hung from `b`: its button's press closes it rather than opening it again. */
export const menuOpenFrom = (b: HTMLElement) => menuOpen() && anchor === b;

export function closeMenu(): void {
  const m = el();
  if (m.hidden) return;
  m.hidden = true;
  m.innerHTML = "";
  const closed = spec?.onClose;
  spec = null;
  anchor = null;
  live = [];
  cursor = -1;
  closed?.();
}

// The tick keeps the accent; any other mark is a muted icon, and an unmapped one stays text.
function markHtml(m: string): string {
  const ic = glyphIcon(m, m === "✓" ? "solo mk-tick" : "solo");
  return ic === m ? esc(m) : ic;
}

function itemHtml(i: MenuItem, idx: number): string {
  const mark = i.logo
    ? `<span class="mn-mk agent-logo" aria-hidden="true">${i.logo}</span>`
    : `<span class="mn-mk" aria-hidden="true">${i.chosen || (i.checked && !i.mark) ? markHtml("✓") : i.icon ? icon(i.icon, "solo") : i.mark ? markHtml(i.mark) : ""}</span>`;
  const av = !i.avatar ? "" : i.avatar.icon
    ? `<span class="mn-av"><img src="${escAttr(i.avatar.icon)}" alt="" /></span>`
    : `<span class="mn-av" style="background:${escAttr(i.avatar.accent)}">${esc(i.avatar.name.slice(0, 1))}</span>`;
  const cls = `mn-i${i.disabled ? " dis" : ""}${i.danger ? " danger" : ""}${i.chosen ? " cho" : ""}`;
  const role = i.chosen !== undefined ? `role="menuitemradio" aria-checked="${i.chosen}"`
    : i.checked !== undefined ? `role="menuitemcheckbox" aria-checked="${i.checked}"` : `role="menuitem"`;
  const tone = i.tone ? ` t-${i.tone}` : "";
  return `<button class="${cls}" ${role}${i.disabled ? " disabled" : ""}`
    + `${i.disabled ? "" : ` data-mi="${escAttr(i.id)}" data-idx="${idx}"`}>${mark}${av}`
    + `<span class="mn-b"><span class="mn-l">${esc(i.label)}</span>`
    + (i.sub ? `<span class="mn-s2${tone}">${esc(i.sub)}</span>` : "") + `</span>`
    + (i.end ? `<span class="mn-e${i.sub ? "" : tone}">${esc(i.end)}</span>` : "")
    + (i.kbd ? `<span class="mn-k">${esc(i.kbd)}</span>` : "") + `</button>`;
}

/** `at` is the control the menu belongs to; it opens under it and flips up when there is no room. */
export function openMenu(at: HTMLElement | DOMRect, s: MenuSpec): void {
  const groups = s.groups.filter((g) => g.items.length || g.note);
  if (!groups.length) return;
  closeMenu();   // tells the one before it
  spec = s;
  anchor = at instanceof HTMLElement ? at : null;
  live = [];
  cursor = -1;
  const m = el();
  let idx = 0;
  const body = groups.map((g) =>
    `<div class="mn-g">${g.label ? `<span class="mn-gl">${esc(g.label)}</span>` : ""}`
    + g.items.map((i) => {
      if (i.disabled) return itemHtml(i, -1);
      live.push(i);
      return itemHtml(i, idx++);
    }).join("") + (g.note ? `<p class="mn-n">${esc(g.note)}</p>` : "") + (g.warn ? `<p class="mn-n t-warn">${esc(g.warn)}</p>` : "") + `</div>`).join("");
  m.classList.toggle("wide", !!s.wide);
  const head = !s.title ? "" : `<div class="mn-head">`
    + (s.accent ? `<span class="mn-sw" style="background:${escAttr(s.accent)}"></span>` : "")
    + `<span class="mn-hb"><span class="mn-t">${esc(s.title)}</span>`
    + (s.sub ? `<span class="mn-s">${esc(s.sub)}</span>` : "") + `</span></div>`;
  m.innerHTML = head + body;
  m.setAttribute("aria-label", s.title || s.label || groups.find((g) => g.label)?.label || "Menu");
  m.hidden = false;
  const first = s.initial ? live.findIndex((i) => i.id === s.initial) : -1;
  if (first >= 0) move(first + 1);

  // Measured after it is visible, or every box is 0. Below the control by default; above when
  // that would run off the bottom; clamped so it can never leave the window on either side.
  const a = at instanceof HTMLElement ? at.getBoundingClientRect() : at;
  const r = { width: m.offsetWidth, height: m.offsetHeight }; // not the rect: the wide one scales in
  const below = a.bottom + 6;
  m.style.top = `${below + r.height <= window.innerHeight - 8 ? below : Math.max(8, a.top - r.height - 6)}px`;
  m.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, s.wide ? a.right - r.width : a.left))}px`;
}

function move(d: number): void {
  if (!live.length) return;
  cursor = (cursor + d + live.length) % live.length;
  const rows = el().querySelectorAll<HTMLElement>(".mn-i[data-mi]");
  rows.forEach((r, i) => r.classList.toggle("on", i === cursor));
  rows[cursor]?.scrollIntoView({ block: "nearest" });
}

/** A surface's right-click menu, by pointer or by Shift+F10 / the Menu key (WKWebView raises no contextmenu
 *  for those). `skip` leaves the native menu; `from` is what a key press hangs it on, the focused control by default. */
export function onViewMenu(el: HTMLElement, o: {
  open: (at: DOMRect, t: HTMLElement) => void; skip?: (t: HTMLElement) => boolean; from?: (t: HTMLElement) => Element;
}): void {
  let keyedAt = 0;
  el.addEventListener("contextmenu", (e) => {
    const t = e.target as HTMLElement;
    if (o.skip?.(t)) return;
    e.preventDefault();
    if (performance.now() - keyedAt < 400) return; // the key's own contextmenu, already answered
    o.open(new DOMRect(e.clientX, e.clientY, 0, 0), t);
  });
  el.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (!(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) || o.skip?.(t)) return;
    e.preventDefault();
    keyedAt = performance.now();
    o.open((o.from?.(t) ?? t).getBoundingClientRect(), t);
  });
}

// Wired from main.ts, never at module scope: vitest's node environment has no `document`.
export function wireMenu(): void {
  el().addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".mn-i[data-mi]");
    if (!row) return;
    const pick = spec?.onPick;
    const id = row.dataset.mi!;
    closeMenu();          // before the callback: a pick may open the next menu
    pick?.(id);
  });
  // Capture, so Escape closes the menu rather than whatever dialog is behind it, and the arrow
  // keys never reach a pane. Only while one is open — otherwise this is inert.
  document.addEventListener("keydown", (e) => {
    if (!menuOpen()) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); e.stopImmediatePropagation(); move(e.key === "ArrowDown" ? 1 : -1); return;
    }
    if (e.key === "Enter" && cursor >= 0) {
      e.preventDefault(); e.stopImmediatePropagation();
      const pick = spec?.onPick, id = live[cursor]?.id;
      closeMenu();
      if (id) pick?.(id);
    }
  }, true);
  // A click anywhere else dismisses it. Pointerdown, not click, so a drag that starts outside
  // does not leave it open behind the thing being dragged.
  document.addEventListener("pointerdown", (e) => {
    const t = e.target as HTMLElement;
    if (menuOpen() && !t.closest("#menuPop") && !(spec?.owner && t.closest(spec.owner))) closeMenu();
  });
  // A wheel over the page scrolls the anchor out from under the menu; a wheel over the MENU is
  // how you reach the rows below the fold. Only the first is a reason to close.
  window.addEventListener("wheel", (e) => {
    if (menuOpen() && !(e.target as HTMLElement).closest("#menuPop")) closeMenu();
  }, { passive: true });
  window.addEventListener("resize", () => closeMenu());
}
