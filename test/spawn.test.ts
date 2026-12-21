import { describe, it, expect } from "vitest";
import {
  SPAWN_DEFAULTS, childAgent, clampSpawnPrefs, freeBranch, mayStart, sessionsText, settled, slugBranch, startArgs,
  startedText, statusText, takesBrief, type SessFacts,
} from "../src/spawn";
import { CODEX_ID } from "../src/providers/ids";
import type { AgentCli } from "../src/types";

const facts = (o: Partial<SessFacts> = {}): SessFacts => ({
  id: "c1", title: "Fix login", branch: "agent/fix-login", folder: "/w/.cc-worktrees/epi/agent-fix-login",
  phase: "working", state: "working…", asking: null, parent: "p1", parentTitle: "Plan", started: true,
  question: null, answer: null, changed: null, commits: null, costUsd: null, ...o,
});

describe("clampSpawnPrefs", () => {
  it("falls back to the defaults for anything it does not recognise", () => {
    expect(clampSpawnPrefs(null)).toEqual(SPAWN_DEFAULTS);
    expect(clampSpawnPrefs("allow")).toEqual(SPAWN_DEFAULTS);
    expect(clampSpawnPrefs({ on: "yes", ask: 1, depth: 7 })).toEqual(SPAWN_DEFAULTS);
  });
  it("keeps each valid field on its own", () => {
    expect(clampSpawnPrefs({ on: false, depth: 9 })).toEqual({ ...SPAWN_DEFAULTS, on: false });
    expect(clampSpawnPrefs({ ask: true, depth: 0 })).toEqual({ ...SPAWN_DEFAULTS, ask: true, depth: 0 });
  });
});

describe("mayStart", () => {
  it("grants start_session below the limit, always with no limit, never when off", () => {
    expect(mayStart({ on: true, ask: false, depth: 1 }, 0)).toBe(true);
    expect(mayStart({ on: true, ask: false, depth: 1 }, 1)).toBe(false);
    expect(mayStart({ on: true, ask: true, depth: 0 }, 40)).toBe(true);
    expect(mayStart({ on: false, ask: false, depth: 0 }, 0)).toBe(false);
  });
});

describe("slugBranch / freeBranch", () => {
  it("makes a branch git and a folder both take", () => {
    expect(slugBranch("Fix the Login — Überall!")).toBe("agent/fix-the-login-uberall");
    expect(slugBranch("!!!")).toBe("agent/task");
    expect(slugBranch("a".repeat(60)).length).toBe("agent/".length + 40);
  });
  it("never ends a capped slug on a dash", () => {
    expect(slugBranch(`${"a".repeat(39)} b`)).toBe(`agent/${"a".repeat(39)}`);
  });
  it("numbers a name already in use", () => {
    expect(freeBranch("agent/x", new Set())).toBe("agent/x");
    expect(freeBranch("agent/x", new Set(["agent/x", "agent/x-2"]))).toBe("agent/x-3");
  });
});

describe("startArgs", () => {
  it("defaults to a new worktree on a branch named from the title", () => {
    expect(startArgs({ prompt: "Fix the flaky login test", title: "Login test" }))
      .toEqual({ prompt: "Fix the flaky login test", title: "Login test", where: "new", branch: "agent/login-test", named: false, base: "", agent: "" });
  });
  it("titles from the prompt's first words when no title is given", () => {
    const a = startArgs({ prompt: "Add a dark mode toggle to the settings page please" });
    expect(typeof a !== "string" && a.title).toBe("Add a dark mode toggle to");
  });
  it("refuses what spawn_claude would refuse, before any worktree is made", () => {
    for (const prompt of [undefined, "", "  ", "--resume abc", "doctor", "a\0 b", "x ".repeat(13_000)]) {
      expect(typeof startArgs({ prompt })).toBe("string");
    }
  });
  it("spells a given branch the way create_worktree will, and marks it as the caller's", () => {
    const a = startArgs({ prompt: "Do the thing now", branch: " feat/dark mode!" });
    expect(typeof a !== "string" && [a.branch, a.named]).toEqual(["feat/dark-mode-", true]);
  });
  it("caps the prompt in UTF-8 bytes, as spawn_claude counts it", () => {
    expect(typeof startArgs({ prompt: "漢字 ".repeat(3_000) })).toBe("object"); // 21,000 bytes
    expect(typeof startArgs({ prompt: "漢字 ".repeat(3_000) + "漢".repeat(2_000) })).toBe("string"); // 11,000 chars, 27,000 bytes
  });
  it("refuses a branch where no worktree is made", () => {
    expect(typeof startArgs({ prompt: "Do the thing now", where: "here", branch: "x" })).toBe("string");
    const here = startArgs({ prompt: "Do the thing now", where: "here" });
    expect(typeof here !== "string" && here.branch).toBe("");
  });
});

