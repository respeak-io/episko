import { describe, it, expect } from "vitest";
import {
  applyOrder, askArgs, askKey, cleanupArgs, cleanupGoText, closesText, fleetAsideText, fleetCli, fleetMeta, fleetText, gitFacts, inFleet, lastAnswer,
  outcomeText, pathKey, repoMatches, sessCounts,
  type CleanupRow, type FleetCheckout, type FleetRepo,
} from "../src/fleetagent";
import { CODEX_ID } from "../src/providers/ids";

const NOW = Date.UTC(2026, 11, 12, 12);
const co = (o: Partial<FleetCheckout> = {}): FleetCheckout => ({
  path: "/w/epi/.cc-worktrees/epi/agent-x", branch: "agent/x", main: false, exists: true, dirty: 0,
  upstream: "", ahead: 0, gone: false, merged: false, trunkAhead: 0, sessions: [], ...o,
});
const row = (o: Partial<CleanupRow> = {}): CleanupRow => ({ target: "s1", action: "close", reason: "done", label: "epi · Fix", refused: null, ...o });

describe("pathKey / inFleet", () => {
  it("compares a folder whatever its slashes, trailing separator or case", () => {
    expect(pathKey("C:\\Users\\Me\\Fleet\\")).toBe(pathKey("c:/users/me/fleet"));
  });
  it("is never the fleet session before the backend named its folder", () => {
    expect(inFleet("/x", "")).toBe(false);
    expect(inFleet("/data/Fleet/", "/data/fleet")).toBe(true);
  });
});

describe("gitFacts", () => {
  it("says what a cleanup turns on: uncommitted, pushed, merged, gone", () => {
    expect(gitFacts(co({ dirty: 3, upstream: "origin/agent/x", ahead: 2 }), "origin/dev")).toBe("3 uncommitted · 2 not pushed to origin/agent/x");
    expect(gitFacts(co({ upstream: "origin/agent/x", gone: true, merged: true }), "origin/dev")).toBe("clean · upstream origin/agent/x deleted · merged into origin/dev");
    expect(gitFacts(co({ trunkAhead: 1 }), "origin/dev")).toBe("clean · never pushed, 1 commit on top of origin/dev");
    expect(gitFacts(co({ upstream: "origin/agent/x" }), "")).toBe("clean · pushed to origin/agent/x");
  });
  it("never calls a checkout clean when git could not say, and does not call the trunk merged into itself", () => {
    expect(gitFacts(co({ dirty: null }), "dev")).toContain("uncommitted work unknown");
    expect(gitFacts(co({ main: true, merged: true, branch: "dev", upstream: "origin/dev" }), "origin/dev")).not.toContain("merged");
    expect(gitFacts(co({ exists: false }), "dev")).toBe("folder missing (git still lists it)");
  });
});

describe("fleetText", () => {
  const repo: FleetRepo = {
    name: "epi", path: "/w/epi", trunk: "origin/dev", loose: [],
    checkouts: [co({
      sessions: [
        { id: "s1", title: "Fix login", state: "your turn", open: true, lastActivity: NOW, answer: "Done.\n\nPushed it.", startedBy: "Fleet" },
        { id: "d1", title: "Old work", state: "shelved", open: false, lastActivity: NOW - 3 * 86_400_000, answer: null, startedBy: null },
      ],
    })],
  };
  it("lists each checkout's facts and the sessions in it by id", () => {
    const t = fleetText([repo], NOW);
    expect(t).toContain("## epi (/w/epi) · trunk origin/dev");
    expect(t).toContain("- /w/epi/.cc-worktrees/epi/agent-x · agent/x · clean · never pushed");
    expect(t).toContain('session s1 · "Fix login" · your turn, started by Fleet · last said: "Done. Pushed it."');
    expect(t).toContain('shelved d1 · "Old work" · shelved, 3d ago');
  });
  it("puts a note first, and says so when there is nothing", () => {
    expect(fleetText([repo], NOW, "Your last cleanup: x").startsWith("Your last cleanup: x")).toBe(true);
    expect(fleetText([], NOW)).toBe("Episko knows no projects yet.");
  });
  it("filters by name or path", () => {
    expect(repoMatches(repo, "EPI")).toBe(true);
    expect(repoMatches(repo, "/w/")).toBe(true);
    expect(repoMatches(repo, "other")).toBe(false);
    expect(repoMatches(repo, " ")).toBe(true);
  });
});

