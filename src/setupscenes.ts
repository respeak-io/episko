// The setup's six drawings (docs/setup.md). Each is built once as SVG and afterwards only told
// what changed, so a choice moves what is already there. One world is 900 by 800; colours come
// from styles.css, tinted by the `--h` hue a group sets.

import { esc } from "./format";
import { type Facet, facetDef, SOURCES, type Cost } from "./maintsources";
import { agentLogo } from "./providers/logos";
import { AGENT_NAMES, MAIN_AGENTS, type RoadKind } from "./providers/signin";
import { placed, type LoginWord, type Place, type SoundPick } from "./setup";
import type { WtGroup } from "./state";

export interface SceneView {
  agent: string; agentName: string;
  rows: Record<string, { state: LoginWord; typed: string | null }>; // MAIN_AGENTS
  shelf: { id: string; label: string; here: boolean }[];
  proxy: boolean;
  road: RoadKind; modeName: string;
  state: LoginWord; // the chosen agent's
  maint: boolean; asks: Cost[]; sums: boolean; writer: string;
  group: WtGroup; groupName: string; sound: SoundPick;
  project: { name: string; path: string } | null; place: Place;
  tours: string[];
}
export interface Scene { html(s: SceneView): string; tell(root: SVGSVGElement, s: SceneView, fresh: boolean): void }

// ---------- the pencil ----------

const R = (x: number, y: number, w: number, h: number, c = "s1", rx = 2, more = "") =>
  `<rect class="${c}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" ${more}/>`;
const T = (x: number, y: number, t: string, c = "", more = "") => `<text class="${c}" x="${x}" y="${y}" ${more}>${t}</text>`;
const dot = (x: number, y: number, r: number, c: string, more = "") => `<circle class="${c}" cx="${x}" cy="${y}" r="${r}" ${more}/>`;
const each = <A>(a: readonly A[], f: (x: A, i: number) => string) => a.map(f).join("");
const world = (body: string) => `<svg class="in" viewBox="0 0 900 800" preserveAspectRatio="xMaxYMid meet">${body}</svg>`;
const badge = (x: number, y: number, n: number) => `<g>${dot(x, y, 11, "stop")}${T(x, y, String(n), "no", 'dy=".36em"')}</g>`;
const $$ = (r: ParentNode, q: string) => [...r.querySelectorAll<SVGElement>(q)];
const one = (r: ParentNode, q: string) => r.querySelector(q) as SVGElement;
const clipText = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
const clip = (t: string, max: number) => esc(clipText(t, max));
/** Motion off in the system, or in Settings › Appearance: everything lands where it would end. */
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("fx-still");
const DARK = "#0c0b11", SEAT = "#0b0a10";

let made = 0; // a mark is drawn several times on a page, and its gradients are found by id
export function mark(id: string, x: number, y: number, size: number): string {
  const n = ++made, raw = agentLogo(id).replace(/<title>[\s\S]*?<\/title>/g, "");
  const open = /<svg[^>]*>/.exec(raw)?.[0] ?? "<svg>";
  const keep = (open.match(/\s(fill|fill-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|viewBox)="[^"]*"/g) ?? []).join("");
  const body = raw.slice(raw.indexOf(open) + open.length, raw.lastIndexOf("</svg>"))
    .replace(/\bid="([^"]+)"/g, `id="$1-s${n}"`).replace(/url\(#([^)]+)\)/g, `url(#$1-s${n})`).replace(/href="#([^"]+)"/g, `href="#$1-s${n}"`);
  return `<svg class="mark-ic" x="${x}" y="${y}" width="${size}" height="${size}"${keep}>${body}</svg>`;
}

