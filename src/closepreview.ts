// The close preview's driver: asks the backend for the plan the close itself will carry out
// (`pane_kill_plan`), drops what ./closeplan says is noise, and asks once for any number of panes.

import { invoke } from "@tauri-apps/api/core";
import { askOpt } from "./confirm";
import { dlog } from "./debug";
import { IS_WIN } from "./dom";
import { closePreview, paneLow, sessions } from "./state";
import { paneLabel, planText, shownPlan, type PlannedProc, type ShownPlan } from "./closeplan";
import { launchOf } from "./serversui";

// A slow snapshot must never hold a close hostage; past this the close goes ahead unlisted.
const PLAN_WAIT_MS = 1500;
export const PREVIEW_OPT_OUT = "Don't show this again";
// Beside another question the tick has to say which half it silences.
export const PREVIEW_OPT_OUT_MERGED = "Don't list what a close ends again";

// ./actions owns the setting; it cannot be imported here (it imports this module).
let turnOff: () => void = () => {};
export function setClosePreviewOff(f: () => void) { turnOff = f; }
export function closePreviewOff() { turnOff(); }

/** What closing `ids` would end that is worth a question, or null for none (or no answer in time).
 *  `removing` is a folder about to be deleted: what lives in it is ended, not kept. */
export async function closePlan(ids: string[], removing?: string): Promise<ShownPlan | null> {
  const ours = ids.filter((id) => { const s = sessions.get(id); return !!s && !s.external; });
  if (!closePreview || !ours.length) return null;
  try {
    const plan = await Promise.race([
      invoke<PlannedProc[]>("pane_kill_plan", { sessionIds: ours, removing: removing ?? null }),
      new Promise<null>((r) => setTimeout(() => r(null), PLAN_WAIT_MS)),
    ]);
    if (!plan) { dlog("warn", "close preview: no plan in time, closing unlisted"); return null; }
    const shown = shownPlan(plan, launchOf(ours));
    return shown.ended.length ? shown : null;
  } catch (e) {
    dlog("warn", `close preview: ${e}`);
    return null;
  }
}

// A process cannot leave the Windows job that holds it below normal, so a kept app stays there.
const KEPT_LOW = "What is kept stays at the sessions' lower priority until you restart it.";
export const planLines = (shown: ShownPlan, lead: string) =>
  planText(shown, lead, (sid) => { const s = sessions.get(sid); return s ? paneLabel(s) : ""; }, IS_WIN && paneLow ? KEPT_LOW : "");

// A second click while the first is still fetching its plan or asking would queue the same
// question again, for a pane already gone by the time it is answered.
const inFlight = new Set<string>();
export async function oneAtATime(id: string, f: () => Promise<void>): Promise<void> {
  if (inFlight.has(id)) return;
  inFlight.add(id);
  try { await f(); } finally { inFlight.delete(id); }
}

/** Stop (inspector, a row's menu): the same end a close carries out, so the same list first. */
export function stopSessionAsked(id: string): Promise<void> {
  return oneAtATime(id, async () => {
    if (!await confirmEnds([id], { lead: "Stopping it also ends", title: "Stop this session?", okLabel: "Stop it", cancelLabel: "Keep it" })) return;
    await invoke("kill_session", { sessionId: id }).catch(() => {});
  });
}

/** One question for a close of any number of panes, or none when the plan is only their own. */
export async function confirmEnds(ids: string[], o: { lead: string; title: string; okLabel: string; cancelLabel?: string }): Promise<boolean> {
  const shown = await closePlan(ids);
  if (!shown) return true;
  const a = await askOpt(planLines(shown, o.lead),
    { title: o.title, kind: "warning", okLabel: o.okLabel, cancelLabel: o.cancelLabel ?? "Cancel", optOut: PREVIEW_OPT_OUT });
  if (a.ok && a.optOut) closePreviewOff();
  return a.ok;
}
