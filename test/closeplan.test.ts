import { describe, expect, it } from "vitest";
import {
  paneKillMode, paneLabel, planArgv, planText, procName, runtimeText, shownPlan, type PlannedProc,
} from "../src/closeplan";

const P = (o: Partial<PlannedProc>): PlannedProc => ({
  session: "s1", pid: 1, started: 1000, name: "node.exe", cmd: "", runtimeSecs: 60,
  root: false, spared: false, why: null, ...o,
});

describe("paneKillMode", () => {
  it("is safe unless aggressive is spelled exactly", () => {
    expect(paneKillMode("aggressive")).toBe("aggressive");
    expect(paneKillMode("safe")).toBe("safe");
    expect(paneKillMode(null)).toBe("safe");
    expect(paneKillMode("Aggressive")).toBe("safe");
    expect(paneKillMode("")).toBe("safe");
  });
});

describe("planArgv", () => {
  it("keeps an exe path with spaces whole, ending at the process's name", () => {
    expect(planArgv("node.exe", "C:\\Program Files\\nodejs\\node.exe C:\\p\\node_modules\\vite\\bin\\vite.js dev"))
      .toEqual(["C:\\Program Files\\nodejs\\node.exe", "C:\\p\\node_modules\\vite\\bin\\vite.js", "dev"]);
  });
  it("takes a quoted exe as one argument", () => {
    expect(planArgv("code.exe", "\"C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe\" --type=x"))
      .toEqual(["C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", "--type=x"]);
  });
  it("does not end the exe inside a longer word", () => {
    expect(planArgv("node", "/opt/nodejs/bin/node server.js")).toEqual(["/opt/nodejs/bin/node", "server.js"]);
  });
  it("splits on whitespace when the name is nowhere in it, and gives nothing for nothing", () => {
    expect(planArgv("python3", "py -m http.server")).toEqual(["py", "-m", "http.server"]);
    expect(planArgv("x", "  ")).toEqual([]);
  });
});

describe("procName", () => {
  it("names a node script by its package, as the servers popover does", () => {
    expect(procName(P({ cmd: "C:\\Program Files\\nodejs\\node.exe C:\\p\\node_modules\\vite\\bin\\vite.js dev" })))
      .toBe("vite dev");
  });
  it("falls back to the exe name when the command line is empty", () => {
    expect(procName(P({ name: "sccache.exe", cmd: "" }))).toBe("sccache.exe");
  });
});

describe("shownPlan", () => {
  const vite = P({ pid: 10, started: 1010, cmd: "node /p/node_modules/vite/bin/vite.js" });
  const mcp = P({ pid: 11, started: 1002, cmd: "node /p/node_modules/@playwright/mcp/cli.js" });
  const root = P({ pid: 2, started: 1000, name: "claude.exe", cmd: "claude", root: true });
  const shell = P({ pid: 12, started: 1005, name: "bash.exe", cmd: "bash -c pnpm dev" });
  const code = P({ pid: 13, started: 1020, name: "Code.exe", cmd: "Code.exe .", spared: true, why: "VS Code" });

  it("never lists the root, the agent's own launch or a wrapper", () => {
    const s = shownPlan([root, mcp, shell, vite], [{ pid: 11, started: 1002 }]);
    expect(s.ended.map((p) => p.pid)).toEqual([10]);
    expect(s.spared).toEqual([]);
  });
  it("matches the launch by pid and start, allowing a second of rounding", () => {
    expect(shownPlan([mcp], [{ pid: 11, started: 1003 }]).ended).toEqual([]);
    // A reused pid is somebody else's process: listed.
    expect(shownPlan([mcp], [{ pid: 11, started: 900 }]).ended.map((p) => p.pid)).toEqual([11]);
  });
  it("keeps spared processes apart, even a wrapper, and says nothing ends when only they remain", () => {
    const s = shownPlan([root, code]);
    expect(s.ended).toEqual([]);
    expect(s.spared.map((p) => p.pid)).toEqual([13]);
  });
  it("lists a pid once and oldest first", () => {
    const old = P({ pid: 20, started: 500, cmd: "node old.js" });
    const s = shownPlan([vite, old, { ...vite }]);
    expect(s.ended.map((p) => p.pid)).toEqual([20, 10]);
  });
});

