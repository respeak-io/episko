import { describe, it, expect } from "vitest";
import {
  blockLabel, cleanPrompt, clampOutlinePrefs, clearsOutline, compactSummary, hitPattern, hitSnippet, huntFromTop, isEnvelope,
  lineHasPrompt, normLine, noteAnswer, notePrompt, OUTLINE_DEFAULTS, outlineItems, parseRelay, promptFlat, promptHits, promptKeys,
  promptLabel, promptParts, PROMPT_CAP, screenShift, searchTerms, seedPrompts,
} from "../src/outline";
import type { Prompt } from "../src/types";

const NOW = 1800000000000;

describe("a stored preference is narrowed, never trusted", () => {
  it("falls back to the defaults for junk", () => {
    expect(clampOutlinePrefs(null)).toEqual(OUTLINE_DEFAULTS);
    expect(clampOutlinePrefs({} as any)).toEqual(OUTLINE_DEFAULTS);
    expect(clampOutlinePrefs({ lines: 99 } as any).lines).toBe(OUTLINE_DEFAULTS.lines);
    expect(clampOutlinePrefs({ lines: "3" } as any).lines).toBe(3);
  });
  it("keeps both switches off once they are off", () => {
    expect(clampOutlinePrefs({ enabled: false, hover: false, lines: 1 }))
      .toEqual({ enabled: false, hover: false, lines: 1 });
  });
});

describe("a prompt is normalised before it is listed", () => {
  it("drops trailing blanks and collapses blank runs", () => {
    expect(cleanPrompt("  hi   \n\n\n\nthere \n ")).toBe("hi\n\nthere");
    expect(cleanPrompt("a\r\nb")).toBe("a\nb");
  });
  it("drops a turn Claude submitted for you, task notifications included", () => {
    // `UserPromptSubmit` fires for these exactly as if you had pressed Enter, and six of them
    // filled a pane's outline with <task-notification> where its questions should have been.
    const list: Prompt[] = [];
    expect(notePrompt(list, "<task-notification>\n<task-id>bm3pk5smg</task-id>", NOW)).toBeNull();
    expect(notePrompt(list, "<bash-input>curl -i localhost:3000</bash-input>", NOW)).toBeNull();
    expect(notePrompt(list, "[Image: source: C:/Users/x/1.png]", NOW)).toBeNull();
    expect(notePrompt(list, "[Image #1] why is it red?", NOW)).not.toBeNull();
    expect(list.map((p) => p.text)).toEqual(["[Image #1] why is it red?"]);
  });

  it("has nothing to say about a non-string or an empty one", () => {
    expect(cleanPrompt(undefined)).toBe("");
    expect(cleanPrompt(42)).toBe("");
    expect(cleanPrompt("   \n  ")).toBe("");
  });
  it("caps a pasted wall of text", () => {
    const out = cleanPrompt("x".repeat(9000));
    expect(out.length).toBe(4001);
    expect(out.endsWith("…")).toBe(true);
  });
  it("labels a prompt by its first non-blank line", () => {
    expect(promptLabel("\n\nfix the header\nand the footer")).toBe("fix the header");
    expect(promptLabel("y".repeat(300)).length).toBe(121);
  });
});

