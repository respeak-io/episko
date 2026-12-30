import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  BARS, barHidden, barHiddenToast, barMenuSpec, barPrefsJson, barShown, FRESH_BARS, parseBarPrefs, toggleBarItem,
} from "../src/barprefs";
import { projMoreSpec, stageMoreSpec, topMoreSpec } from "../src/moremenus";

const ALL = BARS.flatMap((b) => b.items.map((i) => i.id));

describe("cc-bars", () => {
  it("shows every button to an install that never stored it, and none to a fresh one", () => {
    expect(ALL.every((id) => barShown(parseBarPrefs(null), id))).toBe(true);
    expect(ALL.some((id) => barShown(FRESH_BARS, id))).toBe(false);
  });
  it("survives junk and drops what it does not know", () => {
    for (const junk of ["", "null", "[]", "7", "{", '{"hidden":"top:history"}']) expect(parseBarPrefs(junk)).toEqual({ hidden: [] });
    expect(parseBarPrefs('{"hidden":["top:history","top:gone","top:history",3]}')).toEqual({ hidden: ["top:history"] });
  });
  it("toggles one button, there and back, without touching its input", () => {
    const p = parseBarPrefs(null), off = toggleBarItem(p, "stage:terminal");
    expect(p.hidden).toEqual([]);
    expect(barHidden(off, "stage")).toEqual(["stage:terminal"]);
    expect(barHidden(off, "top")).toEqual([]);
    expect(parseBarPrefs(barPrefsJson(off))).toEqual(off);
    expect(toggleBarItem(off, "stage:terminal")).toEqual(p);
  });
  it("files every item under the bar its id names", () => {
    for (const b of BARS) for (const i of b.items) expect(i.id.startsWith(`${b.id}:`)).toBe(true);
    expect(new Set(ALL).size).toBe(ALL.length);
  });
});

describe("a bar's right-click menu", () => {
  it("ticks what shows and ends at Settings", () => {
    const g = barMenuSpec(toggleBarItem(parseBarPrefs(null), "rail:sort"), "rail");
    expect(g[0].label).toBe("Projects heading shows");
    expect(g[0].items.map((i) => i.checked)).toEqual([false, true, true]);
    expect(g[1].items.map((i) => i.kind)).toEqual(["open"]);
  });
  it("says where a hidden button comes back", () => {
    expect(barHiddenToast("stage:shelve")).toBe("Shelve this session hidden. Right-click the session header or Settings › Header buttons brings it back.");
  });
});

// Hiding a button must never remove the only way to its verb.
it("keeps every hidden verb in its ⋯", () => {
  const keys = { terminal: "", history: "", reveal: "" };
  const menus = {
    top: topMoreSpec({ scoped: false, historyKey: "" }),
    stage: stageMoreSpec({ bare: false, cwd: true, path: true, shelve: true, keys }),
    rail: projMoreSpec({ sort: "manual", sorts: [{ id: "manual", label: "Manual" }], open: 0, folded: 0 }),
  };
  const row: Record<string, string> = { path: "copyPath", sort: "sort:manual" };
  for (const b of BARS) {
    const has = menus[b.id].flatMap((g) => g.items.map((i) => i.id));
    for (const i of b.items) {
      const verb = i.id.slice(b.id.length + 1);
      if (verb !== "names") expect(has, i.id).toContain(row[verb] ?? verb);
    }
  }
});

// An update must not take a button away, so only a first run may seed the tidy bars.
it("seeds the tidy bars on a first run alone", () => {
  expect(readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")).toContain("if (firstRun) seedFreshLook()");
});
