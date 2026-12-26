// The Atlas tab's markup: the bar over the viewer, and what stands in the frame's place when there is
// nothing to show. Data in, string out; `data-atl*` is probed by ./atlasui's atlasClick alone.

import { ageHere, captureAt, captureLabel, checkoutAt, checkoutLabel, countText, suggestBefore, type AtlasList, type AtlasPick, type CaptureRun } from "./atlas";
import { esc, escAttr, fmtDayLong, relTime } from "./format";
import { icon, type IconName } from "./svgicons";

/** What Capture runs, and why it cannot when it cannot. */
export interface AtlasTask { cmd: string; blocked: string | null }

export interface AtlasBar {
  list: AtlasList;
  pick: AtlasPick;
  before: string | null;
  task: AtlasTask | null;    // null draws no Capture button
  run: CaptureRun | null;
}

const btn = (act: string, ic: IconName, label: string, tip: string, cls = "") =>
  `<button type="button" class="atl-btn${cls}" data-atlact="${act}" data-tip="${escAttr(tip)}">${icon(ic)}${esc(label)}</button>`;

const choice = (which: "capture" | "before", label: string, value: string, tip: string) =>
  `<button type="button" class="atl-pick" data-atlmenu="${which}" aria-haspopup="menu" data-tip="${escAttr(tip)}">`
  + `<span class="k">${esc(label)}</span><span class="v">${esc(value)}</span>${icon("chevronDown", "solo")}</button>`;

const chip = (text: string, tip: string, cls = "") => `<span class="atl-chip${cls}" data-tip="${escAttr(tip)}">${esc(text)}</span>`;

const captureBtn = (t: AtlasTask, tip: string) => t.blocked
  ? `<button type="button" class="atl-btn" disabled data-tip="${escAttr(`${t.cmd} cannot run: ${t.blocked}`)}">${icon("play")}Capture</button>`
  : btn("capture", "play", "Capture", tip);

function runButton(b: AtlasBar, at: string): string {
  if (b.run?.state === "starting") {
    return `<button type="button" class="atl-btn busy" disabled data-tip="What the task depends on runs first"><span class="u-spin"></span>Starting…</button>`;
  }
  if (b.run?.state === "running") {
    return `<button type="button" class="atl-btn busy" data-atlact="pane" data-tip="Show the pane it runs in"><span class="u-spin"></span>Capturing…</button>`;
  }
  const failed = b.run ? btn("pane", "squareTerminal", "Capture failed", "The last capture ended with an error. Show its pane", " bad") : "";
  return failed + (b.task ? captureBtn(b.task, `Run ${b.task.cmd} in ${at}. The viewer shows the new capture when it is done`) : "");
}

export function atlasBarHtml(b: AtlasBar): string {
  const c = captureAt(b.list, b.pick.dir), co = checkoutAt(b.list, b.pick.checkout);
  const at = checkoutLabel(co, b.pick.checkout);
  const ok = c && !c.error ? c : null;
  const cur = captureAt(b.list, b.before);
  const hint = ok && !cur ? suggestBefore(b.list, ok.dir) : null;
  const age = ok ? ageHere(b.list, ok) : null;
  const taken = ok && Date.parse(ok.capturedAt);
  return [
    ok?.product ? `<b class="atl-prod">${esc(ok.product)}</b>` : "",
    choice("capture", "Showing", c ? captureLabel(b.list, c) : `${at} · not captured`, `${c?.dir ?? b.pick.checkout}\nChoose another capture or checkout`),
    ok && taken ? chip(relTime(taken), `Captured ${fmtDayLong(taken)}${ok.branch ? ` on ${ok.branch}` : ""}${ok.commit ? ` at ${ok.commit}` : ""}. ${countText(ok.screens, "screen")}, ${countText(ok.stories, "story", "stories")}`) : "",
    age?.level === "old" ? chip(age.text, `${at} has moved on: ${age.text} this capture was taken`, " warn")
      : age?.level === "unknown" ? chip(age.text, "How old this capture is against the checkout is not known") : "",
    ok?.failed.length ? chip(`${ok.failed.length} broke off`, `Journeys that did not get to their end: ${ok.failed.slice(0, 12).join(", ")}`, " warn") : "",
    ok ? choice("before", "Compare with", cur ? captureLabel(b.list, cur) : "nothing", "Show what changed since another capture") : "",
    hint ? `<button type="button" class="aslink" data-atlwith="${escAttr(hint.dir)}" data-tip="Compare with ${escAttr(captureLabel(b.list, hint))}, captured ${escAttr(relTime(Date.parse(hint.capturedAt)))}">against ${esc(captureLabel(b.list, hint))}</button>` : "",
    `<span class="sp"></span>`,
    runButton(b, at),
    btn("agent", "agent", "Update with an agent", "Start a session with a brief that brings config and capture up to date. You read it and send it"),
    ok ? btn("browser", "externalLink", "Open in browser", "Open this atlas in your browser. The address works until Episko quits") : "",
    btn("reload", "refresh", "", "Read the captures again", " sq"),
  ].join("");
}

export type AtlasNote =
  | { kind: "reading" }
  | { kind: "failed"; what: string }          // the list or the server
  | { kind: "gone" }
  | { kind: "broken"; error: string }
  | { kind: "empty"; at: string; task: AtlasTask | null; running: boolean };

const note = (head: string, body: string, acts = "") => `<h3>${esc(head)}</h3><p>${body}</p>${acts ? `<div class="atl-acts">${acts}</div>` : ""}`;

export function atlasNoteHtml(n: AtlasNote): string {
  switch (n.kind) {
    case "reading": return `<p role="status"><span class="u-spin"></span>Reading the captures…</p>`;
    case "failed": return note("The atlas cannot be shown", esc(n.what), btn("reload", "refresh", "Try again", "Read the captures again"));
    case "gone": return note("No atlas here any more", "No checkout of this project has a capture or an atlas/atlas.config.mjs.");
    case "broken": return note("This capture cannot be read", esc(n.error));
    case "empty": return note(`${n.at} has no capture yet`,
      n.running ? "It is being captured now. The viewer comes up here when that is done."
        : !n.task ? "Its atlas/atlas.config.mjs says how to make one, but the project has no task named <code>atlas</code> to run. Add a package script <code>\"atlas\": \"atlas capture\"</code>, or let an agent do it."
        : n.task.blocked ? `Its atlas/atlas.config.mjs says how to make one, but <code>${esc(n.task.cmd)}</code> cannot run: ${esc(n.task.blocked)}.`
          : `Its atlas/atlas.config.mjs says how to make one. <code>${esc(n.task.cmd)}</code> opens the app in a browser of its own and photographs every screen.`,
      n.running || !n.task || n.task.blocked ? "" : btn("capture", "play", "Capture", `Run ${n.task.cmd} in ${n.at}`));
  }
}