describe("notePrompt lists what you asked", () => {
  it("returns the entry so the caller can anchor it", () => {
    const list: Prompt[] = [];
    const p = notePrompt(list, "why is it red?", NOW);
    expect(p).toMatchObject({ text: "why is it red?", at: NOW });
    expect(list).toEqual([p]);
    expect(p!.id).toBeTruthy();
  });
  it("ignores a blank submit", () => {
    const list: Prompt[] = [];
    expect(notePrompt(list, "  ", NOW)).toBeNull();
    expect(list).toEqual([]);
  });
  it("ignores a background task reporting back, which submits itself like a keystroke", () => {
    const list: Prompt[] = [];
    expect(notePrompt(list, "<task-notification>\n<task-id>b36upupvd</task-id>\n<tool-use-id>x</tool-use-id>", NOW)).toBeNull();
    expect(list).toEqual([]);
  });
  it("collapses one message reported twice, but not the same question asked twice", () => {
    const list: Prompt[] = [];
    notePrompt(list, "run the tests", NOW);
    expect(notePrompt(list, "run the tests", NOW + 40)).toBeNull();
    expect(notePrompt(list, "run the tests", NOW + 60_000)).not.toBeNull();
    expect(list).toHaveLength(2);
  });
  it("mints an id per entry, so two identical prompts are two anchors", () => {
    const list: Prompt[] = [];
    const a = notePrompt(list, "go", NOW)!;
    const b = notePrompt(list, "go", NOW + 60_000)!;
    expect(a.id).not.toBe(b.id);
  });
  it("keeps the newest PROMPT_CAP and drops from the front", () => {
    const list: Prompt[] = [];
    for (let i = 0; i < PROMPT_CAP + 5; i++) notePrompt(list, `q${i}`, NOW + i * 60_000);
    expect(list).toHaveLength(PROMPT_CAP);
    expect(list[0].text).toBe("q5");
    expect(list[list.length - 1].text).toBe(`q${PROMPT_CAP + 4}`);
  });
});

describe("a resumed pane gets its questions back from the transcript", () => {
  const msg = (role: string, text: string, at?: string) => ({ role, text, at: at ?? null });

  it("keeps the user turns, in order, in front of what the pane already saw", () => {
    const list: Prompt[] = [];
    notePrompt(list, "asked after the resume", NOW);
    seedPrompts(list, [
      msg("user", "first question", "2026-09-03T10:15:00.000Z"),
      msg("assistant", "an answer nobody asked for"),
      msg("user", "second question"),
    ]);
    expect(list.map((p) => p.text))
      .toEqual(["first question", "second question", "asked after the resume"]);
    expect(list[0]).toMatchObject({ restored: true, at: Date.parse("2026-09-03T10:15:00.000Z") });
    expect(list[1]).toMatchObject({ restored: true, at: 0 }); // no timestamp, so no clock
    expect(list[2].restored).toBeUndefined();
  });

  it("refuses a second seeding rather than double the list", () => {
    const list: Prompt[] = [];
    expect(seedPrompts(list, [msg("user", "only once")])).toHaveLength(1);
    expect(seedPrompts(list, [msg("user", "only once")])).toEqual([]);
    expect(list).toHaveLength(1);
  });

  it("keeps a question genuinely asked twice", () => {
    const list: Prompt[] = [];
    seedPrompts(list, [msg("user", "continue"), msg("user", "continue")]);
    expect(list.map((p) => p.text)).toEqual(["continue", "continue"]);
  });

  it("drops the turns Claude writes as you, and only at the start of one", () => {
    expect(isEnvelope("<command-name>/model</command-name>")).toBe(true);
    expect(isEnvelope("<task-notification>\n<task-id>wai24prh6</task-id>")).toBe(true);
    expect(isEnvelope("Caveat: The messages below were generated by the user while…")).toBe(true);
    expect(isEnvelope("why does <system-reminder> show up in my prompt?")).toBe(false);
    const list: Prompt[] = [];
    seedPrompts(list, [
      msg("user", "<system-reminder>be nice</system-reminder>"),
      msg("user", "[Request interrupted by user]"),
      msg("user", "  "),
      msg("user", "a real question"),
    ]);
    expect(list.map((p) => p.text)).toEqual(["a real question"]);
  });

  it("stays inside the cap, dropping the oldest restored turns", () => {
    const list: Prompt[] = [];
    seedPrompts(list, Array.from({ length: PROMPT_CAP + 4 }, (_, i) => msg("user", `q${i}`)));
    expect(list).toHaveLength(PROMPT_CAP);
    expect(list[0].text).toBe("q4");
  });
});

