// The send and incoming sheets (#handoffDlg) and what a handoff's outcome does on this machine:
// archive, put back on the shelf, or install and resume (docs/handoff.md). ./handoff decides,
// ./handoffview draws; this file owns the dialog, its listener and its guard.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { $, dropScrim, toast } from "./dom";
import { ask } from "./confirm";
import { dlog } from "./debug";
import {
  awaitsInstall, clampBrief, codeText, fromTeammate, gitChoices, handoffBusy, keepTicks, lostOnHandoff, memoryOffer, narrowMeta, peerName, placeGate,
  restorableFor, rowText, sendGate, targets,
  type Brief, type HandoffEv, type HandoffGit, type HandoffRec, type Installed, type MemoryFile, type MemoryRow, type Peer, type Target,
} from "./handoff";
import { briefingHtml, incomingSheetHtml, reviewBriefHtml, reviewRestHtml, sendSheetHtml, type IncomingView } from "./handoffview";
import { dormants, handoffs, looseDir, sessions } from "./state";
import { inLoose } from "./loose";
import { deviceLabel, devices, handoffDevices, onlineDevices, pathsOfId, serverHandoff, status as syncStatus } from "./synclink";
import { dormantBusy } from "./grouping";
import { nfcPath } from "./format";
import { canShelve, filedAt, isClaude, isClaudeRow, midWork, phaseText, type Restorable } from "./types";

// What the sheet does that this module does not own; one host object (src/CLAUDE.md seam rule).
let host: {
  stopForTranscript: (id: string) => Promise<void>;
  shelve: (id: string) => boolean;
  forgetDormant: (id: string) => void;
  saveHandoffs: (list: HandoffRec[]) => void;
  renderAll: () => void;
  /** A received session's roster row, written before it resumes. */
  insertDormant: (r: Restorable) => void;
  resumeDormant: (id: string) => Promise<unknown>;
} = {
  stopForTranscript: async () => {}, shelve: () => false, forgetDormant: () => {}, saveHandoffs: () => {}, renderAll: () => {},
  insertDormant: () => {}, resumeDormant: async () => null,
};
export function setHandoffHost(h: typeof host) { host = h; }

interface Packed { size: number; parts: number; sha256: string; left_behind: string[] }
type Step = "pick" | "stopping" | "brief" | "review" | "sending";
interface Sheet {
  src: string; live: boolean; title: string; project: string; workdir: string; colorKey: string; resumeId: string;
  step: Step; targets: Target[]; pick: number | null; warnings: string[];
  git: HandoffGit | null; gitErr: string; gitPick: string | null;
  hid: string | null; brief: Brief; briefNote: string; err: string; gen: number;
  /** The project's memories as read, and the rows offered once the target and brief are known. */
  memFiles: MemoryFile[]; mems: MemoryRow[] | null;
  /** `handoff_send` was called: closing can no longer stop it, only a recall can. */
  offering: boolean;
}
let sheet: Sheet | null = null;
let gen = 0;
let painted = "";
let paintedRest = "";
const settling = new Set<string>();
// Ids whose offer went to the socket this run: their ↶ is a server recall, never a local settle.
const offered = new Set<string>();
const heldSeen = new Set<string>();
// Cancels sent to the server as a recall; a `gone` answer means it never held the offer.
const recalling = new Set<string>();

const me = () => ({ user: syncStatus.user, device: syncStatus.device });
const currentTargets = () => targets(devices, handoffDevices, me(), onlineDevices());
const recOf = (id: string) => handoffs.find((r) => r.id === id);
const save = (list: HandoffRec[]) => { host.saveHandoffs(list); host.renderAll(); };
const patch = (id: string, f: (r: HandoffRec) => HandoffRec) => save(handoffs.map((x) => (x.id === id ? f(x) : x)));
const errText = (e: unknown) => String(e).replace(/^Error: /, "");

