import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MOVED, firstStep, isOldAddress, packStore, unpackStore } from "../src/origin";

/** localStorage's shape, with a quota so a copy can fail halfway. */
function shelf(init: Record<string, string> = {}, quota = Infinity) {
  const m = new Map(Object.entries(init));
  const used = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    m,
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (used() + k.length + v.length > quota) throw new Error("QuotaExceededError");
      m.set(k, v);
    },
    clear: () => m.clear(),
  };
}
const AT = "2026-12-28T12:00:00.000Z";

describe("moving the store to Episko's address", () => {
  it("brings every key along, a preview's own copies too", () => {
    const old = shelf({ "cc-sort": "manual", "preview:cc-sort": "\u0000gone", "cc-notes": '{"a":"ö 🎉"}', other: "" });
    const before = new Map(old.m);
    const next = shelf();
    expect(unpackStore(next, packStore(old), AT)).toBe(4);
    expect(next.m).toEqual(new Map([...before, [MOVED, AT]]));
    expect(old.m, "the old copy is the backup").toEqual(before);
  });
  it("carries half an emoji, which IPC's JSON would refuse", () => {
    const cut = "title \ud83c";
    const raw = packStore(shelf({ "cc-restore": cut }));
    expect(raw).toMatch(/^[\x20-\x7e]*$/);
    const next = shelf();
    unpackStore(next, raw, AT);
    expect(next.m.get("cc-restore")).toBe(cut);
  });
  it("marks a fresh install as moved", () => {
    const next = shelf();
    expect(unpackStore(next, packStore(shelf()), AT)).toBe(0);
    expect(next.getItem(MOVED)).toBe(AT);
  });
  it("starts over what an earlier try left", () => {
    const next = shelf({ "cc-half": "1" });
    unpackStore(next, packStore(shelf({ "cc-sort": "manual" })), AT);
    expect([...next.m.keys()]).toEqual(["cc-sort", MOVED]);
  });
  it("leaves nothing behind when it cannot finish", () => {
    const next = shelf({}, 40);
    expect(() => unpackStore(next, packStore(shelf({ "cc-a": "x".repeat(20), "cc-b": "y".repeat(20) })), AT)).toThrow(/Quota/);
    expect(next.m.size).toBe(0);
  });
  it("refuses what is not a store, before touching anything", () => {
    for (const raw of ["null", "[]", "3", "{"]) {
      const next = shelf({ "cc-sort": "manual" });
      expect(() => unpackStore(next, raw, AT), raw).toThrow();
      expect(next.m.size, raw).toBe(1);
    }
    const next = shelf();
    expect(() => unpackStore(next, '{"cc-a":"1","cc-b":2}', AT)).toThrow(/cc-b/);
    expect(next.m.size).toBe(0);
  });
  it("leaves the move to stable, and lets a preview follow it", () => {
    expect(firstStep(null, "stable")).toBe("move");
    expect(firstStep(null, "preview")).toBe("stay");
    expect(firstStep(AT, "stable")).toBe("open");
    expect(firstStep(AT, "preview")).toBe("open");
  });
  it("knows the old address on both systems", () => {
    expect(isOldAddress(new URL("http://tauri.localhost/move.html"))).toBe(true);
    expect(isOldAddress(new URL("tauri://localhost/move.html"))).toBe(true);
    expect(isOldAddress(new URL("http://episko.localhost/move.html"))).toBe(false);
    expect(isOldAddress(new URL("episko://localhost/move.html"))).toBe(false);
  });
  it("is a page the build ships under the name the window opens", () => {
    const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    const page = /MOVE_PAGE: &str = "([^"]+)"/.exec(read("src-tauri/src/origin.rs"))?.[1];
    expect(page).toBeTruthy();
    expect(read("vite.config.ts")).toContain(`"${page}"`);
    expect(read(page!)).toContain("/src/move.ts");
  });
});
