// The sessions Episko shows but does not own: external (someone else's terminal) and
// dormant (a previous run), plus the roster behind the second. All of it hangs off the
// `mirror` stage pointer in ./state, which is mutually exclusive with `activeId`.

import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { $, clearStageBadges, setHeadPath, stageGen, takeStage, toast } from "./dom";
import { handoffBusy } from "./handoff";
import { confirmReturned, recallable, sendGateFor } from "./handoffui";
import { readList } from "./store";
import { dlog } from "./debug";
import { basename, esc, nfcPath, relTime, tilde } from "./format";
import { probeIcon } from "./icons";
import { icon } from "./svgicons";
import { renderFoot } from "./footer";
import {
  pastFactRows, pastFilesHtml, pastPrsHtml, recapHtml, tvMsgHtml, wpeekHtml, type PrState,
} from "./inspectorview";
import type { GhIssueRead } from "./issue";
import { openWebLink } from "./weblink";
import { openFileOrRead } from "./mdreader";
import { seedPrompts } from "./outline";
import { answerMd, copiedWhat, qClipText, qEntries, qThreadHtml } from "./questionsview";
import { renderMini, renderSidebar } from "./sidebar";
import { extWorking } from "./sidebarview";
import {
  providerAdapter, readProviderAsked, readProviderFacts, readProviderHistory, reconcileProviderRestorables,
  type ConversationFacts, type ProviderMessage,
} from "./providers";
import { dormantBusy, realProjects } from "./grouping";
import { inFleet } from "./fleetagent";
import { lineageIn } from "./fleetauto";
import { inLoose } from "./loose";
import {
  filedAt, hasAgentCapability, hasConversation, isAgent, isClaudeRow, providerSessionKey,
  type DiffStat, type ExtSession, type LiveSess, type Prompt, type Restorable, type Sess,
} from "./types";
import {
  accentFor, dashMirror, dirtyByFolder, dirtyStale, dormants, externals, extMirrorId, extMirrorPid, fleetDir, fleetMirror, ghAccountFor, handoffs,
  isDirty, looseDir, mirror, pastMirrorId, sessions, setActiveId, setBackendLive, setDormants,
  setExternals, setMirror, worktreesByRepo,
} from "./state";

let setActive: (id: string) => void = () => {};
export function setMirrorSetActive(fn: typeof setActive) { setActive = fn; }
let launch: (project: string, workdir: string, opts: {
  colorKey?: string; worktree?: string | null; branch?: string; resume?: string; resumeProvider?: string;
}) => Promise<string | null> = async () => null;
export function setMirrorLaunch(fn: typeof launch) { launch = fn; }
let renderAll: () => void = () => {};
export function setMirrorRenderAll(fn: typeof renderAll) { renderAll = fn; }

// A roster row: what was open when Episko last closed; shell panes have nothing to resume.
// Exported for shelving (./panes), which must build the same row rather than a second
// kind (docs/sessions.md).
// A tracked or followed pane resumes where its transcript is filed, not where it was shown.
export function rosterEntry(s: Sess): Restorable {
  const at = filedAt(s);
  return {
    id: s.id, resumeId: s.resumeId || s.id, project: s.project, workdir: at.workdir,
    colorKey: s.colorKey, worktree: at.worktree, branch: at.branch,
    title: s.title, lastActivity: s.lastActivity, provider: s.provider || "claude", ...lineageIn(s),
  };
}
// The roster must not be written before this run has read it: `sessions` and `dormants`
// are empty until adoptOrphans and loadDormants finish, and a save before then (a
// reload's beforeunload) writes [] over the identities every live pane is rebuilt from.
// Exported for the fleet: it is already "loadDormants has answered", which is exactly what
// separates an empty Pick back up from one that has not been read yet.
export let rosterReady = false;
let rosterRead: () => void = () => {};
/** The same moment as a promise, for what must not act on a roster nobody has read yet. */
export const rosterLoaded = new Promise<void>((r) => { rosterRead = r; });
function saveRoster() {
  if (!rosterReady) return;
  const open = [...sessions.values()]
    .filter((s) => hasAgentCapability(s, "resume") && s.workdir && hasConversation(s))
    .map(rosterEntry);
  // Undismissed dormant rows stay, so a partial restore does not quietly discard the rest.
  const live = new Set(open.map((r) => r.id));
  const keep = dormants.filter((d) => !live.has(d.id));
  localStorage.setItem("cc-restore", JSON.stringify([...open, ...keep].slice(0, 60)));
}
// Debounced with a ceiling: a busy session's telemetry would otherwise reset a trailing
// debounce forever and never write.
let rosterTimer: number | undefined;
let rosterSavedAt = Date.now();
const ROSTER_MAX_STALE = 20000;
export function queueRosterSave() {
  if (Date.now() - rosterSavedAt > ROSTER_MAX_STALE) { flushRoster(); return; }
  clearTimeout(rosterTimer);
  rosterTimer = window.setTimeout(flushRoster, 1500);
}
export function flushRoster() { clearTimeout(rosterTimer); rosterSavedAt = Date.now(); saveRoster(); }

