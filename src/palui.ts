// The ⌘K palette's UI; the ranking rules are ./palette's and tested there. Renders on
// demand, never from renderAll(). Takes one host object rather than a dozen setters.

import { invoke } from "@tauri-apps/api/core";
import { $, FILE_MANAGER, IS_MAC, MOD, toast } from "./dom";
import { glyphIcon, icon, keyCap, type IconName } from "./svgicons";
import { basename, esc, escAttr, relTime, tilde } from "./format";
import { iconFor } from "./icons";
import { setEngine } from "./footer";
import { foldEveryCard, toggleInspCard } from "./actions";
import { CARDS, cardShown } from "./inspcards";
import { activeProjectCtx, launchLoose, launchWithText, runGit } from "./panes";
import { verbFor } from "./inspectorview";
import { askLeads, askOnEnter, bumpFrec, defaultSel, frecScore, homeRows, parsePal, scoreItem, startRows, stepSel, type Dir, type PalItem } from "./palette";
import { inLoose, LOOSE_LABEL } from "./loose";
import { openDormant, openExternal } from "./mirror";
import { extWorking, GCLASS } from "./sidebarview";
import { askIndex, commandChunks, search, settingChunks, type Chunk, type Hit } from "./askindex";
import {
  allowedTargets, ASK_SCHEMA, ASK_WORDS, askBudget, askPrompt, CMD_WORDS, fleetPrefill, isView, MAX_HITS, MODEL_SETTING, nowText, partialAnswer, POINTS, readAnswer, RUN_OK,
  type Answer, type Offer, type SetRow, type Target, type Turn, type ViewId,
} from "./askepisko";
import { valueLabel, type SetEntry } from "./setreg";
import { backendLabel } from "./eskmodel";
import { inlineMd } from "./changelog";
import { openMarkdown } from "./mdreader";
import { dlog } from "./debug";
import { endSpot, type Spot } from "./tourui";
import { canShelve, hasSessionState, isAgent, isClaude, phaseText, statusKey, taskStateText, type ExtSession, type Restorable, type Runnable, type Sess } from "./types";
import { openSend } from "./handoffui";
import { attnPending, dormantBusy, fleetDormant, fleetDot, fleetSession, orderedSessions, realProjects, urgencyRank, type FleetDot } from "./grouping";
import { sheetOpen, sheetWaiting, showSheet } from "./cleanupui";
import { clampMaint, findings, needsCount } from "./maint";
import { maintAny, maintInput, maintOn, maintProjectList } from "./maintscan";
import { FLEET_NEEDS, fleetCli, fleetMeta, inFleet, lastAnswer, sessCounts } from "./fleetagent";
import { openWt, removeWorktreeSession } from "./worktree";
import { openHistory } from "./historyui";
import {
  askTrust, openRunPicker, openTaskManager, runRunnable, runTargetCtx,
} from "./taskui";
import { discoverTasks, execCmd } from "./tasks";
import {
  accentFor, activeId, agentDef, inspCards, availEngines, briefClis, dormants, engineDef, episkoApis, episkoBackend, externals, fleetDir, keyPrefs,
  looseDir, mirror, sessions, termEngine,
  noModelNow,
} from "./state";
import { activeBind, comboKeys, type KeyAction } from "./keys";

// Everything a palette row can do that this module does not own; no-op defaults so it stands alone.
let host: {
  setActive: (id: string) => void;
  resolvePermission: (id: string, behavior: string) => void;
  openPlainTerminal: (opts?: { other?: boolean }) => void;
  closeSession: (id: string) => void;
  shelveSession: (id: string) => void;
  addProject: () => void;
  cycleSort: () => void;
  toggleInsp: () => void;
  toggleRail: () => void;
  requestLaunch: (project: string, path: string) => void;
  revealActiveFolder: () => void;
  openProjectFolder: (key: string) => void;
  openProjectFiles: () => void;
  openUsage: () => void;
  openFleet: () => void;
  setupAtlas: () => void;
  openMaint: (sub: "overview" | "security") => void; // Settings › Maintenance while it is switched off
  openFleetAgent: (prompt?: string) => void;
  newFleetAgent: () => void;
  /** `key` is `<tab>/<row>`; `hint` is the row's hint, more and aliases, for Ask Episko's index. */
  settingsItems: () => { key: string; label: string; sub: string; tabLabel: string; hint: string; run: () => void }[];
  openSettings: (tab?: string, row?: string) => void;
  /** What an agent may change (./setreg), and a change the user just accepted, applied with Undo. */
  setEntries: () => SetEntry[];
  applySetting: (key: string, value: string) => void;
  /** False while a tour chapter runs, which a spotlight never interrupts. */
  spotlight: (p: Spot, back?: () => void) => boolean;
} = {
  setActive: () => {}, resolvePermission: () => {},
  openPlainTerminal: () => {}, closeSession: () => {}, shelveSession: () => {}, addProject: () => {},
  cycleSort: () => {}, toggleInsp: () => {}, toggleRail: () => {},
  requestLaunch: () => {},
  revealActiveFolder: () => {}, openProjectFolder: () => {}, openProjectFiles: () => {},
  openUsage: () => {}, openFleet: () => {}, setupAtlas: () => {}, openMaint: () => {}, openFleetAgent: () => {}, newFleetAgent: () => {}, settingsItems: () => [],
  openSettings: () => {}, setEntries: () => [], applySetting: () => {}, spotlight: () => false,
};
export function setPaletteHost(h: typeof host) { host = h; }

// ---------- palette (⌘K) ----------
// Prefixes scope the search (⟩ commands, @ sessions/projects, / by state); "Needs you" is
// pinned on top. ⌘K on a session opens an action page you back out of with ⌫/Esc.
// `meta` sits right of the heading, `note` (trusted HTML) under the rows; an empty name draws no heading.
// The opening page sets `area` (above, or in one of two columns) and every group may set its `look`.
interface PalGroup {
  name: string; count?: number; back?: boolean; meta?: string; note?: string; items: PalItem[];
  area?: "top" | "left" | "right"; look?: "hero" | "chip" | "line" | "tile";
}
let palGroups: PalGroup[] = [];
let palFlat: PalItem[] = [];   // the selectable rows, in display order
let palSel = 0;
let palPage: "root" | "actions" | "list" | "answer" = "root";
let palList: "sessions" | "projects" = "sessions"; // what a "list" page holds
let palActionSess: Sess | null = null;

