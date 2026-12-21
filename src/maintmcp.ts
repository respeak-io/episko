// Maintenance for agents, the half with effects: `maint_status` reads ./maintscan's cache and can
// reach no scan (test/maint.test.ts walks it); the two proposals run what a person's click runs,
// after the person said yes. The words and the gates are ./maintagent's (docs/mcp.md § Maintenance).

import { launchTogether } from "./actions";
import { openSheet } from "./cleanupui";
import { ask } from "./confirm";
import { dlog } from "./debug";
import { clampMaint, SESSION_EXTERNAL, weekDigest, type WeekPairIn } from "./maint";
import {
  checkArgs, checkPlan, checkQuestion, launchedText, type Launched, maintGoText, maintLines, nothingText, plannedRows, refusedText, scopeTo, sourceSaid, statusArgs, statusText, sweepText,
  type AgentProject, type CheckArgs, type CheckCtx, type MaintItem, type MaintRow, type Seen, type StatusArgs,
} from "./maintagent";
import {
  askingFor, fleetScanning, maintInput, maintOf, maintOn, maintPrefs, maintProjectList, maintSnap, maintWeek, runSource, runSweep, scanFleet, SWEEP_SOURCE, sweeps,
} from "./maintscan";
import { findSource } from "./maintsources";
import { briefLines, lineOf, planLines } from "./maintui";
import { termEngine } from "./state";
import type { Sess } from "./types";

export interface Said { text: string; isError?: boolean }

// ---------- maint_status: the cache, and nothing that fills it ----------

function seenOf(root: string): Seen {
  if (!maintOn(root)) return { is: "off" };
  const e = maintOf(root), inp = maintInput(root);
  if (e?.det && inp) return { is: "read", inp, at: e.at, kept: !!e.kept, checking: e.detecting || e.out > 0 };
  if (e?.err) return { is: "failed", why: e.err };
  const snap = maintSnap(root);
  return snap ? { is: "snap", snap } : { is: "never", checking: !!e?.detecting };
}
const agentProjects = (): AgentProject[] => maintProjectList().map(({ root, name }) => ({ root, name, seen: seenOf(root) }));

// The board's band over these projects (fleetui buildMaint), from marks alone.
function weekOf(list: readonly AgentProject[]) {
  const pairs: WeekPairIn[] = [], unmarked: string[] = [], unread: string[] = [];
  for (const { root, seen } of list) {
    if (seen.is === "off") continue;
    const w = maintWeek(root);
    if (w?.base) pairs.push({ root, base: w.base, now: w.now, th: clampMaint(maintInput(root)?.det?.config.thresholds) });
    else if (w) unmarked.push(root);
    else if (maintInput(root)?.det?.sources.length !== 0) unread.push(root);
  }
  return pairs.length || unmarked.length ? weekDigest(pairs, unmarked, unread, maintPrefs.public) : null;
}

function statusOf(list: readonly AgentProject[], a: StatusArgs, fleet: boolean, extras = true): string {
  return statusText(list, {
    now: Date.now(), fleet, facet: a.facet, on: maintPrefs.on === true, week: extras ? weekOf(list) : null, sweeps: extras ? sweeps : [],
  });
}

/** `own`: the calling session's own repo, which is all it is told about; null for the fleet session. */
export function maintStatus(args: Record<string, unknown>, own: string | null): Said {
  const a = statusArgs(args, own === null);
  if (typeof a === "string") return { text: a, isError: true };
  // A checkout of a repo is filed under its root, whichever of its folders the session runs in.
  const root = own === null ? null : maintProjectList().find((p) => p.root === own || p.keys.includes(own))?.root ?? own;
  return { text: statusOf(scopeTo(agentProjects(), root, a.project), a, own === null) };
}

// ---------- propose_maint_session: Brief N agents, after the sheet ----------

const nameOf = (root: string): string => maintProjectList().find((p) => p.root === root)?.name ?? root;

// Findings, worktrees and branches read now; nothing is cut or started before the sheet's yes.
export async function readMaintRows(items: readonly MaintItem[]): Promise<MaintRow[]> {
  const rows = maintLines(items, agentProjects(), lineOf), lines = rows.flatMap((r) => r.line ? [r.line] : []);
  return lines.length ? plannedRows(rows, await planLines(lines, nameOf), termEngine === "embedded" ? null : SESSION_EXTERNAL) : rows;
}