let extTranscriptTimer: number | undefined;

// ---------- external sessions: discovery, jump, read-only transcript ----------
export async function refreshExternals() {
  try {
    // The backend's PTY roster rides the same poll: it is how a reload orphan is seen (#47).
    const [list, live] = await Promise.all([
      invoke<ExtSession[]>("list_external_sessions", { exclude: [...sessions.keys()] }),
      invoke<LiveSess[]>("live_sessions"),
    ]);
    setExternals(list);
    setBackendLive(new Set(live.map((l) => providerSessionKey(l.provider, l.id))));
    // Keyed by the repo_root the sidebar groups by, or an ext-only project never gets its logo.
    for (const e of externals) probeIcon(e.repo_root || e.cwd);
    if (extMirrorId()) {
      // The id rotates on /clear, /compact and /resume; re-bind by the stable pid rather
      // than let the selection jump to an unrelated session.
      const pid = extMirrorPid();
      const e = externals.find((x) => x.session_id === extMirrorId())
        ?? (pid != null ? externals.find((x) => x.pid === pid) : undefined);
      if (e) {
        setMirror({ kind: "ext", id: e.session_id, pid: e.pid });
        renderExtHeader(e); renderExtInspector(e);
      } else {
        leaveMirror(); // truly gone: the home stage rather than a session nobody picked
      }
    }
    renderSidebar(); renderMini();
  } catch { /* backend not ready yet */ }
}
// The backstop sweep; agent edits arrive through markWorkdirStale on the very next tick.
const DIRTY_SWEEP_MS = 15_000;
let dirtySweptAt = 0;
// Uncommitted state for every folder in play, so the dot and the external diff card hold
// for all projects at once. Only folders the hook stream marked stale are re-read between
// sweeps, so an idle fleet costs nothing.
export async function refreshDirtyStates(force = false) {
  const folders = new Set<string>();
  // An agent pane counts, a shell does not: each folder here costs a git_diffstat per sweep.
  for (const s of sessions.values()) if (isAgent(s) && s.workdir) folders.add(s.workdir);
  for (const e of externals) if (e.cwd) folders.add(e.cwd);
  const past = pastOnStage();
  if (past) folders.add(past.workdir);
  // The dashboard's Checkouts card asks about folders nothing is running in, and an
  // unmeasured one must never read as clean. Scoped to the project on the stage, so the
  // prune below drops them again as soon as it closes.
  const dash = dashMirror();
  if (dash) for (const w of worktreesByRepo.get(dash.root) ?? []) if (w.exists) folders.add(w.path);
  // The fleet asks the same question about every project at once — and it is the home stage,
  // so it holds the screen whenever nothing else does. Its folders are therefore read when it
  // opens and when one has never been read at all, never on the recurring sweep: an idle app
  // must not spawn a git per project every 15s for a column nobody is watching change.
  const onlyFleet = new Set<string>();
  if (fleetMirror()) {
    for (const p of realProjects()) if (!folders.has(p.path)) { onlyFleet.add(p.path); folders.add(p.path); }
  }
  // Home is never read, and reads as no repo: were it a dotfiles repo, this would be a
  // `git status` over every file under it. Null also ends the inspector's skeleton for it.
  const home = [...folders].filter((f) => inLoose(f, looseDir));
  for (const f of home) { folders.delete(f); dirtyByFolder.set(f, null); }
  for (const f of [...dirtyByFolder.keys()]) if (!folders.has(f) && !home.includes(f)) dirtyByFolder.delete(f);
  const sweep = force || Date.now() - dirtySweptAt >= DIRTY_SWEEP_MS;
  if (sweep) dirtySweptAt = Date.now();
  // A folder never read is read now, or a new session shows no dot until the next sweep.
  const targets = [...folders].filter((f) => (onlyFleet.has(f)
    ? force || !dirtyByFolder.has(f)
    : sweep || dirtyStale.has(f) || !dirtyByFolder.has(f)));
  dirtyStale.clear();
  if (!targets.length) return;
  // Every field the card prints, `dirty` included, or a change only it sees never repaints.
  const sig = (g?: DiffStat | null) => (g ? `${g.files}/${g.untracked}/${g.dirty}/${g.added}/${g.removed}/${g.stash}` : "-");
  let changed = false;
  await Promise.all(targets.map(async (f) => {
    const g = await invoke<DiffStat | null>("git_diffstat", { workdir: f }).catch(() => null);
    if (sig(dirtyByFolder.get(f)) !== sig(g)) changed = true;
    dirtyByFolder.set(f, g ?? null);
  }));
  if (!changed) return;
  renderSidebar();
  if (fleetMirror()) renderAll(); // the fleet's figures are only repainted from renderAll's pass
  if (extMirrorId()) { const e = externals.find((x) => x.session_id === extMirrorId()); if (e) renderExtInspector(e); }
  const cur = pastOnStage();
  if (cur && cur.id === past?.id) renderPastInspector(cur);
}
export function openExternal(sid: string) {
  const e = externals.find((x) => x.session_id === sid);
  if (!e) return;
  setMirror({ kind: "ext", id: sid, pid: e.pid });
  setActiveId(null);
  for (const x of sessions.values()) x.pane.classList.remove("active");
  takeStage("ext");
  document.documentElement.style.setProperty("--accent", accentFor(e.cwd));
  renderExtHeader(e); renderExtInspector(e); renderSidebar(); renderMini(); renderFoot();
  $("extBody").innerHTML = `<div class="ext-empty">Loading transcript…</div>`;
  void refreshDirtyStates(true); // forced: this folder is probably cached and would be skipped
  loadTranscript(e, true);
  clearInterval(extTranscriptTimer);
  extTranscriptTimer = window.setInterval(() => {
    const cur = externals.find((x) => x.session_id === extMirrorId());
    if (cur) loadTranscript(cur, false);
  }, 2500);
}
// Clears the pointer and its poll, and nothing else: the stage belongs to whoever takes it
// next — `setActive` for a pane, `leaveMirror` when there is no pane to take it.
export function closeExternalView() {
  if (mirror == null) return;
  setMirror(null);   // clears the ext pid with it — one pointer, one lifetime
  clearInterval(extTranscriptTimer);
}
// Step out of a mirror — by ✕, by Esc, or because the thing it mirrored went away. Always
// the home stage: picking a session for you means picking the first one in the sidebar,
// which is somewhere you did not ask to be and, on a resume, is not even the one arriving.
export function leaveMirror() {
  closeExternalView();
  takeStage("home");
}
// ---------- dormant (restorable) sessions ----------
// Mirrors the transcript read-only, so you can see which conversation it is before resuming.
export function openDormant(id: string) {
  const d = dormants.find((x) => x.id === id);
  if (!d) return;
  setMirror({ kind: "past", id });
  setActiveId(null);
  for (const x of sessions.values()) x.pane.classList.remove("active");
  takeStage("ext");
  clearInterval(extTranscriptTimer); // a finished transcript doesn't grow — no polling
  document.documentElement.style.setProperty("--accent", accentFor(d.colorKey));
  renderPastHeader(d); renderPastInspector(d); renderSidebar(); renderMini(); renderFoot();
  pastView = "qa";
  paintPastBody(d);
  const key = d.resumeId;
  const here = () => pastMirrorId() === id;
  if (providerAdapter(d.provider)?.history) readPast(d, key, here);
  void readProviderFacts(d.provider, key, d.workdir).catch(() => null).then((facts) => {
    pastFacts = { key, facts };
    if (!here()) return;
    renderPastInspector(d);
    for (const pr of facts?.prs.slice(0, 6) ?? []) void readPrState(d, pr);
  });
  void refreshDirtyStates(true); // forced: this folder is probably cached and would be skipped
}

