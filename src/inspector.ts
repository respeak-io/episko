// The right-hand inspector: renderInspector dispatches on the kind of pane on stage. The
// cards' markup is ./inspectorview's; this owns the element, the status pill and the task
// card's per-button listeners. On renderAll's hot path.

import { openUrl } from "@tauri-apps/plugin-opener";
import { $, stageGen, toast } from "./dom";
import { esc, escAttr, tilde } from "./format";
import { icon } from "./svgicons";
import { pageName, procStat, setStat, splitLaunch } from "./servers";
import { apiErrText, hasSessionState, isAgent, phaseText, runElapsed, statusKey, type Sess } from "./types";
import { runnableIn, pinnedIds, togglePin } from "./tasks";
import { activeId, dirtyByFolder, inspCards, outlinePrefs, revivePrefs, sessions } from "./state";
import { cardFolded, cardShown, inspMenuSpec, isCardId, type CardId, type InspCards } from "./inspcards";
import { openMenu } from "./menu";
import { reviveStatus } from "./revive";
import { quotaText } from "./accounts";
import { rerunTask, revealSource, sendOutputToSession } from "./taskrun";
import { stopSessionAsked } from "./closepreview";
import {
  contextHtml, type CtxMode, driftHtml, trackedHtml, dwellText, fanoutHtml, outlineHtml,
  planHtml, procsHtml, RISK_LABEL, taskStackHtml, vitalHtml, wsetHtml, wsetSkeleton,
} from "./inspectorview";
import { currentStacks, portsOf } from "./serversui";
import { anchoredPrompts, scrollToPrompt } from "./terminal";

// ---- the Context card's view state ----
// Which Files groups are unfolded, and files vs tools. App-wide and ephemeral: it is how
// you want the card, not a fact about a conversation, so it survives switching panes.
const openGroups = new Set<string>();
let ctxMode: CtxMode = "files";
function repaintActive() {
  const s = activeId ? sessions.get(activeId) : null;
  if (s) renderInspector(s);
}
export function toggleFileGroup(g: string) {
  if (openGroups.has(g)) openGroups.delete(g); else openGroups.add(g);
  repaintActive();
}
export function setCtxMode(m: string) {
  ctxMode = m === "tools" ? "tools" : "files";
  repaintActive();
}
// ---- the outline's view state ----
// App-wide and ephemeral, like the Context card's fold above.
let outlineAll = false;
export function toggleOutlineAll() { outlineAll = !outlineAll; repaintActive(); }
const openRelays = new Set<string>(); // by the run's first prompt id, which is unique app-wide
let planAll = false; // the plan's "+N more", held like outlineAll
export function togglePlanAll() { planAll = !planAll; repaintActive(); }

// The tour's hold: Context and Branch show, unfolded, for a chapter, and the prefs stay as written.
// A fold clicked during the hold ends the hold's unfold, so the click shows and the pref matches it.
let tourHold = false;
let heldOpen = false;
export function holdCardsForTour(on: boolean) { if (tourHold !== on) { tourHold = on; heldOpen = on; repaintActive(); } }
function viewCards(): InspCards {
  if (!tourHold) return inspCards;
  const folded = heldOpen ? inspCards.folded.filter((id) => id !== "context") : inspCards.folded;
  return { hidden: inspCards.hidden.filter((id) => id !== "context" && id !== "branch"), folded };
}

// What the shows menu does is ./actions' (toggle, fold, Settings); this module only opens it.
let menuHost: { toggle: (id: CardId) => void; fold: (id: CardId) => void; foldAll: (fold: boolean) => void; settings: () => void; copy: (text: string) => void } = {
  toggle: () => {}, fold: () => {}, foldAll: () => {}, settings: () => {}, copy: () => {},
};
export function setInspMenuHost(h: typeof menuHost) { menuHost = h; }
export function toggleOutlineGroup(id: string) {
  if (!openRelays.delete(id)) openRelays.add(id);
  repaintActive();
}

// Click a question, land where you asked it. The row carries its own session id: markup
// outlives the `activeId` that produced it, as with the tool timeline.
export async function jumpToPrompt(sid: string, promptId: string) {
  const s = sessions.get(sid);
  if (!s) return;
  const r = await scrollToPrompt(s, promptId);
  if (r === "ok") return;
  const p = s.prompts.find((x) => x.id === promptId);
  toast(r === "busy" ? "Stopped looking through the conversation."
    : r === "deeper" ? "That question is further back than one jump reaches — the conversation kept going"
    : r === "unfound" ? "Couldn't find that question anywhere in this conversation"
    : p?.restored ? "That question is from before this pane, and isn't in its scrollback"
    : "That far back has scrolled out of this terminal");
  repaintActive(); // the row has just learned it is out of reach
}