describe("each question keeps the agent's closing answer", () => {
  it("files a Stop under the last question, and the latest word wins", () => {
    const list: Prompt[] = [];
    notePrompt(list, "first", NOW);
    notePrompt(list, "second", NOW + 5000);
    noteAnswer(list, "  done with the second\n\n", false);
    expect(list.map((p) => p.answer)).toEqual([undefined, "done with the second"]);
    noteAnswer(list, "and the tests passed too", false); // a background task's report-back, same question
    expect(list[1].answer).toBe("and the tests passed too");
  });

  it("files a queued prompt's Stop one entry back, since it ends the turn before", () => {
    const list: Prompt[] = [];
    notePrompt(list, "the running one", NOW);
    notePrompt(list, "typed while it ran", NOW + 5000);
    noteAnswer(list, "answer to the running one", true);
    expect(list[0].answer).toBe("answer to the running one");
    expect(list[1].answer).toBeUndefined();
  });

  it("ignores an empty answer, a non-string and an empty list", () => {
    const list: Prompt[] = [];
    expect(noteAnswer(list, "orphan", false)).toBeNull();
    notePrompt(list, "q", NOW);
    expect(noteAnswer(list, "   ", false)).toBeNull();
    expect(noteAnswer(list, undefined, false)).toBeNull();
    expect(list[0].answer).toBeUndefined();
  });

  it("restores answers from the transcript, an envelope's reply landing on the question before it", () => {
    const list: Prompt[] = [];
    const msg = (role: string, text: string) => ({ role, text, at: null });
    seedPrompts(list, [
      msg("assistant", "a greeting before anything was asked"),
      msg("user", "q1"), msg("assistant", "a1"),
      msg("user", "<task-notification>done</task-notification>"), msg("assistant", "a1, after the task"),
      msg("user", "q2"),
    ]);
    expect(list.map((p) => [p.text, p.answer])).toEqual([["q1", "a1, after the task"], ["q2", undefined]]);
  });
});

describe("only /clear starts a new outline", () => {
  it("keeps the list through a compact or a resume", () => {
    expect(clearsOutline("clear")).toBe(true);
    expect(clearsOutline("compact")).toBe(false);
    expect(clearsOutline("resume")).toBe(false);
    expect(clearsOutline("startup")).toBe(false);
    expect(clearsOutline(undefined)).toBe(false);
  });
});

describe("finding the question in the scrollback", () => {
  const hit = (row: string, text: string) =>
    promptKeys(text).some((k) => lineHasPrompt(normLine(row), k));

  it("reads a row without the REPL's own marker or padding", () => {
    expect(normLine("> fix   the header   ")).toBe("fix the header");
    expect(normLine("│ ┃ still the header")).toBe("still the header");
  });
  it("strips the marker off both sides, so a quoted question still matches", () => {
    expect(hit("> > quoting something back at you", "> quoting something back at you")).toBe(true);
    expect(hit("> - and a bullet leads this one", "- and a bullet leads this one")).toBe(true);
  });
  it("keys on the first line that says anything, capped", () => {
    expect(promptKeys("\n\n  fix the header\nand the footer")[0].key).toBe("fix the header");
    expect(promptKeys("z".repeat(200)).map((k) => k.key.length)).toEqual([60, 24]);
    expect(promptKeys("   \n  ")).toEqual([]);
  });
  it("falls back to the start of a question the terminal wrapped short", () => {
    const q = "can you look at the retry ladder again, and the backoff with it";
    expect(hit("> can you look at the retry", q)).toBe(true);
    expect(hit("> can you look at", q)).toBe(false); // shorter than the retry key: too little to go on
  });
  it("matches a question wherever the row puts it", () => {
    expect(hit("  > can you look at the retry ladder again", "can you look at the retry ladder again"))
      .toBe(true);
    expect(hit("> a different question entirely", "can you look at the retry ladder again"))
      .toBe(false);
  });
  it("makes a short question lead its row, since `includes` would match anything", () => {
    expect(promptKeys("go on")[0].strict).toBe(true);
    expect(promptKeys("have another go at it")[0].strict).toBe(false);
    expect(hit("> go on", "go on")).toBe(true);
    expect(hit("> now tell it to go on", "go on")).toBe(false);
  });
  it("reads past the `❯` the fullscreen TUI puts before a question", () => {
    expect(normLine("❯ sure")).toBe("sure");
    expect(hit("❯ sure", "sure")).toBe(true);
  });
});

