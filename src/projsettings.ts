// The project settings panel: one project's answers to what is otherwise global, and the
// choices that belong to its whole team. Owns `#projDlg`, assembles the rows from state and
// routes its own `data-ps` clicks; ./projsetview draws, ./projprefs resolves (docs/settings.md).
import type { FleetFlag } from "./fleetauto";
import { fleetRunsAuto, type ShipPatch } from "./projprefs";
import { SHIP_LEVELS, TIDY, type ShipLevel, type Tidy } from "./shiplevel";
import { deployTasks } from "./ship";
import { openMenu } from "./menu";
import { $, dropScrim, IS_MAC, toast } from "./dom";
import { basename, tilde } from "./format";
import {
  accentFor, agentByProject, agentTools, allAgents, fleetAuto, autoFetchPrefs, defaultAgentDef, effectiveAgent, ghAccountFor,
  ghLogins, keyPrefs, permissionModeFor, projPrefs, proposals, shareModeOf, type ShareMode,
} from "./state";
import { liveHtml, type ProposeKind } from "./proposing";
import { AUTOFETCH_EVERY } from "./autofetch";
import { atlasOffered } from "./projprefs";
import { providerAdapter, providerPermissionMode } from "./providers";
import { ghWho } from "./ghwork";
import { accountsHere, factsOf } from "./projfacts";
import { activeBind, comboKeys } from "./keys";
import { clearStopRule, discoverTasks, execCmd, stopRules, trustOf, untrustProject } from "./tasks";
import { projectIdOf, serverDigest, serverNotes, status as syncStatus, teamShare } from "./synclink";
import { btnCtl, nilCtl, projSettingsHtml, segCtl, textCtl, type PsRow, type PsSeg } from "./projsetview";
import { stackSummary, type StackCfg } from "./stack";
import { deploySummary, maintCfgSummary, narrowDeploy, narrowMaintCfg, type DeployCfg, type MaintCfg } from "./deploy";
import { maintPrefs } from "./maintscan";
import { invoke } from "@tauri-apps/api/core";

export interface ProjSetHost {
  setAgent: (key: string, id: string | null) => void;
  setPerm: (key: string, provider: string, mode: string | null) => void;
  setFetch: (key: string, patch: { fetch?: boolean | null; fetchEvery?: number | null }) => void;
  setTools: (key: string, on: boolean | null) => void;
  setFleet: (key: string, f: FleetFlag, on: boolean | null) => void;
  setShip: (key: string, patch: ShipPatch) => void;
  setMaint: (key: string, on: boolean | null) => void;
  setAtlas: (key: string, offered: boolean) => void;
  setGh: (key: string, login: string | null) => void;
  setShare: (key: string, m: ShareMode) => void;
  moveLog: (key: string) => Promise<void>;
  hasDigest: (key: string) => Promise<boolean>;
  refreshGh: () => Promise<unknown>;
  setupStack: (key: string) => void;
  openStackFile: (key: string) => void;
  openTeamFile: (key: string) => void; // `[deploy]`'s and `[maintenance]`'s: the repo root's file
  setupDeploy: (key: string) => Promise<void>; // settles once the proposal was applied or set aside
  setupMaint: (key: string) => Promise<void>; // the same, for `[maintenance]`'s keys
  stopPropose: (key: string) => void; // any of the three while it reads
  trust: (key: string) => void;
}
let host: ProjSetHost = {
  setAgent: () => {}, setPerm: () => {}, setFetch: () => {}, setTools: () => {}, setFleet: () => {}, setShip: () => {}, setMaint: () => {}, setAtlas: () => {}, setGh: () => {}, setShare: () => {},
  moveLog: () => Promise.resolve(), hasDigest: () => Promise.resolve(false), refreshGh: () => Promise.resolve(),
  setupStack: () => {}, openStackFile: () => {}, openTeamFile: () => {}, setupDeploy: () => Promise.resolve(), setupMaint: () => Promise.resolve(), stopPropose: () => {}, trust: () => {},
};
export function setProjSetHost(h: ProjSetHost) { host = h; }