function readPast(d: Restorable, key: string, here: () => boolean) {
  void readProviderHistory(d.provider, key, d.workdir, 80)
    .then((msgs) => { pastRaw = { key, msgs, err: "" }; }, (e) => { pastRaw = { key, msgs: [], err: String(e) }; })
    .then(() => { if (here()) paintPastBody(d); });
  void readProviderAsked(d.provider, key, d.workdir, PAST_ASK_READ)
    .then((msgs) => { const prompts: Prompt[] = []; seedPrompts(prompts, msgs); pastAsked = { key, prompts }; },
      (e) => { pastAsked = { key, prompts: [] }; dlog("info", `shelved: no questions to read for ${key.slice(0, 8)} (${e})`); })
    .then(() => { if (here()) paintPastBody(d); });
}

let pastFacts: { key: string; facts: ConversationFacts | null } | null = null;
const prStates = new Map<string, PrState>(); // by URL; gh_issue's own cache decides how fresh

async function readPrState(d: Restorable, pr: { number: number; url: string }) {
  const r = await invoke<GhIssueRead>("gh_issue", {
    root: d.colorKey, number: pr.number, kind: "pr", force: false, account: ghAccountFor(d.colorKey),
  }).catch(() => null);
  // A PR opened in another repo has a number here too: only an answer for that very URL counts.
  if (!r?.available || r.url.toLowerCase() !== pr.url.toLowerCase()) return;
  prStates.set(pr.url, { state: r.state, title: r.title });
  const cur = pastOnStage();
  if (cur?.id === d.id) renderPastInspector(cur);
}