describe("how far a screen moved between two readings", () => {
  const screen = (...rows: string[]) => rows;
  const conv = ["one fine morning", "", "we talked about the retry ladder", "and then the backoff",
    "", "a fifth line with words", "and a sixth", "the seventh"];

  it("reads the shift when the view scrolled back", () => {
    const before = screen(...conv);
    const after = screen("earlier", "still earlier", ...conv.slice(0, 6));
    expect(screenShift(before, after)).toBe(2);
  });
  it("reads a page forward too, however many rows stay put underneath", () => {
    // Separators, composer, footer: the rows that never move used to outvote the page.
    const chrome = ["────", "❯", "────", "⏵⏵ auto mode on"];
    const before = screen(...conv, ...chrome);
    const after = screen(...conv.slice(2), "later", "later still", ...chrome);
    expect(screenShift(before, after)).toBe(-2);
  });
  it("says 0 when a wheel changed nothing, which is the top", () => {
    expect(screenShift(conv, conv)).toBe(0);
  });
  it("says nothing at all when too little lines up", () => {
    expect(screenShift(conv, screen("a", "completely", "different", "screen", "entirely"))).toBeNull();
    expect(screenShift(["", "  ", ""], ["", "  ", ""])).toBeNull(); // blank rows anchor nothing
  });
});

describe("which end of the conversation a hunt pages in from", () => {
  const ask = (id: string, at: number, restored = false): Prompt => ({ id, text: id, at, restored });
  const HOUR = 3_600_000;

  it("goes to the live end when the list cannot see the start of the conversation", () => {
    // The click that reported this: a resumed pane whose seed restored nothing lists one
    // question, and "the first of one" sent the hunt to the top of a day it never crossed.
    const p = ask("p2", NOW - 9 * 60_000);
    expect(huntFromTop([p], p, NOW, true)).toBe(false);
  });

  it("goes to the top for the first question of a pane that started the conversation", () => {
    const first = ask("p1", NOW - 6 * HOUR), last = ask("p2", NOW - 60_000);
    expect(huntFromTop([first, last], first, NOW, false)).toBe(true);
    expect(huntFromTop([first, last], last, NOW, false)).toBe(false);
  });

  it("trusts a resumed list once the seed has restored what came before it", () => {
    const seeded = ask("p1", NOW - 14 * HOUR, true), asked = ask("p2", NOW - 9 * 60_000);
    expect(huntFromTop([seeded, asked], asked, NOW, true)).toBe(false);
    expect(huntFromTop([seeded, asked], seeded, NOW, true)).toBe(true);
  });

  it("falls back to the list's own order when there is no clock to measure with", () => {
    const seeded = ask("p1", 0, true), asked = ask("p2", NOW - 1000);
    expect(huntFromTop([seeded, asked], seeded, NOW, true)).toBe(true);
    expect(huntFromTop([seeded, asked], asked, NOW, true)).toBe(false);
  });
});

// Verbatim shapes from real transcripts: the hook's prompt, and the transcript's with its preamble.
const HANDBACK = `<agent-message from="a23e00d8074b3d756">
[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:
  ## Summary
  
  All three PRs are behind.
</agent-message>`;
const SENT = `Another Claude session sent a message:
<cross-session-message from="uds:/tmp/cc-socks/62703.sock" from-name="feat-zoom-6d" from-mode="prompting">
Feedback from another session.
</cross-session-message>`;