/** Why a session's "Send to…" is greyed, or null. `id` is a live pane's or a shelved row's. */
export function sendGateFor(id: string): string | null {
  const s = sessions.get(id);
  const d = s ? undefined : dormants.find((x) => x.id === id);
  if (!s && !d) return "That session is gone";
  const busy = handoffBusy(handoffs, s ? s.resumeId || s.id : d!.resumeId);
  if (busy) return `Already ${busy}`;
  // Its folder is this machine's home, which names nothing on the other one.
  if (inLoose(s ? filedAt(s).workdir : d!.workdir, looseDir)) return "A session without a project stays on this machine";
  const t = s
    ? { claude: isClaude(s), external: s.external, workdir: filedAt(s).workdir, canResume: canShelve(s) }
    : { claude: isClaudeRow(d!), workdir: d!.workdir, canResume: !dormantBusy(d!) };
  return sendGate(t, serverHandoff, syncStatus.connected, currentTargets().filter((x) => x.ready).length);
}

export const handoffOpen = () => sheet !== null || inSheet !== null;

export function openSend(id: string) {
  const why = sendGateFor(id);
  if (why) { toast(why); return; }
  const s = sessions.get(id);
  const d = s ? undefined : dormants.find((x) => x.id === id)!;
  const at = s ? filedAt(s) : d!;
  const warnings: string[] = [];
  if (s && midWork(s)) warnings.push(`It is still running (${phaseText(s)}). The current turn will not finish.`);
  if (s) {
    const lost = lostOnHandoff(s);
    if (lost.jobs) warnings.push(`${lost.jobs} background job${lost.jobs === 1 ? "" : "s"} will stop and won't restart.`);
    for (const url of lost.servers) warnings.push(`The server at ${url} will stop too.`);
  }
  const list = currentTargets();
  const ready = list.filter((t) => t.ready);
  sheet = {
    src: id, live: !!s, title: (s ? s.title : d!.title) || (s ? s.project : d!.project), project: s ? s.project : d!.project,
    workdir: at.workdir, colorKey: s ? s.colorKey : d!.colorKey, resumeId: s ? s.resumeId || s.id : d!.resumeId,
    step: "pick", targets: list, pick: ready.length === 1 ? list.indexOf(ready[0]) : null, warnings,
    git: null, gitErr: "", gitPick: null, hid: null, brief: clampBrief({}), briefNote: "", err: "", gen: ++gen, offering: false,
    memFiles: [], mems: null,
  };
  const mine = sheet.gen;
  invoke<MemoryFile[]>("handoff_memories", { workdir: sheet.workdir }).then((files) => {
    if (sheet?.gen !== mine || !Array.isArray(files)) return;
    sheet.memFiles = files;
    paint();
  }).catch((e) => dlog("warn", `handoff: memories unreadable: ${errText(e)}`));
  invoke<HandoffGit>("handoff_git_state", { workdir: sheet.workdir }).then((g) => {
    if (sheet?.gen !== mine) return;
    sheet.git = g;
    sheet.gitPick = gitChoices(g, serverHandoff?.max_bytes ?? 0).preset;
    paint();
  }).catch((e) => { if (sheet?.gen === mine) { sheet.gitErr = errText(e); paint(); } });
  painted = "";
  $("scrim").classList.add("show");
  $("handoffDlg").classList.add("show");
  paint();
}

function peerOf(t: Target): Peer {
  return t.mine && t.device ? { user: t.user, device: t.device, label: t.label } : { user: t.user, label: t.label };
}

function paint() {
  if (!sheet) return;
  const who = sheet.pick === null ? "" : sheet.targets[sheet.pick]?.label ?? "";
  $("handTitle").textContent = sheet.step === "pick" ? "Send to…" : `Send to ${who}`;
  if (sheet.step === "review" || sheet.step === "sending") { paintReview(sheet, who); return; }
  const html = sheet.step === "pick"
    ? sendSheetHtml({ title: sheet.title, project: sheet.project, targets: sheet.targets, pick: sheet.pick, warnings: sheet.warnings, live: sheet.live })
    : briefingHtml(who, sheet.step === "stopping");
  if (html !== painted) { painted = html; $("handBody").innerHTML = html; }
}

