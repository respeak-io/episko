// What an agent may offer in the atlas, where that is in the viewer, and what it is told.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AtlasCapture, AtlasList } from "../src/atlas";
import { captureFor, captureNamed, showArgs, showBefore, showPlace, shownText, SHOWS_MAX, withShow, type AtlasNames, type AtlasShow, type ShowArgs } from "../src/atlasshow";

const cap = (checkout: string, name = ".out", over: Partial<AtlasCapture> = {}): AtlasCapture => ({
  dir: `${checkout}/atlas/${name}`, checkout, name, product: "Demo", capturedAt: "2026-12-10T10:00:00Z", commit: "abc12345", branch: "main",
  behind: 0, screens: 2, stories: 1, failed: [], error: null, ...over,
});
const list = (captures: AtlasCapture[]): AtlasList => ({
  checkouts: [["/p/app", "main", true], ["/p/wt", "feat/x", false]].map(([path, branch, isMain]) => ({ path, branch, isMain, head: "abc1234", config: true }) as AtlasList["checkouts"][number]),
  captures,
});
const names: AtlasNames = {
  screens: [{ id: "home--desktop", title: "Start" }, { id: "home--phone", title: "Start" }, { id: "games-empty--phone", title: "No games yet" }],
  stories: [{ id: "first round", title: "A first round", steps: ["home--phone", "games-empty--phone"] }],
};
const args = (over: Partial<ShowArgs>): ShowArgs => ({ note: "look", screen: "", story: "", step: 1, view: "screen", device: "", capture: "", against: "", ...over });