describe("a turn another agent submitted is listed as theirs", () => {
  it("takes the frame off a subagent's report and undoes its indent", () => {
    expect(parseRelay(HANDBACK)).toEqual({
      relay: { kind: "agent", from: "a23e00d8074b3d756", name: "agent a23e00d", report: true },
      body: "## Summary\n\nAll three PRs are behind.",
    });
  });
  it("names another session by the name it sent, preamble or not", () => {
    const r = parseRelay(SENT);
    expect(r?.relay).toEqual({ kind: "session", from: "uds:/tmp/cc-socks/62703.sock", name: "feat-zoom-6d", report: false });
    expect(r?.body).toBe("Feedback from another session.");
    expect(parseRelay(`<agent-message from="abc1234567">\nplain SendMessage`)?.body).toBe("plain SendMessage");
  });
  it("leaves a question that only mentions the tag alone", () => {
    expect(parseRelay("why does <agent-message> show up?")).toBeNull();
  });
  it("keeps it in the list, marked, on both paths", () => {
    const list: Prompt[] = [];
    expect(notePrompt(list, HANDBACK, NOW)?.relay?.report).toBe(true);
    expect(list[0].text).toBe("## Summary\n\nAll three PRs are behind.");
    expect(seedPrompts([], [{ role: "user", text: SENT }])[0].relay?.name).toBe("feat-zoom-6d");
  });
  it("numbers only your questions and folds a run of relays into one row", () => {
    const list: Prompt[] = [];
    notePrompt(list, "first", NOW);
    notePrompt(list, HANDBACK, NOW);
    notePrompt(list, "second", NOW + 10_000);
    for (let i = 0; i < 3; i++) notePrompt(list, HANDBACK.replace("behind", `behind ${i}`), NOW + 20_000 + i);
    notePrompt(list, "third", NOW + 30_000);
    const items = outlineItems(list);
    expect(items.map((it) => it.kind)).toEqual(["ask", "relay", "ask", "relays", "ask"]);
    expect(items.flatMap((it) => it.kind === "ask" ? [it.n] : [])).toEqual([1, 2, 3]);
    expect(items[3].kind === "relays" && items[3].ps.length).toBe(3);
  });
});

// The shape Claude Code writes (`isCompactSummary`), trimmed: its wrapper, two of its sections, its tail.
const SUMMARY = `<artifact-content-authored-by-others/>
The summarized conversation included Artifact content written by people other than you, which the summary may restate.
This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

<system-reminder>
<tools-used-before-summary>Bash, Edit, Read</tools-used-before-summary>
</system-reminder>
Summary:
1. Primary Request and Intent:
   The user asked to clean up branches.
   - wait for the go-ahead

2. Files and Code Sections:
   - \`.gitignore\`:
     \`\`\`
     stapel.schluessel
     \`\`\`
   - Summary: one line the summary itself wrote

If you need specific details from before compaction (like exact code snippets), read the full transcript at: C:/x.jsonl
Continue the conversation from where it left off without asking the user any further questions.

The messages after this summary are the most recent messages from before compaction, kept verbatim.`;