function sessionActions(s: Sess): PalItem[] {
  const mk = (label: string, glyph: string, run: () => void): PalItem => ({ kind: "action", key: "", label, labelHtml: esc(label), glyph, run });
  const a: PalItem[] = [mk("Jump to session", "→", () => host.setActive(s.id))];
  if (s.pendingPermId) {
    a.push(mk("Allow the pending permission", "✓", () => host.resolvePermission(s.pendingPermId!, "allow")));
    a.push(mk("Deny the pending permission", "✕", () => host.resolvePermission(s.pendingPermId!, "deny")));
    a.push(mk("Answer it in the terminal", "❯", () => host.resolvePermission(s.pendingPermId!, "terminal")));
  }
  if (isAgent(s)) {
    if (s.git) {
      const b = s.git.behind, ah = s.git.ahead;
      a.push(mk("Fetch from the remote", "↻", () => runGit(s.id, "fetch")));
      a.push(mk(b ? `Pull ${b} commit${b === 1 ? "" : "s"}` : "Pull (fast-forward only)", "↓", () => runGit(s.id, "pull")));
      a.push(mk(ah ? `Push ${ah} commit${ah === 1 ? "" : "s"}` : "Push", "↑", () => runGit(s.id, "push")));
    }
    a.push(mk("Open a terminal here", "❯", () => { host.setActive(s.id); host.openPlainTerminal(); }));
    // Home is no repository, so no worktree dialog for it.
    if (inLoose(s.workdir, looseDir)) a.push(mk("New session without project", "＋", () => { void launchLoose(); }));
    else if (inFleet(s.workdir, fleetDir)) a.push(mk("New Fleet conversation", "＋", () => host.newFleetAgent()));
    else a.push(mk("New session here…", "⑃", () => openWt(s.project, s.colorKey)));
    if (s.worktree) a.push(mk("Remove this worktree…", "⌫", () => removeWorktreeSession(s)));
  }
  // Outside the isAgent block: every pane kind has a real directory behind it, and unlike
  // `reveal` this one names *this session's* folder.
  a.push(mk(`Reveal folder in ${FILE_MANAGER}`, "◫", () => host.openProjectFolder(s.workdir)));
  // Shelve above Close, and only where a resume exists (`canShelve` in ./types).
  if (canShelve(s)) a.push(mk("Shelve session · stop it, keep the row", "⇩", () => host.shelveSession(s.id)));
  // The sheet says why when it cannot open; a palette row has no greyed state to say it with.
  if (isClaude(s) && canShelve(s) && !inLoose(s.workdir, looseDir)) a.push(mk("Send to… · hand it to another machine", "⇢", () => openSend(s.id)));
  a.push(mk("Close session", "✕", () => host.closeSession(s.id)));
  return a;
}
// A row names the ACTION its chord belongs to, never the chord: bindings change and this
// table is built once. Every `run` must be a closure over `host`, never a bare `host.method`:
// the table is evaluated before setPaletteHost runs, so a bare reference copies the no-op.
const PAL_CMDS: { key: string; label: string; glyph: string; run: () => void; act?: KeyAction }[] = [
  { key: "cmd:add", label: "Add a project folder…", glyph: "＋", run: () => host.addProject() },
  { key: "cmd:term", label: "Open a terminal in the current project", glyph: "❯", run: () => host.openPlainTerminal(), act: "terminal" },
  { key: "cmd:termother", label: "Open a terminal the other way round (own pane / beside the session)", glyph: "❯", run: () => host.openPlainTerminal({ other: true }), act: "terminalOther" },
  { key: "cmd:folder", label: `Reveal the current folder in ${FILE_MANAGER}`, glyph: "◫", run: () => host.revealActiveFolder(), act: "reveal" },
  { key: "cmd:files", label: "Find a file in this project…", glyph: "⌕", run: () => host.openProjectFiles(), act: "files" },
  { key: "cmd:run", label: "Run a task in the current project…", glyph: "▶", run: () => { void openRunPicker(); }, act: "runTask" },
  { key: "cmd:tasks", label: "Manage this project's tasks…", glyph: "✎", run: () => { void openTaskManager(); } },
  { key: "cmd:atlas", label: "Set up an atlas · every screen of this project's app as a map", glyph: "▤", run: () => host.setupAtlas() },
  { key: "cmd:hist", label: "Reopen a past session in this project…", glyph: "◷", run: () => { void openHistory(true); }, act: "history" },
  { key: "cmd:histall", label: "Session history · every project…", glyph: "◷", run: () => { void openHistory(false); } },
  { key: "cmd:sort", label: "Change the sidebar sort order", glyph: "⇅", run: () => host.cycleSort() },
  { key: "cmd:insp", label: "Toggle the inspector", glyph: "◨", run: () => host.toggleInsp(), act: "inspector" },
  { key: "cmd:rail", label: "Toggle the sidebar", glyph: "◧", run: () => host.toggleRail(), act: "sidebar" },
  { key: "cmd:usage", label: "Usage & spend · where the money and tokens went", glyph: "▥", run: () => host.openUsage() },
  { key: "cmd:fleet", label: "All projects · the fleet dashboard", glyph: "▦", run: () => host.openFleet() },
  { key: "cmd:fleetagent", label: "Fleet agent · an agent that sees every project", glyph: "◈", run: () => host.openFleetAgent() },
  { key: "cmd:fleetnew", label: "New Fleet conversation · shelves the running one", glyph: "＋", run: () => host.newFleetAgent() },
  { key: "cmd:loose", label: "New session without project", glyph: "＋", run: () => { void launchLoose(); } },
];
// The chord as it stands now, or nothing if cleared: a hint naming a dead shortcut is worse than none.
function palShortcut(act?: KeyAction): string[] | undefined {
  const keys = act ? comboKeys(activeBind(keyPrefs, act), IS_MAC) : [];
  return keys.length ? keys : undefined;
}
// One binding over nine digits; swap the "1–9" glyph for this session's own digit.
function palDigitShortcut(n: number): string[] | undefined {
  const keys = comboKeys(activeBind(keyPrefs, "sessionSwitch"), IS_MAC);
  if (!keys.length) return undefined;
  keys[keys.length - 1] = String(n);
  return keys;
}
// Typed into the fleet session's prompt and left for you to send, a resumed or new one included.
const FLEET_ASKS = ["What is still open?", "Start reviews for finished branches"];
const MAINT_ASK = "Fix what Maintenance found";
// From the cache alone: opening the palette checks nothing.
const maintNeeds = (): { project: string; n: number }[] => !maintAny() ? [] : maintProjectList().map(({ root, name }) => {
  const inp = maintOn(root) ? maintInput(root) : null;
  return { project: name, n: inp ? needsCount(findings(root, inp, clampMaint(inp.det?.config.thresholds))) : 0 };
}).filter((x) => x.n > 0);
// The sidebar's other sessions: those running in a terminal outside Episko, and the shelf, newest first.
// A shelved row that runs again somewhere is that session's row, not a second one.
const extProject = (e: ExtSession) => (inLoose(e.cwd, looseDir) ? LOOSE_LABEL : basename(e.repo_root || e.cwd));
const extTitle = (e: ExtSession) => e.name || basename(e.cwd);
const extState = (e: ExtSession) => (extWorking(e) ? "working" : "idle");
const shelf = (): Restorable[] => dormants.filter((d) => !dormantBusy(d)).sort((a, b) => b.lastActivity - a.lastActivity);
const shelfTitle = (d: Restorable) => d.title || d.branch || "session";
const SHELF_SHOWN = 5;
function outsideItem(e: ExtSession): PalItem {
  const label = `${extProject(e)} · ${extTitle(e)}`, key = e.repo_root || e.cwd;
  return { kind: "action", key: "", label, labelHtml: esc(label), sub: `outside Episko · ${extState(e)}`, sw: accentFor(key), icon: iconFor(key) || undefined, run: () => openExternal(e.session_id),
    line: { title: extTitle(e), proj: extProject(e), state: extState(e), cls: extWorking(e) ? GCLASS.working : GCLASS.idle, ext: true } };
}
function shelvedItem(d: Restorable): PalItem {
  const label = `${d.project} · ${shelfTitle(d)}`;
  return { kind: "action", key: "", label, labelHtml: esc(label), sub: `shelved · ${relTime(d.lastActivity)}`, sw: accentFor(d.colorKey), icon: iconFor(d.colorKey) || undefined, run: () => openDormant(d.id),
    line: { title: shelfTitle(d), proj: d.project, state: `shelved ${relTime(d.lastActivity)}`, cls: GCLASS.ended } };
}
// The opening page's top, from what the frontend already holds: no fleet_status, no agent call.
function fleetGroups(): PalGroup[] {
  const f = fleetSession();
  const meta = f ? fleetMeta(agentDef(f.provider ?? "")?.label ?? f.provider ?? "", f.ctxPct, f.cost) : "";
  const top: PalItem[] = [];
  const waits = sheetWaiting();
  if (waits) top.push({ kind: "action", key: "", ...waits, labelHtml: esc(waits.label), go: "Review", run: () => { void showSheet(); } });
  const said = f ? lastAnswer(f.prompts, Date.now()) : null;
  const note = said ? `<div class="pal-said"><span class="when">${esc(said.when)} · </span>${esc(said.text)}</div>` : undefined;
  const mk = (label: string, sub: string, glyph: string, run: () => void): PalItem => ({ kind: "action", key: "", label, labelHtml: esc(label), sub, glyph, run });
  const n = realProjects().length, sees = `sees ${n === 1 ? "your project" : `all ${n} projects`}`;
  const card: PalGroup[] = top.length ? [{ name: "", area: "top", items: top }] : [];
  // Nothing to run it on: a way on instead of a door that only toasts.
  if (!f && !fleetDormant() && !fleetCli(episkoBackend(), briefClis())) {
    return [...card, { name: "", area: "top", look: "hero", items: [mk(FLEET_NEEDS, "Install one of them; Settings › Model shows what Episko can use", "⚙",
      () => host.openSettings(MODEL_SETTING.tab, MODEL_SETTING.row))] }];
  }
  return [...card,
    { name: "", area: "top", look: "hero", note, items: [{ ...mk("Open the Fleet agent", f ? `${phaseText(f)} · ${sees}` : fleetDormant() ? `picks up your last conversation · ${sees}` : `an agent that ${sees}`, "◈", () => host.openFleetAgent()), end: meta }] },
    { name: "", area: "top", look: "chip", items: [...FLEET_ASKS, ...(maintNeeds().length ? [MAINT_ASK] : [])].map((q) => mk(q, "Typed into the Fleet agent's prompt, you send it", "❯", () => host.openFleetAgent(q))).concat(
      f || fleetDormant() ? mk("New conversation", "Starts an empty one; the last one goes to the shelf", "＋", () => host.newFleetAgent()) : []) },
  ];
}
// ---------- the opening page (docs/mcp.md § Fleet): a few of each, side by side, and a way to all ----------
const HOME_SESSIONS = 10, HOME_PROJECTS = 8, HOME_CMDS = 4;
// What fills the commands until you have used enough of them for a history.
const HOME_STARTERS = ["cmd:run", "cmd:histall", "cmd:loose", "cmd:add"];
const byFrec = (a: PalItem, b: PalItem) => frecScore(b.key) - frecScore(a.key);
const allRow = (label: string, run: () => void): PalItem => ({ kind: "action", key: "", label, labelHtml: esc(label), glyph: "→", stay: true, run });
const openPalList = (what: typeof palList) => () => { palPage = "list"; palList = what; palType(""); };
function homeGroups(sess: PalItem[], launch: PalItem[], cmds: PalItem[], tasks: PalItem[]): PalGroup[] {
  const f = fleetSession(), shelved = shelf();
  const mine = sess.filter((i) => i.session !== f); // its row is the one on top
  const rows = [
    ...mine.map((it) => { const s = it.session!; return { it, rank: s.attention ? 0 : attnPending(s) ? 1 : s.kind === "agent" ? 2 : 4, at: s.lastActivity }; }),
    ...externals.map((e) => ({ it: outsideItem(e), rank: extWorking(e) ? 3 : 5, at: e.status_updated_at ?? 0 })),
    ...shelved.map((d) => ({ it: shelvedItem(d), rank: 5, at: d.lastActivity })),
  ];
  const shown = homeRows(rows, HOME_SESSIONS).map((r) => r.it);
  if (rows.length > shown.length) shown.push(allRow(`All ${rows.length} sessions`, openPalList("sessions")));
  const projects = [...launch].sort(byFrec).slice(0, HOME_PROJECTS);
  if (launch.length > projects.length) projects.push(allRow(`All ${launch.length} projects`, openPalList("projects")));
  const used = [...cmds, ...tasks].filter((i) => frecScore(i.key) > 0).sort(byFrec);
  const todo = [...used, ...HOME_STARTERS.flatMap((k) => cmds.filter((i) => i.key === k && !used.includes(i)))].slice(0, HOME_CMDS);
  const counts = sessCounts({ open: mine.filter((i) => i.session!.kind === "agent").length, external: externals.length, shelved: shelved.length });
  return [
    ...fleetGroups(),
    { name: "Sessions", area: "left", look: "line", meta: counts, items: shown, note: shown.length ? undefined : `<div class="ask-note">None yet. Pick a project to start one.</div>` },
    ...(projects.length ? [{ name: "New session in", area: "right", look: "tile", items: projects } as PalGroup] : []),
    { name: "Commands", area: "right", look: "line", items: [...todo, allRow("All commands", () => palType("⟩"))] },
  ];
}
function palType(text: string) { const inp = $("palInput") as HTMLInputElement; inp.value = text; palSel = 0; refreshPal(); inp.focus(); }
function buildPalGroups(raw: string): PalGroup[] {
  if (palPage === "actions" && palActionSess) {
    const t = raw.trim();
    const items = sessionActions(palActionSess).map((it) => scoreItem(it, t)).filter(Boolean) as PalItem[];
    items.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const label = palActionSess.title || palActionSess.branch || "session";
    return [{ name: `${palActionSess.project} · ${label}`, back: true, items }];
  }
  if (palPage === "answer" && askView) return answerGroups(askView);
  const { mode, term } = palPage === "list" ? { mode: "all" as const, term: raw.trim() } : parsePal(raw);
  if (mode === "ask") {
    return [{ name: "Ask Episko", items: term ? [askItem(term)] : [], note: term ? undefined : `<div class="ask-note">Ask anything about Episko: where a setting is, what a view shows, how to start something.</div>` }];
  }
  const searchTerm = mode === "filter" ? "" : term;   // in /filter mode the term is a state, not a name
  const emptyTerm = !searchTerm;
  const order = new Map(orderedSessions().map((s, i) => [s.id, i]));
  const stateOf = (s: Sess) => (s.attention ? "waiting" : s.phase);
  const matchesState = mode === "filter" && term ? (s: Sess) => stateOf(s).startsWith(term.toLowerCase()) : () => true;

  const sessCands: PalItem[] = [...sessions.values()].filter(matchesState).map((s) => {
    const i = order.get(s.id);
    // An agent pane's `title` is its CLI's name, so the `||` chain lands on "Codex"; no arm of its own.
    const label = `${s.project} · ${s.kind === "task" ? (s.run?.label ?? "task") : s.title || s.branch || (s.kind === "shell" ? "shell" : "session")}`;
    const sub = s.kind === "shell" ? "shell"
      : s.kind === "task" ? `task · ${taskStateText(s)}`
      : isAgent(s) && !hasSessionState(s) ? `agent · ${s.phase === "ended" ? "exited" : "running"}`
      : `${verbFor(s).toLowerCase()}${s.ctxPct != null ? ` · ${Math.round(s.ctxPct)}% ctx` : ""}${s.cost != null ? ` · $${s.cost.toFixed(2)}` : ""}`;
    return { kind: "session", key: "session:" + s.id, label, labelHtml: esc(label), sub, sw: accentFor(s.colorKey), icon: iconFor(s.colorKey) || undefined, shortcut: i != null && i < 9 ? palDigitShortcut(i + 1) : undefined, session: s, run: () => host.setActive(s.id),
      line: { title: label.slice(s.project.length + 3), proj: s.project, state: s.attention ? "needs you" : s.kind === "shell" ? "shell" : s.kind === "task" ? taskStateText(s) : sub.split(" · ")[isAgent(s) && !hasSessionState(s) ? 1 : 0], cls: GCLASS[statusKey(s)] ?? GCLASS.idle } };
  });
  // Discovery is async; this reads a cache the palette warms on open, corrected in place.
  const taskCands: PalItem[] = palTasks.map((r) => ({
    kind: "task", key: "task:" + r.id, label: `Run ${r.label}`, labelHtml: esc(`Run ${r.label}`),
    sub: `${r.source} · ${execCmd(r)}`, glyph: r.blocked ? "⃠" : "▶",
    run: () => {
      const c = runTargetCtx(); if (!c) return;
      const o = { colorKey: c.colorKey, worktree: c.worktree, branch: c.branch, discoveredIn: c.workdir };
      if (r.id.endsWith(":__untrusted")) { void askTrust(c.colorKey, c.project, r.source); return; }
      runRunnable(r, c.project, o);
    },
  }));
  // Same source as the sidebar (allProjects): an externally detected project is just as launchable.
  const launchCands: PalItem[] = realProjects().map((p) => ({ kind: "launch", key: "launch:" + p.path, label: `Launch ${p.name}`, labelHtml: esc(`Launch ${p.name}`), sub: tilde(p.path), sw: accentFor(p.path), icon: iconFor(p.path) || undefined, run: () => host.requestLaunch(p.name, p.path) }));
  const cmdCands: PalItem[] = PAL_CMDS.map((c) => ({ kind: "command", key: c.key, label: c.label, labelHtml: esc(c.label), sub: "command", glyph: c.glyph, shortcut: palShortcut(c.act), run: c.run }));
  // The inspector's view toggles, the twin of its right-click menu: what the label says is what runs now.
  for (const c of CARDS) {
    const on = cardShown(inspCards, c.id);
    const label = `Inspector: ${on ? "hide" : "show"} ${c.label}`;
    cmdCands.push({ kind: "command", key: `insp:${c.id}`, label, labelHtml: esc(label), sub: "command", glyph: "◨", run: () => toggleInspCard(c.id) });
  }
  for (const fold of [true, false]) {
    const label = `Inspector: ${fold ? "fold" : "unfold"} every card`;
    cmdCands.push({ kind: "command", key: `insp:${fold ? "fold" : "unfold"}`, label, labelHtml: esc(label), sub: "command", glyph: "◨", run: () => foldEveryCard(fold) });
  }
  for (const id of availEngines) { const d = engineDef(id); cmdCands.push({ kind: "command", key: "engine:" + id, label: `New sessions in ${d.label}`, labelHtml: esc(`New sessions in ${d.label}`), sub: d.sub, on: id === termEngine, glyph: id === "embedded" ? "▤" : "⧉", run: () => setEngine(id) }); }

  const setCands: PalItem[] = host.settingsItems().map((s) => ({ kind: "command", key: "setting:" + s.key, label: s.label, labelHtml: esc(s.label), sub: s.sub, glyph: "⚙", run: s.run }));

  const score = (arr: PalItem[]) => arr.map((it) => scoreItem(it, searchTerm)).filter(Boolean) as PalItem[];
  const byScore = (a: PalItem, b: PalItem) => (b.score ?? 0) - (a.score ?? 0);
  const sessNatural = (a: PalItem, b: PalItem) => urgencyRank(a.session!) - urgencyRank(b.session!) || b.session!.lastActivity - a.session!.lastActivity;

  const sess = score(sessCands), launch = score(launchCands), cmds = score(cmdCands), tsk = score(taskCands);
  const sets = (mode === "all" || mode === "cmd") && !emptyTerm ? score(setCands).sort(byScore) : [];
  // `attnPending`, not `needsYou`: a session visited since it finished is not pinned on top (./attn).
  const needy = sess.filter((i) => attnPending(i.session!)).sort(emptyTerm ? sessNatural : byScore);
  const rest = sess.filter((i) => !attnPending(i.session!)).sort(emptyTerm ? sessNatural : byScore);

  if (palPage === "root" && emptyTerm && mode === "all") return homeGroups([...needy, ...rest], launch, cmds, tsk);
  if (palPage === "list" && palList === "projects") return [{ name: "New session in", count: launch.length, back: true, look: "tile", items: launch.sort(emptyTerm ? byFrec : byScore) }];

  const groups: PalGroup[] = [];
  if (mode !== "cmd" && needy.length) groups.push({ name: "Needs you", count: needy.length, items: needy });
  if (mode !== "cmd" && rest.length) groups.push({ name: "Sessions", count: rest.length, items: rest });
  const others = mode === "all" || mode === "sess";
  const outside = others ? score(externals.map(outsideItem)) : [], shelved = others ? score(shelf().map(shelvedItem)) : [];
  if (!emptyTerm) { outside.sort(byScore); shelved.sort(byScore); }
  if (outside.length) groups.push({ name: "Outside Episko", count: outside.length, items: outside });
  const shelfMax = palPage === "list" ? Infinity : SHELF_SHOWN;
  if (shelved.length) groups.push({ name: "Shelved", count: shelved.length, items: shelved.slice(0, shelfMax), meta: shelved.length > shelfMax ? `${emptyTerm ? "newest" : "best"} ${SHELF_SHOWN}; type to find the rest` : undefined });
  if (palPage === "list") return groups.map((g, i) => ({ ...g, look: "line", back: !i }));
  if (mode === "all" || mode === "sess") { const l = [...launch].sort(emptyTerm ? byFrec : byScore); if (l.length) groups.push({ name: "Launch", items: l }); }
  if (mode === "all" || mode === "sess") { const t = [...tsk].sort(emptyTerm ? byFrec : byScore); if (t.length) groups.push({ name: "Tasks", count: t.length, items: t }); }
  if (mode === "all" || mode === "cmd") { const c = [...cmds].sort(emptyTerm ? byFrec : byScore); if (c.length) groups.push({ name: "Commands", items: c }); }
  // Settings only once there is a term: forty rows would swamp an empty palette.
  if (sets.length) groups.push({ name: "Settings", items: sets });
  // Only under free text, where the ask row goes above it: after a prefix, Enter on nothing is nothing.
  if (!groups.length && mode === "all") groups.push({ name: "No matches", items: [{ kind: "fallback", key: "", label: "Add a project folder…", labelHtml: esc("Add a project folder…"), glyph: "＋", run: () => host.addProject() }] });
  if (mode === "all" && !emptyTerm) {
    const best = [...sess, ...outside, ...shelved, ...launch, ...cmds, ...tsk, ...sets].reduce<number | null>((m, i) => Math.max(m ?? -Infinity, i.score ?? 0), null);
    if (askLeads(term, best, ASK_WORDS)) groups.unshift({ name: "", items: [{ ...askItem(term), lead: askOnEnter(term, best, ASK_WORDS) }] });
    else groups.push({ name: "Ask", items: [askItem(term)] });
  }
  const here = hereProject();
  const starts = startRows(term, mode, here?.project ?? null, (where) => {
    if (where === "loose") void launchLoose(term);
    else if (here) void launchWithText(here.project, here.path, { colorKey: here.path }, term);
  });
  if (starts.length) groups.push({ name: "New session", items: starts });
  return groups;
}
// The project on screen for "New session in …": neither the fleet's folder nor home is one.
function hereProject(): { project: string; path: string } | null {
  const c = activeProjectCtx();
  return c && !inFleet(c.path, fleetDir) && !inLoose(c.path, looseDir) ? c : null;
}
function runPalItem(it: PalItem | undefined) {
  if (!it) return;
  if (it.kind === "ask" || it.stay) { it.run(); return; } // a page of the palette, which stays open
  bumpFrec(it.key); closePalette(); it.run();
}
function openPalActions(s: Sess) { palPage = "actions"; palActionSess = s; palType(""); }
function popPalPage() { palPage = "root"; palActionSess = null; palType(""); }
// Glyphs this table means differently from ./svgicons' shared map, or that it has no entry for.
const PAL_IC: Record<string, IconName> = {
  "→": "arrowRight", "↑": "arrowUp", "↓": "arrowDown", "▤": "squareTerminal", "⧉": "appWindow",
  "⃠": "ban", "▥": "chartColumn", "¶": "fileText", "🔧": "wrench",
};
const palIcon = (g?: string) => (!g ? icon("chevronRight", "solo") : PAL_IC[g] ? icon(PAL_IC[g], "solo") : glyphIcon(g));
const capsHtml = (keys: string[]) => keys.map((k) => `<span class="k">${keyCap(esc(k))}</span>`).join("");
const palPic = (it: PalItem) => it.icon ? `<img class="pal-icimg" src="${it.icon}" alt="" />` : it.sw ? `<span class="pal-sw" style="background:${it.sw}"></span>` : palIcon(it.glyph);
// What a row says between its icon and its hint. `.pal-item[data-i]` around it is what clicks and arrows find.
function palRowBody(it: PalItem, look: PalGroup["look"], typed: boolean): string {
  const l = look === "line" && !it.stay ? it.line : undefined;
  if (l) {
    const name = typed ? `<span class="pl-t">${it.labelHtml}</span>` : `<span class="pl-t">${esc(l.title)}</span><span class="pl-p">${esc(l.proj)}</span>`;
    return `<span class="pl">${name}</span>${l.ext ? `<span class="ext-tag" title="Running outside Episko">ext</span>` : ""}<span class="pl-s ${l.cls}">${esc(l.state)}</span>`;
  }
  if (look === "line" || look === "chip" || look === "tile") return `<span class="pl"><span class="pl-t">${it.labelHtml.replace(/^Launch /, "")}</span></span>`;
  return `<span class="pal-main"><span class="pm">${it.labelHtml}</span>${it.sub ? `<span class="ps">${esc(it.sub)}</span>` : ""}</span>`;
}
function palHint(it: PalItem, look: PalGroup["look"]): string {
  if (look === "chip" || look === "tile" || (look === "line" && it.line)) return "";
  if (it.go) return `<span class="pal-go">${esc(it.go)}</span>${it.shortcut ? `<span class="pal-sh">${capsHtml(it.shortcut)}</span>` : ""}`;
  if (it.end) return `<span class="pal-end">${esc(it.end)}</span>`;
  if (it.shortcut) return `<span class="pal-sh">${capsHtml(it.shortcut)}</span>`;
  if (it.session) return `<span class="pal-sh actions">${capsHtml([MOD, "K"])}</span>`;
  return it.on ? `<span class="pal-sh on">${icon("check", "solo")}</span>` : "";
}
const palSplit = () => palGroups.some((g) => g.look === "tile" || g.look === "chip"); // rows side by side
function renderPal() {
  let idx = 0;
  const typed = !!($("palInput") as HTMLInputElement).value.trim();
  const draw = (g: PalGroup) => {
    const rows = g.items.map((it) => {
      const i = idx++;
      const cls = `pal-item${it.go ? ` pal-card${it.accent ? " pal-accent" : ""}` : ""}${g.look ? ` pal-${g.look}` : ""}${it.stay ? " pal-all" : ""}${i === palSel ? " on" : ""}`;
      const tip = g.look === "chip" || g.look === "tile" ? it.sub : g.look === "line" ? it.label : "";
      return `<div class="${cls}" data-i="${i}"${tip ? ` title="${escAttr(tip)}"` : ""}><span class="pal-ic">${palPic(it)}</span>${palRowBody(it, g.look, typed)}${palHint(it, g.look)}</div>`;
    }).join("");
    const head = g.name ? `<div class="pal-gh">${g.back ? icon("arrowLeft") : ""}${esc(g.name)}${g.count ? `<span class="gc">${g.count}</span>` : ""}${g.meta ? `<span class="gm">${esc(g.meta)}</span>` : ""}</div>` : "";
    return `${head}${g.look === "chip" || g.look === "tile" ? `<div class="pal-${g.look}s">${rows}</div>` : rows}${g.note ?? ""}`;
  };
  // Drawn in this order, which is also palFlat's: `data-i` counts across the areas.
  const part = (area: PalGroup["area"]) => palGroups.filter((g) => g.area === area).map(draw).join("");
  const home = palGroups.some((g) => g.area);
  const html = home ? `${part("top")}<div class="pal-cols"><div>${part("left")}</div><div>${part("right")}</div></div>` : part(undefined);
  $("palette").classList.toggle("home", palSplit());
  $("palList").innerHTML = html || `<div class="pal-item"><span class="pal-main"><span class="pm" style="color:var(--muted)">No matches</span></span></div>`;
  $("palList").querySelectorAll<HTMLElement>(".pal-item[data-i]").forEach((el) => el.addEventListener("click", () => runPalItem(palFlat[+el.dataset.i!])));
  const foot = $("palFoot");
  const asking = askView && (askView.phase === "index" || askView.phase === "asking");
  foot.innerHTML = palPage === "actions" || palPage === "list"
    ? `<span>${keyCap("↵")} run</span><span>${keyCap("⌫")} back</span><span class="sp"></span><span>esc back</span>`
    : palPage === "answer"
      ? (asking ? `<span class="sp"></span><span>esc cancel</span>`
        : `<span>${keyCap("↵")} run</span>${askView?.phase === "answer" ? `<span>${keyCap("⇥")} follow-up</span>` : ""}<span class="sp"></span><span>esc back to search</span>`)
      : `<span class="pf-mode">⟩ command</span><span>@ project</span><span>/ state</span><span>? ask</span><span class="sp"></span>${palFlat.some((i) => i.kind === "ask") ? `<span>${keyCap("⇥")} ask</span>` : ""}<span>${IS_MAC ? keyCap("⌘") + "K" : "Ctrl+K"} actions · esc</span>`;
  $("palList").querySelector(".pal-item.on")?.scrollIntoView({ block: "nearest" });
}
function refreshPal(keep?: PalItem) {
  palGroups = buildPalGroups(($("palInput") as HTMLInputElement).value);
  palFlat = palGroups.flatMap((g) => g.items);
  // Enter opens the best match, and asks when there is none. It never starts on a setting change
  // or a new session, which wait for a choice of their own.
  palSel = keep ? palFlat.findIndex((x) => x.kind === keep.kind && x.key === keep.key && x.label === keep.label) : -1;
  if (palSel < 0) palSel = defaultSel(palFlat);
  renderPal();
}
let palTasks: Runnable[] = [];
let palOpenedAt = Date.now(); // the header dot's green is "finished since you last looked here"
let kbarDot: FleetDot | null = null;
/** The fleet session's dot on the header's search field; called from renderAll, class set only on change. */
export function renderKbar() {
  const d = fleetDot(sheetOpen(), palOpenedAt);
  if (d === kbarDot) return;
  kbarDot = d;
  $("kbar").className = d ? `kbar f-${d}` : "kbar";
}
export function openPalette() {
  endSpot(); // its dimmed layer lies above the palette
  palPage = "root"; palActionSess = null; palSel = 0;
  palOpenedAt = Date.now();
  renderKbar();
  const c = runTargetCtx();
  palTasks = [];
  if (c) void discoverTasks(c.workdir, c.colorKey).then((l) => {
    palTasks = l;
    if (!$("palette").classList.contains("show") || palPage !== "root") return;
    refreshPal(palSel === defaultSel(palFlat) ? undefined : palFlat[palSel]); // a row already moved to stays chosen
  });
  $("scrim").classList.add("show");
  $("palette").classList.add("show");
  ($("palInput") as HTMLInputElement).value = "";
  refreshPal();
  setTimeout(() => ($("palInput") as HTMLInputElement).focus(), 30);
}
export function closePalette() {
  $("scrim").classList.remove("show"); $("palette").classList.remove("show"); palPage = "root"; palActionSess = null;
  stopAsk(); // one already answered stays for Back to the answer
  askChrome(false);
}

