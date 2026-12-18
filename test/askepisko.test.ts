import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  allowedTargets, ASK_SCHEMA, askPrompt, CMD_WORDS, fleetPrefill, isView, MODEL_SETTING, POINTS, readAnswer, RUN_OK, targetLine, VIEWS,
  type SetRow,
} from "../src/askepisko";
import type { Chunk, Hit } from "../src/askindex";

const HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const PALUI = readFileSync(new URL("../src/palui.ts", import.meta.url), "utf8");
const SETTINGS = readFileSync(new URL("../src/settings.ts", import.meta.url), "utf8");
const PAL_KEYS = [...PALUI.matchAll(/\{ key: "(cmd:\w+)"/g)].map((m) => m[1]);

// The shapes tour.test.ts accepts, for the same reason: a selector is a join with index.html.
function inHtml(sel: string): boolean {
  let m: RegExpExecArray | null;
  if ((m = /^#([A-Za-z0-9_-]+)$/.exec(sel))) return HTML.includes(`id="${m[1]}"`);
  throw new Error(`point target "${sel}" is not an #id; teach inHtml() the shape`);
}

const chunk = (id: string, o: Partial<Chunk> = {}): Chunk => ({ id, kind: "doc", title: id, where: `Docs · ${id}`, text: `About ${id}.`, weight: 1, ...o });
const hit = (c: Chunk, score = 1): Hit => ({ chunk: c, score });
const SET = chunk("setting:launching/spawn:on", { kind: "setting", title: "Let agents start sessions of their own", where: "Settings › Launching", target: "setting:launching/spawn:on" });
const HITS = [hit(chunk("doc:docs/mcp.md#fleet")), hit(SET)];
const CMDS = [{ key: "cmd:fleetagent", label: "Fleet agent" }, { key: "cmd:add", label: "Add a project folder…" }];
const SOUND = chunk("setting:attention/sound", { kind: "setting", title: "Sounds", where: "Settings › Attention", target: "setting:attention/sound" });
const SETS: SetRow[] = [
  { key: "sound", tab: "attention", row: "sound", label: "Sounds", tabLabel: "Attention", values: [{ value: "on", label: "On" }, { value: "off", label: "Off" }], current: "on" },
  { key: "sort", tab: "sidebar", row: "sort", label: "Sort", tabLabel: "Sidebar", values: [{ value: "manual", label: "Manual" }, { value: "active", label: "Active" }], current: "manual" },
];
const TARGETS = allowedTargets([...HITS, hit(SOUND)], CMDS, [{ id: "s1", label: "episko · fix" }], SETS);

describe("every target an answer may offer exists", () => {
  it("lights only controls index.html always has", () => {
    expect(POINTS.filter((p) => !inHtml(p.sel)).map((p) => p.id)).toEqual([]);
    expect(new Set(POINTS.map((p) => p.id)).size).toBe(POINTS.length);
  });
  it("runs only commands palui.ts declares", () => {
    expect(RUN_OK.filter((k) => !PAL_KEYS.includes(k))).toEqual([]);
    expect(Object.keys(CMD_WORDS).filter((k) => !PAL_KEYS.includes(k))).toEqual([]);
  });
  it("opens only views palui.ts runs", () => {
    for (const v of Object.keys(VIEWS)) expect(PALUI).toContain(`"${v}": () =>`);
  });
  it("never runs a command that adds, closes, types or changes a setting", () => {
    for (const k of ["cmd:add", "cmd:term", "cmd:termother", "cmd:sort"]) expect(RUN_OK as readonly string[]).not.toContain(k);
  });
  it("offers Open on a spotlight only where a click opens something", () => {
    for (const id of ["caffeinate", "projects", "new-session", "run"]) expect(POINTS.find((p) => p.id === id)?.open).toBeUndefined();
  });
  it("sends the no-answer page to a Settings tab and row that exist", () => {
    // A tab is declared `id: "<tab>", label:`; its rows run until the next tab's declaration.
    const at = SETTINGS.indexOf(`id: "${MODEL_SETTING.tab}", label:`);
    expect(at).toBeGreaterThan(-1);
    const next = SETTINGS.slice(at + 1).search(/\bid: "\w+", label: "/);
    const tab = SETTINGS.slice(at, next < 0 ? undefined : at + 1 + next);
    expect(tab).toMatch(new RegExp(`\\b(set|id): "${MODEL_SETTING.row}"`));
    expect(PALUI).toContain("host.openSettings(MODEL_SETTING.tab, MODEL_SETTING.row)");
  });
});

describe("allowedTargets", () => {
  it("lists the points, the views, this question's setting rows, sessions and the harmless commands", () => {
    expect(TARGETS).toContainEqual({ kind: "point", target: "search", label: "Ask Episko or search" });
    expect(TARGETS).toContainEqual({ kind: "open", target: "view:fleet", label: VIEWS["view:fleet"] });
    expect(TARGETS).toContainEqual({ kind: "open", target: "setting:launching/spawn:on", label: "Settings › Launching › Let agents start sessions of their own" });
    expect(TARGETS).toContainEqual({ kind: "open", target: "session:s1", label: "episko · fix" });
    expect(TARGETS).toContainEqual({ kind: "run", target: "cmd:fleetagent", label: "Fleet agent" });
    expect(TARGETS.some((t) => t.target === "cmd:add")).toBe(false);
  });
  it("offers a change only for this question's setting rows, and only to another value", () => {
    const sets = TARGETS.filter((t) => t.kind === "set");
    expect(sets).toEqual([{ kind: "set", target: "sound", value: "off", label: "Settings › Attention › Sounds → Off" }]);
    expect(allowedTargets(HITS, CMDS, [], SETS).some((t) => t.kind === "set")).toBe(false);
  });
  it("knows a view by its id", () => {
    expect(isView("view:usage")).toBe(true);
    expect(isView("setting:x/y")).toBe(false);
  });
});

describe("readAnswer", () => {
  it("keeps an answer whose offers are on the list", () => {
    const a = readAnswer({
      answer: "It is the Fleet agent.",
      offers: [{ kind: "point", target: "search", label: "Show me" }, { kind: "open", target: "setting:launching/spawn:on", label: "Open it" }],
      sources: ["doc:docs/mcp.md#fleet"],
    }, TARGETS, HITS)!;
    expect(a.answer).toBe("It is the Fleet agent.");
    expect(a.offers.map((o) => o.target)).toEqual(["search", "setting:launching/spawn:on"]);
    expect(a.sources.map((c) => c.id)).toEqual(["doc:docs/mcp.md#fleet"]);
  });
  it("drops an offer off the list, of the wrong kind, repeated, or past three", () => {
    const a = readAnswer({
      answer: "x",
      offers: [
        { kind: "run", target: "cmd:add", label: "add" },
        { kind: "run", target: "search", label: "wrong kind" },
        { kind: "open", target: "setting:privacy/priv:reset", label: "not asked about" },
        { kind: "open", target: "session:nope", label: "gone" },
        { kind: "point", target: "search", label: "a" }, { kind: "point", target: "search", label: "again" },
        { kind: "point", target: "run", label: "b" }, { kind: "open", target: "view:usage", label: "c" },
        { kind: "open", target: "view:fleet", label: "d" },
      ],
      sources: [],
    }, TARGETS, HITS)!;
    expect(a.offers.map((o) => o.label)).toEqual(["a", "b", "c"]);
  });
  it("keeps a set offer only with a value on the list, and carries the value", () => {
    const a = readAnswer({
      answer: "x",
      offers: [
        { kind: "set", target: "sound", value: "loud", label: "bad value" },
        { kind: "set", target: "sound", label: "no value" },
        { kind: "set", target: "sort", value: "active", label: "not asked about" },
        { kind: "set", target: "agenttools", value: "on", label: "not on the list" },
        { kind: "set", target: "sound", value: "off", label: "Töne aus" },
        { kind: "set", target: "sound", value: "off", label: "again" },
      ],
      sources: [],
    }, TARGETS, HITS)!;
    expect(a.offers).toEqual([{ kind: "set", target: "sound", value: "off", label: "Töne aus" }]);
  });
  it("ignores the empty value the schema makes every offer carry", () => {
    const a = readAnswer({ answer: "x", offers: [{ kind: "point", target: "search", value: "", label: "a" }, { kind: "set", target: "sound", value: "", label: "b" }], sources: [] }, TARGETS, HITS)!;
    expect(a.offers).toEqual([{ kind: "point", target: "search", label: "a" }]);
  });
  it("gives no other offer a value", () => {
    const a = readAnswer({ answer: "x", offers: [{ kind: "point", target: "search", value: "x", label: "a" }], sources: [] }, TARGETS, HITS)!;
    expect(a.offers).toEqual([{ kind: "point", target: "search", label: "a" }]);
  });
  it("labels an offer with the target's own name when the model gave none", () => {
    const a = readAnswer({ answer: "x", offers: [{ kind: "run", target: "cmd:fleetagent", label: "" }], sources: [] }, TARGETS, HITS)!;
    expect(a.offers[0].label).toBe("Fleet agent");
  });
  it("takes only sources that were hits", () => {
    const a = readAnswer({ answer: "x", offers: [], sources: ["doc:made-up", "setting:launching/spawn:on", 3] }, TARGETS, HITS)!;
    expect(a.sources.map((c) => c.id)).toEqual(["setting:launching/spawn:on"]);
  });
  it("reads no answer from nothing, a non-object or an empty answer", () => {
    expect(readAnswer(null, TARGETS, HITS)).toBeNull();
    expect(readAnswer("text", TARGETS, HITS)).toBeNull();
    expect(readAnswer({ answer: "  ", offers: [] }, TARGETS, HITS)).toBeNull();
    expect(readAnswer({ answer: "ok" }, TARGETS, HITS)).toEqual({ answer: "ok", offers: [], sources: [] });
  });
});

describe("askPrompt", () => {
  it("holds the question, the excerpts by id and every allowed target", () => {
    const p = askPrompt("main agent for worktrees?", HITS, TARGETS);
    expect(p).toContain("QUESTION: main agent for worktrees?");
    expect(p).toContain("[doc:docs/mcp.md#fleet] Docs · doc:docs/mcp.md#fleet");
    for (const t of TARGETS) expect(p).toContain(targetLine(t));
    expect(p).toContain("set sound off : Settings › Attention › Sounds → Off");
  });
  it("keeps the excerpts inside the budget", () => {
    const big = Array.from({ length: 10 }, (_, i) => hit(chunk(`doc:${i}`, { text: `${"word ".repeat(400)}\n\n`.repeat(5) })));
    const p = askPrompt("word", big, [], undefined, 3000);
    const excerpts = p.slice(p.indexOf("EXCERPTS:"), p.indexOf("ALLOWED TARGETS:"));
    expect(excerpts.length).toBeLessThan(3600);
  });
  it("carries the earlier turn of a follow-up", () => {
    expect(askPrompt("and then?", [], [], { q: "first", a: "answer" })).toContain("EARLIER ANSWER: answer");
  });
});

describe("ASK_SCHEMA", () => {
  it("fits episko_ask's 4,000-byte cap and limits offers to three", () => {
    expect(JSON.stringify(ASK_SCHEMA).length).toBeLessThan(4000);
    expect(ASK_SCHEMA.properties.offers.maxItems).toBe(3);
  });
  it("lets an offer change a setting, with a value", () => {
    const item = ASK_SCHEMA.properties.offers.items;
    expect(item.properties.kind.enum).toEqual(["open", "point", "run", "set"]);
    expect(item.properties.value).toEqual({ type: "string" });
  });
  it("requires every offer property, as OpenAI's strict mode does", () => {
    const item = ASK_SCHEMA.properties.offers.items;
    expect([...item.required].sort()).toEqual(Object.keys(item.properties).sort());
  });
});

describe("fleetPrefill", () => {
  it("is one line, so typing it presses no Enter", () => {
    const t = fleetPrefill({ q: "where\nis it", a: "here.\n\nAnd there." });
    expect(t).not.toMatch(/[\r\n]/);
    expect(t).toContain('"where is it"');
  });
});
