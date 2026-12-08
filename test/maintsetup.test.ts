import { describe, expect, it } from "vitest";
import {
  applySetup, groupOn, groupPartial, groupSources, maintAnyOn, maintOnFor, offAfter, offerSetup, SEND_GROUPS, setupInitial, switchOff,
  type SetupProject,
} from "../src/maintsetup";
import { COSTS, MAINT_PREFS_DEFAULT, SOURCES, type MaintPrefs } from "../src/maintsources";
import type { ProjPrefStore } from "../src/projprefs";

const P = (o: Partial<MaintPrefs> = {}): MaintPrefs => ({ ...MAINT_PREFS_DEFAULT, ...o });
const A: SetupProject = { root: "/a", name: "a", keys: ["/a", "/a-wt"] };
const B: SetupProject = { root: "/b", name: "b", keys: ["/b"] };
const ALL = SEND_GROUPS.map((g) => g.cost);

describe("before anybody answered", () => {
  it("reads nothing", () => {
    expect(maintOnFor(P(), {}, ["/a"])).toBe(false);
    expect(maintAnyOn(P(), {})).toBe(false);
  });
  it("offers the setup until it is answered, dismissed, or a project is switched on by hand", () => {
    expect(offerSetup(P(), {})).toBe(true);
    expect(offerSetup(P({ on: false }), {})).toBe(false);
    expect(offerSetup(P({ promoHidden: true }), {})).toBe(false);
    expect(offerSetup(P(), { "/a": { maint: true } })).toBe(false);
  });
  it("opens the dialog on every project and every group", () => {
    expect(setupInitial(P(), {}, [A, B])).toEqual({ scope: "all", projects: ["/a", "/b"], send: ALL });
  });
});

describe("the groups", () => {
  it("cover every cost class, and every source belongs to exactly one", () => {
    expect([...ALL].sort()).toEqual([...COSTS].sort());
    expect(ALL.flatMap(groupSources).sort()).toEqual(SOURCES.map((s) => s.id).sort());
  });
  it("the public group never promises less than a source in it sends", () => {
    const sub = SEND_GROUPS.find((g) => g.cost === "public")!.sub;
    for (const s of SOURCES.filter((x) => x.cost === "public" && /\bversion\b/.test(x.sends ?? "") && !/never a version/.test(x.sends ?? ""))) {
      expect(sub, s.id).not.toMatch(/never a version/);
      expect(sub, s.id).toContain(s.label);
    }
  });
  it("a group switched off skips all of its sources", () => {
    const off = offAfter([], ALL.filter((c) => c !== "public"));
    expect(off.sort()).toEqual(groupSources("public").sort());
    expect(groupOn(off, "public")).toBe(false);
  });
  it("one left on keeps a source Settings skipped by hand, and stays a partial yes", () => {
    const one = groupSources("forge")[0];
    expect(offAfter([one], ALL)).toEqual([one]);
    expect(groupPartial([one], "forge")).toBe(true);
  });
  it("one switched back on from fully off reads all of it again", () => {
    expect(offAfter(groupSources("tool"), ALL)).toEqual([]);
  });
  it("keeps an id this build does not know", () => {
    expect(offAfter(["gone-source"], ALL)).toEqual(["gone-source"]);
  });
});

describe("the dialog's answer", () => {
  it("all: on globally, and a project switched off by hand stays off", () => {
    const s: ProjPrefStore = { "/a": { maint: false }, "/b": { maint: true } };
    const r = applySetup(P(), s, [A, B], { scope: "all", projects: [], send: ALL });
    expect(r.prefs.on).toBe(true);
    expect(r.proj).toEqual({ "/a": { maint: false } });
    expect(maintOnFor(r.prefs, r.proj, A.keys)).toBe(false);
    expect(maintOnFor(r.prefs, r.proj, B.keys)).toBe(true);
  });
  it("some: only the chosen repos, named by their root, and a checkout's own answer goes", () => {
    const s: ProjPrefStore = { "/a-wt": { maint: true, fetch: false }, "/b": { maint: false } };
    const r = applySetup(P({ on: true }), s, [A, B], { scope: "some", projects: ["/b"], send: ALL });
    expect(r.prefs.on).toBe(false);
    expect(r.proj).toEqual({ "/a-wt": { fetch: false }, "/b": { maint: true } });
    expect(maintOnFor(r.prefs, r.proj, A.keys)).toBe(false);
    expect(maintOnFor(r.prefs, r.proj, B.keys)).toBe(true);
    expect(offerSetup(r.prefs, r.proj)).toBe(false);
  });
  it("answered off, it reopens on every project but keeps the groups Settings left", () => {
    const off = groupSources("public");
    expect(setupInitial(P({ on: false, off }), {}, [A, B])).toEqual({ scope: "all", projects: ["/a", "/b"], send: ALL.filter((c) => c !== "public") });
  });
  it("reopens on what it saved", () => {
    const r = applySetup(P(), {}, [A, B], { scope: "some", projects: ["/a"], send: ["local", "forge"] });
    expect(setupInitial(r.prefs, r.proj, [A, B])).toEqual({ scope: "some", projects: ["/a"], send: ["local", "forge"] });
  });
  it("some with nothing chosen is answered, and reads nothing", () => {
    const r = applySetup(P(), {}, [A, B], { scope: "some", projects: [], send: ALL });
    expect(maintAnyOn(r.prefs, r.proj)).toBe(false);
    expect(offerSetup(r.prefs, r.proj)).toBe(false);
  });
});

describe("switching it off", () => {
  it("takes every project's own yes with it", () => {
    const r = switchOff(P({ on: true }), { "/a": { maint: true, tools: true }, "/b": { maint: false } });
    expect(r.prefs.on).toBe(false);
    expect(r.proj).toEqual({ "/a": { tools: true } });
    expect(maintAnyOn(r.prefs, r.proj)).toBe(false);
  });
});