// ---------- Ask Episko (docs/ask.md) ----------
// The model only names targets from ./askepisko's lists; everything an offer does is run here.
interface AskView {
  q: string;
  phase: "index" | "asking" | "answer" | "fallback";
  by: string;          // the backend's name
  hits: Hit[];
  earlier?: Turn;
  typed?: string;      // the answer so far, while it is still being written
  answer?: Answer;
  targets?: Target[];
  note?: string;       // why there is no answer
}
let askView: AskView | null = null;
let askReq = 0;
let askLive: string | null = null;   // the ask_id of the model call still out, if any

/** Drop the reply on its way and end the run behind it, which is still spending. */
function stopAsk() {
  askReq++;
  if (askLive) void invoke<boolean>("stop_ask", { askId: askLive }).catch(() => false);
  askLive = null;
}

const askItem = (term: string): PalItem => ({
  kind: "ask", key: "", label: `Ask Episko: “${term}”`, labelHtml: esc(`Ask Episko: “${term}”`),
  sub: "searches the docs, settings and commands, and answers in a few sentences", glyph: "✦", shortcut: ["⇥"],
  run: () => { void startAsk(term); },
});

function askChunks(): Chunk[] {
  const rows = host.settingsItems().map((r) => {
    const [tab, ...row] = r.key.split("/");
    return { tab, row: row.join("/"), label: r.label, hint: r.hint, tabLabel: r.tabLabel };
  });
  return [...settingChunks(rows), ...commandChunks(PAL_CMDS.map((c) => ({ key: c.key, label: c.label, words: CMD_WORDS[c.key] })))];
}

