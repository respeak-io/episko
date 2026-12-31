import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { tabMenuSpec, tabsOver, type HeadTab } from "../src/headtabs";
import { icon, type IconName } from "../src/svgicons";

const W = [80, 110, 60, 80, 60];   // 390 in all
const MORE = 70;

describe("which tabs go into the menu", () => {
  it("none while they fit, to the pixel", () => {
    expect(tabsOver(W, 0, MORE, 390)).toEqual([]);
  });
  it("the last first, and the menu's own width counts from the first one on", () => {
    expect(tabsOver(W, 0, MORE, 389)).toEqual([3, 4]);   // without the last: 330 + 70 is still too wide
    expect(tabsOver(W, 0, MORE, 330)).toEqual([3, 4]);
    expect(tabsOver(W, 0, MORE, 250)).toEqual([1, 2, 3, 4]);
  });
  it("never the open one, wherever it stands", () => {
    for (let open = 0; open < W.length; open++) {
      expect(tabsOver(W, open, MORE, 0)).toEqual([0, 1, 2, 3, 4].filter((i) => i !== open));
    }
    expect(tabsOver(W, 4, MORE, 330)).toEqual([2, 3]);
  });
});

describe("the menu", () => {
  const tabs: HeadTab[] = [
    { id: "today", label: "Overview", icon: "layoutDashboard", on: false, count: "" },
    { id: "maint", label: "Maintenance", icon: "wrench", on: true, count: "3", tone: "bad" },
  ];
  it("lists every tab in its order, ticks the open one and carries the counts", () => {
    const [g] = tabMenuSpec(tabs);
    expect(g.items.map((i) => [i.id, i.chosen, i.end, i.tone])).toEqual([["today", false, undefined, undefined], ["maint", true, "3", "bad"]]);
  });
});

// `data-ic` is cast to an icon's name, and the ghost that holds a tab's width reads `data-t`.
it("names a real icon and its own label on every tab in the header", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const tabs = [...html.matchAll(/<button class="hd-tab[^>]*data-ic="(\w+)"[^>]*><span class="t" data-t="([^"]+)">([^<]+)</g)];
  expect(tabs).toHaveLength((html.match(/class="hd-tab( on)?"/g) ?? []).length);
  for (const [, ic, ghost, label] of tabs) {
    expect(icon(ic as IconName, "solo"), ic).toMatch(/<(rect|path)/);
    expect(ghost).toBe(label);
  }
});