// The shelved stage leads with its questions and their closing answers, read from the whole
// transcript as a resume seeds its outline; the tail of the transcript is the other tab.
let pastAsked: { key: string; prompts: Prompt[] } | null = null;
let pastRaw: { key: string; msgs: ProviderMessage[]; err: string } | null = null;
let pastView: "qa" | "raw" = "qa";
const PAST_ASK_READ = 200; // what a resumed pane's outline would keep (PROMPT_CAP)

const pastOnStage = () => dormants.find((x) => x.id === pastMirrorId());
const pastEntries = (d: Restorable) => (pastAsked?.key === d.resumeId ? qEntries(pastAsked.prompts) : null);

// Painted when a read lands or the tab changes, never from renderAll: nothing here ticks.
function paintPastBody(d: Restorable) {
  const adapter = providerAdapter(d.provider);
  if (!adapter?.history) {
    $("extActs").hidden = true;
    $("extBody").innerHTML = `<div class="ext-empty">${esc(adapter?.label ?? d.provider)} does not share its past conversations, so there is no preview here.<br>Resume opens this one again.</div>`;
    return;
  }
  const entries = pastEntries(d);
  const raw = pastRaw?.key === d.resumeId ? pastRaw : null;
  // A conversation with no questions in it has nothing for the first tab to show.
  const qa = pastView === "qa" && entries?.length !== 0;
  const tab = (v: typeof pastView, t: string) => `<button class="${(v === "qa") === qa ? "on" : ""}" data-pastview="${v}">${t}</button>`;
  const acts = $("extActs");
  acts.hidden = !entries?.length;
  acts.innerHTML = (qa ? `<button class="q-act" type="button" data-qcopyall="1" title="Copy every question and answer as markdown">Copy all</button>` : "")
    + `<span class="fx-seg">${tab("qa", "Questions")}${tab("raw", "Transcript")}</span>`;
  const body = $("extBody");
  const label = adapter.label;
  if (qa && entries) {
    body.innerHTML = `<div class="ext-qa">${qThreadHtml(entries, (_k, text) => answerMd(d.workdir, text), { running: false, live: false })}</div>`;
    // The newest is what you came back for. The body alone: scrollIntoView would also move
    // every ancestor that can scroll, overflow:hidden included.
    const last = body.querySelector<HTMLElement>(".q-ent:last-child");
    if (last) body.scrollTop += last.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
  } else if (!qa && raw?.err) {
    body.innerHTML = `<div class="ext-empty">Could not read this ${esc(label)} conversation.<br><span class="mono">${esc(raw.err)}</span></div>`;
  } else if (!qa && raw) renderTranscript(raw.msgs, true, label);
  else body.innerHTML = `<div class="ext-empty">Loading transcript…</div>`;
}