// The brief is painted once per sheet; everything after it repaints on its own guard.
function paintReview(sh: Sheet, who: string) {
  const frame = `review|${sh.gen}`;
  if (painted !== frame) {
    painted = frame;
    paintedRest = "";
    $("handBody").innerHTML = `${reviewBriefHtml(who, sh.brief, sh.briefNote)}<div id="handRest"></div>`;
  }
  const t = sh.pick === null ? null : sh.targets[sh.pick];
  // Offered against the brief's suggestions; a tick the person changed survives a repaint.
  sh.mems = t ? keepTicks(memoryOffer(sh.memFiles, t.mine, sh.brief.memories), sh.mems) : [];
  const ch = sh.git ? gitChoices(sh.git, serverHandoff?.max_bytes ?? 0) : null;
  const options = sh.gitErr ? [{ id: "none" as const, label: "Send only the conversation" }] : ch?.options ?? null;
  const rest = reviewRestHtml({
    who, options, pick: sh.gitErr ? "none" : sh.gitPick,
    gitNote: sh.gitErr ? `Couldn't read the checkout: ${sh.gitErr}` : ch?.note ?? "",
    ttlHours: Math.round((serverHandoff?.ttl_ms ?? 72 * 3_600_000) / 3_600_000), maxBytes: serverHandoff?.max_bytes ?? 0,
    err: sh.err, busy: sh.step === "sending", offering: sh.offering, memories: sh.mems, teammate: !!t && !t.mine,
  });
  if (rest !== paintedRest) { paintedRest = rest; $("handRest").innerHTML = rest; }
}

export function closeHandoff() {
  if (inSheet) { closeIn(); return; }
  if (!sheet || sheet.offering) return; // on its way: only the row's ↶ can stop it now
  // Once the session is stopped, closing is Cancel: the record goes and the row stays shelved.
  if (sheet.hid && sheet.step !== "pick") void cancelPacking(sheet.hid, sheet.step !== "sending");
  sheet = null;
  $("handoffDlg").classList.remove("show");
  dropScrim();
}

async function proceed() {
  const sh = sheet;
  if (!sh || sh.pick === null || sh.step !== "pick") return;
  const t = sh.targets[sh.pick];
  if (sh.live) {
    const s = sessions.get(sh.src);
    if (!s) { toast("That session is gone"); closeHandoff(); return; }
    sh.step = "stopping";
    paint();
    await host.stopForTranscript(sh.src);
    if (!host.shelve(sh.src) || sheet !== sh) { if (sheet === sh) closeHandoff(); return; }
  }
  const hid = crypto.randomUUID();
  sh.hid = hid;
  sh.step = "brief";
  save([...handoffs, { id: hid, dir: "out", resumeId: sh.resumeId, peer: peerOf(t), state: "packing", title: sh.title, colorKey: sh.colorKey, checkout: sh.workdir, at: Date.now() }]);
  dlog("info", `handoff ${hid.slice(0, 8)}: ${sh.resumeId.slice(0, 8)} → ${t.label}`);
  paint();
  try {
    const b = await invoke<Brief>("handoff_brief", { workdir: sh.workdir, resumeId: sh.resumeId, model: null });
    if (sheet !== sh || sh.step !== "brief") return;
    sh.brief = clampBrief(b);
  } catch (e) {
    if (sheet !== sh || sh.step !== "brief") return;
    sh.briefNote = `Couldn't write a brief (${errText(e)}). Write your own or leave it empty.`;
  }
  sh.step = "review";
  paint();
}

