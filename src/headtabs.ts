// The dashboards' tabs, which read on from the title in the stage header. A header with no room for every
// name hands the rest to one menu (docs/dashboard.md). ./dashboard and ./fleetui own what a tab does.
import { $ } from "./dom";
import type { MenuGroup, MenuItem } from "./menu";
import type { IconName } from "./svgicons";

/** The tabs that go into the menu, by index: the last first, and never the open one. `more` is the menu's
 *  own width, which counts once something is in it. */
export function tabsOver(widths: readonly number[], open: number, more: number, room: number): number[] {
  const over: number[] = [];
  let need = widths.reduce((a, w) => a + w, 0);
  for (let i = widths.length - 1; i >= 0 && need + (over.length ? more : 0) > room; i--) {
    if (i === open) continue;
    over.unshift(i);
    need -= widths[i];
  }
  return over;
}

export interface HeadTab { id: string; label: string; icon: IconName; on: boolean; count: string; tone?: "bad" | "warn" }

/** Every tab in its order, standing or not, so a row of the menu never moves. */
export const tabMenuSpec = (tabs: readonly HeadTab[]): MenuGroup[] => [{
  items: tabs.map((t): MenuItem => ({ id: t.id, label: t.label, icon: t.icon, chosen: t.on, end: t.count || undefined, tone: t.tone })),
}];

type Nav = "dashNav" | "fleetNav";
// What the Atlas tab's switch and capture button need fully folded, held free while that tab is open: they
// give way first (./atlasui fitHead), and only a header narrower than this puts a tab into the menu for them.
const ATLAS_ROOM = 270, GAP = 10;

const tabsOf = (nav: Nav) => [...$(nav).querySelectorAll<HTMLElement>("[role=tab]")].filter((b) => !b.hidden);
const idOf = (b: HTMLElement) => b.dataset.dashtab ?? b.dataset.flview ?? "";
function toneOf(b: HTMLElement): HeadTab["tone"] {
  const c = b.querySelector(".n")?.classList;
  return c?.contains("l-bad") ? "bad" : c?.contains("l-warn") ? "warn" : undefined;
}

export const headTabs = (nav: Nav): HeadTab[] => tabsOf(nav).map((b) => ({
  id: idOf(b), label: b.querySelector(".t")!.textContent!, icon: b.dataset.ic as IconName,
  on: b.classList.contains("on"), count: b.querySelector(".n")?.textContent ?? "", tone: toneOf(b),
}));

/** Through the tab's own click, so a row does what the tab does. */
export const pickHeadTab = (nav: Nav, id: string): void => { tabsOf(nav).find((b) => idOf(b) === id)?.click(); };

const fitted = new Map<Nav, string>();
function fit(nav: Nav): void {
  const head = $("stageHead"), box = $(nav);
  if (!box.offsetWidth) { fitted.delete(nav); return; }   // another stage's
  const tabs = tabsOf(nav), open = tabs.findIndex((b) => b.classList.contains("on"));
  const more = box.querySelector<HTMLElement>(".hd-more")!, acts = head.querySelector<HTMLElement>(".st-actions")!;
  // Measured with the Session button's word, or on Atlas without it: ./atlasui folds it by the room left here.
  const fold = head.dataset.fold, atlas = open >= 0 && idOf(tabs[open]) === "atlas";
  head.dataset.fold = atlas ? "session" : "";
  const end = acts.offsetWidth + $("hChips").offsetWidth;
  if (fold === undefined) delete head.dataset.fold; else head.dataset.fold = fold;
  const now = [head.clientWidth, box.offsetLeft, end, open, tabs.map((b) => b.textContent + idOf(b) + toneOf(b))].join("|");
  if (now === fitted.get(nav)) return;
  fitted.set(nav, now);

  for (const b of tabs) b.classList.remove("over");
  box.classList.remove("solo");
  more.hidden = false;
  more.querySelector(".t")!.textContent = `${tabs.length - 1} more`;
  const widths = tabs.map((b) => b.offsetWidth), lead = tabs[0].getBoundingClientRect().left - box.getBoundingClientRect().left;
  const room = head.clientWidth - parseFloat(getComputedStyle(head).paddingRight) - box.offsetLeft - lead - end - GAP
    - (atlas ? ATLAS_ROOM : 0);
  const over = tabsOver(widths, open, more.offsetWidth, room);
  const tones = over.map((i) => toneOf(tabs[i]));
  tabs.forEach((b, i) => b.classList.toggle("over", over.includes(i)));
  more.hidden = !over.length;
  more.querySelector(".t")!.textContent = `${over.length} more`;
  more.dataset.tone = tones.includes("bad") ? "bad" : tones.includes("warn") ? "warn" : "";
  box.classList.toggle("solo", over.length > 0 && over.length === tabs.length - 1);
}

/** After anything that changes a tab: its name, its count, which one is open. Asked twice, it only measures. */
export function fitHeadTabs(): void { fit("dashNav"); fit("fleetNav"); }

export function wireHeadTabs(): void {
  const room = new ResizeObserver(fitHeadTabs);
  for (const e of $("stageHead").querySelectorAll(".st-title, .st-actions")) room.observe(e);
  room.observe($("stageHead"));
}
