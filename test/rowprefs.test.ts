import { describe, expect, it } from "vitest";
import {
  ctxShow, SWITCH_TAGS, withCtx,
  DEFAULT_ROWS, ROW_CELLS, ROW_KINDS, ROW_TAGS, isDefaultRows, isRowCell, loadShown, parseRowPrefs, rowPrefsJson, rowShown,
  toggleRowCell, type RowPrefs,
} from "../src/rowprefs";

describe("the row tag table", () => {
  it("names every tag once, each with a label, a sentence and at least one kind of row", () => {
    expect(new Set(ROW_TAGS.map((t) => t.id)).size).toBe(ROW_TAGS.length);
    for (const t of ROW_TAGS) { expect(t.label).not.toBe(""); expect(t.sub).not.toBe(""); expect(t.kinds.length).toBeGreaterThan(0); }
  });
  it("offers a cell only where the tag can appear", () => {
    expect(ROW_CELLS).toContain("cpu:task");
    expect(ROW_CELLS).not.toContain("ctx:shell");
    expect(isRowCell("cpu:shell")).toBe(true);
    expect(isRowCell("fanout:task")).toBe(false);
    expect(isRowCell("cpu")).toBe(false);
  });
  it("labels every kind a tag names", () => {
    const kinds = new Set(ROW_KINDS.map((k) => k.id));
    for (const t of ROW_TAGS) for (const k of t.kinds) expect(kinds.has(k)).toBe(true);
  });
  it("hides an agent's processes, and CPU on every row, by default", () => {
    expect(ROW_CELLS.filter((c) => DEFAULT_ROWS.hidden.includes(c))).toEqual(["procs:agent", "cpu:agent", "cpu:task", "cpu:shell"]);
    expect(DEFAULT_ROWS.hidden.every(isRowCell)).toBe(true);
  });
});

describe("parseRowPrefs — the store and its repair", () => {
  it("starts from the defaults when nothing is stored", () => {
    expect(parseRowPrefs(null)).toEqual(DEFAULT_ROWS);
  });
  it("round-trips what it writes, including showing everything", () => {
    for (const p of [{ hidden: ["cpu:task", "ctx:agent"] }, { hidden: [] }] as RowPrefs[]) expect(parseRowPrefs(rowPrefsJson(p))).toEqual(p);
  });
  it("drops unknown, inapplicable and repeated cells", () => {
    expect(parseRowPrefs('{"hidden":["cpu:task","load","ctx:shell","cpu:task"]}')).toEqual({ hidden: ["cpu:task"] });
  });
  it("reads junk as the defaults, never a throw", () => {
    for (const junk of ["", "null", "[]", "42", "{", '{"hidden":"cpu:task"}']) expect(parseRowPrefs(junk)).toEqual(DEFAULT_ROWS);
    expect(parseRowPrefs('{"hidden":[1,null]}')).toEqual({ hidden: [] });
  });
});

describe("toggleRowCell and isDefaultRows", () => {
  it("hides one tag on one kind of row and leaves the rest alone", () => {
    const start: RowPrefs = { hidden: [] };
    const off = toggleRowCell(start, "cpu:task");
    expect(rowShown(off, "cpu", "task")).toBe(false);
    expect(rowShown(off, "cpu", "shell")).toBe(true);
    expect(rowShown(toggleRowCell(off, "cpu:task"), "cpu", "task")).toBe(true);
    expect(start).toEqual({ hidden: [] });
  });
  it("is default in any order, and not once a default-hidden cell is shown", () => {
    expect(isDefaultRows({ hidden: ["cpu:shell", "cpu:agent", "cpu:task", "procs:agent"] })).toBe(true);
    expect(isDefaultRows(toggleRowCell(DEFAULT_ROWS, "cpu:agent"))).toBe(false);
    expect(isDefaultRows(withCtx(DEFAULT_ROWS, "off"))).toBe(true); // the context figure is its own row
  });
});

describe("loadShown", () => {
  it("reads each kind of row's own cells", () => {
    const p: RowPrefs = { hidden: ["cpu:task", "procs:shell"] };
    expect(loadShown(p, "task")).toEqual({ procs: true, cpu: false });
    expect(loadShown(p, "shell")).toEqual({ procs: false, cpu: true });
    expect(loadShown(DEFAULT_ROWS, "agent")).toEqual({ procs: false, cpu: false });
    expect(loadShown(DEFAULT_ROWS, "task")).toEqual({ procs: true, cpu: false });
  });
});

describe("the context figure: always, on hover or off", () => {
  it("shows always for anyone who never chose, and keeps a figure switched off before", () => {
    expect(ctxShow(parseRowPrefs(null))).toBe("always");
    expect(ctxShow(parseRowPrefs('{"hidden":["cpu:task"]}'))).toBe("always");
    expect(ctxShow(parseRowPrefs('{"hidden":["ctx:agent"]}'))).toBe("off");
  });
  it("round-trips each choice and leaves the other tags alone", () => {
    for (const v of ["always", "hover", "off"] as const) {
      const p = parseRowPrefs(rowPrefsJson(withCtx(DEFAULT_ROWS, v)));
      expect(ctxShow(p)).toBe(v);
      expect(DEFAULT_ROWS.hidden.every((c) => p.hidden.includes(c))).toBe(true);
      expect(ctxShow(toggleRowCell(p, "cpu:task"))).toBe(v);
    }
  });
  it("is not also a switch among the tags", () => {
    expect(SWITCH_TAGS.map((t) => t.id)).not.toContain("ctx");
  });
});