function openChunk(c: Chunk) {
  if (c.kind === "setting" && c.target) host.settingsItems().find((r) => `setting:${r.key}` === c.target)?.run();
  else if (c.kind === "command") PAL_CMDS.find((x) => x.key === c.target)?.run();
  else if (c.path) void openMarkdown(c.path, c.slug ?? "");
}

const VIEW_RUN: Record<ViewId, () => void> = {
  "view:fleet": () => host.openFleet(),
  "view:maint": () => host.openMaint("overview"),
  "view:maint-security": () => host.openMaint("security"),
  "view:usage": () => host.openUsage(),
  "view:history": () => { void openHistory(false); },
  "view:settings": () => host.openSettings(),
};
const RUNNABLE = new Set<string>(RUN_OK);

/** An offer, checked again against the live app: a row, session or command gone since is a no-op. */
function runOffer(o: Offer, v: AskView) {
  if (o.kind === "point") {
    const p = POINTS.find((x) => x.id === o.target);
    if (p && !host.spotlight(p, () => reopenAnswer(v))) { reopenAnswer(v); toast("The tour is running; it shows one thing at a time"); }
  } else if (o.kind === "run") {
    if (RUNNABLE.has(o.target)) PAL_CMDS.find((c) => c.key === o.target)?.run();
  } else if (o.kind === "set") {
    if (o.value != null) host.applySetting(o.target, o.value); // checked again there, against the registry as it is now
  } else if (o.target.startsWith("setting:")) {
    host.settingsItems().find((r) => `setting:${r.key}` === o.target)?.run();
  } else if (o.target.startsWith("session:")) {
    const id = o.target.slice("session:".length);
    if (sessions.has(id)) host.setActive(id);
  } else if (isView(o.target)) VIEW_RUN[o.target]();
}

