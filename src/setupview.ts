// The setup's words: one page per step, data in and HTML out. ./setupui owns the state.

import { esc } from "./format";
import { SEND_GROUPS } from "./maintsetup";
import { agentLogo } from "./providers/logos";
import { AGENT_NAMES, MAIN_AGENTS } from "./providers/signin";
import { needsHost, PROJECT_STEP, STEPS, totalMins, usable, type Draft, type SoundPick } from "./setup";
import { LAY, type SceneView } from "./setupscenes";
import type { Cost } from "./maintsources";
import type { WtGroup } from "./state";
import type { Chapter } from "./tour";

export interface SetupView extends SceneView {
  step: number; draft: Draft; again: boolean; // `again`: opened from Settings, so it may just be closed
  how: Record<string, string>;                // a word or two on each login
  others: { id: string; label: string }[];    // installed, beyond the three
  modes: { id: string; label: string; sub: string }[]; mode: string;
  chapters: Chapter[];
  writes: string | null;                      // the agent that writes the day summaries
  projects: number;                           // already in the sidebar
  hint: Cost | null;
  proxyAt: string; proxyForm: boolean; proxyErr: string; proxyUrl: string;
  term: string | null;                        // whose command waits in the terminal
  token: { open: boolean; busy: boolean; err: string };
  ret: boolean;                               // sent back here by the tour's sign-in
}

export const GROUPS: readonly [WtGroup, string][] = [["subheader", "Under their branch"], ["toplevel", "As own projects"], ["chip", "With a label"], ["off", "Just listed"]];
const SOUNDS: readonly [SoundPick, string][] = [["always", "always"], ["away", "when I’m elsewhere"], ["off", "never"]];
const ASK_NAMES: Record<Cost, string> = { local: "This machine", forge: "Code host", public: "Public services", tool: "Audit tools", remote: "Your servers" };

interface Opt { act: string; on: boolean; name: string; sub: string; extra?: string; sw?: boolean; face?: string; off?: boolean }
const opt = (o: Opt) => `<div class="su-row${o.on ? " on" : ""}"><button class="su-opt" data-su="${esc(o.act)}" ${o.sw ? `role="switch" aria-checked="${o.on}"` : `aria-pressed="${o.on}"`}${o.off ? " disabled" : ""}>`
  + `<i class="${o.sw ? "su-sw" : "su-mark"}"></i>${o.face ? `<span class="su-face" aria-hidden="true">${agentLogo(o.face)}</span>` : ""}<span><b>${esc(o.name)}</b><small>${esc(o.sub)}</small></span></button>${o.extra ?? ""}</div>`;
const go = (act: string, text: string) => `<button class="su-go" data-su="${act}">${text}</button>`;
const quiet = (act: string, text: string) => `<button class="su-quiet" data-su="${act}">${text}</button>`;
const small = (act: string, text: string, off = false) => `<button class="su-act" data-su="${act}"${off ? " disabled" : ""}>${text}</button>`;
const foot = (html: string) => `<p class="su-foot">${html}</p>`;
const head = (title: string, text: string) => `<h1 tabindex="-1">${title}</h1><p>${text}</p>`;
const acts = (...b: string[]) => `<div class="su-acts">${b.join("")}</div>`;
const next = (v: SetupView, text = "Continue") => acts(go("next", text), v.step ? quiet("back", "Back") : "");

/** The proxy line under the agents: a question, its form, or where everything goes. */
const proxy = (v: SetupView): string => v.proxyForm
  ? `<div class="su-field"><input id="suProxy" aria-label="Proxy address" spellcheck="false" autocomplete="off" placeholder="http://proxy.example.com:8080" value="${esc(v.proxyUrl)}">${small("proxyset", "Use it")}</div>`
    + `<p class="su-note${v.proxyErr ? " bad" : ""}">${esc(v.proxyErr || "For Episko and every agent, shell and task it starts.")}</p>`
  : foot(v.proxyAt ? `Everything goes through ${esc(v.proxyAt)}. <button class="su-link" data-su="proxy">Change</button>` : `<button class="su-link" data-su="proxy">Behind a proxy?</button>`);