/** Runs `put` from one position to the other, then `end`. A stopped or detached drawing stops too. */
function glide(root: Element, from: number, to: number, ms: number, put: (t: number) => void, end: () => void) {
  const t0 = performance.now();
  const run = (now: number) => {
    if (!root.isConnected) return;
    const k = Math.min(1, (now - t0) / ms), e = k < .5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
    put(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(run); else end();
  };
  requestAnimationFrame(run);
}
const pulse = (p: Element) => { p.classList.remove("run"); p.getBoundingClientRect(); p.classList.add("run"); };

// ---------- 1: a terminal stays dark until its cable reaches your account ----------

const ROWS: Record<string, { hue: number; cy: number }> = { claude: { hue: 45, cy: 165 }, codex: { hue: 165, cy: 395 }, antigravity: { hue: 250, cy: 625 } };
const TX = 372, TW = 440, TH = 178;
const n = (i: number) => `style="--n:${i}"`;
const diffLine = (y: number, w: number, add: boolean, i: number) =>
  `<g ${n(i)}>${R(TX + 42, y, 330, 18, "", 3, `fill="${add ? "#143a2a" : "#4a1c28"}"`)}${R(TX + 54, y + 6, w, 6, "", 3, `fill="${add ? "#5fc79a" : "#c66d80"}"`)}</g>`;
// What each of them is busy with, once it can be.
const work: Record<string, (y: number) => string> = {
  claude: (y) => T(TX + 22, y + 64, "&gt; fix the checkout test", "m w", n(0))
    + `<g ${n(2)}>${dot(TX + 28, y + 86, 4, "b1")}${R(TX + 42, y + 83, 150, 6, "l1", 3)}</g>`
    + diffLine(y + 102, 170, false, 4) + diffLine(y + 122, 226, true, 5)
    + `<g ${n(7)}>${dot(TX + 28, y + 156, 4, "ok")}${R(TX + 42, y + 153, 104, 6, "l1", 3)}</g>`,
  codex: (y) => T(TX + 22, y + 64, "&gt; add search to the shop", "m w", n(0))
    + each([190, 250, 142, 210], (w, i) => `<g ${n(i + 2)}>${R(TX + 24, y + 80 + i * 22, 14, 14, i < 3 ? "b1" : "s1", 4)}`
      + (i < 3 ? `<path d="M${TX + 27.5} ${y + 87 + i * 22}l2.6 2.8 4.4-5.2" fill="none" stroke="${DARK}" stroke-width="2" stroke-linecap="round"/>` : "")
      + `${R(TX + 50, y + 84 + i * 22, w, 6, "l1", 3)}</g>`),
  antigravity: (y) => {
    const a = TX + 48, b = TX + 150, bend = (o: number) => `M${a} ${y + 120}C${TX + 110} ${y + 120} ${TX + 90} ${y + o} ${b} ${y + o}`;
    return T(TX + 22, y + 64, "&gt; plan the new start page", "m w", n(0))
      + `<g ${n(2)}><path class="ln" d="${bend(88)}M${a} ${y + 120}H${b}${bend(152)}"/></g><g ${n(3)}>${dot(TX + 44, y + 120, 9, "b1")}</g>`
      + each([[88, 74], [120, 52], [152, 88]], ([o, w], i) => `<g ${n(i + 4)}>${R(b, y + o - 11, 120, 22, "card", 6)}${R(TX + 162, y + o - 3, w, 6, "l1", 3)}</g>`)
      + `<g ${n(7)}><path class="ln" d="M${TX + 274} ${y + 88}H${TX + 306}"/>${R(TX + 308, y + 77, 96, 22, "card", 6)}${R(TX + 320, y + 85, 60, 6, "l1", 3)}</g>`;
  },
};
function cableAt(cy: number, t: number) { // t 0 hangs loose, 1 sits in the socket
  const px = 296 - 34 * t, py = cy + 84 * (1 - t), a = -Math.PI / 2 * (1 - t), c = Math.cos(a), s = Math.sin(a);
  return {
    d: `M${TX} ${cy}C${TX - 48} ${cy} ${px + 78 * c} ${py + 78 * s} ${px + 20 * c} ${py + 20 * s}`,
    plug: `translate(${px} ${py}) rotate(${a * 180 / Math.PI})`,
  };
}
const dark = (s: SceneView, id: string, y: number): string => {
  const { state, typed } = s.rows[id];
  if (state === "missing") return T(TX + TW / 2, y + 108, "not on this computer yet", "c s");
  if (typed) return T(TX + 22, y + 66, `$ ${esc(typed)}`, "m w") + T(TX + 22, y + 96, "The Enter is yours", "s");
  return `<text class="m bad-t" x="${TX + 22}" y="${y + 66}">Not logged in</text>` + T(TX + 22, y + 92, "A session would stop right here and ask you to.", "s");
};
const plugged = new Map<string, number>();
const agentScene: Scene = {
  html: (s) => world(each(MAIN_AGENTS, (id) => {
    const { hue, cy } = ROWS[id], y = cy - TH / 2;
    return `<g style="--h:${hue}" data-row="${id}"><g class="wall">${R(188, cy - 36, 72, 72, "card", 14)}${R(200, cy - 24, 48, 48, "s1", 10)}`
      + `<circle cx="224" cy="${cy - 8}" r="4" fill="${SEAT}"/><circle cx="224" cy="${cy + 8}" r="4" fill="${SEAT}"/></g>`
      + `<path class="cable"/><path class="pulse" pathLength="1"/><g class="plug">${R(-4, -15, 24, 30, "b1", 6)}${R(-16, -10.5, 13, 5, "l1", 1.5)}${R(-16, 5.5, 13, 5, "l1", 1.5)}</g>`
      + `<g class="term hit" data-su="agent|${id}"><rect class="ring" x="${TX - 5}" y="${y - 5}" width="${TW + 10}" height="${TH + 10}" rx="17"/>${R(TX, y, TW, TH, "card", 13)}`
      + `<path class="glass" d="M${TX + 6} ${y + 34}H${TX + TW - 6}V${y + TH - 15}q0 9-9 9H${TX + 15}q-9 0-9-9Z"/>`
      + each([0, 1, 2], (i) => dot(TX + 20 + i * 14, y + 17, 4, "s1")) + mark(id, TX + 66, y + 7, 21) + T(TX + 97, y + 22.5, AGENT_NAMES[id])
      + `<g class="lit">${work[id](y)}</g><g class="dark"></g></g></g>`;
  }) + `<g class="pipe" style="--h:285">${R(318, 66, 30, 656, "card", 15)}<text class="c" transform="translate(338 395) rotate(-90)">your proxy</text></g>`
    + each(s.shelf, (a, i) => {
      const x = 188 + i * (596 / Math.max(1, s.shelf.length - 1));
      return `<g class="tile${a.here ? " here hit" : ""}" style="--h:285" data-tile="${esc(a.id)}"${a.here ? ` data-su="agent|${esc(a.id)}"` : ""}><title>${esc(a.label)}</title>`
        + `<rect class="ring" x="${x - 4}" y="738" width="36" height="36" rx="10"/>${R(x, 742, 28, 28, "card", 7)}${mark(a.id, x + 5.5, 747.5, 17)}</g>`;
    }) + `<path class="ln" style="--h:285" d="M182 780H818"/>`),
  tell(r, s, fresh) {
    r.classList.toggle("piped", s.proxy);
    r.classList.toggle("bare", MAIN_AGENTS.every((id) => s.rows[id].state === "missing"));
    for (const t of $$(r, "[data-tile]")) t.classList.toggle("on", t.dataset.tile === s.agent);
    for (const id of MAIN_AGENTS) {
      const { cy } = ROWS[id], g = one(r, `[data-row=${id}]`), term = one(g, ".term"), state = s.rows[id].state;
      const none = state === "missing", live = state === "in" || state === "unknown";
      term.classList.toggle("on", s.agent === id); g.classList.toggle("absent", none);
      one(g, ".cable").classList.toggle("maybe", state === "unknown");
      for (const q of [".cable", ".plug", ".pulse"]) one(g, q).style.display = none ? "none" : "";
      if (!live) one(g, ".dark").innerHTML = dark(s, id, cy - TH / 2);
      const put = (t: number) => {
        const c = cableAt(cy, t);
        one(g, ".cable").setAttribute("d", c.d); one(g, ".pulse").setAttribute("d", c.d); one(g, ".plug").setAttribute("transform", c.plug);
      };
      const from = fresh ? undefined : plugged.get(id), to = live ? 1 : 0;
      plugged.set(id, to);
      if (from === undefined || from === to || still()) { put(to); term.classList.toggle("live", live); continue; }
      glide(r, from, to, 620, put, () => {
        term.classList.remove("live");
        if (!to) return;
        pulse(one(g, ".pulse"));
        setTimeout(() => term.classList.toggle("live", plugged.get(id) === 1), 560);
      });
    }
  },
};

// ---------- 2: one task on its road, and the gates where it asks ----------

const ROAD = "M190 180H716Q760 180 760 224V436Q760 480 716 480H334Q290 480 290 524V636Q290 680 334 680H640";
const spot = (id: string, x: number, y: number, w: number, h: number, hue: number, name: string, body: string) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="13" fill="${SEAT}"/><g class="place" data-place="${id}" style="--h:${hue}">${R(x, y, w, h, "land", 13)}${T(x + 18, y + 29, name)}${body}</g>`;
const gate = (id: string, x: number, y: number) => `<g class="gate" data-gate="${id}"><g transform="translate(${x} ${y})"><g class="arm">`
  + each([0, 1, 2, 3, 4, 5], (i) => R(-4.5, -40 + i * 12, 9, 12.5, i % 2 ? "z" : "", 0)) + `</g>${R(-10, 28, 20, 17, "", 5, 'fill="#4a4460"')}<circle r="3" cy="36" fill="#a49eb4"/></g></g>`;
const bubble = (id: string, x: number, y: number) =>
  `<g class="bub" data-bub="${id}"><rect x="${x - 92}" y="${y - 21}" width="184" height="36" rx="18"/><text class="c" x="${x}" y="${y + 2}"></text></g>`;
const late = (i: number, body: string) => `<g class="late" ${n(i)}>${body}</g>`;
const patch = (y: number, w: number, add: boolean, i: number) =>
  late(i, R(628, y, 214, 20, "", 4, `fill="${add ? "#143a2a" : "#4a1c28"}"`) + R(638, y + 7, w, 6, "", 3, `fill="${add ? "#5fc79a" : "#c66d80"}"`));
let trip = 0, walked = "";
const roadScene: Scene = {
  html: (s) => world(`<path class="road" d="${ROAD}"/><path class="mid" d="${ROAD}"/><path class="leg trail" d="${ROAD}"/>`
    + spot("read", 196, 48, 214, 104, 210, "Reads the code", each([150, 104, 172], (w, i) => late(i, R(214, 92 + i * 16, w, 6, "l1", 3))))
    + spot("edit", 610, 28, 250, 124, 255, "Edits a file", patch(72, 112, false, 0) + patch(95, 158, true, 2) + patch(118, 92, true, 3))
    + spot("run", 330, 330, 262, 118, 75, "Runs the tests", T(348, 388, "$ pnpm test", "m w late", n(0)) + each([0, 1, 2, 3, 4, 5, 6, 7], (i) => dot(354 + i * 22, 418, 6, "ok late", n(i / 2 + 1))))
    + spot("done", 610, 600, 250, 158, 165, "Done", late(1, dot(735, 664, 22, "ok") + `<path d="M725 665l7 7.5 13-15" fill="none" stroke="#0b1a13" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`)
      + `<text class="c w late tally" ${n(3)} x="735" y="722"></text>`)
    + gate("edit", 508, 180) + gate("run", 662, 480) + bubble("edit", 508, 266) + bubble("run", 662, 566)
    + `<g class="me"><circle class="halo" r="27"/><circle class="seat" r="20"/>${mark(s.agent, -12, -12, 24)}</g>`),
  tell(r, s, fresh) {
    const key = `${s.agent} ${s.modeName}`;
    if (!fresh && key === walked) return; // a login answered meanwhile does not send it off again
    walked = key;
    const id = ++trip, kind = s.road, trail = one(r, ".trail") as unknown as SVGPathElement, me = one(r, ".me"), len = trail.getTotalLength();
    const near = (x: number, y: number) => {
      let best = 0, d = Infinity;
      for (let l = 0; l <= len; l += 4) { const p = trail.getPointAtLength(l), q = (p.x - x) ** 2 + (p.y - y) ** 2; if (q < d) { d = q; best = l; } }
      return best;
    };
    const stays = kind === "plan" || kind === "read", GATES = ["edit", "run"] as const;
    const shut = { edit: kind === "edit" || stays, run: kind !== "none" };
    const words = { edit: kind === "plan" ? "Shall I do this plan?" : kind === "read" ? "Changes nothing" : "May I edit this?", run: "May I run this?" };
    const at = { edit: near(508, 180) - 40, run: near(662, 480) - 40 };
    const el = (g: string) => one(r, `[data-gate=${g}]`), say = (g: string) => one(r, `[data-bub=${g}]`);
    for (const g of GATES) {
      el(g).classList.toggle("open", !shut[g]); el(g).classList.toggle("free", !shut[g]);
      say(g).classList.remove("show", "yes"); one(say(g), "text").textContent = words[g];
    }
    one(r, ".tally").textContent = kind === "edit" ? "asked you twice" : kind === "cmd" ? "asked you once" : "never asked you";
    const marks: [string, number][] = [["read", 40], ["edit", near(690, 180)], ["run", near(480, 480)], ["done", len - 6]];
    for (const p of $$(r, ".place")) p.classList.remove("lit");
    trail.style.strokeDasharray = String(len);
    const put = (l: number) => {
      const p = trail.getPointAtLength(l);
      me.setAttribute("transform", `translate(${p.x} ${p.y})`); trail.style.strokeDashoffset = String(len - l);
      for (const [k, m] of marks) if (l >= m) one(r, `[data-place=${k}]`).classList.add("lit");
    };
    const end = stays ? at.edit : len;
    if (still()) { put(end); for (const g of GATES) if (shut[g] && (g === "edit" || !stays)) say(g).classList.add("show"); return; }
    const gone = () => id !== trip || !r.isConnected, passed = new Set<string>();
    let l = 0, last = 0, hold = performance.now() + 420;
    const tick = (now: number) => {
      if (gone()) return;
      const dt = Math.min(40, now - (last || now)); last = now;
      if (now >= hold) {
        l = Math.min(end, l + dt * .4);
        for (const g of GATES) if (shut[g] && !passed.has(g) && l >= at[g]) {
          l = at[g]; passed.add(g); say(g).classList.add("show");
          if (stays) { put(l); return; }
          hold = now + 1500;
          setTimeout(() => { if (gone()) return; say(g).classList.add("yes"); one(say(g), "text").textContent = "You said yes"; el(g).classList.add("open"); }, 1000);
          setTimeout(() => { if (gone()) return; say(g).classList.remove("show"); el(g).classList.remove("open"); }, 2300);
        }
      }
      put(l);
      if (l < end) requestAnimationFrame(tick);
    };
    put(0); requestAnimationFrame(tick);
  },
};

// ---------- 3: plots of ground around a project ----------

const plus = (x: number, y: number) => `<path d="M${x - 11} ${y}h22m-11-11v22" stroke="#8f899f" stroke-width="2.5" stroke-linecap="round"/>`;
const polar = (cx: number, cy: number, r: number, a: number) =>
  [cx + r * Math.sin(a * Math.PI / 180), cy - r * Math.cos(a * Math.PI / 180)].map((v) => v.toFixed(1)).join(" ");
const COST_X: Record<Cost, number> = { local: 246, forge: 382, public: 518, tool: 654, remote: 790 };
const COST_ART: Record<Cost, [string, string]> = {
  local: ["This machine", "M-9-8H9V4H-9ZM-12 8H12"],
  forge: ["Code host", "M-6-9V9M-6 3C-6-3 7 0 7-7M-6-9v.1M7-9v.1M-6 9v.1"],
  public: ["Public services", "M-10 0A10 10 0 1 0 10 0A10 10 0 1 0-10 0H10M0-10C5-5 5 5 0 10C-5 5-5-5 0-10"],
  tool: ["Audit tools", "M0-10L9-6V0C9 6 4 9 0 11C-4 9-9 6-9 0V-6ZM-4 0l3 3 5-6"],
  remote: ["Your servers", "M-10-9H10V-1H-10ZM-10 2H10V10H-10ZM-6-5h.1M-6 6h.1"],
};
// A sample morning. Which source feeds which dial is the manifest's, so the picture cannot promise more.
const DIALS: { f: Facet; x: number; a: number; say: string; col: string }[] = [
  { f: "release", x: 246, a: -46, say: "nothing waiting", col: "#6fdcae" },
  { f: "ci", x: 382, a: 56, say: "failing on main", col: "#ff9a9a" },
  { f: "security", x: 518, a: 4, say: "1 advisory", col: "#f0bd70" },
  { f: "deps", x: 654, a: -56, say: "up to date", col: "#6fdcae" },
  { f: "prod", x: 790, a: -40, say: "all answering", col: "#6fdcae" },
];
const COSTS = Object.keys(COST_X) as Cost[];
const feeds = (c: Cost, f: Facet) => SOURCES.some((s) => s.cost === c && s.facet === f);
const DY = 474, SY = 664;
const dial = ({ f, x, a, say, col }: (typeof DIALS)[number], i: number) => `<g class="dial" data-dial="${f}">`
  + each([[-80, -32, "#2f8f68"], [-22, 22, "#a87b38"], [32, 80, "#a64d54"]] as [number, number, string][], ([p, q, c]) =>
    `<path class="arc" stroke="${c}" d="M${polar(x, DY, 48, p)}A48 48 0 0 1 ${polar(x, DY, 48, q)}"/>`)
  + `<g transform="translate(${x} ${DY})"><g class="needle" style="--a:${a}deg;--n:${i}"><path d="M-3 0L0-40L3 0Z" fill="#efecf5"/></g><circle r="6" fill="#efecf5"/></g>`
  + `${T(x, DY + 31, facetDef(f).label, "c w s")}${T(x, DY + 51, say, "c s say", `style="fill:${col}"`)}${T(x, DY + 51, "not read", "c s unread")}</g>`;
const plotScene: Scene = {
  html: (s) => world(`<g class="plot" style="--h:255">${R(176, 34, 684, 278, "land", 14)}${T(196, 67, "Overview")}`
    + `<path class="ln" d="M206 96V288M206 142C206 164 232 158 232 180V226C232 248 206 244 206 264"/>`
    + each([[206, 100, 168], [206, 138, 210], [232, 180, 130], [232, 222, 186], [206, 264, 150]], ([x, y, w]) => dot(x, y, 6, "b1") + R(252, y - 3.5, w, 7, "l1", 3.5))
    + each([24, 52, 38, 70, 46, 84, 62, 30, 58, 76, 40, 66], (h, i) => R(500 + i * 28, 286 - h, 18, h, i === 5 ? "b1" : "s1", 3)) + `</g>`
    + `<g class="plot hit" data-plot="sums" data-su="sums" style="--h:255"><g class="empty"><rect class="dash" x="492" y="60" width="346" height="104" rx="12"/>${plus(665, 112)}</g>`
    + `<g class="body"><path class="card" d="M504 60H826q12 0 12 12v80q0 12-12 12H548l-18 17 2-17H504q-12 0-12-12V72q0-12 12-12Z"/>${mark(s.writer, 512, 75, 16)}${T(536, 88, "Yesterday", "s")}`
    + `${T(512, 114, "The cart survives a failed payment,", "w lines")}${T(512, 137, "and search has its first tests.", "w lines")}</g></g>`
    + `<g class="plot hit" data-plot="maint" data-su="maint" style="--h:75"><g class="empty"><rect class="dash" x="176" y="332" width="684" height="420" rx="14"/>${plus(518, 542)}</g>`
    + `<g class="ground">${R(176, 332, 684, 420, "land", 14)}</g>${T(196, 365, "Maintenance")}<g class="body">`
    + each(COSTS, (c) => each(DIALS.filter((d) => feeds(c, d.f)), (d) =>
      `<path class="feed" data-feed="${c}" pathLength="1" d="M${COST_X[c]} ${SY - 25}C${COST_X[c]} ${SY - 70} ${d.x} ${DY + 114} ${d.x} ${DY + 66}"/>`))
    + each(DIALS, dial)
    + each(COSTS, (c) => `<g class="src hit" data-su="ask|${c}" data-src="${c}" transform="translate(${COST_X[c]} ${SY})">${R(-24, -24, 48, 48, "card", 11)}<path class="ln" d="${COST_ART[c][1]}"/>${T(0, 48, COST_ART[c][0], "c s")}</g>`)
    + `</g></g>`),
  tell(r, s) {
    one(r, "[data-plot=maint]").classList.toggle("off", !s.maint);
    one(r, "[data-plot=sums]").classList.toggle("off", !s.sums);
    for (const g of $$(r, "[data-src]")) g.classList.toggle("shut", !s.asks.includes(g.dataset.src as Cost));
    for (const g of $$(r, "[data-feed]")) g.classList.toggle("shut", !s.asks.includes(g.dataset.feed as Cost));
    for (const g of $$(r, "[data-dial]")) g.classList.toggle("blind", !s.asks.some((c) => feeds(c, g.dataset.dial as Facet)));
  },
};

// ---------- 4: the same three sessions, sorted four ways; one of them calls ----------

type Item = "p1" | "p2" | "b1" | "b2" | "A" | "B" | "C";
/** Item to [line, indent]; one that is missing is not drawn in that grouping. */
export const LAY: Record<WtGroup, Partial<Record<Item, [number, number]>>> = {
  subheader: { p1: [0, 0], b1: [1, 22], A: [2, 44], B: [3, 44], b2: [4, 22], C: [5, 44] },
  toplevel: { p1: [0, 0], A: [1, 24], B: [2, 24], p2: [3.35, 0], C: [4.35, 24] },
  chip: { p1: [0, 0], A: [1, 24], B: [2, 24], C: [3, 24] },
  off: { p1: [0, 0], A: [1, 24], B: [2, 24], C: [3, 24] },
};
const LIT = 'fill="#34202c" stroke="#7d3a4f"';
const waves = each([26, 52, 80, 110], (q, i) => {
  const [x, y] = [(q * .77).toFixed(1), (q * .64).toFixed(1)], a = `M${x} -${y}A${q} ${q} 0 0 1 ${x} ${y}`;
  return `${i < 2 ? `<path class="still" d="${a}"/>` : ""}<path class="wave" ${n(i)} d="${a}"/>`;
});
const sess = (id: Item, glyph: string, cls: string, text: string, branch: string, hue: number) => `<g class="it" data-it="${id}">`
  + (id === "A" ? R(0, -25, 368, 50, "", 10, LIT) : R(0, -25, 368, 50, "s1", 10, 'opacity=".45"'))
  + `<text class="c g ${cls}" x="26" y="6">${glyph}</text>${T(48, 5.5, text, "w big")}`
  + `<g class="chip" style="--h:${hue}">${R(282, -13, 74, 26, "card", 7)}${T(319, 5, branch, "m c s")}</g>`
  + (id === "A" ? `<g transform="translate(372 0)">${waves}</g>` : "") + `</g>`;
const head = (id: Item, name: string, hue: number) => `<g class="it" data-it="${id}" style="--h:${hue}">${R(4, -8, 16, 16, "b1", 5)}${T(32, 6, name, "w head")}</g>`;
const fork = () => `<path class="ln" d="M8-10V10M8 2C8-8 20-2 20-10"/>${dot(8, 11, 3.5, "b1")}${dot(20, -11, 3.5, "b1")}`;
const twig = (id: Item, name: string, hue: number) => `<g class="it" data-it="${id}" style="--h:${hue}">${fork()}${T(34, 5, name, "m")}</g>`;
let rang: SoundPick | "" = "";
const sessScene: Scene = {
  html: () => world(`<g style="--h:285">${R(180, 70, 470, 560, "land", 16)}${T(208, 112, "Projects")}${R(494, 90, 134, 32, "", 16, LIT)}${dot(512, 106, 4.5, "ask")}${T(524, 111, "1 needs you", "asks")}</g>`
    + `<g transform="translate(204 174)">${head("p1", "shop", 270)}${head("p2", "shop, search", 180)}${twig("b1", "main", 285)}${twig("b2", "search", 180)}`
    + sess("C", "●", "work", "Try a new search", "search", 180) + sess("B", "✓", "ok", "Rewrite the README", "main", 285) + sess("A", "◆", "ask", "Fix the checkout test", "main", 285) + `</g>`
    + `<g class="other" style="--h:210">${R(452, 400, 408, 300, "card", 14)}${each([0, 1, 2], (i) => dot(474 + i * 15, 422, 4.5, "s1"))}${R(530, 412, 250, 20, "s1", 10)}${T(476, 474, "You, somewhere else", "w")}`
    + each([330, 290, 312], (w, i) => R(476, 498 + i * 18, w, 7, "l1", 3.5)) + R(476, 562, 170, 112, "s1", 8) + R(662, 562, 174, 50, "s1", 8) + R(662, 624, 174, 50, "s1", 8)
    + `<path d="M476 674V656l44-42 36 32 26-22 64 50z" class="l1"/></g>`),
  tell(r, s, fresh) {
    for (const el of $$(r, "[data-it]")) {
      const p = LAY[s.group][el.dataset.it as Item];
      el.style.opacity = p ? "1" : "0";
      if (p) el.style.transform = `translate(${p[1]}px, ${p[0] * 66}px)`;
    }
    r.classList.toggle("chips", s.group === "chip"); r.classList.toggle("away", s.sound === "away"); r.classList.toggle("quietly", s.sound === "off");
    if (s.sound === "off") r.classList.remove("ringing");
    else if (fresh || rang !== s.sound) { r.classList.remove("ringing"); r.getBoundingClientRect(); r.classList.add("ringing"); }
    rang = s.sound;
  },
};

// ---------- 5: the map: everything you chose, and the way through it ----------

const STOPS = [[186, 54], [540, 54], [540, 282], [186, 282]], SW = 320, SH = 196;
const stop = (i: number, hue: number, title: string, icon: string, body: (x: number, y: number) => string) => {
  const [x, y] = STOPS[i];
  return `<g class="stopat hit" data-su="step|${i}" style="--h:${hue};--n:${i}">${R(x, y, SW, SH, "land", 14)}${icon ? mark(icon, x + 22, y + 18, 22) : ""}${T(x + (icon ? 54 : 22), y + 35, clip(title, 30))}${body(x, y)}`
    + `<g class="pop"><rect class="ring faint" x="${x - 4}" y="${y - 4}" width="${SW + 8}" height="${SH + 8}" rx="17"/>${badge(x + 1, y + 1, i + 1)}</g></g>`;
};
const smallGate = (x: number, y: number, open: boolean) => `<g transform="translate(${x} ${y})"><g transform="rotate(${open ? 82 : 0} 0 22)" opacity="${open ? .45 : 1}">`
  + each([0, 1, 2, 3], (i) => R(-3, -22 + i * 11, 6, 11.4, "", 0, `fill="${i % 2 ? "#ffe3ea" : "#fb6f92"}"`)) + `</g>${R(-6, 20, 12, 11, "", 3, 'fill="#5a5370"')}</g>`;
const mini = (x: number, y: number, w: number, h: number, on: boolean, hue: number) =>
  on ? `<g style="--h:${hue}">${R(x, y, w, h, "card", 8)}</g>` : `<rect class="dash" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>`;
const miniSess = (g: WtGroup, x: number, y: number) => each(Object.entries(LAY[g]) as [Item, [number, number]][], ([id, [line, indent]]) => {
  const yy = y + 62 + line * 21, xx = x + 24 + indent * .7;
  if (id[0] === "p") return R(xx, yy - 4, 9, 9, "b1", 3) + R(xx + 16, yy - 2.5, 60, 6, "b1", 3);
  if (id[0] === "b") return R(xx, yy - 2, 44, 5, "l1", 2.5);
  const [cls, w] = id === "A" ? ["ask", 108] : id === "B" ? ["ok", 92] : ["work", 80];
  return R(xx, yy - 8, 200, 17, "s1", 5) + dot(xx + 11, yy + .5, 3.6, cls as string) + R(xx + 22, yy - 2, w as number, 5, "l1", 2.5);
});
const check = (x: number, ok: boolean) => `<g transform="translate(${x} 672)">${dot(0, 0, 10, ok ? "ok" : "bad")}`
  + `<path d="${ok ? "M-4 0l3 3 5-6" : "M-3-3l6 6m0-6l-6 6"}" fill="none" stroke="${SEAT}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></g>`;
let wired: number | undefined;
const mapScene: Scene = {
  html(s) {
    const open = { edit: s.road === "none" || s.road === "cmd", run: s.road === "none" }, ok = s.state === "in" || s.state === "unknown";
    return world(`<g class="journey">`
      + stop(0, ROWS[s.agent]?.hue ?? 285, s.agentName, s.agent, (x, y) => R(x + 22, y + 56, 276, 118, "card", 10) + `<rect x="${x + 27}" y="${y + 76}" width="266" height="93" rx="7" fill="${DARK}"/>`
        + each([0, 1, 2], (i) => dot(x + 36 + i * 11, y + 66, 3, "s1"))
        + (ok ? each([150, 206, 120, 176], (w, i) => R(x + 42, y + 92 + i * 17, w, 6, i ? "l1" : "b1", 3)) : T(x + 42, y + 104, s.state === "missing" ? "Not installed" : "Not logged in", "m bad-t")))
      + stop(1, 75, s.modeName, "", (x, y) => `<path class="road thin" d="M${x + 34} ${y + 116}H${x + 286}"/><path class="mid" d="M${x + 34} ${y + 116}H${x + 286}"/>`
        + smallGate(x + 122, y + 116, open.edit) + smallGate(x + 214, y + 116, open.run) + dot(x + 44, y + 116, 15, "seat") + mark(s.agent, x + 35, y + 107, 18))
      + stop(2, 165, s.maint ? "Overview, Maintenance" : "Overview", "", (x, y) => mini(x + 22, y + 56, 276, 50, true, 255)
        + (s.sums ? `<path class="l1" d="M${x + 170} ${y + 66}h112a5 5 0 0 1 5 5v14a5 5 0 0 1-5 5h-96l-8 7v-7h-8a5 5 0 0 1-5-5v-14a5 5 0 0 1 5-5Z"/>` : "")
        + each([66, 88, 52], (w, i) => dot(x + 38, y + 68 + i * 13, 3, "b1") + R(x + 48, y + 66 + i * 13, w, 4, "l1")) + mini(x + 22, y + 116, 276, 58, s.maint, 75)
        + (s.maint ? each(["#2f8f68", "#a64d54", "#a87b38", "#2f8f68", "#2f8f68"], (c, i) => `<path d="M${x + 43 + i * 51} ${y + 154}a15 15 0 0 1 30 0" fill="none" stroke="${c}" stroke-width="5.5" stroke-linecap="round"/>`) : ""))
      + stop(3, 285, s.groupName, "", (x, y) => miniSess(s.group, x, y))
      + each(["M510 152H533", "M700 254V275", "M536 380H513"], (d, i) => `<path class="leg trace" pathLength="1" ${n(i)} d="${d}"/>`) + `</g>`
      + `<g class="folder hit" data-su="folder" style="--h:285">${R(186, 510, 674, 252, "land", 14)}`
      + `<g class="wire" style="--h:210"><path class="cable"/><path class="pulse" pathLength="1"/><g class="plug">${R(-20, -13, 22, 26, "b1", 6)}${R(1, -9, 12, 4.5, "l1", 1.5)}${R(1, 4.5, 12, 4.5, "l1", 1.5)}</g></g>`
      + `<g class="fold"><g transform="translate(523 0)"><path class="card" d="M-104 588q0-12 12-12h52l16 18H92q12 0 12 12v112q0 12-12 12H-92q-12 0-12-12Z"/>`
      + each([[-74, 556, -5], [-24, 540, 2], [26, 558, 7]], ([x, y, d], i) => `<g class="sheet" ${n(i)}><g transform="rotate(${d} ${x + 26} ${y + 60})">${R(x, y, 56, 150, "", 5, 'fill="#d9d3ea" stroke="#a79fc0"')}`
        + each([30, 38, 24, 34], (w, j) => R(x + 9, y + 13 + j * 10, w, 4, "", 2, 'fill="#8d84aa"')) + `</g></g>`)
      + `<path class="flap" d="M-104 632H104V718q0 12-12 12H-92q-12 0-12-12Z"/></g></g><text class="c wait" x="523" y="560">Choose a folder</text>`
      + `<g class="last"><path class="leg" d="M346 482V505"/><rect class="ring" x="182" y="506" width="682" height="260" rx="17"/>${badge(187, 511, 5)}<text x="486" y="574" class="w pname"></text><text x="486" y="599" class="m ppath"></text></g>`
      + `<g class="host" style="--h:210">${R(690, 540, 150, 192, "card", 12)}<text class="w hostname" x="706" y="567"></text>${R(696, 650, 34, 44, "s1", 8)}<circle cx="713" cy="664" r="3.2" fill="${SEAT}"/><circle cx="713" cy="680" r="3.2" fill="${SEAT}"/>`
      + `<g class="has">${each([84, 62], (w, i) => dot(714, 592 + i * 22, 5, "ln") + R(728, 589 + i * 22, w, 6, "l1", 3))}${check(757, true)}${check(783, true)}${check(809, false)}${T(746, 706, "checks", "s")}</g></g></g>`);
  },
  tell(r, s, fresh) {
    const q = (x: string) => one(r, x), to = placed(s.place) ? 1 : 0, from = fresh ? undefined : wired;
    wired = to;
    requestAnimationFrame(() => r.classList.toggle("opened", !!s.project));
    r.classList.toggle("nohost", ["reading", "plain", "alone"].includes(s.place.kind));
    q(".pname").textContent = clipText(s.project?.name ?? "", 17); q(".ppath").textContent = clipText(s.project?.path ?? "", 23);
    q(".hostname").textContent = clipText(s.place.kind === "gh" ? "github.com" : "host" in s.place ? s.place.host : "", 16);
    const put = (t: number) => { // the folder's own end stays; the plug hangs, or sits in the host
      const x = 604 + 78 * t, y = 722 - 50 * t, a = Math.PI / 2 * (1 - t), c = Math.cos(a), v = Math.sin(a);
      const d = `M452 672C510 672 ${x - 20 - 50 * c} ${y - 18 * v - 50 * v} ${x - 20 * c} ${y - 20 * v}`;
      q(".wire .cable").setAttribute("d", d); q(".wire .pulse").setAttribute("d", d); q(".wire .plug").setAttribute("transform", `translate(${x} ${y}) rotate(${a * 180 / Math.PI})`);
    };
    if (from === undefined || from === to || still()) { put(to); r.classList.toggle("wired", !!to); return; }
    glide(r, from, to, 560, put, () => {
      if (to) pulse(q(".wire .pulse"));
      setTimeout(() => r.classList.toggle("wired", wired === 1), to ? 480 : 0);
    });
  },
};

// ---------- 6: Episko's own window in the dark, and a light for every chapter ----------

// Where each chapter happens. One without an entry is still in the list, only not lit.
const ZONES: Record<string, { box: [number, number, number, number]; hue: number; art: (s: SceneView) => string }> = {
  quickstart: { box: [340, 194, 340, 214], hue: 45, art: (s) => mark(s.agent, 358, 210, 20) + T(388, 226, "&gt; run git status", "m w")
    + each([190, 240, 150], (w, i) => R(358, 246 + i * 16, w, 6, "l1", 3)) + R(358, 304, 304, 88, "", 10, 'fill="#2a1822" stroke="#7d3a4f"') + T(374, 330, "◆ Needs your permission", "asks")
    + R(374, 346, 84, 32, "ask", 8) + T(416, 367, "Allow", "c allow") + R(468, 346, 76, 32, "s1", 8) + T(506, 367, "Deny", "c") },
  worktrees: { box: [184, 206, 142, 196], hue: 180, art: () => each([["main", 232, 2], ["search", 322, 1]] as [string, number, number][], ([name, y, c]) =>
    `<g transform="translate(200 ${y})">${fork()}${T(32, 5, name, "m")}</g>` + each([0, 1].slice(0, c), (i) =>
      R(214, y + 20 + i * 24, 102, 18, "s1", 5) + dot(224, y + 29 + i * 24, 3.5, c === 1 ? "work" : i ? "ok" : "ask") + R(234, y + 26.5 + i * 24, i ? 50 : 66, 5, "l1", 2.5))) },
  project: { box: [364, 432, 316, 196], hue: 285, art: () => T(382, 460, "shop", "w head") + each([24, 40, 30, 52, 36, 46], (h, i) => R(550 + i * 19, 520 - h, 13, h, i === 3 ? "b1" : "s1", 2.5))
    + each([104, 78, 118], (w, i) => dot(390, 486 + i * 20, 5, "ln") + R(404, 483 + i * 20, w, 6, "l1", 3))
    + each(["dev", "test", "build"], (t, i) => R(382 + i * 94, 560, 86, 34, "card", 8) + `<path class="b1" d="M${396 + i * 94} 571l9 6-9 6Z"/>` + T(412 + i * 94, 582, t, "m")) },
  cost: { box: [340, 650, 250, 34], hue: 150, art: () => T(356, 672, "today", "s") + T(398, 672, "$4.20", "w s") + R(456, 663, 118, 8, "s1", 4) + R(456, 663, 68, 8, "b1", 4) },
  inspector: { box: [700, 194, 156, 300], hue: 250, art: () => T(716, 222, "5 files", "w") + `<text class="m" x="786" y="222"><tspan fill="#5fc79a">+86</tspan> <tspan fill="#e0798f">-14</tspan></text>`
    + R(716, 236, 124, 6, "", 3, 'fill="#c66d80"') + R(716, 236, 104, 6, "", 3, 'fill="#5fc79a"') + each([84, 62, 96, 70, 52], (w, i) => R(716, 262 + i * 24, 12, 12, "b1", 3) + R(736, 265 + i * 24, w, 6, "l1", 3))
    + each([70, 92, 58, 80], (w, i) => R(716, 392 + i * 21, 124, 17, "", 3, `fill="${i ? "#143a2a" : "#4a1c28"}"`) + R(724, 398 + i * 21, w, 5, "", 2.5, `fill="${i ? "#5fc79a" : "#c66d80"}"`)) },
  unattended: { box: [752, 104, 62, 36], hue: 75, art: () => `<path class="ln" d="M768 116h20v9q0 8-8 8h-4q-8 0-8-8ZM788 118h3q4 0 4 4t-4 4h-3"/>`
    + each([772, 779, 786], (x, i) => `<path class="steam" ${n(i)} d="M${x} 94c-5-7 5-12 0-20s5-12 0-20"/>`) },
};
type Box = [number, number, number, number];
const edges = ([x, y, w, h]: Box) => [[x + w / 2, y - 3, 0, -1], [x + w + 3, y + h / 2, 1, 0], [x + w / 2, y + h + 3, 0, 1], [x - 3, y + h / 2, -1, 0]];
/** Between the two nearest edges, leaving and arriving straight; two that face each other go direct. */
export function legOf(a: Box, b: Box): string {
  let p = [0, 0, 0, 0], q = p, d = Infinity;
  for (const e of edges(a)) for (const f of edges(b)) { const m = Math.hypot(e[0] - f[0], e[1] - f[1]); if (m < d) { d = m; p = e; q = f; } }
  for (const o of [0, 1]) if (p[3 - o] && q[3 - o]) {
    const lo = Math.max(a[o], b[o]), hi = Math.min(a[o] + a[o + 2], b[o] + b[o + 2]);
    if (lo < hi) p[o] = q[o] = (lo + hi) / 2;
  }
  const k = Math.hypot(p[0] - q[0], p[1] - q[1]) * .55;
  return `M${p[0]} ${p[1]}C${p[0] + p[2] * k} ${p[1] + p[3] * k} ${q[0] + q[2] * k} ${q[1] + q[3] * k} ${q[0]} ${q[1]}`;
}
let legs: string[] = [];
const tourScene: Scene = {
  html: (s) => world(`<g style="--h:285"><rect class="shell" x="176" y="98" width="688" height="592" rx="15"/><g class="frame"><path class="walls" d="M176 146H864M334 146V644M334 188H864M692 188V644M176 644H864"/>${dot(198, 122, 7, "b1")}`
    + `${R(400, 109, 230, 26, "s1", 13)}${R(414, 119, 92, 6, "l1", 3)}${R(824, 109, 28, 26, "s1", 8)}${R(194, 163, 58, 7, "l1", 3.5)}${R(350, 163, 74, 8, "b1", 4)}${R(588, 154, 62, 26, "s1", 8)}`
    + each([86, 104, 72], (w, i) => R(200, 430 + i * 26, w, 7, "s1", 3.5)) + R(196, 663, 88, 6, "l1", 3)
    + `${R(300, 154, 26, 26, "s1", 8)}<path class="ln" d="M313 161v12m-6-6h12"/>${R(660, 154, 100, 26, "b1", 8)}${T(710, 172, "+ Session", "c on-b")}</g></g>`
    + each(Object.entries(ZONES), ([id, { box: [x, y, w, h], hue, art }]) => `<g class="zone hit" data-su="tour|${id}" data-zone="${id}" style="--h:${hue}">${R(x, y, w, h, "land", 11)}<g class="what">${art(s)}</g>`
      + `<rect class="ring" x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" rx="13"/><g class="num"></g></g>`) + `<g class="legs"></g>`),
  tell(r, s, fresh) {
    const on = s.tours.filter((id) => ZONES[id]), was = fresh ? [] : legs;
    for (const g of $$(r, "[data-zone]")) {
      const id = g.dataset.zone!, i = on.indexOf(id), [x, y] = ZONES[id].box;
      g.classList.toggle("lit", i >= 0);
      one(g, ".num").innerHTML = i < 0 ? "" : badge(x - 1, y - 1, i + 1);
    }
    legs = on.slice(1).map((id, i) => legOf(ZONES[on[i]].box, ZONES[id].box));
    one(r, ".legs").innerHTML = each(legs, (d, i) => `<path class="leg${was.includes(d) ? "" : " fresh"}" pathLength="1" ${n(fresh ? i : 0)} d="${d}"/>`);
  },
};

export const SCENES: readonly Scene[] = [agentScene, roadScene, plotScene, sessScene, mapScene, tourScene];
