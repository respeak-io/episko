import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { store } from "./localstorage"; // must precede the subject import
import {
  askLeads, askOnEnter, bumpFrec, defaultSel, forgetFrec, frecency, frecScore, fuzzy, goodMatch, homeRows, parsePal, scoreItem, startRows, stepSel,
  type Box, type PalItem,
} from "../src/palette";
import { ASK_WORDS } from "../src/askepisko";

const NOW_MS = 1800000000000; // 2027-01-15T08:00:00Z
const DAY = 86400000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  for (const k of Object.keys(frecency)) delete frecency[k];
  store.clear();
});
afterEach(() => { vi.useRealTimers(); });

const item = (o: Partial<PalItem> = {}): PalItem =>
  ({ kind: "command", key: "k", label: "Label", labelHtml: "Label", run: () => {}, ...o });
// Scores are a weighted sum; comparing two candidates is what the palette actually
// does, so most assertions here are relative rather than magic numbers.
const score = (text: string, q: string) => fuzzy(text, q)!.score;

describe("fuzzy — subsequence matching", () => {
  it("matches characters in order, not necessarily adjacent", () => {
    expect(fuzzy("Respeak", "rsp")).not.toBeNull();
    expect(fuzzy("Respeak", "per")).toBeNull(); // no r left after the p — order is not optional
  });
  it("is case-insensitive both ways", () => {
    expect(fuzzy("Respeak", "RESP")).not.toBeNull();
    expect(fuzzy("RESPEAK", "resp")).not.toBeNull();
  });
  it("returns a zero-score pass-through for an empty query", () => {
    // The unfiltered palette: everything matches, nothing is highlighted, and the
    // caller's own ordering survives because every score is identical.
    expect(fuzzy("anything", "")).toEqual({ score: 0, html: "anything" });
  });
  it("still escapes on that pass — an empty query is not a raw-HTML shortcut", () => {
    expect(fuzzy("a<b&c", "")).toEqual({ score: 0, html: "a&lt;b&amp;c" });
  });
  it("rejects a query with a character the text hasn't got", () => {
    expect(fuzzy("Respeak", "resz")).toBeNull();
  });
  it("consumes each match, so a repeated letter needs a repeat in the text", () => {
    expect(fuzzy("aba", "aa")).not.toBeNull();
    expect(fuzzy("ab", "aa")).toBeNull();
  });
});

describe("fuzzy — the highlight it hands to the palette", () => {
  it("wraps every matched character and leaves the rest alone", () => {
    expect(fuzzy("abc", "ac")!.html).toBe(`<b class="hit">a</b>b<b class="hit">c</b>`);
  });
  it("escapes the text it wraps, matched characters included", () => {
    // The result goes straight into innerHTML, so a project called "a<b" must not
    // become a tag.
    expect(fuzzy("a<b&c", "a<")!.html)
      .toBe(`<b class="hit">a</b><b class="hit">&lt;</b>b&amp;c`);
  });
  it("preserves the original casing in the output", () => {
    expect(fuzzy("Respeak", "resp")!.html).toContain(`<b class="hit">R</b>`);
  });
});

describe("fuzzy — what makes one match better than another", () => {
  it("rewards a contiguous run over a scattered one", () => {
    expect(score("abc", "ab")).toBeGreaterThan(score("abc", "ac"));
  });
  it("lets contiguity outweigh starting earlier", () => {
    // Both texts match "ab" mid-string with no word-start bonus in play, so the run
    // is the only thing between them: "zzab" matches adjacently but starts a
    // character later than "zazb", and still wins. The bonus has to both grow along
    // a run and reset on a gap for this to hold.
    expect(score("zzab", "ab")).toBeGreaterThan(score("zazb", "ab"));
  });
  it("rewards a match at a word start", () => {
    expect(score("x b", "b")).toBeGreaterThan(score("xyb", "b"));
    expect(score("my-project", "p")).toBeGreaterThan(score("myproject", "p"));
  });
  it("counts the start of the string as a word start", () => {
    expect(score("bx", "b")).toBeGreaterThan(score("xb", "b"));
  });
  it("treats space, slash, dot, underscore, hyphen and · as word starts", () => {
    for (const sep of [" ", "/", ".", "_", "-", "·"]) {
      expect(score(`x${sep}b`, "b"), sep).toBeGreaterThan(score("xyb", "b"));
    }
  });
  it("mildly penalises a match found further along", () => {
    // Two matches that are otherwise identical: the earlier one wins.
    expect(score("b----------", "b")).toBeGreaterThan(score("----------b", "b"));
  });
  it("prefers the whole query landing early over a single late word start", () => {
    expect(score("respeak", "resp")).toBeGreaterThan(score("x-response", "resp"));
  });
});