describe("askArgs", () => {
  it("needs an id and a question, and defaults to haiku", () => {
    expect(askArgs({ id: " s1 ", question: " Anything open? " })).toEqual({ id: "s1", question: "Anything open?", model: "haiku" });
    expect(askArgs({ id: "s1", question: "x", model: "sonnet" })).toMatchObject({ model: "sonnet" });
    expect(askArgs({ id: "s1", question: "x", model: "opus" })).toMatchObject({ model: "haiku" });
    for (const a of [{}, { id: "s1" }, { question: "x" }, { id: "s1", question: "x".repeat(2001) }, { id: "s1", question: "a\0b" }]) {
      expect(typeof askArgs(a)).toBe("string");
    }
  });
  it("joins the same question to the same session, never a different one", () => {
    const a = askArgs({ id: "s1", question: "q" });
    const b = askArgs({ id: "s1", question: "q", model: "sonnet" });
    if (typeof a === "string" || typeof b === "string") throw new Error("valid args refused");
    expect(askKey(a)).toBe(askKey({ ...a }));
    expect(askKey(a)).not.toBe(askKey(b));
  });
});

describe("cleanupArgs", () => {
  it("takes items with a target, a known action and a reason, once each", () => {
    const items = [{ target: "s1", action: "close", reason: " merged  in #9 " }, { target: "s1", action: "close", reason: "again" }];
    expect(cleanupArgs({ items })).toEqual([{ target: "s1", action: "close", reason: "merged in #9" }]);
  });
  it("refuses two actions on one target", () => {
    const items = [{ target: "s1", action: "close", reason: "x" }, { target: "s1", action: "shelve", reason: "x" }];
    expect(cleanupArgs({ items })).toContain("twice");
  });
  it("refuses an empty list, an unknown action, a missing reason, and too many at once", () => {
    expect(typeof cleanupArgs({})).toBe("string");
    expect(typeof cleanupArgs({ items: [] })).toBe("string");
    expect(typeof cleanupArgs({ items: [{ target: "s1", action: "delete", reason: "x" }] })).toBe("string");
    expect(typeof cleanupArgs({ items: [{ target: "s1", action: "close" }] })).toBe("string");
    const many = Array.from({ length: 61 }, (_, i) => ({ target: `s${i}`, action: "close", reason: "x" }));
    expect(typeof cleanupArgs({ items: many })).toBe("string");
  });
});