function agentSub(v: SetupView, id: string): string {
  if (v.term === id) return "The command is typed, the Enter is yours";
  const { state } = v.rows[id], how = v.how[id];
  if (state === "in") return how ? `Signed in, ${how}` : "Signed in";
  return state === "missing" ? "Not installed" : state === "out" ? "Here, but not signed in" : "Here. Its sign-in can’t be checked";
}
function agentStep(v: SetupView): string {
  const none = !v.others.length && MAIN_AGENTS.every((id) => v.rows[id].state === "missing");
  const act = (id: string) => v.term === id ? "" : v.rows[id].state === "missing" ? small(`install|${id}`, "Install") : v.rows[id].state === "out" ? small(`sign|${id}`, "Sign in") : "";
  const more = v.others.length ? `Also here, as plain terminals without status or cost: ${v.others.map((a) =>
    `<button class="su-link${a.id === v.agent ? " on" : ""}" data-su="agent|${esc(a.id)}" aria-pressed="${a.id === v.agent}">${esc(a.label)}</button>`).join(", ")}.` : "";
  return (none ? head("Episko needs an agent to run", "It runs coding agents that live on this computer, and there is none yet. Any of these will do.")
    : head("Who does the work?", "Episko runs the coding agents you already have. These three it knows well, and you can switch for every session."))
    + `<div class="su-opts">${MAIN_AGENTS.map((id) => opt({ act: `agent|${id}`, on: v.agent === id, name: AGENT_NAMES[id], sub: agentSub(v, id), extra: act(id), face: id })).join("")}</div>`
    + next(v, v.ret ? "Back to the tour" : "Continue")
    + foot(none ? "Or any from the shelf. Episko looks again when you come back to this window." : more || (usable(v.state) ? "The shelf holds every other agent Episko knows." : "You can also go on and sign in later."))
    + proxy(v);
}

const roadStep = (v: SetupView): string => head(`How far may ${esc(v.agentName)} go alone?`, v.modes.length ? "Follow one task down the road. A closed gate is where it stops and asks you." : "It asks in its own terminal, the way its own settings say. Episko has nothing to set here.")
  + (v.modes.length ? `<div class="su-opts">${v.modes.map((m) => opt({ act: `mode|${m.id}`, on: v.mode === m.id, name: m.label, sub: m.sub })).join("")}</div>` : "")
  + next(v) + (v.modes.length ? foot("A project can have its own answer later.") : "");

export const askHint = (c: Cost | null): string => SEND_GROUPS.find((g) => g.cost === c)?.sub ?? "The first two are asked on every check, the others only when you click.";
const asks = (v: SetupView): string => `<div class="su-asks" role="group" aria-label="What Maintenance may ask"><h2>It may ask</h2><div>${SEND_GROUPS.map((g) =>
  `<button data-su="ask|${g.cost}" data-suhint="${g.cost}" aria-pressed="${v.asks.includes(g.cost)}">${ASK_NAMES[g.cost]}</button>`).join("")}</div><p id="suHint">${esc(askHint(v.hint))}</p></div>`;
const plotStep = (v: SetupView): string => head("What belongs to a project?", "The overview is always there. Build the rest around it, or leave the ground empty.")
  + `<div class="su-opts">${opt({ act: "maint", on: v.maint, name: "Maintenance", sub: "Failing CI, advisories and old dependencies, for every project you add.", sw: true })}${v.maint ? asks(v) : ""}`
  + `${opt({ act: "sums", on: v.sums, name: "Day summaries", sub: v.writes ? `A sentence for each day. ${AGENT_NAMES[v.writes]} writes it, on your plan.` : "Needs Claude Code or Codex, signed in.", sw: true, off: !v.writes })}</div>` + next(v);

/** One grouping in miniature, from the same table the drawing moves by. */
const look = (g: WtGroup): string => `<svg viewBox="0 0 80 52" aria-hidden="true"><rect class="land" x=".5" y=".5" width="79" height="51" rx="6"/>${Object.entries(LAY[g]).map(([id, [line, indent]]) => {
  const y = 7 + line * 7.4, x = 7 + indent * .22, r = (w: number, h: number, dy: number, c: string, at = x) => `<rect class="${c}" x="${at}" y="${y - dy}" width="${w}" height="${h}" rx="2"/>`;
  return id[0] === "p" ? r(26, 4, 1.5, "b1") : id[0] === "b" ? r(18, 3, 1, "l1") : r(34, 5, 2, id === "A" ? "ask" : "l1") + (g === "chip" ? r(14, 5, 2, "b1", x + 40) : "");
}).join("")}</svg>`;
const sessStep = (v: SetupView): string => head("Which one is waiting for you?", "Sessions run side by side, often on different branches. Sort them so you find the one that calls.")
  + `<div class="su-looks">${GROUPS.map(([id, t]) => `<button class="su-look" data-su="group|${id}" aria-pressed="${v.group === id}">${look(id)}${t}</button>`).join("")}</div>`
  + `<h2>And you hear it</h2><div class="su-hear">${SOUNDS.map(([id, t]) => `<button data-su="sound|${id}" aria-pressed="${v.sound === id}">${t}</button>`).join("")}</div>` + next(v);

