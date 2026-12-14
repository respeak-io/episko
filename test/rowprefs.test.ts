import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROWS, ROW_TAGS, isDefaultRows, isRowTag, loadShown, parseRowPrefs, rowPrefsJson, rowShown, toggleRowTag, type RowPrefs,
} from "../src/rowprefs";

describe("the row tag table", () => {
  it("names every tag once, each with a label and a sentence", () => {
    expect(new Set(ROW_TAGS.map((t) => t.id)).size).toBe(ROW_TAGS.length);
    for (const t of ROW_TAGS) { expect(t.label).not.toBe(""); expect(t.sub).not.toBe(""); }
  });
  it("hides only an agent's processes and CPU by default", () => {
    expect(ROW_TAGS.filter((t) => !rowShown(DEFAULT_ROWS, t.id)).map((t) => t.id)).toEqual(["procs-agent", "cpu-agent"]);
  });
  it("knows its own ids and nothing else", () => {
    expect(isRowTag("cpu")).toBe(true);
    expect(isRowTag("load")).toBe(false);
  });
});

describe("parseRowPrefs — the store and its repair", () => {
  it("starts from the defaults when nothing is stored", () => {
    expect(parseRowPrefs(null)).toEqual(DEFAULT_ROWS);
  });
  it("round-trips what it writes, including showing everything", () => {
    for (const p of [{ hidden: ["cpu", "ctx"] }, { hidden: [] }] as RowPrefs[]) expect(parseRowPrefs(rowPrefsJson(p))).toEqual(p);
  });
  it("drops unknown and repeated ids", () => {
    expect(parseRowPrefs('{"hidden":["cpu","load","cpu"]}')).toEqual({ hidden: ["cpu"] });
  });
  it("reads junk as the defaults, never a throw", () => {
    for (const junk of ["", "null", "[]", "42", "{", '{"hidden":"cpu"}']) expect(parseRowPrefs(junk)).toEqual(DEFAULT_ROWS);
    expect(parseRowPrefs('{"hidden":[1,null]}')).toEqual({ hidden: [] });
  });
});

describe("toggleRowTag and isDefaultRows", () => {
  it("hides, then shows again, leaving the others alone", () => {
    const start: RowPrefs = { hidden: ["spawn"] };
    const off = toggleRowTag(start, "cpu");
    expect(rowShown(off, "cpu")).toBe(false);
    expect(rowShown(off, "spawn")).toBe(false);
    expect(rowShown(toggleRowTag(off, "cpu"), "cpu")).toBe(true);
    expect(start).toEqual({ hidden: ["spawn"] });
  });
  it("is default in any order, and not once a default-hidden tag is shown", () => {
    expect(isDefaultRows({ hidden: ["cpu-agent", "procs-agent"] })).toBe(true);
    expect(isDefaultRows(toggleRowTag(DEFAULT_ROWS, "cpu-agent"))).toBe(false);
  });
});

describe("loadShown", () => {
  it("asks an agent's own pair of switches, and everyone else the other pair", () => {
    const p: RowPrefs = { hidden: ["cpu", "procs-agent"] };
    expect(loadShown(p, false)).toEqual({ procs: true, cpu: false });
    expect(loadShown(p, true)).toEqual({ procs: false, cpu: true });
    expect(loadShown(DEFAULT_ROWS, true)).toEqual({ procs: false, cpu: false });
  });
});
