import { describe, expect, it } from "vitest";
import { HOT_CORE, WARM_CORE, loadCount, loadHeat, loadProjects, loadSlots, slotFigures, type LoadPaneIn } from "../src/fleetload";
import type { LeftBehind, PaneProcs, ProcInfo } from "../src/servers";

const proc = (pid: number, ppid: number | null, name: string, cmd: string[], started: number, cpu = 0, mem = 0): ProcInfo =>
  ({ pid, ppid, started, name, cmd, cwd: "", mem, cpu });

// An agent pane: claude, an MCP server it launched with itself, and a test run started later.
const agentPane: PaneProcs = {
  sessionId: "a", started: 1000,
  root: proc(10, 1, "claude.exe", ["claude"], 1000, 5, 100),
  procs: [
    proc(11, 10, "node.exe", ["node", "mcp-server.js"], 1002, 1, 50),
    proc(12, 10, "bash.exe", ["bash", "-c", "vitest"], 1500, 0, 5),
    proc(13, 12, "node.exe", ["node", "vitest"], 1501, 190, 400),
  ],
};
const shellPane: PaneProcs = { sessionId: "b", started: 900, root: proc(20, 1, "pwsh.exe", ["pwsh"], 900), procs: [] };
const left: LeftBehind = {
  pid: 30, started: 800, sessionId: "gone", root: "/repo",
  procs: [proc(30, null, "node.exe", ["node", "vite"], 800, 100, 200), proc(31, 30, "esbuild.exe", ["esbuild"], 801, 0, 10)],
};

const meta: Record<string, LoadPaneIn> = {
  a: { project: "zeta", accent: "#f00", label: "fix tests", agent: true, glyph: "●", cls: "g-work" },
  b: { project: "alpha", accent: "#0f0", label: "shell", agent: false, glyph: "○", cls: "g-idle" },
};
const build = (panes = [agentPane, shellPane], lefts = [left]) =>
  loadProjects(panes, lefts, (sid) => meta[sid] ?? null, () => ({ name: "zeta", accent: "#f00" }));

describe("loadProjects", () => {
  it("groups by project, A to Z, and a closed pane's tree under the project it belonged to", () => {
    const g = build();
    expect(g.map((p) => p.name)).toEqual(["alpha", "zeta"]);
    const zeta = g[1];
    expect(zeta.panes.map((p) => p.sid)).toEqual(["a"]);
    expect(zeta.left.map((l) => l.pid)).toEqual([30]);
  });

  it("counts every pid a pane holds, its own process and MCP servers included, but lists only its work", () => {
    const pane = build()[1].panes[0];
    expect(pane.pids.sort()).toEqual([10, 11, 12, 13]);
    expect(pane.work.map((w) => w.pid)).toEqual([13]); // bash is a wrapper, the MCP server the agent's own
    expect(pane.mcp).toBe(1);
  });

  it("drops a pane the host no longer knows, so a closed one does not linger until the next poll", () => {
    const g = loadProjects([agentPane], [], () => null, () => ({ name: "x", accent: "" }));
    expect(g).toEqual([]);
  });

  it("counts working processes, not wrappers or an agent's own helpers", () => {
    expect(loadCount(build())).toBe(1 + 2);
  });
});

describe("figures", () => {
  it("names a slot for the whole, each project, pane, tree and listed process", () => {
    const slots = loadSlots(build());
    expect([...slots.keys()].sort()).toEqual(["13", "all", "l:30:800", "p:alpha", "p:zeta", "s:a", "s:b"].sort());
    expect(slots.get("all")!.length).toBe(4 + 1 + 2);
  });

  it("sums the live pids and counts a gone one as nothing", () => {
    const by = new Map([...agentPane.procs, agentPane.root!].map((p) => [p.pid, p]));
    const f = slotFigures([10, 13, 99], by, 4);
    expect(f.core).toBe(195);
    expect(f.cpu).toBeCloseTo(48.75);
    expect(f.mem).toBe(500);
    expect(slotFigures([99], by, 4).gone).toBe(true);
  });

  it("reads a whole core spinning as hot whatever the machine's size", () => {
    expect(loadHeat(HOT_CORE)).toBe("hot");
    expect(loadHeat(WARM_CORE)).toBe("warm");
    expect(loadHeat(WARM_CORE - 1)).toBe("");
  });
});