// The stage's own listener, like the Questions sheet's: none of these reach main.ts's dispatcher.
$("extPane").addEventListener("click", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-pastview],[data-qcopy],[data-qcopyall],[data-mdurl],[data-mdfile]");
  const d = pastOnStage();
  if (!el || !d) return;
  ev.preventDefault();
  const v = el.dataset;
  if (v.pastview) { pastView = v.pastview === "raw" ? "raw" : "qa"; paintPastBody(d); }
  else if (v.qcopy || v.qcopyall) {
    const all = pastEntries(d) ?? [];
    const entries = v.qcopy ? all.filter((e) => e.p.id === v.qcopy) : all;
    writeText(qClipText(entries))
      .then(() => toast(v.qcopy ? copiedWhat(entries) : `${entries.length} questions copied`))
      .catch(() => toast("copy failed"));
  } else if (v.mdurl) void openWebLink(v.mdurl, { project: d.project, root: d.colorKey });
  else if (v.mdfile) void openFileOrRead(v.mdfile);
});
export function renderPastHeader(d: Restorable) {
  clearStageBadges();
  // ✕ steps out of the mirror; it never reaches the session behind it, which is somebody
  // else's terminal or a shelved transcript. `leaveMirror` decides where that lands.
  const xb = $("btnClose") as HTMLButtonElement;
  xb.hidden = false;
  xb.title = "Close this mirror (Esc)";
  ($("btnShelve") as HTMLButtonElement).hidden = true;
  $("extViewTxt").textContent = "Read-only mirror · shelved, not running · Resume to carry on";
  $("hProj").textContent = d.project;
  const hb = $("hBranch"); hb.textContent = "shelved"; hb.hidden = false; hb.classList.add("ext-chip");
  $("hTitle").textContent = d.title || "";
  setHeadPath(d.workdir);
}
export function renderPastInspector(d: Restorable) {
  const busy = dormantBusy(d);
  const facts = pastFacts?.key === d.resumeId ? pastFacts.facts : null;
  const g = dirtyByFolder.get(d.workdir);
  const pill = $("iPill"); pill.className = "pill idle";
  $("iPillTxt").textContent = "not running";
  const sent = handoffBusy(handoffs, d.resumeId);
  const back = sent ? recallable(d.resumeId) : undefined;
  const why = isClaudeRow(d) && !busy ? sendGateFor(d.id) : null;
  const action = sent
    ? `<div class="ext-note warn">${esc(sent[0].toUpperCase() + sent.slice(1))}: another machine may own this conversation, so it can't be resumed here.</div>
       ${back ? `<button class="ext-forget-btn" data-handrecall="${esc(back.id)}">${icon("undo2")}Take it back</button>` : ""}`
    : busy
      ? `<div class="ext-note warn">This session is running right now. Resuming the same provider thread twice can interleave or corrupt its state, so it can't be restored until the other one exits.</div>`
      : `<button class="ext-jump-btn" data-resume="${esc(d.id)}">${icon("rotateCcw")}Resume this session</button>
       <div class="ext-note">${esc(d.provider || "claude")} picks the conversation back up where it left off. A long session may compact its context first.</div>
       ${isClaudeRow(d) ? `<button class="ext-forget-btn" data-handsend="${esc(d.id)}"${why ? ` disabled title="${esc(why)}"` : ""}>${icon("send")}Send to…</button>
       ${why ? `<div class="ext-note">${esc(why)}.</div>` : ""}` : ""}`;
  const html = `
    <div class="ext-card">
      <div class="ext-hl">${icon("archive")}${esc(d.provider || "claude")} · shelved</div>
      ${facts ? recapHtml(facts.recap) : ""}
      <div class="ext-meta"><span class="label">Project</span><span>${esc(d.project)}</span></div>
      <div class="ext-meta"><span class="label">Path</span><span class="mono ell">${esc(tilde(d.workdir))}</span></div>
      ${d.branch ? `<div class="ext-meta"><span class="label">Branch</span><span>${esc(d.branch)}</span></div>` : ""}
      <div class="ext-meta"><span class="label">Last active</span><span>${esc(relTime(d.lastActivity))}</span></div>
      <div class="ext-meta"><span class="label">Session</span><span class="mono">${esc(d.resumeId.slice(0, 8))}</span></div>
      ${facts ? pastFactRows(facts) : ""}
      ${facts ? pastPrsHtml(facts.prs, prStates) : ""}
      ${action}
      <button class="ext-forget-btn" data-forget="${esc(d.id)}">Take off the shelf</button>
      <div class="ext-note">This only clears the row. The provider's conversation stays in its own history, and History can still reopen it.</div>
    </div>${isDirty(g) ? extPeekHtml(d.workdir, g!) : ""}${facts ? pastFilesHtml(facts.files, d.workdir) : ""}`;
  // Guarded like every renderAll surface: a repaint under the pointer drops the click.
  if (html === pastPainted && pastGen === stageGen) return;
  pastPainted = html; pastGen = stageGen;
  $("inspector").innerHTML = html;
}
let pastPainted = "";
let pastGen = -1;
/** The resumed pane's id, or null when nothing was launched. */
export async function resumeDormant(id: string): Promise<string | null> {
  const d = dormants.find((x) => x.id === id);
  if (!d) return null;
  const sent = handoffBusy(handoffs, d.resumeId);
  if (sent) { toast(`Can't resume: ${sent}`); return null; }
  if (dormantBusy(d)) { toast("That session is already running"); return null; }
  if (!await confirmReturned(d.resumeId) || !dormants.some((x) => x.id === id)) return null;
  // The launch takes the stage a beat later; this is what it takes it from. A Fleet one may ask
  // first, and a no leaves the preview where it was.
  if (!inFleet(d.workdir, fleetDir)) leaveMirror();
  return launch(d.project, d.workdir, { colorKey: d.colorKey, worktree: d.worktree, branch: d.branch, resume: d.resumeId, resumeProvider: d.provider || "claude" });
}
export function forgetDormant(id: string) {
  setDormants(dormants.filter((x) => x.id !== id));
  if (pastMirrorId() === id) leaveMirror();
  flushRoster();
  renderAll();
}
// Each provider reconciles roster rows against its durable history. Titles and "last
// active" are refreshed from disk: the latter from the newest record, not the file's
// mtime, which a shutdown stamps on every open session at once.
export async function loadDormants() {
  try {
    let roster: Restorable[] = [];
    roster = readList<Restorable>("cc-restore");
    if (!Array.isArray(roster) || !roster.length) return;
    const live = new Set([...sessions.keys()]);
    const candidates: Restorable[] = [];
    for (const r of roster) {
      if (!r || typeof r.id !== "string" || typeof r.workdir !== "string" || !r.workdir) continue;
      if (live.has(r.id)) continue;
      if (!r.resumeId) r.resumeId = r.id;
      if (!r.provider) r.provider = "claude"; // roster written before provider support
      r.workdir = nfcPath(r.workdir); // roster written before paths were normalised (./format)
      if (typeof r.colorKey === "string") r.colorKey = nfcPath(r.colorKey);
      candidates.push(r);
    }
    const found = await reconcileProviderRestorables(candidates);
    found.sort((a, b) => b.lastActivity - a.lastActivity);
    setDormants(found);
    if (dormants.length) dlog("info", `${dormants.length} restorable session${dormants.length === 1 ? "" : "s"} from a previous run`);
  } finally {
    // In a finally: this flag is the single gate on persistence, and never saving again
    // is worse than saving too early. The flush rebuilds a roster an earlier boot emptied.
    rosterReady = true;
    rosterRead();
    flushRoster();
    renderAll();
  }
}
export function jumpExternal(pid: number) {
  invoke("focus_external_session", { pid }).catch((e) => toast("jump failed: " + e));
}
async function loadTranscript(e: ExtSession, initial: boolean) {
  await loadTranscriptInto(e.cwd, e.session_id, initial, () => extMirrorId() === e.session_id);
}
// stillCurrent is re-checked after the await: a late reply must not paint over another mirror.
async function loadTranscriptInto(cwd: string, sessionId: string, initial: boolean, stillCurrent: () => boolean) {
  try {
    const msgs = await invoke<ProviderMessage[]>("read_transcript", { cwd, sessionId, limit: 80 });
    if (!stillCurrent()) return;
    renderTranscript(msgs, initial);
  } catch (err) {
    if (stillCurrent()) $("extBody").innerHTML = `<div class="ext-empty">Couldn't read the transcript.<br><span class="mono">${esc(String(err))}</span></div>`;
  }
}