async function send() {
  const sh = sheet;
  if (!sh || !sh.hid || sh.step !== "review" || sh.pick === null) return;
  const how = sh.gitErr ? "none" : sh.gitPick;
  if (!how) return;
  const t = sh.targets[sh.pick];
  const hid = sh.hid;
  sh.step = "sending";
  sh.err = "";
  paint();
  const memories = (sh.mems ?? []).filter((m) => m.ticked).map((m) => m.name);
  // The brief names only what travels: a suggestion left unticked stays here, name and all.
  const brief = { ...clampBrief(sh.brief), memories };
  const empty = !brief.summary && !brief.state && !brief.next_steps.length && !brief.open_questions.length;
  try {
    const packed = await invoke<Packed>("handoff_pack", {
      id: hid, workdir: sh.workdir, resumeId: sh.resumeId, git: how, memories, teammate: !t.mine,
      meta: { title: sh.title, project: sh.project, ...(empty ? {} : { brief }) },
    });
    // Cancelled from its row while packing: what was just staged must not be offered later.
    if (!recOf(hid)) { void settleOut(hid, sh.workdir, sh.resumeId, false).catch(() => {}); return; }
    sh.offering = true;
    offered.add(hid);
    if (sheet === sh) paint();
    let sent: boolean;
    try {
      sent = await invoke<boolean>("handoff_send", { id: hid, toUser: t.user, toDevice: t.mine ? t.device ?? null : null });
    } catch (e) {
      offered.delete(hid);
      sh.offering = false;
      throw e;
    }
    if (!sent) offered.delete(hid); // nothing reached the socket: a cancel may still settle it here
    else if (recOf(hid)) patch(hid, (x) => ({ ...x, sent: true }));
    if (sheet === sh) { sheet = null; $("handoffDlg").classList.remove("show"); dropScrim(); }
    const left = packed.left_behind.length ? ` · left behind: ${packed.left_behind.slice(0, 3).join(", ")}${packed.left_behind.length > 3 ? "…" : ""}` : "";
    toast((sent ? `Sending to ${t.label}` : `Packed · it goes to ${t.label} when sync reconnects`) + left);
  } catch (e) {
    if (!recOf(hid)) return; // cancelled meanwhile, and already said so
    if (sheet !== sh) { toast(`Not sent: ${errText(e)}`); return; }
    sh.step = "review";
    sh.err = errText(e);
    paint();
  }
}

function settleOut(id: string, workdir: string | undefined, resumeId: string | null, archive: boolean): Promise<void> {
  return invoke<void>("handoff_settle", { id, dir: "out", workdir: workdir ?? null, resumeId, archive });
}

/** Cancel before the offer: the record goes, the staging with it, and the row stays shelved. */
async function cancelPacking(id: string, quiet = false) {
  const r = recOf(id);
  if (!r) return;
  if (offered.has(id) || r.sent) {
    // The offer is on the socket ahead of this recall; the server's `recalled` settles it.
    try {
      await invoke("handoff_recall", { id });
      recalling.add(id);
      toast("Taking it back…");
      return;
    } catch {
      // The server may hold it: settling here would let it come back as a send nobody cancelled.
      if (r.sent) { toast("Can't cancel until sync reconnects, because the server may already have it"); return; }
      offered.delete(id);
    }
  }
  save(handoffs.filter((x) => x.id !== id));
  await settleOut(id, r.checkout, null, false).catch((e) => dlog("warn", `handoff ${id.slice(0, 8)}: ${errText(e)}`));
  if (!quiet) toast("Cancelled · the session stays on your shelf");
}

/** Take back: a row's ↶. Before the offer it is a cancel; after it, the server decides. */
export function takeBack(id: string) {
  const r = recOf(id);
  if (!r || r.dir !== "out") return;
  if (r.state === "packing") { void cancelPacking(id); return; }
  if (!rowText(r, Date.now()).actions.includes("takeback")) { toast(`Too late. ${peerName(r.peer)} is already picking it up`); return; }
  invoke("handoff_recall", { id }).then(() => toast("Taking it back…")).catch((e) => toast(`Can't take it back yet: ${errText(e)}`));
}

/** The send of this conversation that Take back can still stop, if any. */
export function recallable(resumeId: string): HandoffRec | undefined {
  const rid = resumeId.toLowerCase();
  return handoffs.find((r) => r.dir === "out" && r.resumeId.toLowerCase() === rid
    && rowText(r, Date.now()).actions.some((a) => a === "takeback" || a === "cancel"));
}

/** A handed row's ✕: the record goes; the conversation was archived when it was handed. */
export function dismissHanded(id: string) {
  save(handoffs.filter((x) => x.id !== id));
}