// Both path separators, because a palette subtitle carries a *native* path
// (`tilde(p.path)` on a launch row). Treating only `/` as a word start meant no
// path segment was ever a word start on Windows, which did not merely lower the
// score — it inverted the ranking. Regression-guarded on both platforms below.
describe("fuzzy — path separators", () => {
  it("gives a segment start its word-start bonus after either separator", () => {
    expect(score("a/b", "b")).toBeGreaterThan(score("ayb", "b"));
    expect(score("a\\b", "b")).toBeGreaterThan(score("ayb", "b"));
  });
  it("scores a native path the same either way, bar the drive prefix's length", () => {
    // What is left between them is only the position penalty for starting one index
    // later: 4 matched characters × 0.02. A missing word-start bonus would cost 4.0,
    // fifty times more — which is what made the ranking invert.
    const gap = score("~/code/Respeak", "resp") - score("E:\\code\\Respeak", "resp");
    expect(gap).toBeCloseTo(0.08, 10);
  });
  it("ranks the exactly-named folder first on both platforms", () => {
    const exact = "Respeak", incidental = "x-response-log";
    expect(score(`~/code/${exact}`, "resp")).toBeGreaterThan(score(`~/code/${incidental}`, "resp"));
    expect(score(`E:\\code\\${exact}`, "resp")).toBeGreaterThan(score(`E:\\code\\${incidental}`, "resp"));
  });
});

describe("scoreItem — matching a row's label, then its subtitle", () => {
  it("returns the row with its highlight and score when the label matches", () => {
    const r = scoreItem(item({ label: "Launch Respeak" }), "resp")!;
    expect(r.labelHtml).toContain(`<b class="hit">R</b>`);
    expect(r.score).toBeGreaterThan(0);
  });
  it("falls back to the subtitle so a path or status still filters", () => {
    const r = scoreItem(item({ label: "Launch Respeak", sub: "~/code/respeak" }), "code")!;
    expect(r).not.toBeNull();
    expect(r.labelHtml).toBe("Launch Respeak"); // a sub match highlights nothing
  });
  it("ranks a subtitle match below an equivalent label match", () => {
    const viaLabel = scoreItem(item({ label: "code" }), "code")!;
    const viaSub = scoreItem(item({ label: "zzzz", sub: "code" }), "code")!;
    expect(viaSub.score).toBe(viaLabel.score! - 2);
  });
  it("returns null when neither matches", () => {
    expect(scoreItem(item({ label: "Launch Respeak", sub: "~/code" }), "zzz")).toBeNull();
  });
  it("keeps every other field of the row intact", () => {
    const run = () => {};
    const r = scoreItem(item({ kind: "launch", key: "launch:/p", label: "Launch p", glyph: "▶", run }), "p")!;
    expect(r).toMatchObject({ kind: "launch", key: "launch:/p", glyph: "▶", run });
  });
  it("passes everything through on an empty term, without consulting the subtitle", () => {
    const r = scoreItem(item({ label: "Anything", sub: "zzz" }), "")!;
    expect(r.score).toBe(0);
    expect(r.labelHtml).toBe("Anything");
  });
});

describe("homeRows — the opening page's few sessions", () => {
  it("puts what needs you first, then the latest within a rank, and stops at the limit", () => {
    const rows = [{ id: "old", rank: 4, at: 1 }, { id: "new", rank: 4, at: 9 }, { id: "open", rank: 2, at: 2 }, { id: "asks", rank: 0, at: 0 }];
    expect(homeRows(rows, 3).map((r) => r.id)).toEqual(["asks", "open", "new"]);
    expect(rows[0].id).toBe("old"); // the caller's array is left alone
  });
});

