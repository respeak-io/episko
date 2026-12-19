// The home stage's Processes section: everything Episko started, by project, from the servers
// poll's one snapshot. Rules only; ./fleetview draws it and ./fleetui patches its figures.

import {
  hasWork, isPlumbing, leftKey, leftLead, machineCpu, memOf, procLabel, procRows, splitLaunch,
  type LeftBehind, type PaneProcs, type ProcInfo,
} from "./servers";

/** What the host knows about a live pane; null for one closed or exited since the poll. */
export interface LoadPaneIn { project: string; accent: string; label: string; agent: boolean; glyph: string; cls: string }

export interface LoadProc { pid: number; started: number; depth: number; label: string; tip: string }
/** A live pane: every pid it holds (its own process and its MCP servers too), and its work as rows. */
export interface LoadPane { sid: string; label: string; glyph: string; cls: string; pids: number[]; work: LoadProc[]; mcp: number }
/** A tree that outlived its pane or parent. */
export interface LoadLeft { key: string; pid: number; started: number; label: string; pids: number[]; n: number }
export interface LoadProject { name: string; accent: string; pids: number[]; panes: LoadPane[]; left: LoadLeft[] }

const loadProc = ({ p, depth }: { p: ProcInfo; depth: number }): LoadProc => ({
  pid: p.pid, started: p.started, depth, label: procLabel(p, 48),
  tip: `${p.cmd.join(" ") || p.name}${p.cwd ? `\nin ${p.cwd}` : ""}`,
});

/** Group the poll by project, names A–Z and panes by start. Never by a figure: the result
 *  reaches guarded markup, and an order by CPU would repaint it on every poll. */
export function loadProjects(
  panes: PaneProcs[], left: LeftBehind[],
  paneOf: (sid: string) => LoadPaneIn | null,
  leftOf: (g: LeftBehind) => { name: string; accent: string },
): LoadProject[] {
  const by = new Map<string, LoadProject>();
  const at = (name: string, accent: string) => {
    let g = by.get(name);
    if (!g) { g = { name, accent, pids: [], panes: [], left: [] }; by.set(name, g); }
    return g;
  };
  for (const t of [...panes].sort((a, b) => a.started - b.started || a.sessionId.localeCompare(b.sessionId))) {
    const m = paneOf(t.sessionId);
    if (!m) continue;
    const { launch, later } = splitLaunch(t, m.agent);
    const pids = [...(t.root ? [t.root.pid] : []), ...t.procs.map((p) => p.pid)];
    if (!pids.length) continue;
    const g = at(m.project, m.accent);
    g.pids.push(...pids);
    g.panes.push({
      sid: t.sessionId, label: m.label, glyph: m.glyph, cls: m.cls, pids,
      work: hasWork(later) ? procRows(later).map(loadProc) : [], mcp: launch.length,
    });
  }
  for (const t of left) {
    const { name, accent } = leftOf(t);
    const g = at(name, accent);
    const pids = t.procs.map((p) => p.pid);
    g.pids.push(...pids);
    g.left.push({
      key: leftKey(t), pid: t.pid, started: t.started, label: procLabel(leftLead(t), 48), pids,
      n: t.procs.filter((p) => !isPlumbing(p)).length || t.procs.length,
    });
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The processes doing work, wrappers and an agent's own helpers excluded: the section's count. */
export const loadCount = (projects: LoadProject[]) =>
  projects.reduce((n, g) => n + g.left.reduce((k, l) => k + l.n, 0)
    + g.panes.reduce((k, p) => k + p.work.length, 0), 0);

/** Figure slots by key, for the tick: `all`, `p:<project>`, `s:<pane>`, `l:<tree>`, `<pid>`. */
export function loadSlots(projects: LoadProject[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  out.set("all", projects.flatMap((g) => g.pids));
  for (const g of projects) {
    out.set(`p:${g.name}`, g.pids);
    for (const p of g.panes) {
      out.set(`s:${p.sid}`, p.pids);
      for (const w of p.work) out.set(String(w.pid), [w.pid]);
    }
    for (const l of g.left) out.set(`l:${l.key}`, l.pids);
  }
  return out;
}

// Percent of ONE core, summed: a whole core spinning is the hog this section exists to find,
// and on a 16-core machine that reads as 6% of the machine.
export const HOT_CORE = 80;
export const WARM_CORE = 30;
export function loadHeat(core: number): "" | "warm" | "hot" {
  return core >= HOT_CORE ? "hot" : core >= WARM_CORE ? "warm" : "";
}

/** A slot's figures off the latest poll; a pid that has gone counts as nothing. */
export function slotFigures(pids: number[], by: Map<number, ProcInfo>, cores: number) {
  const procs = pids.map((p) => by.get(p)).filter((p): p is ProcInfo => !!p);
  const core = procs.reduce((n, p) => n + p.cpu, 0);
  return { core, cpu: machineCpu(procs, cores), mem: memOf(procs), gone: !procs.length };
}