/** Before a returned session resumes: the server never said, so the person is asked. */
export async function confirmReturned(resumeId: string): Promise<boolean> {
  const rid = resumeId.toLowerCase();
  const r = handoffs.find((x) => x.dir === "out" && x.state === "returned" && x.resumeId.toLowerCase() === rid);
  if (!r) return true;
  const who = peerName(r.peer);
  const ok = await ask(
    `The sync server never confirmed whether ${who} picked up this session. It either stopped responding or had handoff turned off.\n\nCheck with ${who} before you resume, or two machines will continue the same conversation.`,
    { title: "Resume a session you handed over?", kind: "warning", okLabel: "Resume here", cancelLabel: "Not yet" },
  );
  if (!ok) return false;
  save(handoffs.filter((x) => x.id !== r.id));
  // The recipient may have claimed it, so its pushed branch stays; only this machine's refs go.
  if (r.checkout) void invoke("handoff_git_cleanup", { workdir: r.checkout, id: r.id, remoteBranch: false }).catch(() => {});
  void settleOut(r.id, undefined, null, false).catch(() => {});
  return true;
}

const BACK_TEXT: Record<string, (who: string, r: HandoffRec) => string> = {
  declined: (who) => `${who} declined it · it's back on your shelf`,
  recalled: () => "Taken back · it's on your shelf again",
  expired: (who) => `${who} didn't pick it up in time · it's back on your shelf`,
  refused: (_who, r) => `Not sent: ${r.reason ?? "the server refused it"}`,
};

/** Acts on every sent record whose outcome is in: after each event, and once at boot. */
export function settleDue(ev?: HandoffEv) {
  if (ev?.kind === "refused" && ev.reason === "gone" && recalling.has(ev.id) && recOf(ev.id)?.state === "packing") {
    // A recall of an offer the server never took (held for quota): nothing there, so settle here.
    recalling.delete(ev.id);
    offered.delete(ev.id);
    patch(ev.id, (x) => ({ ...x, sent: false }));
    void cancelPacking(ev.id);
  } else if (ev?.kind === "refused") noteHeld(ev.id, ev.message);
  for (const r of handoffs) {
    if (r.dir !== "out" || settling.has(r.id)) continue;
    if (r.state === "done" && !r.settled) void settleDone(r);
    else if (r.state === "done") dropShelved(r); // a roster read after the settle brought it back
    else if (BACK_TEXT[r.state]) void settleBack(r);
  }
}

// A refusal that leaves the send open (quota) says so once; a final one gets settleBack's toast.
function noteHeld(id: string, message: string) {
  const r = recOf(id);
  if (!r || r.dir !== "out" || (r.state !== "packing" && r.state !== "uploading") || heldSeen.has(`${id}|${message}`)) return;
  heldSeen.add(`${id}|${message}`);
  toast(`The server is holding it: ${message} · Take it back on its row cancels it`);
}

function dropShelved(r: HandoffRec) {
  const rid = r.resumeId.toLowerCase();
  if (handoffs.some((x) => x.dir === "in" && x.resumeId.toLowerCase() === rid && x.at > r.at)) return;
  for (const d of dormants.filter((x) => x.resumeId.toLowerCase() === rid)) host.forgetDormant(d.id);
}

async function settleDone(r: HandoffRec) {
  settling.add(r.id);
  const rid = r.resumeId.toLowerCase();
  const workdir = r.checkout ?? dormants.find((d) => d.resumeId.toLowerCase() === rid)?.workdir;
  try {
    await settleOut(r.id, workdir, r.resumeId, true);
    dropShelved(r);
    save(handoffs.map((x) => (x.id === r.id ? { ...x, settled: true, at: Date.now() } : x)));
    toast(`Handed to ${peerName(r.peer)}`);
  } catch (e) {
    dlog("warn", `handoff ${r.id.slice(0, 8)}: archive failed: ${errText(e)}`);
  } finally {
    settling.delete(r.id);
  }
}

async function settleBack(r: HandoffRec) {
  settling.add(r.id);
  try {
    await settleOut(r.id, r.checkout, null, false).catch((e) => dlog("warn", `handoff ${r.id.slice(0, 8)}: ${errText(e)}`));
    save(handoffs.filter((x) => x.id !== r.id));
    toast(BACK_TEXT[r.state](peerName(r.peer), r));
  } finally {
    settling.delete(r.id);
  }
}