const OFFER_GLYPH: Record<Offer["kind"], string> = { point: "◉", open: "→", run: "▶", set: "⚙" };
// A change reads as from → to with the value as it is now, and waits for Apply (docs/ask.md).
function setOfferItem(o: Offer, v: AskView, n: number): PalItem {
  const e = host.setEntries().find((x) => x.key === o.target);
  const label = e ? `${e.label}: ${valueLabel(e, e.read())} → ${valueLabel(e, o.value ?? "")}` : o.label;
  const sub = `${e ? `Settings › ${e.tabLabel} · ` : ""}changes nothing until you apply it`;
  return { kind: "action", key: "", label, labelHtml: esc(label), sub, glyph: OFFER_GLYPH.set, go: "Apply", accent: true, shortcut: [MOD, String(n)], run: () => runOffer(o, v) };
}
function offerItem(o: Offer, v: AskView, n: number): PalItem {
  if (o.kind === "set") return setOfferItem(o, v, n);
  const t = v.targets?.find((x) => x.kind === o.kind && x.target === o.target);
  const sub = o.kind === "point" ? `shows ${t?.label ?? "it"} on screen` : t?.label ?? "";
  return { kind: "action", key: "", label: o.label, labelHtml: esc(o.label), sub, glyph: OFFER_GLYPH[o.kind], shortcut: [MOD, String(n)], run: () => runOffer(o, v) };
}
/** ⌘1–⌘3 on an answer page run its offers, from the search field or the follow-up. */
function offerKey(e: KeyboardEvent): boolean {
  const n = /^[1-9]$/.test(e.key) && (e.metaKey || e.ctrlKey) && palPage === "answer" ? +e.key : 0;
  if (!n) return false;
  // Swallowed even past the last offer, or the window's handler switches sessions under the palette.
  e.preventDefault(); e.stopPropagation();
  const v = askView, o = v?.answer?.offers[n - 1];
  if (v && o) { closePalette(); runOffer(o, v); }
  return true;
}
const CHUNK_GLYPH: Record<Chunk["kind"], string> = { guide: "¶", doc: "¶", setting: "⚙", command: "▶" };
const hitItem = (c: Chunk): PalItem =>
  ({ kind: "action", key: "", label: c.title, labelHtml: esc(c.title), sub: c.where, glyph: CHUNK_GLYPH[c.kind], run: () => openChunk(c) });

