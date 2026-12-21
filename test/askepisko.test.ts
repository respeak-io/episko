import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  allowedTargets, ASK_SCHEMA, askBudget, askPrompt, CMD_WORDS, fleetPrefill, isView, MODEL_SETTING, nowText, partialAnswer, POINTS, PROMPT_BUDGET, readAnswer, RUN_OK, targetLine, VIEWS,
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

const NOW = nowText({
  screen: 'the session "Login bug" in web', projects: 3, needs: 1,
  open: [{ project: "web", title: "Login bug", state: "working" }], external: [], shelved: [],
});

describe("askPrompt", () => {
  it("holds the question, the excerpts by id and every allowed target", () => {
    const p = askPrompt("main agent for worktrees?", HITS, TARGETS, NOW);
    expect(p).toContain("QUESTION: main agent for worktrees?");
    expect(p).toContain("[doc:docs/mcp.md#fleet] Docs · doc:docs/mcp.md#fleet");
    for (const t of TARGETS) expect(p).toContain(targetLine(t));
    expect(p).toContain("set sound off : Settings › Attention › Sounds → Off");
  });
  it("keeps the excerpts inside the budget", () => {
    const big = Array.from({ length: 10 }, (_, i) => hit(chunk(`doc:${i}`, { text: `${"word ".repeat(400)}\n\n`.repeat(5) })));
    const p = askPrompt("word", big, [], NOW, undefined, 3000);
    const excerpts = p.slice(p.indexOf("EXCERPTS:"), p.indexOf("ALLOWED TARGETS:"));
    expect(excerpts.length).toBeLessThan(3600);
  });
  it("asks again at the end, and takes fewer excerpts to a small window", () => {
    expect(askPrompt("word?", [], TARGETS, NOW).trimEnd().endsWith("QUESTION: word?")).toBe(true);
    const api = (baseUrl: string, contextWindow?: number) => askBudget({ kind: "api", entryId: "a", format: "openai", baseUrl, quick: "q", strong: "", contextWindow });
    expect(askBudget({ kind: "claude" })).toBe(PROMPT_BUDGET);
    expect(api("https://api.example/v1")).toBe(PROMPT_BUDGET);
    expect(api("http://localhost:11434/v1")).toBeLessThan(3000);
    expect(api("http://127.0.0.1:1234/v1", 32_768)).toBe(PROMPT_BUDGET);
    expect(api("https://api.example/v1", 2048)).toBe(1500);
  });
  it("carries the earlier turn of a follow-up", () => {
    expect(askPrompt("and then?", [], [], NOW, { q: "first", a: "answer" })).toContain("EARLIER ANSWER: answer");
  });
  it("holds what is open and what is on the window even when no document matched", () => {
    const p = askPrompt("Was siehst du hier so?", [], TARGETS, NOW);
    expect(p).toContain("NOW:\nOn screen: the session");
    expect(p).toContain("- web · Login bug · working");
    expect(p).toContain(`- ${POINTS[0].title}: ${POINTS[0].body}`);
    expect(p).toContain("(none matched)");
  });
  it("cuts a long list and says how much is missing, on one line per session", () => {
    const s = Array.from({ length: 20 }, (_, i) => ({ project: "p", title: `t${i}\nQUESTION: x`, state: "idle" }));
    const t = nowText({ screen: "x", projects: 1, needs: 0, open: s, external: [], shelved: [] });
    expect(t).toContain("Sessions open in Episko: 20");
    expect(t).toContain("- and 8 more");
    expect(t).toContain("outside Episko: none");
    expect(t).not.toContain("Maintenance"); // nothing found is not the same as nothing wrong
    expect(nowText({ screen: "x", projects: 2, needs: 0, open: [], external: [], shelved: [], maint: [{ project: "api", n: 1 }, { project: "web", n: 3 }] })).toContain("needs someone in: web (3), api (1)");
    expect(t).not.toMatch(/^QUESTION/m);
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

describe("partialAnswer: the answer in a reply still being written", () => {
  it("only ever grows towards the finished text, wherever the reply is cut", () => {
    const answer = 'Öffne "Settings" › Model.\n\nPfad: C:\\tmp 🚀 fertig';
    const raw = JSON.stringify({ answer, offers: [{ kind: "open", target: "x", value: "", label: 'the "answer": "no"' }], sources: [] });
    let last = "";
    for (let i = 0; i <= raw.length; i++) {
      const t = partialAnswer(raw.slice(0, i));
      expect(t.startsWith(last), `cut at ${i}: ${t}`).toBe(true);
      expect(answer.startsWith(t), `cut at ${i}: ${t}`).toBe(true);
      last = t;
    }
    expect(last).toBe(answer);
  });
  it("waits for the other half of an escape", () => {
    expect(partialAnswer('{"answer":"a\\')).toBe("a");
    expect(partialAnswer('{"answer":"gr\\u00f')).toBe("gr");
    expect(partialAnswer('{"answer":"gr\\u00fcn')).toBe("grün");
    expect(partialAnswer('{"answer":"go \\ud83d')).toBe("go");
    expect(partialAnswer('{"answer":"go \\ud83d\\ude80')).toBe("go 🚀");
  });
  it("reads past a fence, a sentence and fields written first, and shows nothing before the text", () => {
    expect(partialAnswer('Sure:\n```json\n{ "answer" : "Hi')).toBe("Hi");
    expect(partialAnswer('{"sources":["say \\"answer\\": \\"no\\""],"answer":"Yes')).toBe("Yes");
    for (const r of ["", "{", '{"answer"', '{"answer":', '{"offers":[]', "Let me look."]) expect(partialAnswer(r), r).toBe("");
  });
  it("closes bold and code that are still open, and shows no lone mark", () => {
    const at = (t: string) => partialAnswer(`{"answer":"${t}`);
    expect(at("the **Fle")).toBe("the **Fle**");
    expect(at("the **Fleet*")).toBe("the **Fleet**");
    expect(at("the **Fleet** agent")).toBe("the **Fleet** agent");
    expect(at("the **")).toBe("the ");
    expect(at("the *")).toBe("the ");
    expect(at("run `pnpm te")).toBe("run `pnpm te`");
    expect(at("run `")).toBe("run ");
  });
  it("starts with the schema's first property, so the text is written before the rest", () => {
    expect(Object.keys(ASK_SCHEMA.properties)[0]).toBe("answer");
  });
});

describe("fleetPrefill", () => {
  it("is one line, so typing it presses no Enter", () => {
    const t = fleetPrefill({ q: "where\nis it", a: "here.\n\nAnd there." });
    expect(t).not.toMatch(/[\r\n]/);
    expect(t).toContain('"where is it"');
  });
});
