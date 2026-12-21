import { describe, expect, it } from "vitest";
import { clampRunLimit, RunLine, takesPlace } from "../src/runline";

const line = (limit: number) => {
  const o = { limit, done: new Set<string>() };
  return { o, l: new RunLine(() => o.limit, (p) => !o.done.has(p)) };
};
const start = (l: RunLine, name: string) => { const t = l.enter(name); if (l.admit(t)) t.pane = name; return t; };

describe("the line unattended runs wait in", () => {
  it("starts as many as the limit allows and the next one when a pane is done", () => {
    const { o, l } = line(2);
    start(l, "a"); start(l, "b");
    const c = start(l, "c");
    expect(c.pane).toBeNull();
    expect(l.running().map((t) => t.label)).toEqual(["a", "b"]);
    o.done.add("a");
    expect(l.admit(c)).toBe(true);
  });

  it("is first come, first served: a later run never overtakes a waiting one", () => {
    const { o, l } = line(1);
    start(l, "a");
    const b = l.enter("b"), c = l.enter("c");
    expect([l.ahead(b), l.ahead(c)]).toEqual([0, 1]);
    o.done.add("a");
    expect(l.admit(c)).toBe(false);
    expect(l.admit(b)).toBe(true);
    expect(l.admit(c)).toBe(false);
  });

  it("holds a place from the claim, before there is a pane, or two starts at once both get in", () => {
    const { l } = line(1);
    expect(l.admit(l.enter("a"))).toBe(true);
    expect(l.admit(l.enter("b"))).toBe(false);
  });

  it("frees the place of a run that never started or whose session closed", () => {
    const { l } = line(1);
    const a = l.enter("a"), b = l.enter("b"), c = l.enter("c");
    l.admit(a);
    l.leave(a); l.leave(b);
    expect(l.admit(c)).toBe(true);
    expect(l.admit(b), "one that left never starts").toBe(false);
  });

  it("reads the limit anew, so raising it or lifting it lets the waiting ones go", () => {
    const { o, l } = line(1);
    start(l, "a");
    const b = l.enter("b"), c = l.enter("c");
    expect(l.admit(b)).toBe(false);
    o.limit = 0;
    expect(l.admit(c)).toBe(true);
    expect(l.admit(b)).toBe(true);
  });
});

describe("which pane still takes a place", () => {
  const now = 1_000_000_000, run = (min: number, exitCode: number | null = null) => ({ exitCode, startedAt: now - min * 60_000 });
  it("counts a run until it exits or its pane is closed", () => {
    expect(takesPlace(run(1), false, now)).toBe(true);
    expect(takesPlace(run(120), false, now), "a long build is still a build").toBe(true);
    expect(takesPlace(run(1, 1), false, now)).toBe(false);
    expect(takesPlace(undefined, false, now)).toBe(false);
  });
  it("lets go of a server its task never called one, but not of tests that open a port", () => {
    expect(takesPlace(run(3), true, now)).toBe(true);
    expect(takesPlace(run(11), true, now)).toBe(false);
  });
});

it("reads a stored limit as one it offers, else as none", () => {
  expect([4, 0, 5, "4", null, -1].map(clampRunLimit)).toEqual([4, 0, 0, 0, 0, 0]);
});