const paras = (t: string) => t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${inlineMd(p).replace(/\n/g, "<br>")}</p>`).join("");

function answerGroups(v: AskView): PalGroup[] {
  if (v.phase === "index" || v.phase === "asking") {
    if (v.typed) return [{ name: `Episko · ${v.by}`, items: [], note: `<div class="ask-ans ask-live">${paras(v.typed)}</div>` }];
    const read = v.phase === "asking" ? v.hits.slice(0, MAX_HITS) : [];
    const what = v.phase === "index" ? "Looking through the docs, settings and commands"
      : !read.length ? `${v.by} is looking at what is open in Episko`
      : `${v.by} is reading ${read.length} source${read.length === 1 ? "" : "s"}`;
    const rows = read.map((h) => `<li><b>${esc(h.chunk.title)}</b> ${esc(h.chunk.where)}</li>`).join("");
    return [{ name: "Episko", items: [], note: `<div class="ask-wait"><span class="ask-dots"><i></i><i></i><i></i></span>${esc(what)}</div>${rows ? `<ul class="ask-read">${rows}</ul>` : ""}` }];
  }
  if (v.phase === "answer" && v.answer) {
    const a = v.answer;
    // A command chip runs it, so only the harmless ones get one.
    const chips = a.sources.map((c, i) => c.kind === "command" && !RUNNABLE.has(c.id) ? "" : `<button class="ask-chip" type="button" data-askchip="${i}" title="${escAttr(c.title)}">${esc(c.where)}</button>`).join("");
    const n = a.sources.length;
    const rows = a.offers.map((o, i) => offerItem(o, v, i + 1));
    rows.push({
      kind: "action", key: "", label: "Continue with the Fleet agent", labelHtml: esc("Continue with the Fleet agent"),
      sub: "opens it with this question and answer in its prompt, for you to send", glyph: "◈",
      run: () => host.openFleetAgent(fleetPrefill({ q: v.q, a: a.answer })),
    });
    return [
      { name: `Episko · ${v.by}${n ? ` · from ${n} source${n === 1 ? "" : "s"}` : ""}`, items: [], note: `<div class="ask-ans">${paras(a.answer)}${chips ? `<div class="ask-chips">${chips}</div>` : ""}</div>` },
      { name: "Next", items: rows },
    ];
  }
  const model: PalItem = { kind: "action", key: "", label: "Open Settings › Model", labelHtml: esc("Open Settings › Model"), sub: "choose what answers Episko's questions", glyph: "⚙", run: () => host.openSettings(MODEL_SETTING.tab, MODEL_SETTING.row) };
  return [
    { name: "No answer", items: [], note: `<div class="ask-note">${esc(v.note ?? "")}</div>` },
    { name: "", items: [model] },
    ...(v.hits.length ? [{ name: "From the docs, settings and commands", items: v.hits.map((h) => hitItem(h.chunk)) }] : []),
  ];
}

function askChrome(on: boolean) {
  $("palette").classList.toggle("asking", on);
  $("palFollow").classList.toggle("show", on && askView?.phase === "answer");
}
function showAsk() {
  if (palPage !== "answer" || !$("palette").classList.contains("show")) return;
  askChrome(true);
  refreshPal();
}
/** headless.rs's `ask-text`: the raw answer so far of the ask still out. */
export function onAskText(ev: { askId: string; text: string }) {
  const v = askView, t = ev.askId === askLive ? partialAnswer(ev.text) : "";
  if (!v || !t || t === v.typed) return;
  v.typed = t;
  const list = $("palList"), el = list.querySelector<HTMLElement>(".ask-live");
  if (!el) { showAsk(); return; }
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 30;
  el.innerHTML = paras(t);
  if (atEnd) list.scrollTop = list.scrollHeight; // someone who scrolled up is reading
}
function leaveAsk() { stopAsk(); palPage = "root"; askView = null; askChrome(false); }

// What the stage shows behind the palette, in words for the prompt.
function screenNow(): string {
  const m = mirror, s = activeId ? sessions.get(activeId) : undefined;
  if (!m) return s ? `the session "${s.title || s.branch || s.project}" in ${s.project}, ${phaseText(s)}` : "no session, the empty start page";
  if (m.kind === "fleet") return "the dashboard of all projects";
  if (m.kind === "dash") return `the dashboard of the project ${m.name}`;
  if (m.kind === "review") return `the review of pull request ${m.number} in ${m.name}`;
  const e = m.kind === "ext" ? externals.find((x) => x.session_id === m.id) : undefined, d = dormants.find((x) => x.id === m.id);
  return e ? `a read-only view of "${extTitle(e)}", a session running outside Episko` : `a read-only view of the shelved session "${d ? shelfTitle(d) : ""}"`;
}
const nowFacts = () => {
  const open = [...sessions.values()].filter((s) => s.kind === "agent");
  return nowText({
    screen: screenNow(), projects: realProjects().length, needs: open.filter(attnPending).length,
    open: open.map((s) => ({ project: s.project, title: s.title || s.branch || "session", state: s.attention ? "waiting for the user's answer" : hasSessionState(s) ? phaseText(s) : "running" })),
    external: externals.map((e) => ({ project: extProject(e), title: extTitle(e), state: extState(e) })),
    shelved: shelf().map((d) => ({ project: d.project, title: shelfTitle(d), state: `last active ${relTime(d.lastActivity)}` })),
    maint: maintNeeds(),
  });
};

async function startAsk(q: string, earlier?: Turn) {
  const question = q.trim();
  if (!question) return;
  const my = ++askReq;
  const backend = episkoBackend();
  const v: AskView = { q: question, phase: "index", by: backendLabel(backend, episkoApis), hits: [], earlier };
  askView = v; palPage = "answer";
  showAsk();
  try { v.hits = search(await askIndex(askChunks()), earlier ? `${question} ${earlier.q}` : question, 8); }
  catch (e) { dlog("warn", `ask: the index failed: ${e}`); }
  if (my !== askReq) return;
  if (!backend) { v.phase = "fallback"; v.note = noModelNow(); showAsk(); return; }
  v.phase = "asking";
  showAsk();
  const live = [...sessions.values()].filter((s) => s.kind === "agent").map((s) => ({ id: s.id, label: `${s.project} · ${s.title || s.branch || "session"}` }));
  const sets: SetRow[] = host.setEntries().map((e) => ({ key: e.key, tab: e.tab, row: e.row, label: e.label, tabLabel: e.tabLabel, values: e.values, current: e.read() }));
  const targets = allowedTargets(v.hits, PAL_CMDS, live, sets);
  const prompt = askPrompt(question, v.hits, targets, nowFacts(), earlier, askBudget(backend));
  const askId = crypto.randomUUID(); // a counter would repeat after a reload, with the old run still talking
  askLive = askId;
  try {
    const r = await invoke<{ text: string; json?: unknown }>("episko_ask", { backend, tier: "quick", prompt, schema: ASK_SCHEMA, askId });
    if (my !== askReq) return;
    const a = readAnswer(r.json, targets, v.hits);
    if (!a) throw new Error("the reply did not fill in the answer form");
    v.phase = "answer"; v.answer = a; v.targets = targets;
  } catch (e) {
    if (my !== askReq) return;
    v.phase = "fallback";
    v.note = `${v.by} could not answer: ${String(e).slice(0, 240)}. Settings › Model picks what answers; the closest matches are below.`;
  } finally { if (askLive === askId) askLive = null; }
  showAsk();
}

/** Back to the answer from a spotlight: the same page, asked nothing again. */
function reopenAnswer(v: AskView) {
  stopAsk(); // a question asked meanwhile must not write into this one
  openPalette();
  ($("palInput") as HTMLInputElement).value = v.q;
  askView = v; palPage = "answer";
  showAsk();
}

function askFollowUp() {
  const inp = $("palFollowIn") as HTMLInputElement;
  const t = inp.value.trim();
  const v = askView;
  if (!t || !v?.answer) return;
  inp.value = "";
  ($("palInput") as HTMLInputElement).value = t;
  $("palInput").focus();
  void startAsk(t, { q: v.q, a: v.answer.answer });
}

// The palette's own listener, like the rows': chips never reach main.ts's dispatcher.
$("palList").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-askchip]");
  const c = b && askView?.answer?.sources[+(b.dataset.askchip ?? -1)];
  if (!c) return;
  closePalette();
  openChunk(c);
});
$("palFollowIn").addEventListener("keydown", (e) => {
  if (offerKey(e)) return;
  if (e.key === "Enter") { e.preventDefault(); askFollowUp(); }
  else if (e.key === "Escape") { e.preventDefault(); leaveAsk(); refreshPal(); $("palInput").focus(); }
});

const ARROWS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
const palBoxes = () => [...$("palList").querySelectorAll<HTMLElement>(".pal-item[data-i]")].map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });

$("palInput").addEventListener("input", () => { if (palPage === "answer") leaveAsk(); refreshPal(); });
$("palInput").addEventListener("keydown", (e) => {
  const meta = e.metaKey || e.ctrlKey;
  const val = ($("palInput") as HTMLInputElement).value;
  if (offerKey(e)) return;
  const dir = ARROWS[e.key];
  if (dir && palSplit() && (dir === "up" || dir === "down" || !val)) { e.preventDefault(); palSel = stepSel(palBoxes(), palSel, dir); renderPal(); }
  else if (e.key === "ArrowDown") { e.preventDefault(); palSel = Math.min(palSel + 1, palFlat.length - 1); renderPal(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); palSel = Math.max(palSel - 1, 0); renderPal(); }
  else if (e.key === "Enter") { e.preventDefault(); runPalItem(palFlat[palSel]); }
  else if (e.key === "Tab") {
    // Tab never leaves the field: it asks from a search, and reaches the follow-up from an answer.
    e.preventDefault();
    if (palPage === "root") palFlat.find((i) => i.kind === "ask")?.run();
    else if (palPage === "answer" && askView?.phase === "answer") $("palFollowIn").focus();
  }
  else if (meta && e.key.toLowerCase() === "k") {
    // Swallowed either way, or the global ⌘K handler closes the palette under an open action list.
    e.preventDefault(); e.stopPropagation();
    const it = palFlat[palSel];
    if ((palPage === "root" || palPage === "list") && it?.session) openPalActions(it.session);
  }
  else if (e.key === "Backspace" && !val && (palPage === "actions" || palPage === "list")) { e.preventDefault(); popPalPage(); }
  else if (e.key === "Escape") {
    e.preventDefault();
    if (palPage === "actions" || palPage === "list") popPalPage();
    else if (palPage === "answer") { leaveAsk(); refreshPal(); }
    else closePalette();
  }
});