describe("show_in_atlas", () => {
  it("wants a note and one place, and folds the note to one short line", () => {
    expect(showArgs({ note: " The new\n  empty state ", screen: "home" })).toEqual(args({ note: "The new empty state", screen: "home" }));
    expect((showArgs({ note: "x".repeat(300), screen: "a" }) as ShowArgs).note).toHaveLength(90);
    for (const bad of [{}, { screen: "a" }, { note: "n" }, { note: "n", screen: "a", story: "b" }, { note: "n", screen: "a", view: "sheet" }]) expect(typeof showArgs(bad)).toBe("string");
    expect(showArgs({ note: "n", story: "s", step: -2 })).toMatchObject({ step: 1 });
  });
  it("finds the place in the viewer, a bare screen on its first device", () => {
    expect(showPlace(names, args({ screen: "home--phone" }))).toEqual({ hash: "#screens?at=home--phone", what: "Start" });
    expect(showPlace(names, args({ screen: "home", view: "map" }))).toEqual({ hash: "#map?at=home--desktop", what: "Start on the map" });
    expect(showPlace(names, args({ screen: "home", view: "changes" }))).toMatchObject({ hash: "#changes?at=home--desktop" });
    expect(showPlace(names, args({ story: "first round", step: 2 }))).toEqual({ hash: "#stories/first%20round?at=2", what: "story A first round, step 2" });
  });
  it("shows all changes or the whole map, on one device if asked", () => {
    expect(showArgs({ note: "n", view: "changes", compare_with: "main" })).toEqual(args({ note: "n", view: "changes", against: "main" }));
    expect(showArgs({ note: "n", compare_with: "main" })).toMatchObject({ view: "changes" });
    for (const bad of [{ note: "n", view: "screen" }, { note: "n", screen: "a", view: "map", compare_with: "main" }, { note: "n", story: "s", compare_with: "main" }]) expect(typeof showArgs(bad)).toBe("string");
    expect(showPlace(names, args({ view: "changes" }))).toEqual({ hash: "#changes", what: "all changes" });
    expect(showPlace(names, args({ view: "changes", device: "phone" }))).toEqual({ hash: "#changes?device=phone", what: "all changes, phone" });
    expect(showPlace(names, args({ screen: "home", device: "phone" }))).toMatchObject({ hash: "#screens?at=home--phone" });
    expect(showPlace(names, args({ view: "map", device: "tv" }))).toContain("It has: desktop, phone.");
  });
  it("finds a capture by branch, commit or folder, the own checkout's first", () => {
    const l = list([cap("/p/app"), cap("/p/app", ".out-1a2b3c4d", { commit: "1a2b3c4" }), cap("/p/wt", ".out-1a2b3c4d", { commit: "1a2b3c4" }), cap("/p/wt", ".out", { commit: "fff0000" })]);
    const dir = (want: string) => (captureNamed(l, want, "/p/wt") as AtlasCapture).dir;
    expect(dir("main")).toBe("/p/app/atlas/.out");
    expect(dir("feat/x")).toBe("/p/wt/atlas/.out");
    for (const want of [".out-1a2b3c4d", "1a2b3c4d", "1a2b3c4d5e6f"]) expect(dir(want)).toBe("/p/wt/atlas/.out-1a2b3c4d");
    expect(captureNamed(l, "feat/none", "/p/wt")).toContain("- .out, commit fff0000: feat/x");
  });
  it("answers an unknown name with what is close to it", () => {
    const miss = showPlace(names, args({ screen: "games-full" })) as string;
    expect(miss).toContain("Close to it:\n- games-empty--phone: No games yet");
    expect(showPlace(names, args({ screen: "zzz" }))).toContain("It has:\n- home--desktop");
    expect(miss).not.toContain("home--desktop");
    expect(showPlace(names, args({ story: "nope" }))).toContain("- first round: A first round");
    expect(showPlace(names, args({ story: "first round", step: 3 }))).toContain("has 2 steps");
    expect(showPlace({ screens: names.screens, stories: [] }, args({ story: "a" }))).toContain("no stories");
  });
  it("takes the capture of the agent's own checkout, and says when it is another's", () => {
    const l = list([cap("/p/app"), cap("/p/wt", ".out-before"), cap("/p/wt")]);
    expect(captureFor(l, "/p/wt")).toMatchObject({ own: true, c: { dir: "/p/wt/atlas/.out" } });
    expect(captureFor(l, "/p/wt/packages/web")).toMatchObject({ own: true });
    expect(captureFor(l, "/p/wt-2")).toMatchObject({ own: false, c: { dir: "/p/app/atlas/.out" } });
    expect(captureFor(list([cap("/p/app", ".out", { error: "broken" })]), "/p/app")).toBeNull();
    expect(showBefore(l, cap("/p/wt"))).toBe("/p/app/atlas/.out");
    const s = { what: "Start" } as AtlasShow;
    expect(shownText(l, captureFor(l, "/p/wt-2")!, s)).toContain("your checkout has none of its own");
    expect(shownText(l, { c: cap("/p/wt", ".out", { commit: "fff0000", behind: 2 }), own: true }, s)).toContain("2 commits since");
    expect(shownText(l, captureFor(l, "/p/wt")!, s)).toContain("has not been opened");
  });
  it("takes the nearest checkout when one lies inside another, and the folder as the backend spells it", () => {
    const l: AtlasList = {
      checkouts: ["/r/packages/web", "/r/.claude/worktrees/x/packages/web"].map((path, i) => ({ path, branch: "b", isMain: !i, head: null, config: true })),
      captures: [cap("/r/packages/web"), cap("/r/.claude/worktrees/x/packages/web")],
    };
    expect(captureFor(l, "/r/.claude/worktrees/x")).toMatchObject({ own: true, c: { checkout: "/r/.claude/worktrees/x/packages/web" } });
    expect(captureFor(l, "/r")).toMatchObject({ own: true, c: { checkout: "/r/packages/web" } });
    const nested: AtlasList = { checkouts: ["/r", "/r/.claude/worktrees/x"].map((path, i) => ({ path, branch: "b", isMain: !i, head: null, config: true })), captures: [cap("/r")] };
    expect(captureFor(nested, "/r/.claude/worktrees/x")).toMatchObject({ own: false, c: { checkout: "/r" } });
    expect(captureFor({ ...nested, at: "/r" }, "/link")).toMatchObject({ own: true });
  });
  // The agent writes the note, and esc() leaves a quote alone.
  it("cannot leave a tooltip in the sidebar", () => {
    expect(readFileSync(new URL("../src/sidebarview.ts", import.meta.url), "utf8")).not.toMatch(/="\$\{esc\(/);
  });
  it("keeps the newest few, and one row for each place", () => {
    const show = (hash: string, note = hash, before: string | null = null): AtlasShow => ({ note, dir: "d", checkout: "c", before, hash, what: "", seen: false });
    let all: AtlasShow[] = [];
    for (let i = 0; i < 12; i++) all = withShow(all, show(`#${i}`));
    expect(all).toHaveLength(SHOWS_MAX);
    all = withShow(all, show("#9", "again"));
    expect(all[0].note).toBe("again");
    expect(all.filter((x) => x.hash === "#9")).toHaveLength(1);
    expect(withShow(all, show("#9", "since main", "m")).filter((x) => x.hash === "#9")).toHaveLength(2);
  });
});