// ---------- receiving: the incoming sheet, the claim and the install ----------
interface InSheet { id: string; paths: string[]; pick: number | null; folder: string | null; err: string; busy: boolean; mems: Set<string> }
let inSheet: InSheet | null = null;
const installing = new Set<string>();
// An install that failed this run waits for Retry; a reconnect's `ready` must not repeat it.
const installFailed = new Set<string>();
// Declined this run: a `ready` that raced the decline waits for the user rather than installing.
const givenBack = new Set<string>();
const announced = new Set<string>(handoffs.filter((r) => r.dir === "in").map((r) => r.id)); // already on the rail at boot
// Staging a record no longer names (aged out, or storage cleared) can never be reached again.
void invoke("handoff_prune", { keep: handoffs.map((r) => r.id) }).catch((e) => dlog("warn", `handoff prune: ${errText(e)}`));

const chosen = (sh: InSheet): string | null => (sh.pick === -1 ? sh.folder : sh.pick === null ? null : sh.paths[sh.pick] ?? null);

export function openIncoming(id: string) {
  const r = recOf(id);
  if (!r || r.dir !== "in" || sheet) return;
  const meta = narrowMeta(r.info?.meta);
  const paths = meta?.projectId ? pathsOfId(meta.projectId) : [];
  const at = r.checkout ? paths.indexOf(r.checkout) : -1;
  inSheet = {
    id, paths, pick: r.checkout ? (at >= 0 ? at : -1) : paths.length ? 0 : null,
    folder: r.checkout && at < 0 ? r.checkout : null, err: r.reason ?? "", busy: false,
    mems: new Set(r.memories ?? meta?.memories.map((m) => m.name) ?? []),
  };
  painted = "";
  $("scrim").classList.add("show");
  $("handoffDlg").classList.add("show");
  paintIn();
}

function closeIn() {
  inSheet = null;
  $("handoffDlg").classList.remove("show");
  dropScrim();
}

function inStage(r: HandoffRec, sh: InSheet): IncomingView["stage"] {
  if (r.takenBy) return "taken";
  if (installing.has(r.id)) return "installing";
  if (r.state === "done") return "ready";
  if (r.state === "claimed") return "receiving";
  return sh.busy ? "claiming" : "offer";
}

function paintIn() {
  const sh = inSheet;
  if (!sh) return;
  const r = recOf(sh.id);
  if (!r || r.settled) { closeIn(); return; } // declined, recalled, expired or already resumed
  const meta = narrowMeta(r.info?.meta);
  const who = peerName(r.peer);
  const stage = inStage(r, sh);
  const p = r.progress;
  const progress = stage === "taken" ? `Taken on ${deviceLabel(r.takenBy!)}. It belongs to that machine now.`
    : stage === "claiming" ? "Requesting it from the server…"
      : stage === "receiving" ? `Receiving from ${who}${p && p.total ? ` · ${Math.floor((100 * p.done) / p.total)}%` : "…"}`
        : stage === "installing" ? "Placing the code and the conversation…"
          : stage === "ready" ? `${who} has already handed this over, so this copy is now yours to repair.` : "";
  $("handTitle").textContent = stage === "ready" ? "Couldn't resume it yet" : `From ${who}`;
  const html = incomingSheetHtml({
    from: who, title: r.title || meta?.title || "A session", project: meta?.project ?? "", brief: meta?.brief ?? null,
    code: codeText(meta?.git ?? null), newer: !meta, paths: sh.paths, pick: sh.pick, folder: sh.folder,
    gate: meta ? placeGate(chosen(sh), meta, r.id) : null, stage, progress, err: sh.err,
    ttlHours: Math.round((serverHandoff?.ttl_ms ?? 72 * 3_600_000) / 3_600_000),
    memories: meta?.memories ?? [], ticked: sh.mems,
  });
  if (html !== painted) { painted = html; $("handBody").innerHTML = html; }
}