// Hover-to-unfold, ./peek's idea in a single row. The class goes straight on the element and
// never through a repaint: replacing the node under the pointer is how a click gets dropped.
const OUTLINE_DWELL_MS = 450;
let olTimer: number | undefined;
let olOpen: HTMLElement | null = null;
function unfold(row: HTMLElement | null) {
  if (olOpen === row) return;
  olOpen?.classList.remove("open");
  olOpen = row;
  row?.classList.add("open");
}
export function wireOutlineHover() {
  const root = $("inspector");
  root.addEventListener("mouseover", (e) => {
    const row = outlinePrefs.hover ? (e.target as HTMLElement).closest<HTMLElement>(".ol-row") : null;
    clearTimeout(olTimer);
    if (!row) { unfold(null); return; }
    if (row !== olOpen) olTimer = window.setTimeout(() => unfold(row), OUTLINE_DWELL_MS);
  });
  root.addEventListener("mouseleave", () => { clearTimeout(olTimer); unfold(null); });
}

export function renderInspector(s: Sess | null) {
  if (s?.kind === "shell") { renderShellInspector(s); return; }
  if (s && isAgent(s) && !hasSessionState(s)) { renderAgentInspector(s); return; }
  if (s?.kind === "task") { renderTaskInspector(s); return; }
  const pill = $("iPill"); const k = s ? statusKey(s) : "idle";
  pill.className = "pill " + k;
  $("iPillTxt").textContent = s ? (s.attention ? s.attention : phaseText(s)) : "–";
  if (!s) { paintInspector(`<div class="insp-empty">No session selected.</div>`); return; }

  const html: string[] = [];
  // ACT — a pending permission is the only thing that should ever jump the queue.
  if (s.attention) {
    const risk = s.pendingPermId && s.pendRisk ? `<span class="risk ${s.pendRisk}">${RISK_LABEL[s.pendRisk]}</span>` : "";
    const queued = s.pendingPermissions.length > 1 ? ` · ${s.pendingPermissions.length - 1} more queued` : "";
    const permBtns = s.pendingPermId
      ? `<div class="attn-btns"><button class="allow" data-perm="allow" data-permid="${s.pendingPermId}">Allow</button><button data-perm="deny" data-permid="${s.pendingPermId}">Deny</button><button data-perm="terminal" data-permid="${s.pendingPermId}">In terminal</button></div>`
      : "";
    html.push(`<div class="attn"><div class="attn-h">${icon("bell", "solo")}${esc(s.attention + queued)}${risk}</div>${s.pendingCmd ? `<code>${esc(s.pendingCmd)}</code>` : ""}${permBtns}</div>`);
  } else if (s.phase === "error" && s.apiErr) {
    // A turn the API killed: the glyph alone can't say "wait a minute" vs "your key is dead".
    const creds = s.apiErr.kind === "authentication_failed" || s.apiErr.kind === "billing_error" || s.apiErr.kind === "oauth_org_not_allowed";
    // The watchdog's status replaces the note: "retrying in 2m" and "send it again" contradict.
    const rev = reviveStatus(s, revivePrefs, Date.now());
    const note = rev ?? (creds
      ? "The agent can't reach its API with these credentials. Fix them in the terminal, then send the prompt again."
      : quotaText(s.apiErr.detail)
        ? "This quota is used up, so nothing is retried. Claude Code carries on by itself at the reset, or /model picks a model with room left."
        : "The turn ended early, and the conversation is intact. Send the prompt again to pick it back up.");
    html.push(`<div class="attn err"><div class="attn-h">${icon("triangleAlert", "solo")}${esc(apiErrText(s.apiErr))}</div>${s.apiErr.detail ? `<code>${esc(s.apiErr.detail)}</code>` : ""}<div class="attn-note${rev ? " revive" : ""}">${esc(note)}</div></div>`);
  }
  // Above everything that reads the launch folder, which is not where the work is going.
  if (s.drift) html.push(driftHtml(s));
  else if (s.home) html.push(trackedHtml(s));
  html.push(vitalHtml(s));
  html.push(fanoutHtml(s));
  const v = viewCards();
  const on = (id: CardId) => cardShown(v, id), folded = (id: CardId) => cardFolded(v, id);
  if (on("procs")) html.push(procsHtml(s, { folded: folded("procs") }));
  // Above the plan and the Context card: what you asked and what the tree looks like are
  // both read far more often than the file set, which is the card you scroll to.
  if (on("branch") && s.git) html.push(wsetHtml(s));
  // `dirtyByFolder` is what separates "still reading" from "not a repo": a null it holds is
  // an answer, an absent key is not one yet. An external-engine pane never gets a card.
  else if (on("branch") && !s.external && s.workdir && !dirtyByFolder.has(s.workdir)) html.push(wsetSkeleton());
  if (on("questions")) html.push(outlineHtml(s, outlinePrefs, anchoredPrompts(s), outlineAll, openRelays, folded("questions")));
  if (on("plan") && s.todos.length) html.push(planHtml(s, planAll, folded("plan")));
  if (on("context")) html.push(contextHtml(s, openGroups, ctxMode, folded("context")));
  paintInspector(html.join(""), true);
  // After the assignment, so a fresh #iDwell has its text before the frame paints.
  tickDwell(s);
  tickProcs(s);
}