describe("runtimeText", () => {
  it("reads the way a duration is said", () => {
    expect(runtimeText(42)).toBe("42s");
    expect(runtimeText(12 * 60 + 5)).toBe("12m");
    expect(runtimeText(3 * 3600)).toBe("3h");
    expect(runtimeText(3 * 3600 + 5 * 60)).toBe("3h 5m");
    expect(runtimeText(2 * 86400 + 4 * 3600)).toBe("2d 4h");
    expect(runtimeText(-1)).toBe("");
    expect(runtimeText(Number.NaN)).toBe("");
  });
});

describe("planText", () => {
  const vite = P({ pid: 10, cmd: "node /p/node_modules/vite/bin/vite.js", runtimeSecs: 720 });
  const code = P({ pid: 13, name: "Code.exe", cmd: "", spared: true, why: "VS Code" });

  it("lists what ends with runtime and pid, then what is kept and why", () => {
    const t = planText({ ended: [vite], spared: [code] }, "Closing it also ends");
    expect(t).toBe("Closing it also ends:\n\n• `vite` · 12m · pid 10\n\nKept running:\n\n• `Code.exe` · VS Code");
  });
  it("leaves the kept half out when nothing is spared", () => {
    expect(planText({ ended: [vite], spared: [] }, "Closing it also ends")).not.toContain("Kept");
  });
  it("names the pane on each row only once the plan spans several", () => {
    const other = P({ session: "s2", pid: 30, cmd: "node /p/node_modules/next/dist/bin/next dev" });
    const label = (s: string) => (s === "s1" ? "web · shell" : "api · dev");
    const t = planText({ ended: [vite, other], spared: [] }, "Signing off also ends", label);
    expect(t).toContain("• web · shell · `vite`");
    expect(t).toContain("• api · dev · `next dev`");
    expect(planText({ ended: [vite], spared: [] }, "x", label)).not.toContain("web · shell");
  });
  it("caps a long list and counts the rest, so a list never stops silently", () => {
    const many = Array.from({ length: 11 }, (_, i) => P({ pid: 100 + i, cmd: `node w${i}.js` }));
    const t = planText({ ended: many, spared: [] }, "x");
    expect(t.split("\n").filter((l) => l.startsWith("•"))).toHaveLength(9);
    expect(t).toContain("• …and 3 more");
  });
  it("strips backticks from a name so the code span cannot break", () => {
    const t = planText({ ended: [P({ name: "a`b", cmd: "" })], spared: [] }, "x");
    expect(t).toContain("`a b`");
  });
  it("says kept when the backend gave no reason", () => {
    expect(planText({ ended: [vite], spared: [{ ...code, why: null }] }, "x")).toContain("`Code.exe` · kept");
  });
  it("follows the kept half with its note, and drops the note when nothing is kept", () => {
    const note = "Stays low.";
    expect(planText({ ended: [vite], spared: [code] }, "x", undefined, note)).toMatch(/· VS Code\n\nStays low\.$/);
    expect(planText({ ended: [vite], spared: [] }, "x", undefined, note)).not.toContain(note);
  });
});

describe("paneLabel", () => {
  it("leads with the project and names the pane by its kind", () => {
    const base = { project: "web", title: "", branch: "", provider: null, run: undefined };
    expect(paneLabel({ ...base, kind: "shell" })).toBe("web · shell");
    expect(paneLabel({ ...base, kind: "agent", title: "fix login" })).toBe("web · fix login");
    expect(paneLabel({ ...base, kind: "agent", provider: "codex" })).toBe("web · codex");
  });
});