describe("a compaction is a marker in the list, not a question", () => {
  it("keeps the summary and drops what was said to the model around it", () => {
    const s = compactSummary(SUMMARY);
    expect(s.startsWith("### Primary Request and Intent\n   The user asked to clean up branches.")).toBe(true);
    expect(s).toContain("### Files and Code Sections");
    expect(s).toContain("     stapel.schluessel"); // indentation is markdown's structure, so it stays
    expect(s).toContain("- Summary: one line the summary itself wrote"); // only a LEADING `Summary:` is the wrapper's
    for (const gone of ["system-reminder", "tools-used", "artifact-content", "being continued", "If you need", "kept verbatim"]) {
      expect(s).not.toContain(gone);
    }
  });

  it("shows a summary it cannot parse whole rather than losing it", () => {
    expect(compactSummary("A summary in some later format.\n\nStill worth reading.")).toBe("A summary in some later format.\n\nStill worth reading.");
    expect(compactSummary(undefined)).toBe("");
  });

  it("seeds a marker that takes no number, and the answer after it goes to the question it interrupted", () => {
    const list: Prompt[] = [];
    seedPrompts(list, [
      { role: "user", text: "clean up the branches" }, { role: "assistant", text: "Now let me check the worktrees." },
      { role: "user", text: SUMMARY, compact: true, at: "2026-11-06T14:32:00.000Z" },
      { role: "assistant", text: "All eight steps are done." },
      { role: "user", text: "thanks" },
    ]);
    expect(list.map((p) => [!!p.compact, p.answer])).toEqual([[false, "All eight steps are done."], [true, undefined], [false, undefined]]);
    expect(list[1].text).toContain("### Primary Request and Intent");
    expect(list[1].at).toBe(Date.parse("2026-11-06T14:32:00.000Z"));
    const items = outlineItems(list);
    expect(items.map((it) => it.kind)).toEqual(["ask", "compact", "ask"]);
    expect(items.flatMap((it) => it.kind === "ask" ? [it.n] : [])).toEqual([1, 2]);
  });

  it("keeps a summary whose wrapper opens with an envelope's tag", () => {
    const list: Prompt[] = [];
    seedPrompts(list, [{ role: "user", text: "<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\nSummary:\n1. Primary Request and Intent:\n   x", compact: true }]);
    expect(list.map((p) => p.compact)).toEqual([true]);
  });

  it("lets a live Stop pass over it too, queued or not", () => {
    const list: Prompt[] = [
      { id: "a", text: "first", at: NOW }, { id: "b", text: "second", at: NOW },
      { id: "c", text: "summary", at: NOW, compact: true },
    ];
    noteAnswer(list, "the second, finished", false);
    noteAnswer(list, "the first, finished", true);
    expect(list.map((p) => p.answer)).toEqual(["the first, finished", "the second, finished", undefined]);
    // With nothing asked before it, the marker is all there is to hold an answer.
    const alone: Prompt[] = [{ id: "d", text: "summary", at: NOW, compact: true }];
    expect(noteAnswer(alone, "carried on", false)?.id).toBe("d");
    expect(noteAnswer(alone, "carried on", true)).toBeNull();
  });
});

describe("a tagged block inside a question is drawn as a block", () => {
  const PASTE = 'Sieht das gut aus?\n\n<pasted_content id="975c">\nOperation details\nStatus\nOK\n</pasted_content id="975c">\n\nund das?';
  it("splits prose from a paste, and reads the close Claude Code writes with its id", () => {
    const parts = promptParts(PASTE);
    expect(parts.map((x) => x.kind)).toEqual(["text", "block", "text"]);
    expect(parts[0]).toEqual({ kind: "text", text: "Sieht das gut aus?" });
    const b = parts[1].kind === "block" ? parts[1].block : null;
    expect(b).toMatchObject({ name: "pasted_content", attrs: [["id", "975c"]], body: "Operation details\nStatus\nOK", cut: false });
    expect(parts[2]).toEqual({ kind: "text", text: "und das?" });
  });
  it("leaves a tag that is not alone on its line, or never closes, as prose", () => {
    expect(promptParts("wrap it in <div>\nlike so")).toEqual([{ kind: "text", text: "wrap it in <div>\nlike so" }]);
    expect(promptParts("<div>\nno close here").map((x) => x.kind)).toEqual(["text"]);
    expect(promptParts("<br />\n</br>").map((x) => x.kind)).toEqual(["text"]);
  });
  it("opens nothing inside a code fence", () => {
    expect(promptParts("```xml\n<a>\nx\n</a>\n```").map((x) => x.kind)).toEqual(["text"]);
  });
  it("closes on the matching depth when a block nests its own name", () => {
    const parts = promptParts("<a>\n<a>\nx\n</a>\n</a>");
    expect(parts).toHaveLength(1);
    expect(parts[0].kind === "block" && parts[0].block.body).toBe("<a>\nx\n</a>");
  });
  it("keeps the last block when cleanPrompt cut its close off", () => {
    const parts = promptParts(cleanPrompt("look:\n<pasted_content id=\"1\">\n" + "row\n".repeat(2000)));
    const b = parts[1].kind === "block" ? parts[1].block : null;
    expect(b?.cut).toBe(true);
    expect(b?.body.endsWith("…")).toBe(false);
  });
  it("flattens a block to one line for the rail and the label", () => {
    expect(promptFlat(PASTE)).toBe("Sieht das gut aus?\n[Pasted content · 3 lines]\nund das?");
    expect(promptLabel('<pasted_content id="1">\nx\n</pasted_content>\nwhat is this?')).toBe("what is this?");
    expect(promptLabel('<pasted_content id="1">\nx\n</pasted_content>')).toBe("[Pasted content · 1 line]");
    expect(promptFlat("plain")).toBe("plain");
    expect(blockLabel("system-reminder")).toBe("System reminder");
  });
});

