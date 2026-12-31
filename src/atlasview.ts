// The Atlas tab's markup: its two controls in the project header, and what stands in the frame's place
// when there is no viewer to show. Data in, string out; `data-atl*` is probed by ./atlasui alone.

import {
  ageHere, agoShort, behindText, cannotCapture, captureAt, checkoutAt, captureLabel, checkoutLabel, countText,
  type AtlasBar, type AtlasTask, type ViewerState, type ViewId,
} from "./atlas";
import { esc, escAttr } from "./format";
import { icon, type IconName } from "./svgicons";

// ---------- the view switch ----------
const VIEWS: Record<ViewId, { icon: IconName; tip: string }> = {
  map: { icon: "map", tip: "every screen in its area, with the ways between them" },
  screens: { icon: "gallery", tip: "every screen large, one after the other or as a sheet" },
  stories: { icon: "route", tip: "what somebody does, step by step" },
  changes: { icon: "compare", tip: "what is different from another capture" },
};

/** Written beside the markup, as the clock is: a comparison reports every screen, and a repaint would restart the spinner. */
export const comparingTip = (s: ViewerState): string =>
  s.comparing ? `Changes: comparing, ${s.comparing.done} of ${countText(s.comparing.total, "screen")}` : "";

export function atlasViewsHtml(s: ViewerState): string {
  return s.views.map(({ id, name, count }) => {
    const on = id === s.view, c = id === "changes" ? s.comparing : null;
    const tip = `${name}: ${VIEWS[id].tip}`;
    const n = c ? `<span class="u-spin"></span>` : count === null || id === "map" || id === "screens" ? "" : `<span class="n">${count}</span>`;
    return `<button type="button" class="atl-view${on ? " on" : ""}" role="tab" aria-selected="${on}" tabindex="${on ? 0 : -1}"`
      + ` data-atlview="${id}" data-tip="${escAttr(tip)}" aria-label="${escAttr(name)}${count === null ? "" : ` ${count}`}">`
      + `${icon(VIEWS[id].icon, "solo")}<span class="t">${esc(name)}</span>${n}</button>`;
  }).join("");
}

// ---------- the capture button ----------
/** The second a capture has been running, written by ./atlasui's tick into `.atl-clock`. */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

interface Face { lead: string; age: string; cls: string; tip: string; said?: string }   // said: the age where it is markup or short

function face({ list: l, pick, run }: AtlasBar): Face {
  const c = captureAt(l, pick.dir);
  if (run?.state === "starting") return { lead: `<span class="u-spin"></span>`, age: "starting", cls: " busy", tip: "What the task depends on runs first" };
  if (run?.state === "running") {
    return { lead: `<span class="u-spin"></span>`, age: `capturing <span class="atl-clock"></span>`, said: "capturing", cls: " busy", tip: "Every screen is being photographed. The viewer shows the new capture when it is done" };
  }
  if (run) return { lead: icon("triangleAlert", "solo"), age: "capture failed", cls: " bad", tip: `The last capture ended with an error${!c ? "" : run.state === "failed" && run.wrote ? ". What it got is on screen" : ". The one before it is on screen"}` };
  const lead = icon("gitBranch", "solo");
  if (!c) return { lead, age: "not captured", cls: "", tip: "This checkout has no capture yet" };
  if (c.error) return { lead, age: "not readable", cls: " bad", tip: c.error };
  const age = ageHere(l, c), taken = agoShort(Date.parse(c.capturedAt));
  const ago = taken === "—" ? "at an unknown time" : taken === "just now" ? taken : `${taken} ago`, what = `${countText(c.screens, "screen")}, captured ${ago}`;
  return age.level === "old" && c.behind
    ? { lead, age: behindText(c.behind), cls: " old", tip: `${what}. The checkout has moved on by ${countText(c.behind, "commit")} since` }
    : { lead, age: esc(taken), said: ago, cls: "", tip: what };
}

// `aria-disabled`, not `disabled`: the reason is a tooltip, and a disabled button gets no pointer.
const half = (act: string, ic: IconName, label: string, tip: string, off = false) =>
  `<button type="button" class="atl-go${off ? " off" : ""}"${off ? ` aria-disabled="true"` : ""} data-atlact="${act}" aria-label="${escAttr(label)}" data-tip="${escAttr(tip)}">${icon(ic, "solo")}</button>`;

function secondHalf(b: AtlasBar, at: string): string {
  if (b.run?.state === "starting") return half("none", "squareTerminal", "Show the pane it runs in", "There is no pane yet: what the task depends on runs first", true);
  if (b.run) return half("pane", "squareTerminal", "Show the pane it runs in", b.run.state === "failed" ? "Show what went wrong" : "Show the pane it runs in");
  if (!b.task) return "";
  const no = cannotCapture(b.task);
  return no ? half("none", "camera", "Capture", no, true)
    : half("capture", "camera", "Capture", `Capture ${captureAt(b.list, b.pick.dir) ? "again" : "now"}: ${b.task.cmd} in ${at}`);
}

