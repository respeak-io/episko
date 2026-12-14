import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROWS, ROW_TAGS, isRowTag, parseRowPrefs, rowPrefsJson, rowShown, toggleRowTag, type RowPrefs,
} from "../src/rowprefs";

describe("the row tag table", () => {
  it("names every tag once, each with a label and a sentence", () => {
    expect(new Set(ROW_TAGS.map((t) => t.id)).size).toBe(ROW_TAGS.length);
    for (const t of ROW_TAGS) { expect(t.label).not.toBe(""); expect(t.sub).not.toBe(""); }
  });
  it("shows every tag by default", () => {
    expect(ROW_TAGS.every((t) => rowShown(DEFAULT_ROWS, t.id))).toBe(true);
  });
  it("knows its own ids and nothing else", () => {
    expect(isRowTag("load")).toBe(true);
    expect(isRowTag("cpu")).toBe(false);
  });
});

describe("parseRowPrefs — the store and its repair", () => {
  it("round-trips what it writes", () => {
    const p: RowPrefs = { hidden: ["load", "ctx"] };
    expect(parseRowPrefs(rowPrefsJson(p))).toEqual(p);
  });
  it("drops unknown and repeated ids", () => {
    expect(parseRowPrefs('{"hidden":["load","cpu","load"]}')).toEqual({ hidden: ["load"] });
  });
  it("reads junk as nothing hidden, never a throw", () => {
    for (const junk of [null, "", "null", "[]", "42", "{", '{"hidden":"load"}', '{"hidden":[1,null]}']) {
      expect(parseRowPrefs(junk).hidden).toEqual([]);
    }
  });
});

describe("toggleRowTag", () => {
  it("hides, then shows again, leaving the others alone", () => {
    const start: RowPrefs = { hidden: ["spawn"] };
    const off = toggleRowTag(start, "load");
    expect(rowShown(off, "load")).toBe(false);
    expect(rowShown(off, "spawn")).toBe(false);
    expect(rowShown(toggleRowTag(off, "load"), "load")).toBe(true);
    expect(start).toEqual({ hidden: ["spawn"] });
  });
});