describe("stepSel — arrows over rows side by side", () => {
  // 0 the wide agent row · 1, 2 chips · 3, 4, 5 the left column · 6, 7 tiles · 8 a command under them
  const at = (x: number, y: number, w: number, h = 20): Box => ({ x, y, w, h });
  const page = [at(0, 0, 700), at(0, 30, 120), at(130, 30, 120), at(0, 80, 380), at(0, 104, 380), at(0, 128, 380), at(400, 80, 140), at(550, 80, 140), at(400, 128, 290)];
  it("goes down a column and stops at its end", () => {
    expect([0, 1, 3, 4, 5].map((i) => stepSel(page, i, "down"))).toEqual([1, 3, 4, 5, 5]);
  });
  it("goes up to the row above, past what does not sit over it", () => {
    expect([8, 7, 4, 3].map((i) => stepSel(page, i, "up"))).toEqual([6, 0, 3, 1]);
    expect(stepSel(page, 0, "up")).toBe(0);
  });
  it("crosses to the nearest row beside it and back", () => {
    expect([1, 3, 6, 5].map((i) => stepSel(page, i, "right"))).toEqual([2, 6, 7, 8]);
    expect([7, 6, 8].map((i) => stepSel(page, i, "left"))).toEqual([6, 3, 5]);
    expect(stepSel(page, 7, "right")).toBe(7);
  });
  it("starts over when the selection is gone", () => {
    expect(stepSel(page, 99, "down")).toBe(0);
  });
});

describe("parsePal — the prefixes that scope the search", () => {
  it("reads a bare query as searching everything", () => {
    expect(parsePal("respeak")).toEqual({ mode: "all", term: "respeak" });
  });
  it("scopes to commands with > or the ⟩ the palette renders", () => {
    expect(parsePal(">kill")).toEqual({ mode: "cmd", term: "kill" });
    expect(parsePal("⟩kill")).toEqual({ mode: "cmd", term: "kill" });
  });
  it("scopes to sessions with @ and to state with /", () => {
    expect(parsePal("@epi")).toEqual({ mode: "sess", term: "epi" });
    expect(parsePal("/done")).toEqual({ mode: "filter", term: "done" });
  });
  it("ignores leading whitespace before the sigil", () => {
    expect(parsePal("   >kill")).toEqual({ mode: "cmd", term: "kill" });
  });
  it("trims the term, so a sigil alone opens the whole scope", () => {
    expect(parsePal("> kill ")).toEqual({ mode: "cmd", term: "kill" });
    expect(parsePal(">")).toEqual({ mode: "cmd", term: "" });
    expect(parsePal("")).toEqual({ mode: "all", term: "" });
    expect(parsePal("   ")).toEqual({ mode: "all", term: "" });
  });
  it("only reads a sigil at the front", () => {
    expect(parsePal("a>b")).toEqual({ mode: "all", term: "a>b" });
    expect(parsePal("why?")).toEqual({ mode: "all", term: "why?" });
  });
  it("asks Episko with ?", () => {
    expect(parsePal("? where is the fleet agent")).toEqual({ mode: "ask", term: "where is the fleet agent" });
    expect(parsePal("?")).toEqual({ mode: "ask", term: "" });
  });
});

describe("askLeads — where the Ask Episko row goes", () => {
  const best = (label: string, term: string) => fuzzy(label, term)?.score ?? null;
  it("trails a setting's name, so ⌘K with it still offers the setting first (RELEASE.md)", () => {
    expect(askLeads("theme", best("Theme", "theme"), ASK_WORDS)).toBe(false);
    expect(askLeads("let agents", best("Let agents start sessions of their own", "let agents"), ASK_WORDS)).toBe(false);
  });
  it("leads a question of three words or more, matched or not", () => {
    const t = "main agent for worktrees";
    expect(askLeads(t, best("Let agents start sessions of their own", t), ASK_WORDS)).toBe(true);
  });
  it("leads when nothing matched, or nothing matched well", () => {
    expect(askLeads("worktree", null, ASK_WORDS)).toBe(true);
    expect(askLeads("ure", best("Reveal the current folder", "ure"), ASK_WORDS)).toBe(true);
  });
  it("counts a run inside a word as a good match and scattered letters as none", () => {
    expect(goodMatch(best("Toggle the inspector", "insp")!, "insp")).toBe(true);
    expect(goodMatch(best("xaxbxcxd", "abcd") ?? 0, "abcd")).toBe(false);
  });
});