// Assign #inspector only when the markup changed: replacing a node between mousedown and
// mouseup drops the click, and this surface holds a permission's Allow/Deny. The dwell
// clock stays out of the string (#iDwell is patched by textContent) or the guard never
// bites; stageGen is in the key because ./mirror and ./dashboard write the same element.
let lastInspHtml: string | null = null;
let lastInspGen = -1;
let lastAgent = false;
function paintInspector(html: string, agent = false) {
  lastAgent = agent;
  if (html === lastInspHtml && stageGen === lastInspGen) return;
  lastInspHtml = html;
  lastInspGen = stageGen;
  const root = $("inspector");
  const keep = focusKey(document.activeElement, root);
  root.innerHTML = html;
  // A fold re-renders the card under the key that folded it; focus goes back to its new node.
  if (keep) root.querySelector<HTMLElement>(keep)?.focus({ preventScroll: true });
}
const FOCUS_KEYS = ["cardfold", "fmode", "olopen", "olmore", "planmore", "fgroup"];
function focusKey(el: Element | null, root: HTMLElement): string | null {
  if (!(el instanceof HTMLElement) || !root.contains(el)) return null;
  const k = FOCUS_KEYS.find((x) => el.dataset[x] !== undefined);
  return k ? `[data-${k}="${CSS.escape(el.dataset[k]!)}"]` : null;
}
/** The agent cards own #inspector right now (./mirror and ./dashboard paint it too). */
const agentInspOnScreen = () => lastAgent && lastInspGen === stageGen;

/** The Processes card's figures, written into markup the guard keeps; main.ts's 1s tick too. */
export function tickProcs(s: Sess | null | undefined) {
  const box = document.getElementById("iProcs");
  if (!box || !s?.procs) return;
  const { pane, cores } = s.procs;
  const now = Date.now();
  const all = pane.root ? [pane.root, ...pane.procs] : pane.procs;
  const by = new Map(all.map((p) => [p.pid, p]));
  for (const el of box.querySelectorAll<HTMLElement>("[data-pstat]")) {
    const p = by.get(Number(el.dataset.pstat));
    el.textContent = p ? procStat(p, cores, now) : "exited";
  }
  const launch = splitLaunch(pane, isAgent(s)).launch;
  for (const el of box.querySelectorAll<HTMLElement>("[data-psum]")) {
    el.textContent = setStat(el.dataset.psum === "launch" ? launch : all, cores);
  }
}
// The one field the render path leaves blank; main.ts's one-second tick calls this too.
export function tickDwell(s: Sess) {
  const el = document.getElementById("iDwell");
  if (el) el.textContent = dwellText(s);
}

function renderShellInspector(s: Sess) {
  const ended = s.phase === "ended";
  const pill = $("iPill"); pill.className = "pill " + (ended ? "ended" : "idle");
  $("iPillTxt").textContent = ended ? "exited" : "shell";
  paintInspector(`
    <div class="ext-card">
      <div class="ext-hl">${icon("squareTerminal")}Plain shell</div>
      <div class="ext-meta"><span class="label">Project</span><span>${esc(s.project)}</span></div>
      <div class="ext-meta"><span class="label">Path</span><span class="ell" title="${esc(tilde(s.workdir))}">${esc(tilde(s.workdir))}</span></div>
      <div class="ext-note">A regular login shell running inside Episko, with no coding-agent telemetry. Handy for commands you don't want to run inside a session.</div>
    </div>${procsHtml(s)}`);
  tickProcs(s);
}