describe("the sheet", () => {
  const rows = [row(), row({ target: "/w/x", action: "remove_worktree" }), row({ action: "shelve", refused: "cannot be resumed" }), row({ target: "d1", action: "forget" })];
  it("names the whole outcome on its button, counting ticked rows that are not refused", () => {
    expect(cleanupGoText(rows, new Set([0, 1, 2, 3]))).toBe("Clean up · close 1, remove 1 worktree, forget 1");
    expect(cleanupGoText(rows, new Set([2]))).toBe("");
  });
  it("names what a worktree removal closes with it, the working ones above all", () => {
    expect(closesText(0, 0)).toBeUndefined();
    expect(closesText(1, 0)).toBe("Also closes the session in it");
    expect(closesText(1, 1)).toBe("Also closes the session in it, which is still working");
    expect(closesText(3, 2)).toBe("Also closes the 3 sessions in it, 2 of them still working");
    expect(closesText(1, 0, 2)).toBe("Also closes the session in it. 2 sessions shelved from it cannot be resumed afterwards");
    expect(closesText(0, 0, 1)).toBe("A session shelved from it cannot be resumed afterwards");
  });
  it("closes sessions before removing the worktrees they may sit in", () => {
    expect([...rows].sort(applyOrder).map((r) => r.action)).toEqual(["close", "shelve", "remove_worktree", "forget"]);
  });
  it("tells the agent what was done, what failed, and what stayed", () => {
    const t = outcomeText([{ row: rows[0], done: true, note: "" }, { row: rows[1], done: false, note: "2 uncommitted files" }], [rows[2], rows[3]]);
    expect(t).toContain("- Close epi · Fix: done");
    expect(t).toContain("- Remove worktree epi · Fix: not done (2 uncommitted files)");
    expect(t).toContain("(refused: cannot be resumed)");
    expect(t).toContain("- Forget epi · Fix (unticked)");
    expect(outcomeText(null, rows)).toBe("The user closed the sheet without cleaning anything up.");
  });
});

describe("fleetCli", () => {
  const claude = { id: "claude" }, codex = { id: CODEX_ID };
  const api = { kind: "api" }, onClaude = { kind: "claude" }, onCodex = { kind: CODEX_ID };
  it("starts on Episko's model when it is a CLI, else the first installed, else nothing", () => {
    const table: [{ kind: string } | null, { id: string }[], string | null][] = [
      [onClaude, [claude, codex], "claude"],
      [onCodex, [claude, codex], CODEX_ID],
      [onCodex, [claude], "claude"],            // chosen but gone: the other one, never a dead end
      [onClaude, [codex], CODEX_ID],
      [api, [claude, codex], "claude"],         // an API cannot run a pane: the first CLI
      [api, [codex], CODEX_ID],
      [null, [claude, codex], "claude"],
      [api, [], null],
      [null, [], null],
      [onCodex, [], null],
    ];
    for (const [backend, clis, want] of table) expect(fleetCli(backend, clis)?.id ?? null, JSON.stringify([backend, clis])).toBe(want);
  });
});

describe("the palette's Fleet group", () => {
  it("asks before another conversation only when the running one would lose something", () => {
    expect(fleetAsideText("", false)).toBeNull();
    expect(fleetAsideText("", false, "Putting it aside also ends:\n\n• `vite`")).toContain("also ends:\n\n• `vite`");
    expect(fleetAsideText("working", false)).toContain("still going (working)");
    expect(fleetAsideText("", true)).toContain("ends as declined");
    expect(fleetAsideText("working", true)).toMatch(/not finish\. Its proposal/);
  });
  it("counts sessions in plain words, leaving out a zero", () => {
    expect(sessCounts({ open: 7, external: 2, shelved: 9 })).toBe("7 open · 2 outside Episko · 9 shelved");
    expect(sessCounts({ open: 0, external: 3, shelved: 0 })).toBe("3 outside Episko");
    expect(sessCounts({ open: 0, external: 0, shelved: 0 })).toBe("");
  });
  it("leaves out a figure nobody reported", () => {
    expect(fleetMeta("Claude Code", 18.4, 0.8412)).toBe("Claude Code · 18% ctx · $0.84");
    expect(fleetMeta("Codex", null, null)).toBe("Codex");
  });
  it("takes the last answer's first line, skipping a compaction and a question still open", () => {
    const at = NOW - 12 * 60_000;
    expect(lastAnswer([
      { at, answer: "\n  billing-api is done, PR #41 waits.\nMore below." },
      { at: NOW - 60_000, answer: "summary", compact: true },
      { at: NOW - 30_000 },
    ], NOW)).toEqual({ when: "12m ago", text: "billing-api is done, PR #41 waits." });
    expect(lastAnswer([{ at, answer: "   " }], NOW)).toBeNull();
    expect(lastAnswer([], NOW)).toBeNull();
  });
});
