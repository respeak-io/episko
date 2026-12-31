import { describe, expect, it } from "vitest";
import {
  CARDS, cardFolded, cardShown, everyFolded, FOLDABLE, foldEvery, inspCardsJson, inspMenuSpec, parseInspCards, planWindow,
  toggleCardFold, toggleCardShown, type InspCards, type ViewGroup,
} from "../src/inspcards";
import { FOOT_SEGS, footMenuSpec, FRESH_FOOT } from "../src/footprefs";
import type { Todo } from "../src/types";

const none: InspCards = { hidden: [], folded: [] };
const items = (g: ViewGroup[]) => g.flatMap((x) => x.items);

describe("cc-insp-cards: the store and its repair", () => {
  it("shows every card, open, on a first run", () => {
    expect(parseInspCards(null, true)).toEqual(none);
  });
  it("carries a switched-off Your questions over from cc-outline, once", () => {
    expect(parseInspCards(null, false)).toEqual({ hidden: ["questions"], folded: [] });
    // Once the key exists it decides, whatever cc-outline still says.
    expect(parseInspCards({ hidden: [], folded: [] }, false)).toEqual(none);
  });
  it("reads back what it wrote", () => {
    const p: InspCards = { hidden: ["procs", "branch"], folded: ["context"] };
    expect(parseInspCards(JSON.parse(inspCardsJson(p)), true)).toEqual(p);
  });
  it("drops an unknown id, a duplicate and a fold on a card that cannot fold", () => {
    expect(parseInspCards({ hidden: ["procs", "status", "procs", 3], folded: ["branch", "plan", "nope"] }, true))
      .toEqual({ hidden: ["procs"], folded: ["plan"] });
  });
  it("survives a stored shape that is not lists", () => {
    expect(parseInspCards({ hidden: "procs", folded: null }, true)).toEqual(none);
  });
});

describe("hiding and folding", () => {
  it("toggles one card and leaves the rest", () => {
    const p = toggleCardShown(none, "plan");
    expect(cardShown(p, "plan")).toBe(false);
    expect(cardShown(p, "procs")).toBe(true);
    expect(cardShown(toggleCardShown(p, "plan"), "plan")).toBe(true);
  });
  it("never folds the branch card, which has no title", () => {
    expect(toggleCardFold(none, "branch")).toBe(none);
    expect(FOLDABLE).not.toContain("branch");
  });
  it("folds every card and says so only when each one that shows is folded", () => {
    expect(everyFolded(none)).toBe(false);
    const all = foldEvery(none, true);
    expect(FOLDABLE.every((id) => cardFolded(all, id))).toBe(true);
    expect(everyFolded(all)).toBe(true);
    // A hidden card has no say in it.
    expect(everyFolded({ hidden: ["plan"], folded: ["procs", "questions", "context"] })).toBe(true);
    expect(foldEvery(all, false).folded).toEqual([]);
  });
});

describe("the Inspector shows menu", () => {
  it("holds only view toggles: never a number, a choice or a behaviour switch", () => {
    for (const sel of [false, true]) {
      for (const p of [none, foldEvery(none, true)]) {
        for (const it of items(inspMenuSpec(p, sel))) expect(["copy", "show", "fold", "open"]).toContain(it.kind);
      }
    }
  });
  it("leads with Copy only when text is selected", () => {
    expect(items(inspMenuSpec(none, true))[0].id).toBe("copy");
    expect(items(inspMenuSpec(none, false)).some((i) => i.id === "copy")).toBe(false);
  });
  it("lists every card once, ticked by what shows", () => {
    const shows = items(inspMenuSpec({ hidden: ["procs"], folded: [] }, false)).filter((i) => i.kind === "show");
    expect(shows.map((i) => i.id)).toEqual(CARDS.map((c) => `show:${c.id}`));
    expect(shows.find((i) => i.id === "show:procs")?.checked).toBe(false);
    expect(shows.filter((i) => i.checked).length).toBe(CARDS.length - 1);
  });
  it("offers to unfold once everything is folded, and ends at Settings", () => {
    expect(items(inspMenuSpec(none, false)).map((i) => i.id).slice(-2)).toEqual(["fold", "settings"]);
    expect(items(inspMenuSpec(foldEvery(none, true), false)).map((i) => i.id).slice(-2)).toEqual(["unfold", "settings"]);
  });
});

describe("the Status bar shows menu", () => {
  it("has one checkbox per segment, then Settings, and nothing else", () => {
    const all = items(footMenuSpec({ hidden: ["io"] }));
    expect(all.filter((i) => i.kind === "show").map((i) => i.id)).toEqual(FOOT_SEGS.map((s) => `show:${s.id}`));
    expect(all.find((i) => i.id === "show:io")?.checked).toBe(false);
    expect(all[all.length - 1]).toMatchObject({ id: "settings", kind: "open" });
    for (const it of all) expect(["show", "open"]).toContain(it.kind);
  });
  it("seeds a fresh install from segments that exist", () => {
    const ids = new Set(FOOT_SEGS.map((s) => s.id));
    expect(FRESH_FOOT.hidden.every((id) => ids.has(id))).toBe(true);
    expect(FRESH_FOOT.hidden).not.toContain("limits");
    expect(FRESH_FOOT.hidden).not.toContain("cost");
  });
});

describe("the plan's window", () => {
  const t = (status: string, n: number): Todo => ({ content: `step ${n}`, status });
  const plan = (s: string) => [...s].map((c, i) => t(c === "x" ? "completed" : c === ">" ? "in_progress" : "pending", i));

  it("folds the done steps into one line and shows the live one and three after it", () => {
    const w = planWindow(plan("xx>....."), false);
    expect(w.done).toBe(2);
    expect(w.rows.map((r) => r.content)).toEqual(["step 2", "step 3", "step 4", "step 5"]);
    expect(w.more).toBe(2);
    expect(w.windowed).toBe(true);
  });
  it("reaches a live step past the fifth row, which slice(0, 5) never showed", () => {
    const w = planWindow(plan("xxxxxx>."), false);
    expect(w.rows[0]).toEqual(t("in_progress", 6));
  });
  it("anchors on the first open step when nothing is in progress", () => {
    expect(planWindow(plan("xx.."), false).rows.map((r) => r.content)).toEqual(["step 2", "step 3"]);
  });
  it("keeps an earlier step that is not done instead of counting it", () => {
    const todos = [t("pending", 0), t("completed", 1), t("in_progress", 2)];
    const w = planWindow(todos, false);
    expect(w.done).toBe(1);
    expect(w.rows.map((r) => r.content)).toEqual(["step 0", "step 2"]);
  });
  it("shows everything when asked, and a short plan needs no window", () => {
    expect(planWindow(plan("xx>....."), true)).toMatchObject({ done: 0, more: 0, windowed: true });
    expect(planWindow(plan("xx>....."), true).rows.length).toBe(8);
    expect(planWindow(plan(">.."), false)).toMatchObject({ done: 0, more: 0, windowed: false });
  });
  it("says a finished plan as done steps", () => {
    expect(planWindow(plan("xxx"), false)).toMatchObject({ done: 3, rows: [], more: 0, windowed: true });
  });
});