let key: string | null = null;
let digestFile = false;
let stackCfg: StackCfg = {};
let deployCfg: DeployCfg | null = null;
let maintCfg: MaintCfg | null = null;
let last = "";

export const projSettingsOpen = () => $("projDlg").classList.contains("show");

export function openProjectSettings(k: string) {
  key = k;
  digestFile = false;
  stackCfg = {};
  deployCfg = null;
  maintCfg = null;
  last = "";
  $("scrim").classList.add("show");
  $("projDlg").classList.add("show");
  renderProjSettings();
  // Both answers arrive after the first paint; neither is worth holding the dialog for.
  void host.refreshGh().then(renderProjSettings);
  void factsOf(k).then(renderProjSettings);
  void host.hasDigest(k).then((y) => { if (key === k) { digestFile = y; renderProjSettings(); } }).catch(() => {});
  void invoke<StackCfg>("stack_config", { dir: k }).then((c) => { if (key === k) { stackCfg = c; renderProjSettings(); } }).catch(() => {});
  loadDeploy(k);
  loadMaint(k);
}
function loadDeploy(k: string) {
  void invoke<unknown>("deploy_config", { dir: k }).then((c) => { if (key === k) { deployCfg = narrowDeploy(c); renderProjSettings(); } }).catch(() => {});
}
function loadMaint(k: string) {
  void invoke<unknown>("maint_setup", { dir: k }).then((c) => { if (key === k) { maintCfg = narrowMaintCfg(c); renderProjSettings(); } }).catch(() => {});
}
export function closeProjectSettings() {
  if (!projSettingsOpen()) return;
  $("projDlg").classList.remove("show");
  key = null;
  dropScrim();
}

const every = (ms: number) => `${ms / 60_000} min`;
const fetchText = (on: boolean, ms: number) => on ? `on, at most every ${every(ms)}` : "off";

function agentRow(k: string): PsRow {
  const pin = agentByProject[k];
  const eff = effectiveAgent(k), dflt = defaultAgentDef();
  const opts: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings › Launching (${dflt.label})` },
    ...allAgents().map((a) => ({ value: a.id, label: a.label }))];
  return {
    id: "agent", label: "Agent", hint: "What a new session here runs.",
    cur: pin ? `${eff.label} here; Settings says ${dflt.label}` : `${eff.label}, from Settings`,
    overridden: !!pin, ctl: segCtl("agent", "Agent", opts, pin ?? ""),
  };
}

function permRow(k: string): PsRow {
  const agent = effectiveAgent(k);
  const modes = providerAdapter(agent.id)?.permissionModes ?? [];
  if (!agent.capabilities.includes("launch-permissions") || !modes.length) {
    return { id: "perm", label: `Permission mode · ${agent.label}`, hint: "How much a new session may do before it asks.",
      ctl: nilCtl("—"), note: `${agent.label} keeps its permissions in its own terminal or config.` };
  }
  const own = projPrefs[k]?.perm?.[agent.id];
  const global = providerPermissionMode(agent.id, permissionModeFor(agent.id));
  const opts: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings › Launching (${global?.label ?? "default"})` },
    ...modes.map((m) => ({ value: m.id, label: m.label, sub: m.sub }))];
  const here = own ? providerPermissionMode(agent.id, own) : null;
  return {
    id: "perm", label: `Permission mode · ${agent.label}`, hint: "How much a new session here may do before it asks.",
    cur: here ? `${here.label} here; Settings says ${global?.label ?? "default"}` : `${global?.label ?? "default"}, from Settings`,
    overridden: !!here, ctl: segCtl("perm", "Permission mode", opts, here?.id ?? ""),
  };
}

