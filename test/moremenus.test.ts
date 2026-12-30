import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { projMoreSpec, stageMoreShown, stageMoreSpec, topMoreSpec, type StageMoreIn } from "../src/moremenus";
import type { MenuGroup } from "../src/menu";

const ids = (g: MenuGroup[]) => g.flatMap((x) => x.items.map((i) => i.id));
const item = (g: MenuGroup[], id: string) => g.flatMap((x) => x.items).find((i) => i.id === id);
const keys = { terminal: "Ctrl+T", history: "Ctrl+Shift+H", reveal: "Ctrl+Shift+⏎" };
const session: StageMoreIn = { bare: false, cwd: true, path: true, shelve: true, keys };

describe("the top bar's ⋯", () => {
  it("holds History, Shelve all sessions, Maintenance and the keys, in that order", () => {
    expect(ids(topMoreSpec({ scoped: false, historyKey: "Ctrl+Shift+H" }))).toEqual(["history", "shelveAll", "maint", "keys"]);
    expect(item(topMoreSpec({ scoped: false, historyKey: "" }), "shelveAll")?.label).toBe("Shelve all sessions…");
  });
  it("shows ⌘⇧H beside all projects only while that is what the chord opens", () => {
    expect(item(topMoreSpec({ scoped: false, historyKey: "Ctrl+Shift+H" }), "history")?.kbd).toBe("Ctrl+Shift+H");
    expect(item(topMoreSpec({ scoped: true, historyKey: "Ctrl+Shift+H" }), "history")?.kbd).toBeUndefined();
    expect(item(topMoreSpec({ scoped: false, historyKey: "" }), "history")?.kbd).toBeUndefined();
  });
});

describe("the stage header's ⋯", () => {
  it("offers a session's verbs, then its folder", () => {
    const g = stageMoreSpec(session);
    expect(g.map((x) => x.items.map((i) => i.id))).toEqual([["terminal", "history", "shelve"], ["copyPath", "reveal"]]);
    expect(item(g, "terminal")?.kbd).toBe("Ctrl+T");
    expect(item(g, "reveal")?.kbd).toBe("Ctrl+Shift+⏎");
    expect(item(g, "copyPath")?.kbd).toBeUndefined();
  });
  it("leaves out Shelve where canShelve says no, and an unbound chord", () => {
    const g = stageMoreSpec({ ...session, shelve: false, keys: { ...keys, terminal: "" } });
    expect(ids(g)).not.toContain("shelve");
    expect(item(g, "terminal")?.kbd).toBeUndefined();
  });
  it("keeps only the folder on the project pane, a review or a mirror with no live folder", () => {
    expect(ids(stageMoreSpec({ ...session, bare: true, shelve: false }))).toEqual(["copyPath", "reveal"]);
    expect(ids(stageMoreSpec({ ...session, cwd: false, shelve: false }))).toEqual(["copyPath"]);
  });
  it("is not drawn when it would open on nothing", () => {
    expect(stageMoreShown({ ...session, bare: true, path: false, shelve: false })).toBe(false);
    expect(stageMoreShown({ bare: false, cwd: false, path: false, shelve: false, keys })).toBe(false);
    expect(stageMoreShown(session)).toBe(true);
  });
});

describe("the header markup", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  it("has the ⋯ standing, and every optional button hidden until ./barsui asks for it", () => {
    for (const id of ["moreBtn", "btnRun", "railMore"]) expect(html).toContain(`id="${id}"`);
    for (const id of ["signoffBtn", "histBtn", "btnHist", "btnTerm", "btnShelve", "hPath", "railSort", "railNewGroup", "railAdd"]) {
      expect(html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))?.[0], id).toMatch(/ hidden[ >]/);
    }
  });
});

describe("the Projects ⋯ beside the rail's heading", () => {
  const sorts = [{ id: "manual", label: "Manual" }, { id: "active", label: "Latest" }, { id: "attention", label: "Needs you" }];
  it("ticks the sort in use, then offers the two verbs", () => {
    const g = projMoreSpec({ sort: "active", sorts, open: 0, folded: 0 });
    expect(g[0].label).toBe("Sort order");
    expect(g[0].items.map((i) => [i.id, i.checked])).toEqual([["sort:manual", false], ["sort:active", true], ["sort:attention", false]]);
    expect(g[1].items.map((i) => i.label)).toEqual(["New group…", "Add a project folder…"]);
    expect(g[2].items).toEqual([]);
  });
  it("offers each fold-all only where it changes something", () => {
    expect(ids(projMoreSpec({ sort: "manual", sorts, open: 2, folded: 0 }))).toContain("collapseAll");
    expect(ids(projMoreSpec({ sort: "manual", sorts, open: 2, folded: 0 }))).not.toContain("expandAll");
    expect(ids(projMoreSpec({ sort: "manual", sorts, open: 1, folded: 1 })).slice(-2)).toEqual(["collapseAll", "expandAll"]);
  });
});
