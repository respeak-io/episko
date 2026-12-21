import { beforeEach, describe, expect, it, vi } from "vitest";
import { store } from "./localstorage"; // must precede the subject import

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a: { root: string }) => cmd === "maint_detect" ? { repoRoot: a.root, forge: {}, sources: [], config: {} } : null,
}));
// The subject's import graph outruns 5s on a machine a build has saturated (test/state.test.ts).
vi.setConfig({ testTimeout: 30_000 });

const NOW = 1_790_000_000_000;
const boot = async (names: string[]) => {
  vi.resetModules();
  store.set("cc-maint-prefs", JSON.stringify({ on: true }));
  store.set("cc-favorites", JSON.stringify(names.map((name) => ({ name, path: `/w/${name}` }))));
  return import("../src/maintscan");
};

describe("the fleet's checked time speaks for every project", () => {
  beforeEach(() => { store.clear(); vi.spyOn(Date, "now").mockReturnValue(NOW); });

  it("is left alone by a check of some, and set once the rest were read just now", async () => {
    const m = await boot(["a", "b", "c"]);
    expect(m.maintProjectList().map((p) => p.root).sort()).toEqual(["/w/a", "/w/b", "/w/c"]);
    await m.scanFleet(["/w/a"], true);
    expect(m.maintOf("/w/a")).toMatchObject({ at: NOW, err: null });
    expect([m.fleetCheckedAt, m.fleetScanning]).toEqual([0, false]);
    await m.scanFleet(["/w/b", "/w/c"], true);
    expect(m.fleetCheckedAt).toBe(NOW);
  });
  it("keeps the last whole check's time when one project is read later", async () => {
    const m = await boot(["a", "b"]);
    await m.scanFleet(["/w/a", "/w/b"], true);
    const later = NOW + 3 * 3_600_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await m.scanFleet(["/w/a"], true);
    expect(m.maintOf("/w/a")!.at).toBe(later);
    expect(m.fleetCheckedAt).toBe(NOW);
  });
  it("needs no word from a project Maintenance does not read", async () => {
    store.set("cc-proj-prefs", JSON.stringify({ "/w/b": { maint: false } }));
    const m = await boot(["a", "b"]);
    expect(m.maintOn("/w/b")).toBe(false);
    await m.scanFleet(["/w/a"], true);
    expect(m.fleetCheckedAt).toBe(NOW);
  });
});