const line = (ok: boolean, name: string, text: string, btn = "") => `<div class="su-line"><i class="${ok ? "ok" : ""}"></i><span><b>${esc(name)}</b>${esc(text)}</span>${btn}</div>`;
function placeLine(v: SetupView): string {
  const p = v.place;
  if (p.kind === "reading") return line(false, "Looking at the folder", "One moment.");
  if (p.kind === "plain") return line(false, "Not a git repository", "Sessions, tasks and notes work. Branches and commits appear once it is one.");
  if (p.kind === "alone") return line(false, "No remote yet", "Sessions run just the same. Issues and checks appear once it has one.");
  if (p.kind === "in") return line(true, p.host, p.label === "GitHub" ? "Read through gh: its issues, pull requests and checks." : `${p.label} is set up: its issues, pull requests and checks.`);
  if (p.kind === "other") return line(false, p.host || "Another code host", "Commits and branches work. Issues and checks Episko reads from GitHub, Forgejo and Gitea only.");
  if (p.kind === "gh") {
    return v.term === "gh" ? line(false, "github.com", "The command is typed, the Enter is yours")
      : p.missing ? line(false, "github.com", "Issues, pull requests and checks are read through GitHub’s own gh, which is not installed.", small("install|gh", "Get gh"))
        : line(false, "github.com", "Issues, pull requests and checks need the gh login.", small("sign|gh", "Sign in"));
  }
  if (!v.token.open) return line(false, p.host, "If it runs Forgejo or Gitea, a token brings in its issues, pull requests and checks.", small("token", "Set it up"));
  return line(false, p.host, "The token stays sealed on this computer.")
    + `<div class="su-field"><input id="suHost" aria-label="Web address" spellcheck="false" autocomplete="off" placeholder="https://git.example.com" value="${esc(p.setup.webUrl)}"><input id="suToken" type="password" aria-label="Access token" autocomplete="off" placeholder="Access token">${small("tokenset", v.token.busy ? "Checking…" : "Save and check", v.token.busy)}</div>`
    + `<p class="su-note${v.token.err ? " bad" : ""}">${esc(v.token.err || "It needs read:user, write:issue and write:repository.")} <button class="su-link" data-su="tokenpage">Create a token…</button></p>`;
}
function projectStep(v: SetupView): string {
  if (v.project) {
    return head(`${esc(v.project.name)} is ready`, "Everything you chose applies to it, and to every project after it.") + placeLine(v)
      + next(v, needsHost(v.place) ? "Continue without it" : "Continue") + foot(`<button class="su-link" data-su="folder">Another folder</button> or click a stop on the map to change it.`);
  }
  const have = v.projects;
  return head(have ? "Another project?" : "Where do you start?", have ? `${have === 1 ? "One is" : `${have} are`} in the sidebar already. What you chose applies to ${have === 1 ? "it" : "them"} too.` : "One stop is missing: a folder on your computer, usually a git repository.")
    + acts(have ? go("next", "Continue") : go("folder", "Choose a folder…"), have ? quiet("folder", "Choose a folder…") : quiet("next", "Without one"), quiet("back", "Back"))
    + foot("Click a stop on the map to change it.");
}

function tourStep(v: SetupView): string {
  const on = v.chapters.filter((c) => v.tours.includes(c.id)), ready = usable(v.state), stuck = on.length > 0 && !ready;
  const why = v.state === "missing" ? "Runs a real session, so it needs an agent" : `Runs a real session, so ${v.agentName} has to be signed in`;
  const start = on.length ? (stuck ? go("fix", v.state === "missing" ? "Install an agent" : "Sign in for the tour") : go("tourgo", `Start the tour, ${totalMins(on)}`)) + quiet("done", "Without a tour")
    : go("done", v.project ? `Open ${esc(v.project.name)}` : v.again ? "Done" : "Open Episko");
  return head("Shall Episko show you around?", "A light walks you through the real window, and you do each thing once. Turn on what you want to see.")
    + `<div class="su-opts tight">${v.chapters.map((c) => opt({ act: `tour|${c.id}`, on: v.tours.includes(c.id), name: c.name, sub: c.required && stuck ? why : c.blurb, extra: `<span class="su-mins">${esc(c.mins)}</span>`, sw: true })).join("")}</div>`
    + acts(start, quiet("back", "Back")) + foot(`${on.length > 1 ? "Quick start comes first, the others build on it. " : ""}Every chapter stays in Settings › Guide.`);
}

const PAGES = [agentStep, roadStep, plotStep, sessStep, projectStep, tourStep];
export const page = (v: SetupView): string => PAGES[v.step](v);
export const way = (step: number): string => STEPS.map((t, i) => `${i ? `<hr class="${i <= step ? "past" : ""}">` : ""}<button data-su="step|${i}" class="${i === step ? "now" : i < step ? "past" : ""}"${i === step ? ' aria-current="step"' : ""} title="${t}"><i>${i + 1}</i><span>${t}</span></button>`).join("");
/** The way out in the corner: close it, or on a first run jump past the choices. */
export const skipText = (step: number, again: boolean): string => again ? "Close" : step < PROJECT_STEP ? "Skip, use defaults" : "";