function fetchRows(k: string): PsRow[] {
  const p = projPrefs[k];
  const g = autoFetchPrefs;
  const on = p?.fetch ?? g.enabled;
  const sw: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings › On its own (${fetchText(g.enabled, g.everyMs)})` },
    { value: "on", label: "On" }, { value: "off", label: "Off" }];
  const cad: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings (${every(g.everyMs)})` },
    ...AUTOFETCH_EVERY.map((ms) => ({ value: String(ms), label: every(ms) }))];
  return [{
    id: "fetch", label: "Fetch for the session on screen", hint: "Keeps this repo's ahead/behind counts fresh while you look at it.",
    cur: p?.fetch !== undefined ? `${on ? "On" : "Off"} here; Settings says ${g.enabled ? "on" : "off"}` : `${on ? "On" : "Off"}, from Settings`,
    overridden: p?.fetch !== undefined, ctl: segCtl("fetch", "Auto-fetch", sw, p?.fetch === undefined ? "" : p.fetch ? "on" : "off"),
  }, {
    id: "every", label: "At most every", hint: "How old a count may get before arriving here fetches again.",
    cur: p?.fetchEvery !== undefined ? `${every(p.fetchEvery)} here; Settings says ${every(g.everyMs)}` : `${every(g.everyMs)}, from Settings`,
    overridden: p?.fetchEvery !== undefined, ctl: segCtl("every", "Fetch cadence", cad, p?.fetchEvery ? String(p.fetchEvery) : ""),
  }];
}

function toolsRow(k: string): PsRow {
  const own = projPrefs[k]?.tools;
  const on = own ?? agentTools;
  const opts: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings › Launching (${agentTools ? "on" : "off"})` },
    { value: "on", label: "On" }, { value: "off", label: "Off" }];
  return {
    id: "tools", label: "Let agents run tasks through Episko", hint: "A new Claude Code or Codex session here can run this project's tasks in their own panes.",
    cur: own !== undefined ? `${on ? "On" : "Off"} here; Settings says ${agentTools ? "on" : "off"}` : `${on ? "On" : "Off"}, from Settings`,
    overridden: own !== undefined, ctl: segCtl("tools", "Agent tools", opts, own === undefined ? "" : own ? "on" : "off"),
  };
}

const FLEET_ROWS: readonly { f: FleetFlag; label: string; hint: string }[] = [
  { f: "unasked", label: "Fleet agent starts work here unasked", hint: "Whether it may start sessions in this project without a question." },
  { f: "autoMode", label: "Its sessions here run in auto mode", hint: "Whether what it starts in this project works without stopping at each command." },
  { f: "notify", label: "Its sessions here report back", hint: "Whether they tell it when they are done, and it may write to them." },
];
function fleetRow(k: string, { f, label, hint }: (typeof FLEET_ROWS)[number]): PsRow {
  const own = projPrefs[k]?.[f], g = fleetAuto[f], on = f === "autoMode" ? fleetRunsAuto(g, projPrefs, k, effectiveAgent(k).id) : own ?? g;
  const opts: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings › Fleet agent (${g ? "on" : "off"})` },
    { value: "on", label: "On" }, { value: "off", label: "Off" }];
  return {
    id: `fleet-${f}`, label, hint,
    cur: own !== undefined ? `${on ? "On" : "Off"} here; Settings says ${g ? "on" : "off"}`
      : g && !on ? "Off: this project's own permission mode wins" : `${on ? "On" : "Off"}, from Settings`,
    overridden: own !== undefined, ctl: segCtl(`fleet-${f}`, label, opts, own === undefined ? "" : own ? "on" : "off"),
  };
}