async function claimIn() {
  const sh = inSheet;
  const r = sh && recOf(sh.id);
  const meta = narrowMeta(r?.info?.meta);
  const checkout = sh && chosen(sh);
  if (!sh || !r || !meta || !checkout || sh.busy || placeGate(checkout, meta, r.id)) return;
  sh.busy = true;
  sh.err = "";
  const memories = meta.memories.map((m) => m.name).filter((n) => sh.mems.has(n));
  patch(r.id, (x) => { const n = { ...x, checkout, memories, at: Date.now() }; delete n.reason; return n; });
  try {
    await invoke("handoff_claim", { id: r.id });
  } catch (e) {
    sh.busy = false;
    sh.err = errText(e);
    patch(r.id, (x) => ({ ...x, reason: sh.err })); // no claim reached the server; the row must not say "claiming…"
  }
  paintIn();
}

async function declineIn(giveBack: boolean) {
  const r = inSheet && recOf(inSheet.id);
  if (!r) return;
  const who = peerName(r.peer);
  if (giveBack && !await ask(`${who} gets the session back. Nothing from it is written to this machine.`, { title: "Give it back?", kind: "warning", okLabel: "Give back", cancelLabel: "Keep it" })) return;
  givenBack.add(r.id);
  try {
    await invoke("handoff_decline", { id: r.id, reason: giveBack ? "given back" : "declined" });
    toast(giveBack ? `Giving it back to ${who}…` : `Declined · ${who} gets it back`);
    if (inSheet?.id === r.id) closeIn();
  } catch (e) {
    givenBack.delete(r.id);
    if (inSheet?.id === r.id) { inSheet.err = errText(e); paintIn(); }
  }
}

/** A memory never fails the install, so whatever it did not write is said here instead. */
function memoryNotes(inst: Installed, who: string) {
  if (inst.kept.length) toast(`Kept your own ${inst.kept.join(", ")}. The version from ${who} was not written.`);
  const n = inst.memory_off.length;
  if (n) toast(`Auto memory is off here, so ${n} memor${n === 1 ? "y was" : "ies were"} not written`);
  for (const f of inst.failed) dlog("warn", `handoff memory not written: ${f}`);
  if (inst.failed.length) toast(`Couldn't write ${inst.failed.map((f) => f.split(":")[0]).join(", ")} from ${who}`);
}

/** On the server's `done`: land the code, file the transcript, then resume as a shelved row would. */
async function install(id: string, checkout: string) {
  const r = recOf(id);
  if (!r || !r.info || !awaitsInstall(r) || installing.has(id)) return;
  const who = peerName(r.peer);
  installing.add(id);
  installFailed.delete(id);
  if (inSheet?.id === id) { inSheet.err = ""; paintIn(); }
  host.renderAll();
  let row: Restorable;
  try {
    const teammate = fromTeammate(r.info);
    const inst = await invoke<Installed>("handoff_install", { id, checkout, memories: r.memories ?? [], teammate });
    row = restorableFor(r.info, inst, crypto.randomUUID(), checkout);
    memoryNotes(inst, who);
  } catch (e) {
    installFailed.add(id);
    dlog("warn", `handoff ${id.slice(0, 8)}: install failed: ${errText(e)}`);
    if (inSheet?.id === id) inSheet.err = errText(e);
    else toast(`Couldn't place the session from ${who}: ${errText(e)} · retry from its row`);
    installing.delete(id);
    paintIn();
    host.renderAll();
    return;
  }
  try {
    patch(id, (x) => ({ ...x, checkout, settled: true, at: Date.now() }));
    host.insertDormant(row);
    await invoke("handoff_settle", { id, dir: "in", workdir: null, resumeId: null, archive: false })
      .catch((e) => dlog("warn", `handoff ${id.slice(0, 8)}: ${errText(e)}`));
    if (inSheet?.id === id) closeIn();
    toast(`Resuming ${row.title || "the session"} from ${who}`);
    await host.resumeDormant(row.id);
  } catch (e) {
    // Installed and on the rail as a shelved row; only the resume failed.
    dlog("warn", `handoff ${id.slice(0, 8)}: resume failed: ${errText(e)}`);
    toast(`Placed the session from ${who} but couldn't resume it: ${errText(e)} · resume it from its row`);
  } finally {
    installing.delete(id);
    paintIn();
    host.renderAll();
  }
}