function renderTranscript(msgs: ProviderMessage[], initial: boolean, agent = "Claude") {
  const body = $("extBody");
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
  body.innerHTML = msgs.length
    ? msgs.map((m) => tvMsgHtml(m, agent)).join("")
    : `<div class="ext-empty">No messages in this session yet.</div>`;
  if (initial || nearBottom) body.scrollTop = body.scrollHeight;
}
export function renderExtHeader(e: ExtSession) {
  clearStageBadges();
  // ✕ steps out of the mirror; it never reaches the session behind it, which is somebody
  // else's terminal or a shelved transcript. `leaveMirror` decides where that lands.
  const xb = $("btnClose") as HTMLButtonElement;
  xb.hidden = false;
  xb.title = "Close this mirror (Esc)";
  ($("btnShelve") as HTMLButtonElement).hidden = true;
  $("extViewTxt").textContent = "Read-only mirror · this session runs in another terminal";
  $("extActs").hidden = true;
  $("hProj").textContent = basename(e.cwd);
  const hb = $("hBranch"); hb.textContent = "external"; hb.hidden = false; hb.classList.add("ext-chip");
  $("hTitle").textContent = e.name || "";
  setHeadPath(e.cwd);
}
// The working-set peek minus the fetch/pull/push row: we do not drive this checkout.
function extPeekHtml(cwd: string, g: DiffStat): string {
  return `<div class="wset ext-wset">
    <div class="lab" style="margin-bottom:2px">Working set · in this folder</div>
    ${wpeekHtml(cwd, basename(cwd), g)}</div>`;
}
export function renderExtInspector(e: ExtSession) {
  const working = extWorking(e);
  const pill = $("iPill"); pill.className = "pill " + (working ? "working" : "idle");
  $("iPillTxt").textContent = e.status || "external";
  const started = e.started_at ? new Date(e.started_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "–";
  const g = dirtyByFolder.get(e.cwd);
  const peek = isDirty(g) ? extPeekHtml(e.cwd, g!) : "";
  $("inspector").innerHTML = `
    <div class="ext-card">
      <div class="ext-hl">${icon("externalLink")}Running outside Episko</div>
      <div class="ext-meta"><span class="label">Project</span><span>${esc(basename(e.cwd))}</span></div>
      <div class="ext-meta"><span class="label">Path</span><span class="mono ell">${esc(tilde(e.cwd))}</span></div>
      <div class="ext-meta"><span class="label">Status</span><span>${esc(e.status || "idle")}</span></div>
      <div class="ext-meta"><span class="label">Started</span><span>${esc(started)}</span></div>
      <div class="ext-meta"><span class="label">Claude</span><span>${e.version ? "v" + esc(e.version) : "–"}</span></div>
      <div class="ext-meta"><span class="label">PID</span><span class="mono">${e.pid}</span></div>
      <button class="ext-jump-btn" data-jump="${e.pid}">${icon("externalLink")}Jump to its terminal</button>
      <div class="ext-note">Episko can't drive this session, because it was launched in another terminal. The panel on the left is a live read-only mirror of its transcript.</div>
    </div>${peek}`;
}