// How far finished work goes in this project, and what a release means here. Yours, never the repo's:
// a committed file must not let a teammate's machine merge or deploy (docs/mcp.md § When everything is green).
function shipRows(k: string): PsRow[] {
  const p = projPrefs[k];
  const seg = <T extends string>(id: "ship" | "tidy", label: string, hint: string, all: readonly { id: T; label: string; sub: string }[], g: T): PsRow => {
    const own = p?.[id] as T | undefined, word = (v: T) => all.find((x) => x.id === v)?.label ?? v;
    const opts: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings › Fleet agent (${word(g)})` }, ...all.map((x) => ({ value: x.id, label: x.label, sub: x.sub }))];
    return { id, label, hint, cur: own ? `${word(own)} here; Settings says ${word(g)}` : `${word(g)}, from Settings`, overridden: !!own, ctl: segCtl(id, label, opts, own ?? "") };
  };
  const level = p?.ship ?? fleetAuto.ship;
  return [
    seg("ship", "When work here is green", "How far the Fleet agent may take a session's work once Episko has run this project's checks and they passed.", SHIP_LEVELS, fleetAuto.ship),
    { id: "shipNote", label: "What a release means here", hint: "In your words, for the Fleet agent and the sessions it starts. It explains; the row above decides what may happen.",
      wide: true, overridden: !!p?.shipNote, ctl: textCtl("shipNote", "What a release means here", p?.shipNote ?? "", "For example: merge to dev is enough, I cut the release myself. Add a line to CHANGELOG.md.", 3) },
    { id: "shipInto", label: "Merge into", hint: "The branch its pull requests go into.", cur: p?.shipInto ? undefined : "This project's trunk",
      overridden: !!p?.shipInto, ctl: textCtl("shipInto", "Merge into", p?.shipInto ?? "", "trunk") },
    { id: "shipDeploy", label: "Deploy with", hint: "The task that runs in the main checkout after a merge, once.",
      cur: p?.shipDeploy ? `Runs ${p.shipDeploy}${level === "deploy" ? "" : ", once the level above is Deploy"}` : undefined,
      overridden: !!p?.shipDeploy, ctl: btnCtl("deploypick", p?.shipDeploy ? "Change…" : "Pick a task…"),
      note: p?.shipDeploy ? undefined : "None picked: nothing here is ever deployed by itself." },
    seg("tidy", "Put its finished sessions here away", "When a session whose work went through is shelved. Its row brings it back.", TIDY, fleetAuto.tidy),
  ];
}

async function pickDeploy(k: string) {
  const all = deployTasks(await discoverTasks(k, k).catch(() => []));
  const at = $("projBody").querySelector<HTMLElement>('[data-ps="deploypick"]');
  if (key !== k || !at) return;
  if (!all.length) { toast("This project declares no task that could deploy it"); return; }
  openMenu(at, {
    title: "Deploy with", sub: "runs by itself after a merge", accent: accentFor(k),
    groups: [{ items: all.map((r) => ({ id: r.id, label: r.id, sub: execCmd(r) })) }],
    onPick: (id) => { host.setShip(k, { shipDeploy: id }); renderProjSettings(); },
  });
}

// This machine's say over whether Maintenance reads the project; what it reads is the team's row below.
function maintOnRow(k: string): PsRow {
  const own = projPrefs[k]?.maint, all = maintPrefs.on === true, on = own ?? all;
  const g = maintPrefs.on === null ? "not set up" : all ? "every project" : "only projects switched on";
  const opts: PsSeg[] = [{ value: "", label: "Settings", sub: `Follow Settings › Maintenance (${g})` },
    { value: "on", label: "On" }, { value: "off", label: "Off" }];
  return {
    id: "maintOn", label: "Read by Maintenance", hint: "Whether Maintenance checks this project's CI, advisories, dependencies, releases and branches from this machine.",
    cur: own !== undefined ? `${on ? "On" : "Off"} here; Settings says ${all ? "on" : "off"}` : `${on ? "On" : "Off"}, from Settings`,
    overridden: own !== undefined, ctl: segCtl("maintOn", "Read by Maintenance", opts, own === undefined ? "" : own ? "on" : "off"),
  };
}

// Not an override of Settings: the tab's own *Not for this project*, readable and undone here.
function atlasRow(k: string): PsRow {
  const on = atlasOffered(projPrefs, k);
  return {
    id: "atlas", label: "Atlas tab", hint: "A map of every screen of this project's app. Without one, the tab offers to set it up; once there is a capture or a config, it is always there.",
    cur: on ? undefined : "Hidden until this project has an atlas", overridden: !on,
    ctl: segCtl("atlas", "Atlas tab", [{ value: "", label: "Shown" }, { value: "off", label: "Hidden", sub: "Hidden until this project has an atlas" }], on ? "" : "off"),
  };
}

function ghRow(k: string): PsRow {
  const pin = ghAccountFor(k);
  const who = ghWho(pin, ghLogins);
  const base = { id: "gh", label: "GitHub account", hint: "Which gh login this project's issues and pull requests are read as." };
  if (ghLogins.length < 2 && !pin) {
    return { ...base, ctl: nilCtl(who.login ?? "—"),
      note: ghLogins.length ? "Only one account is logged in to gh, so there is nothing to pin." : "gh is not logged in." };
  }
  const opts: PsSeg[] = [{ value: "", label: "gh's active", sub: "Follow whichever account gh has active" },
    ...ghLogins.map((a) => ({ value: a.login, label: a.login }))];
  if (pin && !who.known) opts.push({ value: pin, label: `${pin} (logged out)`, sub: "gh is no longer logged in as this account" });
  return { ...base, cur: pin ? `${pin} here${who.known ? "" : " · gh is not logged in as it"}` : `${who.login ?? "—"}, gh's active account`,
    overridden: !!pin, ctl: segCtl("gh", "GitHub account", opts, pin ?? "") };
}