describe("askOnEnter: whether Enter asks", () => {
  const best = (label: string, term: string) => fuzzy(label, term)?.score ?? null;
  it("does when nothing matched, one word or many", () => {
    expect(askOnEnter("qqxzv", null, ASK_WORDS)).toBe(true);
    expect(askOnEnter("wie räume ich auf", null, ASK_WORDS)).toBe(true);
  });
  it("does for a sentence that matched only as scattered letters", () => {
    const t = "is it on", weak = best("fish with salmon", t);
    expect(weak).not.toBeNull();
    expect(askOnEnter(t, weak, ASK_WORDS)).toBe(true);
  });
  it("leaves Enter on a match: a name typed out, or an abbreviation", () => {
    const label = "Let agents start sessions of their own";
    expect(askOnEnter("let agents start", best(label, "let agents start"), ASK_WORDS)).toBe(false);
    expect(goodMatch(best("Reveal the current folder", "ure")!, "ure")).toBe(false);
    expect(askOnEnter("ure", best("Reveal the current folder", "ure"), ASK_WORDS)).toBe(false);
  });
});

describe("frecency — recency × frequency, with a 30-day half-life", () => {
  it("scores an unknown key zero", () => {
    expect(frecScore("never-used")).toBe(0);
  });
  it("counts uses", () => {
    bumpFrec("cmd:kill");
    expect(frecScore("cmd:kill")).toBe(1);
    bumpFrec("cmd:kill");
    expect(frecScore("cmd:kill")).toBe(2);
  });
  it("halves the score every 30 days", () => {
    bumpFrec("cmd:kill");
    vi.setSystemTime(NOW_MS + 30 * DAY);
    expect(frecScore("cmd:kill")).toBeCloseTo(0.5, 10);
    vi.setSystemTime(NOW_MS + 60 * DAY);
    expect(frecScore("cmd:kill")).toBeCloseTo(0.25, 10);
  });
  it("lets recent use beat sheer volume", () => {
    // The whole point of frecency over a plain counter.
    bumpFrec("old"); bumpFrec("old"); bumpFrec("old"); bumpFrec("old");
    vi.setSystemTime(NOW_MS + 90 * DAY);
    bumpFrec("new");
    expect(frecScore("new")).toBeGreaterThan(frecScore("old"));
  });
  it("resets the decay clock on each use, rather than averaging", () => {
    bumpFrec("k");
    vi.setSystemTime(NOW_MS + 30 * DAY);
    bumpFrec("k");                       // n = 2, and the age goes back to zero
    expect(frecScore("k")).toBe(2);
  });

  it("never records a session key — sessions are transient, their ids are not reused", () => {
    bumpFrec("session:abc");
    expect(frecency["session:abc"]).toBeUndefined();
    expect(frecScore("session:abc")).toBe(0);
  });
  it("ignores an empty key", () => {
    bumpFrec("");
    expect(frecency).toEqual({});
  });
  it("persists, so the ranking survives a restart", () => {
    bumpFrec("cmd:kill");
    expect(JSON.parse(store.get("cc-frecency")!)).toEqual({ "cmd:kill": { n: 1, t: NOW_MS } });
  });
});

