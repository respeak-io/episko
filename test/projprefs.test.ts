import { describe, expect, it } from "vitest";
import {
  atlasOffered, clampProjPrefs, fetchFor, maintFor, overriders, permOverride, toolsFor, withAtlas, withFetch, withMaint, withPerm, withTools, type ProjPrefStore,
} from "../src/projprefs";

const G = { enabled: true, everyMs: 300_000 };

describe("what a stored blob is allowed to say", () => {
  it("survives a value of the wrong shape entirely", () => {
    for (const bad of [null, "x", 3, [], [{ perm: { claude: "plan" } }]]) expect(clampProjPrefs(bad)).toEqual({});
  });
  it("keeps only fields it understands, and drops a project left with none", () => {
    expect(clampProjPrefs({
      "/a": { perm: { claude: "plan", codex: 4, x: "" }, fetch: false, fetchEvery: 900_000, junk: 1 },
      "/b": { fetch: "no", fetchEvery: 1 },
      "/c": "plan",
    })).toEqual({ "/a": { perm: { claude: "plan" }, fetch: false, fetchEvery: 900_000 } });
  });
  it("takes only a cadence the picker offers, as the global rule does", () => {
    expect(clampProjPrefs({ "/a": { fetchEvery: 30_000 } })).toEqual({});
  });
  it("folds a decomposed path onto the precomposed spelling every other store uses", () => {
    const s = clampProjPrefs({ "/Büro": { fetch: false } });
    expect(Object.keys(s)).toEqual(["/Büro"]);
  });
});

describe("resolving a project against Settings", () => {
  const s: ProjPrefStore = { "/a": { perm: { claude: "plan" }, fetch: false } };
  it("answers the override for its own provider only", () => {
    expect(permOverride(s, "/a", "claude")).toBe("plan");
    expect(permOverride(s, "/a", "codex")).toBeUndefined();
    expect(permOverride(s, "/b", "claude")).toBeUndefined();
  });
  it("falls back to Settings per half, so an off switch keeps the global cadence", () => {
    expect(fetchFor(G, s, "/a")).toEqual({ enabled: false, everyMs: 300_000 });
    expect(fetchFor(G, { "/a": { fetchEvery: 1_800_000 } }, "/a")).toEqual({ enabled: true, everyMs: 1_800_000 });
    expect(fetchFor({ enabled: false, everyMs: 60_000 }, {}, "/a")).toEqual({ enabled: false, everyMs: 60_000 });
  });
});

describe("changing a project's answer", () => {
  it("never mutates the store it was given", () => {
    const s: ProjPrefStore = { "/a": { fetch: true } };
    withPerm(s, "/a", "claude", "plan");
    withFetch(s, "/a", { fetch: false });
    expect(s).toEqual({ "/a": { fetch: true } });
  });
  it("clears with null, and a project with nothing left leaves the store", () => {
    let s = withPerm({}, "/a", "claude", "plan");
    s = withFetch(s, "/a", { fetch: false, fetchEvery: 900_000 });
    expect(s["/a"]).toEqual({ perm: { claude: "plan" }, fetch: false, fetchEvery: 900_000 });
    s = withPerm(s, "/a", "claude", null);
    s = withFetch(s, "/a", { fetch: null });
    expect(s["/a"]).toEqual({ fetchEvery: 900_000 });
    s = withFetch(s, "/a", { fetchEvery: null });
    expect(s).toEqual({});
  });
  it("leaves the other half alone when one is patched", () => {
    const s = withFetch({ "/a": { fetch: false, fetchEvery: 60_000 } }, "/a", { fetchEvery: null });
    expect(s["/a"]).toEqual({ fetch: false });
  });
});

describe("who overrides a global row", () => {
  const s: ProjPrefStore = {
    "/a": { perm: { claude: "plan" } }, "/b": { fetchEvery: 60_000 }, "/c": { perm: { codex: "auto" }, fetch: false },
  };
  it("asks per provider for a permission mode", () => {
    expect(overriders(s, "perm", "claude")).toEqual(["/a"]);
    expect(overriders(s, "perm", "codex")).toEqual(["/c"]);
  });
  it("counts either half of auto-fetch", () => {
    expect(overriders(s, "fetch")).toEqual(["/b", "/c"]);
  });
});

describe("the agent tools switch", () => {
  it("keeps only a boolean", () => {
    expect(clampProjPrefs({ "/a": { tools: true }, "/b": { tools: "yes" } })).toEqual({ "/a": { tools: true } });
  });
  it("follows Settings until a project answers, either way", () => {
    expect(toolsFor(false, {}, "/a")).toBe(false);
    expect(toolsFor(false, { "/a": { tools: true } }, "/a")).toBe(true);
    expect(toolsFor(true, { "/a": { tools: false } }, "/a")).toBe(false);
  });
  it("clears back to following Settings, dropping a project left with nothing", () => {
    const s = withTools({}, "/a", false);
    expect(s).toEqual({ "/a": { tools: false } });
    expect(overriders(s, "tools")).toEqual(["/a"]);
    expect(withTools(s, "/a", null)).toEqual({});
    expect(withTools({ "/a": { fetch: false, tools: true } }, "/a", null)).toEqual({ "/a": { fetch: false } });
  });
});

describe("the Maintenance switch", () => {
  it("keeps only a boolean", () => {
    expect(clampProjPrefs({ "/a": { maint: false }, "/b": { maint: 1 } })).toEqual({ "/a": { maint: false } });
  });
  it("takes the first of a repo's keys that answers, else Settings", () => {
    const s: ProjPrefStore = { "/wt": { maint: false }, "/root": { maint: true } };
    expect(maintFor(false, s, ["/root", "/wt"])).toBe(true);
    expect(maintFor(true, s, ["/wt", "/root"])).toBe(false);
    expect(maintFor(true, s, ["/other"])).toBe(true);
  });
  it("clears back to Settings and is listed as an override", () => {
    const s = withMaint({}, "/a", true);
    expect(overriders(s, "maint")).toEqual(["/a"]);
    expect(withMaint(s, "/a", null)).toEqual({});
  });
});

describe("Not for this project, on the Atlas tab", () => {
  it("is remembered, and leaves nothing behind when it is taken back", () => {
    const s = withAtlas(withMaint({}, "/a", true), "/a", false);
    expect([atlasOffered(s, "/a"), atlasOffered(s, "/b")]).toEqual([false, true]);
    expect(withAtlas(s, "/a", true)).toEqual({ "/a": { maint: true } });
    expect(withAtlas(withAtlas({}, "/a", false), "/a", true)).toEqual({});
  });
  it("is the only answer a stored one can give", () => {
    expect(clampProjPrefs({ "/a": { atlas: false }, "/b": { atlas: true }, "/c": { atlas: "no" } })).toEqual({ "/a": { atlas: false } });
  });
});