/** The split button: what is on screen and its age, and the camera. Its popover is ./atlas's captureMenu. */
export function atlasCapHtml(b: AtlasBar, open: boolean): string {
  const c = captureAt(b.list, b.pick.dir), at = checkoutLabel(checkoutAt(b.list, b.pick.checkout), b.pick.checkout);
  const f = face(b), name = c ? captureLabel(b.list, c) : at;
  // Said in full: a narrow header folds the words away, and a tooltip is no name.
  const said = `Capture: ${name}, ${f.said ?? f.age}`;
  return `<div class="atl-split${f.cls}">`
    + `<button type="button" class="atl-main${open ? " open" : ""}" data-atlpop="1" aria-label="${escAttr(said)}" aria-haspopup="menu" aria-expanded="${open}" data-tip="${escAttr(`${name}\n${f.tip}\nIn ${b.pick.checkout}`)}">`
    + `${f.lead}<span class="atl-br">${esc(name)}</span><span class="atl-age">${f.age}</span>${icon("chevronDown", "solo chev")}</button>`
    + `${secondHalf(b, at)}</div>`;
}

// ---------- the pane without a viewer ----------
export type AtlasNote =
  | { kind: "reading" }
  | { kind: "none"; name: string; setup: boolean }               // no atlas; `setup`: an agent is at it
  | { kind: "empty"; at: string; task: AtlasTask | null }        // a config, no capture
  | { kind: "running"; at: string; pane: boolean }
  | { kind: "stopped"; at: string }                              // the first capture ended with an error
  | { kind: "broken"; at: string; error: string }
  | { kind: "failed"; what: string }                             // the list or the server
  | { kind: "silent" };                                          // the viewer never said a word

const act = (verb: string, ic: IconName, label: string, primary = false) =>
  `<button type="button" class="act${primary ? " primary" : ""}" data-atlact="${verb}">${icon(ic, "solo")}${esc(label)}</button>`;

interface Say { head: string; body: string; acts?: string; foot?: string; uses?: boolean }

const USES: [IconName, string, string][] = [
  ["map", "Find your way.", "Every screen in its area and the ways between."],
  ["route", "Walk a story.", "Sign-up or checkout, step by step, as people see it."],
  ["compare", "Spot what moved.", "Compare a branch with main, screen by screen."],
];

function say(n: Exclude<AtlasNote, { kind: "reading" }>): Say {
  const agent = (label: string, primary = false) => act("agent", "agent", label, primary), again = act("reload", "refresh", "Read again");
  switch (n.kind) {
    case "none": return {
      head: `See all of ${n.name} at once`, uses: true,
      body: "An atlas opens your app in a real browser, photographs every screen and records which button leads where.",
      acts: (n.setup ? act("setup-pane", "squareTerminal", "Show the session", true) : act("setup", "agent", "Set up with an agent", true))
        + `<button type="button" class="atl-quiet" data-atlact="never">Not for this project</button>`,
      foot: n.setup ? "An agent is setting it up. The map is here as soon as there is a first capture."
        : "Starts a session with a brief you read before you send it. It adds <code>atlas/atlas.config.mjs</code> and a task named <code>atlas</code>.",
    };
    case "empty": {
      const no = n.task && cannotCapture(n.task);
      return {
        head: "Ready for the first capture",
        body: !n.task ? `<b>${esc(n.at)}</b> has an atlas/atlas.config.mjs that says how to make one, but the project has no task named <code>atlas</code> to run.`
          : no ? `<b>${esc(n.at)}</b> has an atlas/atlas.config.mjs that says how to make one, but the camera cannot use it. ${esc(no)}.`
            : `<b>${esc(n.at)}</b> has an atlas/atlas.config.mjs that says how to make one. <code>${esc(n.task.cmd)}</code> opens the app in a browser of its own and photographs every screen.`,
        acts: n.task && !no ? act("capture", "camera", "Capture now", true) + agent("Let an agent do it") : agent("Let an agent do it", true),
        foot: n.task && !n.task.other ? "" : `A package script does it too: <code>"atlas": "atlas capture"</code>.`,
      };
    }
    case "running": return {
      head: "Taking the pictures", body: `Every screen of <b>${esc(n.at)}</b> is being photographed. The map comes up here when that is done.`,
      acts: n.pane ? act("pane", "squareTerminal", "Show the pane", true) : "", foot: `<span class="u-spin"></span>${n.pane ? `Running for <span class="atl-clock"></span>` : "What the task depends on runs first"}`,
    };
    case "stopped": return {
      head: "The first capture did not finish", body: `It ended with an error in <b>${esc(n.at)}</b>. The pane it ran in says why.`,
      acts: act("pane", "squareTerminal", "Show what went wrong", true) + act("capture", "camera", "Capture again") + agent("Let an agent look"),
    };
    case "broken": return {
      head: "This capture cannot be read", body: `<b>${esc(n.at)}</b>: ${esc(n.error)}`, acts: agent("Let an agent look", true) + again,
    };
    case "failed": return { head: "The atlas cannot be shown", body: esc(n.what), acts: act("reload", "refresh", "Read again", true) };
    case "silent": return {
      head: "The viewer does not answer", body: "The page was loaded and has said nothing since. Your browser may show it, or say why not.",
      acts: act("browser", "externalLink", "Open in browser", true) + again,
    };
  }
}

export function atlasNoteHtml(n: AtlasNote): string {
  if (n.kind === "reading") return `<p class="atl-reading" role="status"><span class="u-spin"></span>Reading the captures</p>`;
  const s = say(n);
  return `<h2>${esc(s.head)}</h2><p>${s.body}</p>`
    + (s.uses ? `<ul>${USES.map(([ic, b, t]) => `<li>${icon(ic, "solo")}<span><b>${b}</b> ${t}</span></li>`).join("")}</ul>` : "")
    + (s.acts ? `<div class="atl-acts">${s.acts}</div>` : "") + (s.foot ? `<p class="atl-foot">${s.foot}</p>` : "");
}