// Terminal-only provider fallback: says why a provider without an adapter gets no phase or usage.
function renderAgentInspector(s: Sess) {
  const ended = s.phase === "ended";
  const label = s.title || s.provider || "agent";
  const pill = $("iPill"); pill.className = "pill " + (ended ? "ended" : "idle");
  $("iPillTxt").textContent = ended ? "exited" : "running";
  paintInspector(`
    <div class="ext-card">
      <div class="ext-hl">${icon("bot")}${esc(label)}</div>
      <div class="ext-meta"><span class="label">Project</span><span>${esc(s.project)}</span></div>
      ${s.branch ? `<div class="ext-meta"><span class="label">Branch</span><span class="ell">${esc(s.branch)}</span></div>` : ""}
      <div class="ext-meta"><span class="label">Path</span><span class="ell" title="${esc(tilde(s.workdir))}">${esc(tilde(s.workdir))}</span></div>
      <div class="ext-note">${esc(label)} is running in an Episko pane in this checkout. This provider currently uses the terminal-only adapter, so Episko cannot show its phase, usage or context.</div>
    </div>${procsHtml(s)}`);
  tickProcs(s);
}

function renderTaskInspector(s: Sess) {
  const r = s.run!;
  const failed = r.exitCode != null && r.exitCode !== 0;
  const running = r.exitCode == null;
  const pill = $("iPill");
  pill.className = "pill " + (running ? "working" : failed ? "error" : "done");
  $("iPillTxt").textContent = running ? (r.background ? "running · background" : "running") : failed ? `exit ${r.exitCode}` : "passed";

  // Offer the failure to a live agent in the same project; embedded panes only, since an
  // external session has no PTY to type into.
  const candidates = failed ? [...sessions.values()].filter((x) => hasSessionState(x) && !x.external && x.colorKey === s.colorKey && x.phase !== "ended") : [];
  // A run-on-stop failure goes back to the session it was checking and only that one; if it
  // is gone, offer nothing rather than misdirect. A hand-run task takes the first live agent.
  const target = r.forSession ? candidates.find((x) => x.id === r.forSession) : candidates[0];
  // The label is clipped to the rail's width, so the whole name lives in the tooltip.
  const who = esc(target?.title || target?.branch || "session");
  const handoff = target
    ? `<button class="tact hero" data-send="${target.id}" title="Paste the failing output into “${who}”">${icon("send")}Send output to “${who}”</button>`
    : "";

  // A server that printed no banner (uvicorn under its own logging) is still on the kernel's list.
  const pages = !running ? [] : r.pages?.length ? r.pages : portsOf(s.id).map((p) => ({ label: "", url: `http://localhost:${p}` }));
  const stack = running ? currentStacks().find((st) => st.members.some((m) => m.sid === s.id)) : undefined;
  // Guarded like every inspector card: its clicks are delegated (wireTaskActs) and its clock is
  // patched (tickTask), so nothing here changes from one second to the next.
  paintInspector(`
    <div class="ext-card">
      <div class="ext-hl">${icon("playSolid")}${esc(r.label)}</div>
      <div class="ext-meta"><span class="label">Command</span><span class="mono ell" title="${esc(r.cmd)}">${esc(r.cmd)}</span></div>
      <div class="ext-meta"><span class="label">Source</span><span>${esc(r.source)} · ${esc(r.sourceFile)}</span></div>
      <div class="ext-meta"><span class="label">Path</span><span class="ell" title="${esc(tilde(s.workdir))}">${esc(tilde(s.workdir))}</span></div>
      ${pages.map((p, i) => `<div class="ext-meta"><span class="label">${i ? esc(pageName(p)) : "Address"}</span><button class="ext-link mono ell" data-taskurl="${escAttr(p.url)}" title="Open ${esc(p.url)}${i ? "" : ` (${esc(pageName(p))})`}">${esc(p.url.replace(/^https?:\/\//, ""))}</button></div>`).join("")}
      <div class="ext-meta"><span class="label">${running ? "Running" : "Took"}</span><span class="mono" id="iTook"></span></div>
      ${r.exitCode != null ? `<div class="ext-meta"><span class="label">Exit</span><span class="mono ${failed ? "bad" : "ok"}">${r.exitCode}</span></div>` : ""}
    </div>
    ${stack ? taskStackHtml(stack, s.id, pages.map((p) => p.url)) : ""}
    ${procsHtml(s)}
    <div class="tacts">
      ${handoff}
      <button class="tact" data-rerun="1">${icon("rotateCw")}Re-run</button>
      ${runnableIn(r.root, r.id)?.inputs.length ? `<button class="tact" data-reparams="1" title="Re-run, changing what it runs with">${icon("ellipsis")}Parameters</button>` : ""}
      <button class="tact" data-pin="1">${pinnedIds(s.colorKey).includes(r.id) ? `${icon("starSolid")}Unpin` : `${icon("star")}Pin`}</button>
      <button class="tact" data-reveal="1">${icon("folderOpen")}Reveal source</button>
      ${running ? `<button class="tact" data-kill="1">${icon("squareSolid")}Stop</button>` : ""}
    </div>`);
  tickTask(s);
  tickProcs(s);
}

/** The task card's run clock, the one figure in it that moves; main.ts's 1s tick too. */
export function tickTask(s: Sess | null | undefined) {
  const el = document.getElementById("iTook");
  if (el && s?.run) el.textContent = runElapsed(s.run);
}

// One delegated listener for the task card's buttons, so a guarded repaint binds nothing twice.
export function wireTaskActs() {
  $("inspector").addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-taskurl],[data-rerun],[data-reparams],[data-pin],[data-reveal],[data-kill],[data-send]");
    const s = activeId ? sessions.get(activeId) : undefined;
    const r = s?.kind === "task" ? s.run : undefined;
    if (!el || !s || !r) return;
    if (el.dataset.taskurl) void openUrl(el.dataset.taskurl).catch((err) => toast("open failed: " + err));
    else if (el.dataset.rerun) rerunTask(s);
    else if (el.dataset.reparams) rerunTask(s, true);
    else if (el.dataset.pin) togglePin(s.colorKey, r.id);
    else if (el.dataset.reveal) revealSource(r.root, r.sourceFile);
    else if (el.dataset.kill) void stopSessionAsked(s.id);
    else if (el.dataset.send) sendOutputToSession(s, el.dataset.send);
  });
}

// ---------- the one "Inspector shows" menu (docs/native-ui.md § Inspector cards) ----------
// The act cards keep the native menu: a pending command or a path must stay copyable.
const ACT_CARDS = ".attn, .drift";
function selectedText(root: HTMLElement): string {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.anchorNode || !root.contains(sel.anchorNode)) return "";
  return sel.toString().trim() ? sel.toString() : "";
}
function cardUnder(el: Element | null): CardId | null {
  const id = el?.closest<HTMLElement>(".icard")?.querySelector<HTMLElement>("[data-cardfold]")?.dataset.cardfold
    ?? (el?.closest(".wset") ? "branch" : null);
  return isCardId(id) ? id : null;
}
export function openInspMenu(at: DOMRect, card: CardId | null) {
  const root = $("inspector");
  const text = selectedText(root);
  openMenu(at, {
    groups: inspMenuSpec(inspCards, !!text),
    initial: card ? `show:${card}` : undefined,
    onPick: (id) => {
      if (id === "copy") menuHost.copy(text);
      else if (id === "fold" || id === "unfold") { heldOpen = false; menuHost.foldAll(id === "fold"); }
      else if (id === "settings") menuHost.settings();
      else if (id.startsWith("show:") && isCardId(id.slice(5))) menuHost.toggle(id.slice(5) as CardId);
    },
  });
}
// Alt/⌥-click folds or unfolds every card, to the state the clicked one is going to.
export function clickCardFold(id: string, alt: boolean) {
  if (!isCardId(id)) return;
  const shownFolded = cardFolded(viewCards(), id);
  if (heldOpen) {
    heldOpen = false;
    // Already folded in the pref and only held open: dropping the hold is the fold.
    if (!alt && id === "context" && cardFolded(inspCards, id)) { repaintActive(); return; }
  }
  if (alt) menuHost.foldAll(!shownFolded);
  else menuHost.fold(id);
}
// Wired from main.ts. Shift+F10 and the Menu key raise no contextmenu in WKWebView, hence keydown.
export function wireInspMenu() {
  const panel = $("inspector").closest<HTMLElement>(".insp") ?? $("inspector");
  let keyedAt = 0;
  panel.addEventListener("contextmenu", (e) => {
    const t = e.target as HTMLElement;
    if (!agentInspOnScreen() || t.closest(ACT_CARDS)) return;
    e.preventDefault();
    if (performance.now() - keyedAt < 400) return; // the key's own contextmenu, already answered
    openInspMenu(new DOMRect(e.clientX, e.clientY, 0, 0), cardUnder(t));
  });
  panel.addEventListener("keydown", (e) => {
    if (!(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) || !agentInspOnScreen()) return;
    const t = e.target as HTMLElement;
    if (t.closest(ACT_CARDS)) return;
    e.preventDefault();
    keyedAt = performance.now();
    const head = t.closest(".ch") ?? t.closest(".icard, .wset, .vital") ?? $("inspector");
    const r = head.getBoundingClientRect();
    openInspMenu(new DOMRect(r.left, r.top, r.width, r.height), cardUnder(t));
  });
}