describe("start_session's agent", () => {
  const cli = (id: string, label: string, tools = true): AgentCli =>
    ({ id, label, mark: "", bin: id, path: "", capabilities: tools ? ["session-state", "episko-tools"] : ["session-state"] });
  const claude = cli("claude", "Claude Code"), codex = cli(CODEX_ID, "Codex"), agy = cli("agy", "Antigravity", false);
  it("reads claude or codex, in any case, and refuses anything else", () => {
    const a = startArgs({ prompt: "Do the thing now", agent: " Codex " });
    expect(typeof a !== "string" && a.agent).toBe(CODEX_ID);
    for (const agent of ["opencode", "constructor", "gpt"]) expect(typeof startArgs({ prompt: "Do the thing now", agent })).toBe("string");
    const none = startArgs({ prompt: "Do the thing now", agent: 3 });
    expect(typeof none !== "string" && none.agent).toBe("");
  });
  it("runs the one asked for, else the project's own, else the first installed", () => {
    expect(childAgent(CODEX_ID, claude, [claude, codex])).toBe(codex);
    expect(childAgent("", codex, [claude, codex])).toBe(codex);
    expect(childAgent("", claude, [codex])).toBe(codex);       // the project's own is not installed
    expect(childAgent("", agy, [claude, codex])).toBe(claude); // the project's own takes no brief
  });
  it("says why when the one asked for, or any, is missing", () => {
    expect(childAgent(CODEX_ID, claude, [claude])).toBe("Codex is not installed on this machine. Leave out `agent` to use Claude Code.");
    expect(childAgent("claude", claude, [])).toBe("Claude Code is not installed on this machine.");
    expect(typeof childAgent("", claude, [])).toBe("string");
  });
  it("is the episko-tools capability", () => {
    expect([claude, codex, agy].map(takesBrief)).toEqual([true, true, false]);
  });
});

describe("settled", () => {
  it("waits through a turn and through the idle before the first one", () => {
    expect(settled(facts({ phase: "working" }))).toBe(false);
    expect(settled(facts({ phase: "thinking" }))).toBe(false);
    expect(settled(facts({ phase: "idle", started: false }))).toBe(false);
  });
  it("reports an ended turn, a stalled one, and a question for its user", () => {
    for (const phase of ["done", "error", "ended"] as const) expect(settled(facts({ phase }))).toBe(true);
    expect(settled(facts({ phase: "idle", started: true }))).toBe(true);
    expect(settled(facts({ phase: "working", asking: "Bash: rm -rf dist" }))).toBe(true);
  });
});

describe("texts", () => {
  it("says where a started session works", () => {
    expect(startedText("c1", "Fix login", "/w/wt", "agent/fix-login", true)).toContain("new worktree on branch agent/fix-login");
    expect(startedText("c1", "Fix login", "/w/epi", "main", false)).toContain("It works in /w/epi (branch main).");
    expect(startedText("c1", "Fix login", "/w/epi", "main", false)).toContain("to wait for its answer");
    expect(startedText("c1", "Fix login", "/w/epi", "main", false, true)).toContain("Episko tells you by itself");
  });
  it("reports the answer, the change and a pending question", () => {
    const t = statusText(facts({ phase: "done", state: "your turn", answer: "Fixed it.", question: "fix  the\nlogin", changed: { files: 2, added: 10, removed: 3 }, costUsd: 0.5 }), false);
    expect(t).toContain("your turn");
    expect(t).toContain("2 files, +10 −3, uncommitted");
    expect(t).toContain("(to: fix the login)");
    expect(t).toContain("Fixed it.");
    expect(t).toContain("$0.50");
    expect(statusText(facts({ asking: "Bash: rm x" }), false)).toContain("permission prompt: Bash: rm x");
    expect(statusText(facts(), true)).toContain("call session_status again");
    expect(statusText(facts({ commits: { n: 2, base: "dev" } }), false)).toContain("2 commits on top of dev; uncommitted work unknown");
  });
  it("clips a long answer from the end it keeps", () => {
    expect(statusText(facts({ phase: "done", answer: "a".repeat(7000) }), false)).toContain("[… 1000 more characters]");
  });
  it("lists who started what", () => {
    const t = sessionsText([facts({ id: "p1", parent: null, parentTitle: null }), facts()], "p1");
    expect(t).toContain("p1 · \"Fix login\" (you)");
    expect(t).toContain("c1 · \"Fix login\" (started by you)");
    expect(sessionsText([], "p1")).toBe("No agent sessions are open for this repository.");
  });
  it("tells the caller what became of a start its call no longer waits for", () => {
    const late = [{ caller: "p1", title: "Docs", note: "The user refused to start this session." }, { caller: "zz", title: "Other", note: "waiting" }];
    const t = sessionsText([], "p1", late);
    expect(t).toBe('- "Docs" (yours, not started): The user refused to start this session.');
  });
});
