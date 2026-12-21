// Sessions the Fleet agent started, reporting back to whoever started them: a poll over what each
// pane already knows, and `wake_session` to start the turn. The rules are ./fleetauto's; docs/mcp.md § Notices.

import { invoke } from "@tauri-apps/api/core";
import { dlog } from "./debug";
import { actToast } from "./dom";
import { noticeText, parentOf, tidingOf, type Notice } from "./fleetauto";
import { fleetAuto, fleetAutoFor, fleetFlagAnywhere, revivePrefs, sessions } from "./state";
import { reviveKind } from "./revive";
import type { Prompt, Sess } from "./types";

/** What only the pane layer and ./mcp know, handed in by main.ts. */
export interface NoticeHost {
  asking: (s: Sess) => string | null;
  status: (s: Sess) => Promise<string>;
  label: (s: Sess) => string;
  show: (id: string) => void;
  repaint: () => void;
}
let host: NoticeHost = { asking: () => null, status: async () => "", label: (s) => s.title, show: () => {}, repaint: () => {} };
export function setNoticeHost(h: NoticeHost) { host = h; }

const paused = new Set<string>(); // told once per pause; the needs-you mark is put back while it lasts
const PAUSED = "paused: its automatic rounds are used up";
const askedAt = new Map<string, { what: string; at: number; told: boolean }>();
const closed: { x: Sess; label: string; at: number }[] = []; // closed while they still owed an answer
const waited = new Map<string, number>(); // sessions a session_status call is standing on: it answers instead

/** Claims `id` for a call that waits on it; the returned function lets it go. */
export function standOn(id: string): () => void {
  waited.set(id, (waited.get(id) ?? 0) + 1);
  return () => { const n = (waited.get(id) ?? 1) - 1; if (n > 0) waited.set(id, n); else waited.delete(id); };
}

const listens = (x: Sess) => !!x.underFleet && fleetAutoFor("notify", x.colorKey);

/** The user spoke: the count starts again. Another agent's message is not the user. */
export function userSpoke(s: Sess, p: Pick<Prompt, "relay">) {
  if (p.relay) return;
  s.autoRounds = 0;
  paused.delete(s.id);
}

export function sessionClosed(x: Sess) {
  askedAt.delete(x.id);
  paused.delete(x.id);
  if (x.owes && listens(x)) closed.push({ x, label: host.label(x), at: Date.now() });
}

function reviving(s: Sess): boolean {
  if (!revivePrefs.enabled || !s.apiErr || s.revive?.gaveUp) return false;
  const kind = reviveKind(s.apiErr.kind, s.apiErr.detail);
  return !!kind && revivePrefs.kinds.includes(kind);
}

function tiding(x: Sess, now: number) {
  const what = host.asking(x);
  const was = askedAt.get(x.id);
  if (!what) askedAt.delete(x.id);
  else if (was?.what !== what) askedAt.set(x.id, { what, at: now, told: false });
  const t = tidingOf({
    phase: x.phase, phaseSince: x.phaseSince, asking: what, askingSince: askedAt.get(x.id)?.at ?? now,
    interrupted: !!x.intrAt, since: x.owesSince ?? 0, reviving: reviving(x),
  }, now);
  return t === "asks" && askedAt.get(x.id)?.told ? null : t;
}

const REOPEN_MS = 10_000;
let running = false;
export async function tickNotices(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    const due = new Map<Sess, { x: Sess; is: Notice["is"]; label: string }[]>();
    const add = (x: Sess, is: Notice["is"], label: string) => {
      const p = parentOf(x, sessions.values());
      if (p) due.set(p, [...(due.get(p) ?? []), { x, is, label }]);
    };
    for (const x of sessions.values()) {
      if (!x.owes || waited.has(x.id) || !listens(x)) continue;
      const is = tiding(x, now);
      if (is) add(x, is, host.label(x));
    }
    for (const c of closed) if (now - c.at >= REOPEN_MS) add(c.x, "ended", c.label);
    for (const [p, list] of due) await tell(p, list);
    // Told, nobody there to tell, or open again: moving a session to another folder closes and resumes it.
    for (let i = closed.length - 1; i >= 0; i--) {
      const { x } = closed[i];
      if (!x.owes || !parentOf(x, sessions.values()) || [...sessions.values()].some((s) => s.kind === "agent" && s.resumeId === x.resumeId)) closed.splice(i, 1);
    }
  } finally { running = false; }
}

async function tell(p: Sess, list: { x: Sess; is: Notice["is"]; label: string }[]) {
  const spent = p.autoRounds ?? 0;
  if (fleetAuto.rounds && spent >= fleetAuto.rounds) {
    if (!p.attention) { p.attention = PAUSED; host.repaint(); }
    if (paused.has(p.id)) return;
    paused.add(p.id);
    dlog("info", `notices ${p.id.slice(0, 8)} · paused after ${spent} rounds`);
    actToast(`${host.label(p)} worked ${spent} rounds on its own and now waits for you. Any prompt lets it go on.`, [{ label: "Show", run: () => host.show(p.id) }]);
    return;
  }
  const notices = await Promise.all(list.map(async ({ x, is, label }): Promise<Notice> =>
    ({ id: x.id, title: label, is, status: sessions.has(x.id) ? await host.status(x).catch(() => "") : "Its pane is closed; its branch and worktree are as it left them." })));
  // Reading took a moment: one that went back to work, or was read by a call meanwhile, is not news any more.
  const still = notices.filter((_, i) => list[i].x.owes && !waited.has(list[i].x.id));
  if (!still.length || !sessions.has(p.id)) return;
  const ok = await invoke<boolean>("wake_session", { sessionId: p.id, text: noticeText(still, spent + 1, fleetAuto.rounds) }).catch(() => false);
  // Started before the switch, or by another agent: it cannot be woken, so stop trying rather than ask every tick.
  if (ok) p.autoRounds = spent + 1;
  for (const { x, is } of list) {
    if (is === "asks") { const a = askedAt.get(x.id); if (a) a.told = true; }
    else x.owes = false;
  }
  dlog("info", `notices ${p.id.slice(0, 8)} · ${still.map((n) => `${n.id.slice(0, 8)} ${n.is}`).join(", ")}${ok ? "" : " · could not be woken"}`);
}

/** Tells a starter how something it asked for came out, as a round of its own; false when it has to read it itself. */
export async function report(p: Sess, text: string): Promise<boolean> {
  const spent = p.autoRounds ?? 0;
  if (!fleetFlagAnywhere("notify") || (fleetAuto.rounds && spent >= fleetAuto.rounds)) return false;
  const ok = await invoke<boolean>("wake_session", { sessionId: p.id, text }).catch(() => false);
  if (ok) p.autoRounds = spent + 1;
  return ok;
}

/** Sends `text` into a session that was started; false when it was launched without the hook that reads it. */
export async function sendTo(x: Sess, text: string): Promise<boolean> {
  const at = Date.now(); // before the wake, whose turn may begin while this call still returns
  const ok = await invoke<boolean>("wake_session", { sessionId: x.id, text }).catch(() => false);
  if (ok) { x.owes = true; x.owesSince = at; x.autoRounds = 0; }
  return ok;
}