/** What a server event means for a session handed TO this machine. */
function receiveDue(ev: HandoffEv) {
  for (const r of handoffs) {
    if (r.dir !== "in" || announced.has(r.id) || r.state !== "offered" || r.takenBy) continue;
    announced.add(r.id);
    toast(`${peerName(r.peer)} sent you "${r.title || "a session"}" · it's in the sidebar`);
  }
  const sh = inSheet;
  const r = sh ? recOf(sh.id) : undefined;
  if (sh && ev.kind === "refused" && ev.id === sh.id) { sh.busy = false; sh.err = ev.message; }
  if (sh && r && r.state !== "offered") sh.busy = false;
  if (ev.kind !== "ready") return;
  const ready = recOf(ev.id);
  // The checkout was chosen at the claim; a repeat `ready` after a failure waits for Retry.
  if (!ready?.checkout || !awaitsInstall(ready) || installFailed.has(ready.id)) return;
  if (!givenBack.has(ready.id)) { void install(ready.id, ready.checkout); return; }
  installFailed.add(ready.id); // waits for Retry, like a failed install
  toast(`${peerName(ready.peer)} had already handed it over, so it stayed yours · open its row to place it`);
}

/** Every handoff event, after ./actions reduced it into the records. */
export function onHandoffEvent(ev: HandoffEv) {
  settleDue(ev);
  receiveDue(ev);
  paintIn();
}

// A Retry installs from the record, so a tick changed after the claim is written there too.
function toggleInMem(sh: InSheet, i: number) {
  const r = recOf(sh.id);
  const name = narrowMeta(r?.info?.meta)?.memories[i]?.name;
  if (!r || !name) return;
  if (!sh.mems.delete(name)) sh.mems.add(name);
  if (r.memories) patch(r.id, (x) => ({ ...x, memories: [...sh.mems] }));
  paintIn();
}

function inClick(verb: string, arg: string | undefined) {
  const sh = inSheet;
  if (!sh) return;
  const checkout = chosen(sh);
  if (verb === "in-pick") { sh.pick = Number(arg); paintIn(); }
  else if (verb === "in-mem") toggleInMem(sh, Number(arg));
  else if (verb === "in-folder") {
    void open({ directory: true, multiple: false }).then((dir) => {
      if (typeof dir !== "string" || inSheet !== sh) return;
      sh.folder = nfcPath(dir);
      sh.pick = -1;
      paintIn();
    });
  }
  else if (verb === "in-claim") void claimIn();
  else if (verb === "in-decline") void declineIn(false);
  else if (verb === "in-giveback") void declineIn(true);
  else if (verb === "in-retry" && checkout) void install(sh.id, checkout);
  else if (verb === "in-open" && checkout) void invoke("open_folder", { dir: checkout }).catch((e) => toast(errText(e)));
  else if (verb === "in-later") closeIn();
}

$("handBody").addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-hand]");
  if (!el || (el as HTMLButtonElement).disabled) return;
  const [verb, arg] = el.dataset.hand!.split("|");
  if (inSheet) { inClick(verb, arg); return; }
  if (!sheet) return;
  if (verb === "pick") { sheet.pick = Number(arg); paint(); }
  else if (verb === "git") { sheet.gitPick = arg; paint(); }
  else if (verb === "mem" && sheet.mems?.[Number(arg)] && sheet.step === "review") {
    const i = Number(arg);
    sheet.mems = sheet.mems.map((m, j) => (j === i ? { ...m, ticked: !m.ticked } : m));
    paint();
  }
  else if (verb === "go") void proceed();
  else if (verb === "skip" && sheet.step === "brief" && sheet.hid) { sheet.step = "review"; paint(); }
  else if (verb === "send") void send();
  else if (verb === "close" || verb === "cancel") closeHandoff();
});
// No repaint per keystroke: that would replace the textarea being typed into.
$("handBody").addEventListener("input", (e) => {
  const el = e.target as HTMLTextAreaElement;
  const k = el.dataset?.hbrief as keyof Brief | undefined;
  if (!sheet || !k) return;
  const v = el.value;
  sheet.brief = { ...sheet.brief, [k]: k === "summary" || k === "state" ? v : v.split("\n") };
});