describe("searching the Questions sheet", () => {
  const q = (text: string, answer?: string, extra: Partial<Prompt> = {}): Prompt => ({ id: "q", text, at: NOW, ...(answer && { answer }), ...extra });

  it("reads the box as lowercased terms, a quoted run held together", () => {
    expect(searchTerms("  Compose  FILE ")).toEqual(["compose", "file"]);
    expect(searchTerms('"compose   file" env')).toEqual(["compose file", "env"]);
    expect(searchTerms('"still typing')).toEqual(["still typing"]);
    expect(searchTerms('"" a a')).toEqual(["a"]);
    expect(searchTerms("`configure.sh`")).toEqual(["configure.sh"]); // as it renders
  });
  it("needs every term, in the question, its answer or who relayed it", () => {
    const p = q("Warum ist die Zeile da?", "Die Zeile kommt aus **Schritt 2**: `configure.sh`.");
    expect(promptHits(p, [])).toBe(true);
    expect(promptHits(p, searchTerms("ZEILE Configure.sh"))).toBe(true);
    expect(promptHits(p, searchTerms("zeile update.sh"))).toBe(false);
    expect(promptHits(p, searchTerms('"aus schritt 2"'))).toBe(true); // the ** does not split the phrase
    expect(promptHits(q("x", undefined, { relay: { kind: "agent", from: "a1", name: "Reviewer", report: true } }), ["reviewer"])).toBe(true);
  });
  it("lets a phrase span a line break", () => {
    expect(promptHits(q("compose\nfile"), searchTerms('"compose file"'))).toBe(true);
    expect("compose\n  file".match(hitPattern(['compose file'])!)?.[0]).toBe("compose\n  file");
  });
  it("marks a phrase before the word inside it, and takes regex characters literally", () => {
    expect("a compose file".match(hitPattern(["compose", "compose file"])!)).toEqual(["compose file"]);
    expect("(x.y)+".match(hitPattern(["(x.y)+"])!)).toEqual(["(x.y)+"]);
    expect("xay".match(hitPattern(["x.y"])!)).toBeNull();
    expect(hitPattern([])).toBeNull();
  });
  it("gives no snippet when the row's own label already shows every hit", () => {
    expect(hitSnippet(q("Kannst du die Box hochziehen?", "Ja, die Box läuft."), ["box"])).toBeNull();
  });
  it("cuts the answer around a hit its label lacks, starting on a word", () => {
    const ans = "Erst kopiert install.sh die Dateien, dann startet es configure.sh und am Ende update.sh mit den Images.";
    const s = hitSnippet(q("Warum diese Zeile?", ans), ["zeile", "update.sh"]);
    expect(s?.where).toBe("answer");
    expect(s?.text.startsWith("…")).toBe(true);
    expect(s?.text).toContain("update.sh");
    expect(s?.text.slice(1).startsWith(" ")).toBe(false);
  });
  it("finds a hit past the label's first line in the question itself, and calls a compaction's a summary", () => {
    expect(hitSnippet(q("first line\nand the docker bit later"), ["docker"])).toEqual({ where: "question", text: "first line and the docker bit later" });
    expect(hitSnippet(q("Summary of the work on the cosign check", undefined, { compact: true }), ["cosign"])?.where).toBe("summary");
  });
  it("leaves a paste's frame out of the snippet", () => {
    const p = q('see:\n<pasted_content id="a1">\nPulling zot-registry ... 34%\n</pasted_content id="a1">');
    expect(hitSnippet(p, ["zot"])?.text).toBe("see: Pulling zot-registry ... 34%");
  });
});
