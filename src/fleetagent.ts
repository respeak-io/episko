// The fleet session (docs/mcp.md § Fleet): an agent session in Episko's own folder whose tools see
// every project. What fleet_status says, what ask_session may ask, and what a cleanup it proposes
// may hold. ./mcp gathers the facts and ./cleanupui shows the sheet; nothing here decides alone.

/** One session as fleet_status lists it: open in a pane, or a shelved row. */
export interface FleetSess {
  id: string; title: string; state: string; open: boolean; lastActivity: number;
  answer: string | null; startedBy: string | null;
}
export interface FleetCheckout {
  path: string; branch: string; main: boolean; exists: boolean;
  dirty: number | null; // files with uncommitted changes; null when git could not say
  upstream: string; ahead: number; gone: boolean; merged: boolean;
  trunkAhead: number; // commits on top of the trunk, the measure for a branch never pushed
  sessions: FleetSess[];
}
export interface FleetRepo { name: string; path: string; trunk: string; ship?: string; checkouts: FleetCheckout[]; loose: FleetSess[] }

const ago = (now: number, at: number): string => {
  const m = Math.max(0, Math.round((now - at) / 60_000));
  return m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const oneLine = (t: string, n: number) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

function sessLine(s: FleetSess, now: number): string {
  const what = s.open ? s.state : `shelved, ${ago(now, s.lastActivity)}`;
  const by = s.startedBy ? `, started by ${s.startedBy}` : "";
  const said = s.answer ? ` · last said: "${oneLine(s.answer, 160)}"` : "";
  return `  - ${s.open ? "session" : "shelved"} ${s.id} · "${s.title}" · ${what}${by}${said}`;
}

/** Pushed, merged, gone: the facts a cleanup turns on, in the words a person checks them by. */
export function gitFacts(c: FleetCheckout, trunk: string): string {
  if (!c.exists) return "folder missing (git still lists it)";
  const parts = [c.dirty == null ? "uncommitted work unknown" : c.dirty ? `${c.dirty} uncommitted` : "clean"];
  if (!c.branch || c.branch === "(detached)") parts.push("detached HEAD");
  else if (c.gone) parts.push(`upstream ${c.upstream || "branch"} deleted`);
  else if (c.upstream) parts.push(c.ahead ? `${c.ahead} not pushed to ${c.upstream}` : `pushed to ${c.upstream}`);
  else parts.push(c.trunkAhead ? `never pushed, ${c.trunkAhead} commit${c.trunkAhead === 1 ? "" : "s"} on top of ${trunk || "the trunk"}` : "never pushed, nothing on top of the trunk");
  if (c.merged && !c.main) parts.push(`merged into ${trunk || "the trunk"}`);
  return parts.join(" · ");
}

export function fleetText(repos: readonly FleetRepo[], now: number, note = ""): string {
  if (!repos.length) return `${note ? `${note}\n\n` : ""}Episko knows no projects yet.`;
  const blocks = repos.map((r) => {
    const head = `## ${r.name} (${r.path})${r.trunk ? ` · trunk ${r.trunk}` : ""}${r.ship ? `\n${r.ship}` : ""}`;
    const rows = r.checkouts.flatMap((c) => [
      `- ${c.path} · ${c.branch || "(no branch)"}${c.main ? " (main checkout)" : ""} · ${gitFacts(c, r.trunk)}`,
      ...c.sessions.map((s) => sessLine(s, now)),
    ]);
    const loose = r.loose.length ? ["- sessions in no checkout git lists:", ...r.loose.map((s) => sessLine(s, now))] : [];
    return [head, ...rows, ...loose].join("\n");
  });
  return [note, ...blocks].filter(Boolean).join("\n\n");
}

/** One spelling per folder for comparing: forward slashes, no trailing one, one case. */
export const pathKey = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
/** Whether a session in `workdir` is the fleet session; `fleetDir` is empty until the backend named it. */
export const inFleet = (workdir: string, fleetDir: string): boolean => !!fleetDir && pathKey(workdir) === pathKey(fleetDir);

// ---------- the palette's Fleet group (docs/mcp.md § Fleet) ----------

export const FLEET_NEEDS = "The Fleet agent needs Claude Code or Codex";
/**
 * The CLI a new Fleet agent starts on: Episko's model when it is one of `clis` (installed and
 * taking Episko's tools, Claude first), else the first of them, so an API choice still has one.
 */
export function fleetCli<A extends { id: string }>(backend: { kind: string } | null, clis: readonly A[]): A | null {
  const kind = backend && backend.kind !== "api" ? backend.kind : "";
  return clis.find((a) => a.id === kind) ?? clis[0] ?? null;
}

/**
 * What another Fleet conversation would interrupt in the running one, as the question to ask first;
 * null when putting it on the shelf loses nothing. `procs` lists what it started that ends with it.
 */
export function fleetAsideText(busy: string, proposal: boolean, procs = ""): string | null {
  const ends = [busy ? `It is still going (${busy}); that turn will not finish.` : "", proposal ? "Its proposal is still undecided; it ends as declined." : ""].filter(Boolean);
  if (!ends.length && !procs) return null;
  return [["There is one Fleet agent at a time.", ...ends].join(" "), "Its conversation goes to the shelf, and ⌘K finds it there.", procs].filter(Boolean).join("\n\n");
}
/** Counts every session the sidebar shows, whoever started it; the fleet's own is not one of them. */
export function sessCounts(n: { open: number; external: number; shelved: number }): string {
  return [n.open ? `${n.open} open` : "", n.external ? `${n.external} outside Episko` : "", n.shelved ? `${n.shelved} shelved` : ""].filter(Boolean).join(" · ");
}
/** The running fleet session's provider, context and cost; a figure nobody reported is left out. */
export function fleetMeta(provider: string, ctxPct: number | null, cost: number | null): string {
  return [provider, ctxPct != null ? `${Math.round(ctxPct)}% ctx` : "", cost != null ? `$${cost.toFixed(2)}` : ""].filter(Boolean).join(" · ");
}
/** The fleet session's last answer as one line, from what the pane already holds; `when` is its question's time. */
export function lastAnswer(prompts: readonly { at: number; answer?: string; compact?: boolean }[], now: number): { when: string; text: string } | null {
  const said = prompts.filter((x) => !x.compact && x.answer), p = said[said.length - 1];
  const line = p?.answer?.split("\n").map((l) => l.trim()).find(Boolean);
  return p && line ? { when: ago(now, p.at), text: oneLine(line, 180) } : null;
}

/** Whether `q` (a project name or path fragment) picks this repo; empty picks all. */
export const repoMatches = (r: { name: string; path: string }, q: string): boolean =>
  !q.trim() || `${r.name}\n${r.path}`.toLowerCase().includes(q.trim().toLowerCase());

// ---------- ask_session ----------

export interface AskArgs { id: string; question: string; model: "haiku" | "sonnet" }
const ASK_MAX = 2_000; // summarize.rs's own cap

export function askArgs(a: Record<string, unknown>): AskArgs | string {
  const id = typeof a.id === "string" ? a.id.trim() : "";
  const question = typeof a.question === "string" ? a.question.trim() : "";
  if (!id) return "ask_session needs the id of a session, from fleet_status.";
  if (!question) return "ask_session needs a question.";
  if (question.length > ASK_MAX || question.includes("\0")) return `A question is plain text of at most ${ASK_MAX} characters.`;
  return { id, question, model: a.model === "sonnet" ? "sonnet" : "haiku" };
}
/** The same question to the same session joins the run already going, rather than paying twice. */
export const askKey = (a: AskArgs): string => `${a.id}\n${a.model}\n${a.question}`;

// ---------- propose_cleanup ----------

export type CleanupAction = "close" | "shelve" | "remove_worktree" | "forget";
export const CLEANUP_ACTIONS: readonly CleanupAction[] = ["close", "shelve", "remove_worktree", "forget"];
export interface CleanupItem { target: string; action: CleanupAction; reason: string }
const CLEANUP_MAX = 60;

export function cleanupArgs(a: Record<string, unknown>): CleanupItem[] | string {
  if (!Array.isArray(a.items) || !a.items.length) return "propose_cleanup needs `items`: what to close, each with a target, an action and a reason.";
  const out: CleanupItem[] = [];
  for (const raw of a.items as unknown[]) {
    const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const target = typeof o.target === "string" ? o.target.trim() : "";
    const action = CLEANUP_ACTIONS.find((x) => x === o.action);
    const reason = typeof o.reason === "string" ? o.reason.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (!target || !action) return `Every item needs a target and one of ${CLEANUP_ACTIONS.join(", ")}.`;
    if (!reason) return `Give "${target}" a reason the user can check.`;
    if (out.some((x) => x.target === target && x.action !== action)) return `"${target}" is in the list twice; give each target one action.`;
    if (!out.some((x) => x.target === target)) out.push({ target, action, reason });
  }
  if (out.length > CLEANUP_MAX) return `At most ${CLEANUP_MAX} items at once; propose the rest after.`;
  return out;
}

/** An item as the sheet shows it: refused ones are listed, unticked, with why. */
export interface CleanupRow extends CleanupItem { label: string; refused: string | null; warn?: string }

/** A close or shelve row whose session is mid-turn; the sheet's yes asks nothing more. */
export const STOPS_TURN = "Still working: this stops its turn";
/** What removing a checkout closes with it, since the sheet is the only question asked. */
export function closesText(open: number, working: number, shelved = 0): string | undefined {
  const lost = shelved ? `${open ? ". " : ""}${shelved === 1 ? "A session" : `${shelved} sessions`} shelved from it cannot be resumed afterwards` : "";
  if (!open) return lost || undefined;
  const closes = closesIn(open, working);
  return closes + lost;
}
function closesIn(open: number, working: number): string {
  const s = `Also closes ${open === 1 ? "the session" : `the ${open} sessions`} in it`;
  return working ? `${s}, ${working === 1 && open === 1 ? "which is" : `${working} of them`} still working` : s;
}
export interface CleanupOutcome { row: CleanupRow; done: boolean; note: string }

export const ACTION_WORD: Record<CleanupAction, string> = {
  close: "Close", shelve: "Shelve", remove_worktree: "Remove worktree", forget: "Forget",
};

/** The sheet's button: the whole outcome, never "Apply" alone. */
export function cleanupGoText(rows: readonly CleanupRow[], ticked: ReadonlySet<number>): string {
  const n: Record<CleanupAction, number> = { close: 0, shelve: 0, remove_worktree: 0, forget: 0 };
  rows.forEach((r, i) => { if (ticked.has(i) && !r.refused) n[r.action]++; });
  const parts = [
    n.close ? `close ${n.close}` : "", n.shelve ? `shelve ${n.shelve}` : "",
    n.remove_worktree ? `remove ${n.remove_worktree} worktree${n.remove_worktree === 1 ? "" : "s"}` : "",
    n.forget ? `forget ${n.forget}` : "",
  ].filter(Boolean);
  return parts.length ? `Clean up · ${parts.join(", ")}` : "";
}

/** Sessions go before the worktrees they may sit in, so a removal never closes them a second time. */
export const applyOrder = (a: CleanupRow, b: CleanupRow): number =>
  CLEANUP_ACTIONS.indexOf(a.action) - CLEANUP_ACTIONS.indexOf(b.action);

export function outcomeText(outcomes: readonly CleanupOutcome[] | null, kept: readonly CleanupRow[]): string {
  if (!outcomes) return "The user closed the sheet without cleaning anything up.";
  const line = (o: CleanupOutcome) => `- ${ACTION_WORD[o.row.action]} ${o.row.label}: ${o.done ? "done" : "not done"}${o.note ? ` (${o.note})` : ""}`;
  return [
    outcomes.length ? "The user confirmed:" : "The user ticked nothing.",
    ...outcomes.map(line),
    ...(kept.length ? ["Left as they are:", ...kept.map((r) => `- ${ACTION_WORD[r.action]} ${r.label}${r.refused ? ` (refused: ${r.refused})` : " (unticked)"}`)] : []),
  ].join("\n");
}