// The ✕ on a Run picker "recent" row. It drops the history rather than flagging the
// row hidden, so there is nothing to keep in sync and nothing that could resurrect
// a stale score later.
describe("forgetFrec — dropping one thing's history", () => {
  it("takes the key back to never-used", () => {
    bumpFrec("task:npm:dev"); bumpFrec("task:npm:dev");
    forgetFrec("task:npm:dev");
    expect(frecScore("task:npm:dev")).toBe(0);
    expect(frecency["task:npm:dev"]).toBeUndefined();
  });
  it("leaves every other key alone", () => {
    bumpFrec("task:npm:dev"); bumpFrec("task:npm:test");
    forgetFrec("task:npm:dev");
    expect(frecScore("task:npm:test")).toBe(1);
  });
  it("persists, so the row doesn't come back on the next launch", () => {
    bumpFrec("task:npm:dev"); bumpFrec("task:npm:test");
    forgetFrec("task:npm:dev");
    expect(JSON.parse(store.get("cc-frecency")!)).toEqual({ "task:npm:test": { n: 1, t: NOW_MS } });
  });
  it("is undone by using the thing again, from zero", () => {
    // The whole undo story: forgetting is not a tombstone, so a task you forget and
    // then run is simply a task used once.
    bumpFrec("task:npm:dev"); bumpFrec("task:npm:dev"); bumpFrec("task:npm:dev");
    forgetFrec("task:npm:dev");
    bumpFrec("task:npm:dev");
    expect(frecScore("task:npm:dev")).toBe(1);
  });
  it("ignores a key it has never seen, without writing", () => {
    forgetFrec("task:never");
    expect(frecency).toEqual({});
    expect(store.get("cc-frecency")).toBeUndefined();
  });
});

describe("startRows: typed text can start a session on it", () => {
  const run = () => {};
  it("offers one without a project, and one in the project on screen", () => {
    const rows = startRows("wie räume ich C auf?", "all", "episko", run);
    expect(rows.map((r) => [r.kind, r.label])).toEqual([
      ["new", "New session without project"], ["new", "New session in episko"],
    ]);
    expect(rows[0].sub).toContain("asks before every command");
    expect(rows[0].sub).toContain("“wie räume ich C auf?”");
    expect(rows[1].labelHtml).toBe("New session in <b>episko</b>");
  });
  it("offers only the one without a project when nothing on screen is a project", () => {
    expect(startRows("hallo", "all", null, run).map((r) => r.label)).toEqual(["New session without project"]);
  });
  it("needs free text: nothing for an empty term, a ? question or a prefix", () => {
    expect(startRows("", "all", "episko", run)).toEqual([]);
    for (const mode of ["ask", "cmd", "sess", "filter"] as const) expect(startRows("hallo", mode, "episko", run), mode).toEqual([]);
  });
  it("escapes the project's name in the label", () => {
    expect(startRows("x y", "all", "<b>", run)[1].labelHtml).toBe("New session in <b>&lt;b></b>");
  });
  it("runs with where it was asked to start", () => {
    const got: string[] = [];
    for (const r of startRows("x y", "all", "epi", (w) => got.push(w))) r.run();
    expect(got).toEqual(["loose", "here"]);
  });
});

describe("defaultSel: where Enter lands before you move", () => {
  const ask = item({ kind: "ask", label: "Ask" });
  const fresh = item({ kind: "new", label: "New session without project" });
  it("is the best match, past a leading ask row and never a new-session row", () => {
    expect(defaultSel([ask, item({ label: "Setting" }), fresh, fresh])).toBe(1);
    expect(defaultSel([item(), ask, fresh])).toBe(0);
  });
  it("is the ask row when it holds the lead, over a weak match or Add a project", () => {
    const none = item({ kind: "fallback", label: "Add a project folder…" });
    expect(defaultSel([{ ...ask, lead: true }, none, fresh, fresh])).toBe(0);
    expect(defaultSel([{ ...ask, lead: false }, item({ label: "Setting" }), fresh])).toBe(1);
  });
  it("skips a change waiting for Apply", () => {
    expect(defaultSel([item({ accent: true }), item({ label: "Open" })])).toBe(1);
  });
  it("asks when the ask row is all there is besides new-session rows", () => {
    expect(defaultSel([fresh, ask, fresh])).toBe(1);
    expect(defaultSel([ask])).toBe(0);
    expect(defaultSel([])).toBe(0);
  });
});