// Read from the binding, never spelled: a rebound or cleared chord must not be advertised.
const paletteKey = () => comboKeys(activeBind(keyPrefs, "palette"), IS_MAC).join(IS_MAC ? "" : "+") || "the command palette";

function stopRow(k: string): PsRow {
  const r = stopRules[k];
  return {
    id: "stop", label: "Run after a session stops", hint: "A task that runs each time an agent here finishes a turn.",
    cur: r ? `Runs ${r.label}` : undefined, overridden: !!r,
    ctl: r ? btnCtl("unstop", "Remove") : nilCtl("none"),
    note: r ? undefined : `Set one with a task's run-after-a-turn button in this project's task panel (${paletteKey()} → Manage this project's tasks).`,
  };
}

const SHARE: Record<ShareMode, string> = { git: "Git", server: "Sync server", off: "Nowhere" };
function shareRow(k: string): PsRow {
  const mode = shareModeOf(k);
  const id = projectIdOf(k);
  const paired = syncStatus.configured;
  const off = !paired ? "Pair a sync server first, in Settings › Sync" : !id ? "Not in git, so the server has nothing to file it under" : undefined;
  const opts: PsSeg[] = [
    { value: "git", label: "Git", sub: "Committed in .episko/" },
    { value: "server", label: "Sync server", sub: "Through sync; nothing in the repo", off: mode === "server" ? undefined : off },
    { value: "off", label: "Nowhere", sub: "Nothing is shared or offered" },
  ];
  const team = paired ? teamShare(id) : null;
  const lines = paired ? Object.keys(serverDigest(id)).length : 0, notes = paired ? serverNotes(id).length : 0;
  const facts = [lines ? `${lines} work-log day${lines === 1 ? "" : "s"}` : "", notes ? `${notes} note${notes === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
  const cur = [
    team && team.mode !== mode && mode !== "off" ? `the team last chose ${SHARE[team.mode]}${team.by ? ` (${team.by})` : ""}` : "",
    facts ? `on the server: ${facts}` : "", digestFile ? ".episko/digest.md is in the repo" : "",
  ].filter(Boolean).join(" · ");
  const move = digestFile && mode !== "git" && id
    ? btnCtl("movelog", "Move to the server", "Send .episko/digest.md's days to the server, then delete the file and commit the deletion") : "";
  return {
    id: "share", label: "Notes and work log", hint: "Where shared notes and each day's project line go. Git or Sync server switches your teammates too; Nowhere is yours alone.",
    cur: cur || undefined, ctl: move + segCtl("share", "Notes and work log", opts, mode),
  };
}

// Committed, so the team's; the agent proposes and the human commits (docs/stack.md).
// While a read is out, its row's button is the read: what it has looked at, and a Stop.
const reading = (k: string, kind: ProposeKind): string => {
  const p = proposals.get(k);
  return p?.kind === kind ? liveHtml(p, `data-ps="proposestop"`, true) : "";
};

function stackRow(k: string): PsRow {
  const cur = stackSummary(stackCfg);
  return {
    id: "stack", label: "Dev stack", hint: "How this project's dev environment starts and stops, so Episko can show it as one stack. [stack] in .episko/episko.toml.",
    cur: cur || undefined,
    note: cur ? undefined : "Not set: Episko infers the stack from what runs (panes, ports and the repo's Compose containers).",
    ctl: (cur ? btnCtl("stackfile", "Open file", "Open .episko/episko.toml") : "")
      + (reading(k, "stack") || btnCtl("stacksetup", cur ? "Re-check tasks…" : "Describe tasks…",
        "Claude reads the justfile, tasks.json, scripts and compose files in the background, read-only, and describes every task plus the dev stack, for you to apply or discard.")),
  };
}

// Committed like [stack]: an agent proposes, a person applies, and nothing connects until a click.
function deployRow(k: string): PsRow {
  const cur = deploySummary(deployCfg);
  return {
    id: "deploy", label: "Where it runs", hint: "The host, services and addresses Maintenance checks when you ask. [deploy] in .episko/episko.toml.",
    cur: cur || undefined,
    note: cur ? undefined : "Not set: Maintenance has no production to check, and the Runs on card stays empty.",
    ctl: (cur ? btnCtl("deployfile", "Open file", "Open .episko/episko.toml") : "")
      + (reading(k, "deploy") || btnCtl("deploysetup", cur ? "Re-check…" : "Propose…",
        "Claude reads the deploy scripts, compose files and CI in the background, read-only, and proposes [deploy] for you to apply or discard.")),
  };
}

// The keys Maintenance cannot always tell on its own; the rest of [maintenance] is edited in the file.
function maintRow(k: string): PsRow {
  const cur = maintCfgSummary(maintCfg);
  return {
    id: "maint", label: "Maintenance", hint: "The trunk, release tags, SARIF reports and self-hosted update bots Maintenance reads. [maintenance] in .episko/episko.toml.",
    cur: cur || undefined,
    note: cur ? undefined : "Not set: Maintenance measures against the remote's default branch and counts every tag.",
    ctl: (cur ? btnCtl("maintfile", "Open file", "Open .episko/episko.toml") : "")
      + (reading(k, "maint") || btnCtl("maintsetup", cur ? "Re-check…" : "Propose…",
        "Claude reads the repository in the background, read-only, and proposes [maintenance]'s trunk, tag pattern, SARIF paths and bots for you to apply or discard.")),
  };
}

// Personal: whether YOU let Episko run this folder's justfile, Taskfile or mise to list them.
function trustRow(k: string): PsRow {
  const t = trustOf(k);
  return {
    id: "trust", label: "Task files that run code", hint: "A justfile, Taskfile or mise config is listed by running it, so Episko asks before reading one.",
    cur: t === "project" ? "trusted: it is one of your projects" : t === "trusted" ? "trusted by you" : "not trusted: their tasks stay hidden",
    overridden: t === "trusted",
    ctl: t === "no" ? btnCtl("trust", "Trust…") : t === "trusted" ? btnCtl("untrust", "Revoke") : nilCtl("trusted"),
  };
}

const mineRows = (k: string): PsRow[] => [agentRow(k), permRow(k), toolsRow(k), ...FLEET_ROWS.map((r) => fleetRow(k, r)), ...shipRows(k),
  ...fetchRows(k), ...(accountsHere(k) ? [ghRow(k)] : []), maintOnRow(k), atlasRow(k), stopRow(k), trustRow(k)];
/** How many of this project's own rows answer for themselves: the panel's lead and the menu's sub. */
export const overrideCount = (k: string): number => mineRows(k).filter((r) => r.overridden).length;

export function renderProjSettings() {
  if (!projSettingsOpen() || !key) return;
  const k = key;
  const html = projSettingsHtml({
    name: basename(k), path: tilde(k), accent: accentFor(k),
    mine: mineRows(k),
    team: [shareRow(k), stackRow(k), deployRow(k), maintRow(k)],
    teamNote: "Branch locks, claims, health thresholds, the dev stack, where it runs and what Maintenance reads are committed in .episko/episko.toml and edited where they act.",
  });
  if (html === last) return;
  last = html;
  // Late answers repaint the rows; what is being typed, and where, outlives them.
  const on = document.activeElement as HTMLTextAreaElement | null, verb = on?.dataset?.pstext;
  const held = verb ? { value: on!.value, at: on!.selectionStart } : null;
  $("projBody").innerHTML = html;
  const back = held && $("projBody").querySelector<HTMLTextAreaElement>(`[data-pstext="${verb}"]`);
  if (back) { back.value = held.value; back.focus(); back.setSelectionRange(held.at, held.at); }
}

function act(verb: string, val: string) {
  const k = key;
  if (!k) return;
  const provider = effectiveAgent(k).id;
  if (verb === "agent") host.setAgent(k, val || null);
  else if (verb === "perm") host.setPerm(k, provider, val || null);
  else if (verb === "fetch") host.setFetch(k, { fetch: val === "" ? null : val === "on" });
  else if (verb === "every") host.setFetch(k, { fetchEvery: val ? Number(val) : null });
  else if (verb === "tools") host.setTools(k, val === "" ? null : val === "on");
  else if (verb.startsWith("fleet-")) host.setFleet(k, verb.slice(6) as FleetFlag, val === "" ? null : val === "on");
  else if (verb === "ship") host.setShip(k, { ship: (val || null) as ShipLevel | null });
  else if (verb === "tidy") host.setShip(k, { tidy: (val || null) as Tidy | null });
  else if (verb === "shipNote" || verb === "shipInto" || verb === "shipDeploy") host.setShip(k, { [verb]: null }); // only ever a reset
  else if (verb === "deploypick") { void pickDeploy(k); return; }
  else if (verb === "maintOn") host.setMaint(k, val === "" ? null : val === "on");
  else if (verb === "atlas") host.setAtlas(k, val !== "off");
  else if (verb === "gh") host.setGh(k, val || null);
  else if (verb === "unstop") clearStopRule(k);
  else if (verb === "share") host.setShare(k, val as ShareMode);
  else if (verb === "stacksetup") { host.setupStack(k); return; }
  else if (verb === "proposestop") { host.stopPropose(k); return; }
  else if (verb === "stackfile") { host.openStackFile(k); return; }
  else if (verb === "deployfile" || verb === "maintfile") { host.openTeamFile(k); return; }
  else if (verb === "deploysetup") { void host.setupDeploy(k).then(() => loadDeploy(k)); return; }
  else if (verb === "maintsetup") { void host.setupMaint(k).then(() => loadMaint(k)); return; }
  else if (verb === "trust") { host.trust(k); return; }
  else if (verb === "untrust" || (verb === "reset" && val === "trust")) untrustProject(k);
  else if (verb === "movelog") { void host.moveLog(k).then(() => { digestFile = false; renderProjSettings(); }); return; }
  else if (verb === "reset") {
    if (val === "stop") clearStopRule(k);
    else return act(val, "");
  }
  renderProjSettings();
}

$("projClose").addEventListener("click", closeProjectSettings);
// Saved at once, repainted a beat later: the click that left the field may be on a button the repaint replaces.
$("projBody").addEventListener("change", (e) => {
  const t = (e.target as HTMLElement).closest<HTMLTextAreaElement>("[data-pstext]");
  if (t && key) { host.setShip(key, { [t.dataset.pstext!]: t.value.trim() || null }); setTimeout(renderProjSettings, 250); }
});
$("projBody").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-ps]");
  if (!b || (b as HTMLButtonElement).disabled) return;
  const raw = b.dataset.ps!;
  const i = raw.indexOf("|");
  act(i < 0 ? raw : raw.slice(0, i), i < 0 ? "" : raw.slice(i + 1));
});