/** The sheet over rows already read; settles with what to tell the agent. */
export async function openMaintSheet(by: string, owner: string, items: readonly MaintItem[], rows: MaintRow[]): Promise<Said> {
  // Nothing to tick is nothing to ask: the agent gets the reasons, the person no sheet.
  if (rows.every((x) => x.refused)) return { text: nothingText(rows), isError: true };
  let went: MaintRow[] = [];
  const r = await openSheet(rows, {
    owner, again: () => readMaintRows(items),
    kind: {
      title: `${by} proposes agents for what Maintenance found`, hint: "Each brief is typed in, never sent", keep: "Start none", busy: "Starting…", danger: false, go: maintGoText,
      wait: { label: "Agents for Maintenance are waiting for you", sub: (n) => `${n} finding${n === 1 ? "" : "s"} the Fleet agent wants agents for`, glyph: "🔧" },
    },
    apply: (go) => { went = go; return startRows(go, launchTogether); },
  });
  return { text: launchedText(r.done, went, r.kept) };
}

async function startRows(go: readonly MaintRow[], session: typeof launchTogether): Promise<Launched> {
  // Found again by key: the facts may have moved while the sheet stood there.
  const lines = go.flatMap((x) => {
    const inp = x.line && maintOn(x.line.f.root) ? maintInput(x.line.f.root) : null, f = inp && lineOf(x.line!.f.root, x.line!.f.key, inp);
    return f && inp ? [{ f, inp }] : [];
  });
  const gone = go.filter((x) => !lines.some((l) => l.f.root === x.line?.f.root && l.f.key === x.line.f.key))
    .map((x) => ({ root: x.line!.f.root, key: x.line!.f.key, why: "it changed since it was proposed; read maint_status again" }));
  try {
    const done = lines.length ? await briefLines(lines, { nameOf, session }) : { started: [], refused: [], why: "every finding changed since" };
    return { ...done, refused: [...done.refused, ...gone] };
  } catch (e) {
    dlog("error", `maint proposal: ${e}`);
    return { started: [], refused: gone, why: `Episko failed: ${e}` };
  }
}

/** The same without the sheet, where every project named lets the Fleet agent start unasked. */
export async function startMaintRows(by: Sess, rows: readonly MaintRow[]): Promise<Said> {
  const go = rows.filter((x) => !x.refused);
  const done = await startRows(go, (label, list, notes) => launchTogether(label, list, notes, by));
  return { text: launchedText(done, go, rows.filter((x) => x.refused), true), isError: !done.started.length };
}

// ---------- propose_check: a person's click, asked for ----------

const ctxNow = (): CheckCtx => ({ prefs: maintPrefs, scanning: fleetScanning, sweepBy: SWEEP_SOURCE, asking: (root, id) => askingFor(root, [id]) });

/** What is asked for, or why nobody needs asking. */
export function readCheck(args: Record<string, unknown>): CheckArgs | string {
  const a = checkArgs(args), plan = typeof a === "string" ? a : checkPlan(a, agentProjects(), ctxNow());
  return typeof plan === "string" ? plan : a;
}

/** Asks, then runs it as the click would; `running` is called once the person said yes. */
export async function askCheck(a: CheckArgs, running: () => void): Promise<Said> {
  const first = checkPlan(a, agentProjects(), ctxNow());
  if (typeof first === "string") return { text: first, isError: true };
  const q = checkQuestion(a, first, ctxNow());
  if (!await ask(q.message, { title: q.title, kind: "info", okLabel: q.ok, cancelLabel: "Not now", unasked: true })) return { text: "The user declined, so nothing was checked. Do not ask again unless they bring it up." };
  // Gated again: a switch, an allowed server or a running check may have moved while the question stood.
  // Never wider than what was asked about.
  const now = checkPlan({ ...a, projects: first.roots }, agentProjects(), ctxNow());
  if (typeof now === "string") return { text: now, isError: true };
  if (now.hosts.some((h) => !first.hosts.includes(h))) return { text: "The server this project names changed while the question was open, so nothing connected. Propose it again.", isError: true };
  running();
  const tail = refusedText([...first.refused, ...now.refused]), said = (text: string): Said => ({ text: [text, tail].filter(Boolean).join("\n\n") });
  const after = () => agentProjects().filter((p) => now.roots.includes(p.root));
  if (a.kind === "advisory") {
    const p = runSweep(a.query, now.roots), run = sweeps[0]; // filed before its first await
    await p;
    return said(sweepText(run, Object.fromEntries(after().map((x) => [x.root, x.name])), Date.now()));
  }
  if (a.kind === "source") {
    const d = findSource(a.source)!;
    const got = await Promise.all(now.roots.map(async (root) => ({ name: nameOf(root), report: await runSource(root, d.id) })));
    return said([sourceSaid(d.label, got), statusOf(after(), { project: "", facet: d.facet }, true, false)].join("\n\n"));
  }
  await scanFleet(now.roots, true);
  return said(`The check finished.\n\n${statusOf(after(), { project: "", facet: null }, true, false)}`);
}
