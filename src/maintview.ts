// Maintenance's markup: data in, string out. ./maint decides what a fact means, ./maintui owns the
// clicks. Every attribute here is data-mt* (dispatch.test.ts holds the two halves), so a card can
// sit on the fleet and on the dashboard without joining either pane's own contract.

import { esc, escAttr, fmtDay, fmtSince, relTime } from "./format";
import { PICK_MARK, sk } from "./dashview"; // the one shimmer and the one tick; ./dashview declares them
import {
  ADV_PEEK, advFix, advFold, advVerbs, boardDoor, boardTab, cardsShown, CI_STRIP as CI_RUNS, coverByKind, coverFirst, fixIsCommand, fixPicksAccount, FACET_TAB, findingTarget, HOST_READ, MAINT_TABS, majorsText, peekNames, prodTip, relName, rtName, sourceCover, span, traceAsk, unplacedWhy, upSpan, type AdvFold, type AdvRow, type Band,
  type BoardCol, type BoardId, type Boards, type Cell, type CiBoardRow, type CiStatus, type CoverGroup, type CoverKind, type CoverResult, type CoverRow, type DeployRow, type DomainState, type Door, type ErrIssueRow, type ErrRow, type ErrSummary, type Finding, type FlowRow, type HostBoardRow, type HostDisk, type HostFacts, type HostState, type HostSummary, type HygCount,
  type Level, type MaintSnap, type MaintTab, type PkgState, type ProbeBoardRow, type ProbeRow, type RelRow, type RunDot, type SevBucket, type SevGroup, type SnapFinding, type TabModel, type TokenDoor, type Verb,
  affectedText, SWEEP_READS, sweepSends, VERB, weekHead, sweepTitle, SWEEP_VERDICTS, type SweepAdvisory, type SweepAgent, type SweepCheck, type SweepRow, type SweepState, type SweepVerdict,
  WEEK_LINES, weekFigs, weekNotCompared, weekSummary, type WeekDigest,
  SESSION_MAX, SESSION_OVER, sessionKey, sessionPickable,
} from "./maint";
import { BRANCH_FILTERS } from "./branches";
import { disclosure, FACETS, facetDef, findSource, type Facet, type MaintCap } from "./maintsources";
import { trackerProject, type DeployCfg } from "./deploy";
import { icon, type IconName } from "./svgicons";
import { liveHtml, type Proposing } from "./proposing";
import { guideIcon, type GuideId } from "./maintguide";

export const MAINT_CHIPS = ["all", "needs", "drifting", "quiet"] as const;
export type MaintChip = (typeof MAINT_CHIPS)[number];
export const MAINT_SUBS = ["overview", ...MAINT_TABS] as const;
export type MaintSub = (typeof MAINT_SUBS)[number];

/** One project's card. `sub` is the host's wording (where it lives, or why nothing is known). */
export interface MaintCard {
  path: string; name: string; accent: string; icon: string | null; sub: string;
  cells: Cell[]; findings: Finding[]; band: Band;
  reading: boolean; // a read is still out: only then is an unread cell a shimmer rather than a dash
  stale: boolean; // drawn from an earlier answer while it is re-read: dimmed until the new one lands
  prog: number | null; // the share of its scan done (0..1) while one is out
  busy: Facet[]; // facets with a read holding a slot this moment
  err: string | null;
  past?: MaintSnap; // drawn from the last boot's snapshot: muted, as of then, its lines verb-less
}
export interface MaintTally { needs: number; drifting: number; quiet: number; unread: number; cantCheck: number }
/** A scan while it runs: how far (./maintbadge's progressText), and what is being read this moment. */
export interface MaintProgress { frac: number; text: string; now: string }
export interface MaintSoon { name: string; what: string; at: number } // at: unix secs
/** A host row: `[deploy] host` joined to every project that names it; `read` once the host itself answered. */
export interface MaintHostRow { host: string; projects: { root: string; name: string }[]; level: Level; text: string; read: boolean }
/** What *Check prod* would ask: projects it has something to ask of, the sources (`prodChecks`) and the
 *  hosts allowed here it reaches, per project (`each`) too, and whether a check is out. */
export interface ProdAsks { sources: string[]; hosts: string[] }
export interface MaintProd extends ProdAsks { projects: number; checking: boolean; each?: Record<string, ProdAsks> }
/** A tab as the fleet and a project's dashboard both draw it: ./maint's TabModel and its host's chrome. */
export interface MaintTabView extends TabModel {
  sub: MaintSub;
  filter: { root: string; name: string } | null; // a tab narrowed to one project, from a cell or the picker
  prod: MaintProd;
  adv: Partial<Record<SevBucket, AdvFold>>; // the advisories' severity groups as folded or opened
  names: Record<string, string>; // every root's project name
  faces: Record<string, ProjFace>; // every root's avatar, as its card draws it
  thumbs: Record<string, string>; // each stored preview that has loaded, by name: a blob URL
  where: { reading: string[]; queued: string[]; answering: string[] }; // asked where they run: now, next, and read but not yet applied
  accounts: Record<string, string> | null; // the forge account each root reads as, only where a picker can change it
  dash?: MaintDashExtra; // the dashboard's: one project for good, so no picker, and its own reads
  sweep?: MaintSweepView; // the fleet's Security tab only: the question is asked of every project
}
export interface ProjFace { icon: string | null; accent: string }
/** The advisory sweep: the run drawn and this session's others, newest first. Never stored. */
export interface MaintSweepView {
  runs: { n: number; at: number; query: string; title: string; hit: number; state: SweepState }[];
  cur: { n: number; query: string; state: SweepState; err: string | null; adv: SweepAdvisory | null; rows: SweepRow[]; agents: Record<string, SweepAgent> } | null;
  projects: number;
  service: string; // who an id is sent to, as the manifest names it
  tiled: boolean; // agents open in panes here, so *Brief N agents* tiles them and the cap on tiles holds
}
/** What only the dashboard knows: its dependency read, which no Maintenance source carries. */
export interface MaintDashExtra {
  outdated: string | null; // ./maint outdatedText: drawn beside the ⤢ that runs it
  deps: boolean; // the dependency read has something to say, so Security carries the overlay's ⤢
  fixes: Record<string, string>; // an advisory id's fix verdict, upper-case keys
  proposing: Proposing | null; // the headless read out for this project, if one is
}
export interface MaintView extends MaintTabView {
  hosts: MaintHostRow[]; // hostRows' order: the Overview's compact rows; Servers draws the Hosts board
  cards: MaintCard[]; // rankMaint's order
  chip: MaintChip; quietOpen: boolean;
  checked: number; // the last finished sweep this session (ms), 0 for none
  kept: number; // the newest of the last session's scans painted at boot (ms), 0 for none
  scanning: boolean;
  scanOf: number; // the projects the running sweep reads, 0 for none; fewer than the cards when only the stale ones are
  progress: MaintProgress | null; // the fleet sweep's, while it runs
  tally: MaintTally;
  sees: MaintCap[]; blind: MaintCap[]; // what the sources that answered can and cannot see
  soon: MaintSoon[];
  week: (WeekDigest & { stale: boolean }) | null; // null: no project has two marks yet
  session?: MaintSession; // the fleet's Overview only: a tick you cannot see would count in a bar you can
}
/** What the ticked lines will become, as the action bar says it. `why` is drawn: a disabled button's tip is never reached. */
export interface MaintSession { picked: ReadonlySet<string>; n: number; start: number; text: string; tip: string; why: string | null }

const DASH = `<span class="dim">—</span>`;
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// A record over the closed vocabulary, so a new capability fails to compile until it has words.
const CAP_TEXT: Record<MaintCap, string> = {
  "ci.default-branch": "CI on the default branch",
  "ci.per-workflow": "each workflow's newest run",
  "ci.failing-since": "how long a workflow has been failing",
  "ci.disabled": "disabled workflows",
  "ci.external": "statuses other CIs report",
  "ci.other-branches": "CI on other branches",
  "ci.reruns": "jobs that failed and then passed on a re-run",
  "ci.per-test": "which test inside a job fails",
  "git.unpushed": "unpushed commits",
  "git.local-only": "branches only on this machine",
  "git.merged": "merged branches",
  "git.gone": "branches whose upstream is gone",
  "git.branch-age": "branch ages",
  "git.worktree-age": "idle worktrees",
  "git.squash-merged": "squash-merged branches",
  "rel.unreleased": "unreleased commits",
  "rel.last": "the last release tag",
  "rel.published": "published releases",
  "rel.changelog": "the changelog's Unreleased section",
  "rel.deployed": "what each environment runs, and how far behind the trunk",
  "sec.dependency": "advisories in dependencies",
  "sec.code": "code scanning findings",
  "sec.secret": "committed secrets",
  "sec.runtime": "runtimes at their end of life",
  "deps.update-prs": "open update pull requests",
  "deps.pr-checks": "the checks on each update pull request",
  "deps.latest": "how far each direct dependency is behind its newest release",
  "deps.transitive": "packages that arrive through another",
  "work.issues": "open issues",
  "work.prs": "open pull requests",
  "work.review-requested": "reviews requested of you",
  "prod.status": "whether each [deploy] address answers",
  "prod.cert": "when its certificate expires",
  "prod.host": "the host itself: disk, updates, containers",
  "prod.domain": "when its domain's registration expires",
  "prod.errors": "unresolved errors in production",
  "prod.errors-new": "errors new since the last release, or back",
  "prod.error-trace": "the stack trace behind each, read when you click Fix",
};

// Remote, so never part of a scan: the button names every source it asks and what each reaches.
function prodHtml(p: MaintProd, root?: string): string {
  if (!p.projects) return "";
  if (p.checking) return `<span class="fl-when mono">checking prod…</span>`;
  // The tip is the disclosure, so one project's door names what that project's click reaches.
  const n = root === undefined ? ` (${plural(p.projects, "project")})` : "", a = (root !== undefined && p.each?.[root]) || p;
  return `<button class="aslink" data-mtprod="${escAttr(root ?? "")}" data-tip="${escAttr(prodTip(a.sources, a.hosts) + n)}">Check prod</button>`;
}

// Allow and Disallow tick a `[deploy] host` on this machine and connect nowhere; Check prod does that.
const ALLOW_TIP = `Let Check prod run ${HOST_READ} on this host over your own ssh, from this machine only. Nothing connects now`;
const allowHtml = (alias: string, on = true) => `<button class="aslink" data-mthost="${on ? "allow" : "deny"}" data-mtkey="${escAttr(alias)}"`
  + ` data-tip="${escAttr(on ? ALLOW_TIP : "Check prod stops reaching this host from this machine")}">${on ? "Allow" : "Disallow"}</button>`;
// A shell with the command typed in and never sent: the same contract as every other prefill.
const sshHtml = (alias: string, root: string, cls = "mt-verb") => `<button class="${cls}" data-mthost="ssh" data-mtkey="${escAttr(alias)}" data-mtroot="${escAttr(root)}"`
  + ` data-tip="${escAttr(`A shell with ssh ${alias} typed in and never sent: you press Enter`)}">SSH</button>`;

// ---------- the head ----------

// Settings › Maintenance, last in both heads: what this machine may ask, and with what.
const SETTINGS_BTN = `<button class="aslink" data-mtsettings="" aria-label="Maintenance settings"`
  + ` data-tip="Maintenance settings: the sources this machine reads, the servers it may check and its tokens">${icon("settings", "solo")}</button>`;

/** The fleet head's right-hand note: when this was last asked, and the one way to ask again. */
export function maintWhenHtml(v: MaintView): string {
  if (v.scanning) {
    const what = v.scanOf && v.scanOf < v.cards.length ? plural(v.scanOf, "project") : "every project";
    return `<span class="fl-when mono">${v.cards.some((c) => c.stale) ? "refreshing" : "checking"} ${what}`
      + `${v.progress ? ` · ${Math.round(v.progress.frac * 100)}%` : "…"}</span>${SETTINGS_BTN}`;
  }
  if (!v.checked) {
    return `<span class="fl-when mono">${v.kept ? `as of ${esc(relTime(v.kept))}` : "Not checked this session"}</span>
      <button class="aslink" data-mtscan="check" data-tip="Read every project once. Nothing runs in them">Check</button>${SETTINGS_BTN}`;
  }
  return `<span class="fl-when mono">checked ${esc(relTime(v.checked))}</span>
    <button class="aslink" data-mtscan="force" aria-label="Check again" data-tip="Check every project again, past every cache">${icon("rotateCw", "solo")}</button>${prodHtml(v.prod)}${SETTINGS_BTN}`;
}

const tile = (label: string, value: string, sub: string, cls = "") =>
  `<div class="fl-tile"><span class="label">${esc(label)}</span>
    <span class="v${cls ? " " + cls : ""}">${value}</span><span class="sub">${esc(sub)}</span></div>`;

// Colour only for what needs you: red and amber are the two tiles allowed to light.
export function maintTilesHtml(v: MaintView): string {
  const t = v.tally, known = v.checked > 0 || v.cards.some((c) => !c.past);
  const n = (x: number) => known ? String(x) : DASH;
  // A zero over unread projects is not an all-clear, the rule `allClear` keeps below.
  const unread = t.unread ? `${plural(t.unread, "project")} not checked` : "";
  return `<div class="fl-tiles">`
    + tile("Needs you", n(t.needs), t.needs ? "something is broken" : unread || "nothing broken", t.needs ? "s-bad" : "")
    + tile("Drifting", n(t.drifting), t.drifting ? "going stale" : unread || "nothing going stale", t.drifting ? "s-warn" : "")
    + tile("Quiet", n(t.quiet), "nothing to do")
    + tile("Can't check", n(t.cantCheck), "facets nothing here can read yet")
    + `</div>` + (v.progress ? progressHtml(v.progress) : "");
}

/** A scan's bar: what it does in words, a percentage, and what holds a slot right now. `data-mtroot`
 *  keys the bar, so a repaint glides it from where it stood (./dom rewriteMoving). */
export function progressHtml(p: MaintProgress, root = ""): string {
  const n = Math.round(Math.min(1, Math.max(0, p.frac)) * 100);
  return `<div class="mt-prog" data-mtroot="${escAttr(root)}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${n}" aria-label="${escAttr(p.text)}">`
    + `<div class="mt-prog-h"><span class="u-spin"></span><span class="t">${esc(p.text)}</span>`
    + `<span class="now mono"${p.now ? ` data-tip="${escAttr(`Being read right now: ${p.now}`)}"` : ""}>${esc(p.now)}</span>`
    + `<span class="pc mono">${n}%</span></div><div class="mt-pbar"><i style="width:${n}%"></i></div></div>`;
}

// ---------- a card ----------

const LEVEL_CLS: Record<Level, string> = { bad: "l-bad", warn: "l-warn", info: "l-info", ok: "l-ok", muted: "l-muted", unread: "l-unread" };

// `go` is what a click does here: the fleet opens a tab, the dashboard scrolls to a card.
function cellHtml(c: Cell, card: MaintCard, go = `Click: ${TAB_TEXT[FACET_TAB[c.facet]][0]} for ${card.name}`): string {
  const label = facetDef(c.facet).label;
  const v = c.level === "unread"
    ? card.reading ? sk("54px", 9) : DASH
    : c.level === "ok" && !c.text ? `<i class="mt-dot" aria-label="healthy"></i>` : esc(c.text);
  // A facet whose read holds a slot says so where the eye already is, so a scan shows where it works.
  const busy = card.busy.includes(c.facet);
  const tip = [label, ...(busy ? ["being read right now"] : []), ...c.tip, ...(c.fix ? [`fix: ${c.fix}`] : []), go].join("\n");
  return `<button class="mt-cell${busy ? " busy" : ""}" data-mtcell="${c.facet}" data-mtroot="${escAttr(card.path)}" data-tip="${escAttr(tip)}">`
    + `<span class="fk">${busy ? `<span class="u-spin"></span>` : ""}${esc(label)}</span><span class="mt-v ${LEVEL_CLS[c.level]}">${v}</span></button>`;
}

const AGENT_TIP = "Start an agent with a brief written from these facts. It is prefilled, never sent: you press Enter";

// A click-only check names what it runs, and a public one says what leaves the machine, on the row.
function runText(f: Finding): [string, string, string] {
  const d = findSource(f.source), said = d && disclosure(d);
  if (said) return [`Check with ${d.label}`, `${said} Asked once, now`, said];
  if (d?.cost === "tool") return [`Run ${d.label}`, `Run ${d.label} in this project once, on this machine`, f.detail];
  if (d?.cost === "remote") return [VERB.run[0], prodTip([d.id], f.ref ? [f.ref] : []), f.detail]; // it reaches past this machine, so it says where
  return [...VERB.run, f.detail];
}

const verbText = (f: Finding): [string, string, string] => f.verb === "run" ? runText(f) : [...VERB[f.verb], f.detail];
// `why` says what the verb covers where a row shows less than its line does; `as` renames it there.
function verbHtml(f: Finding, why = "", as = ""): string {
  const [word, tip] = verbText(f), label = as || word, ag = tip === "agent", said = [traceAsk(f), ag ? AGENT_TIP : tip].filter(Boolean).join("\n");
  return f.busy ? `<span class="fl-when mono">running…</span>` : `<button class="mt-verb" data-mtverb="${escAttr(f.key)}"
      data-mtroot="${escAttr(f.root)}" data-tip="${escAttr(why ? `${why}
${said}` : said)}">${ag ? icon("agent") : ""}${esc(label)}</button>`;
}

// A project's name is its door, wherever it is drawn.
const projHtml = (root: string, name: string) =>
  `<span class="mt-rn" data-mtproj="${escAttr(root)}" data-mtname="${escAttr(name)}" data-tip="${escAttr(`Open ${name}`)}">${esc(name)}</span>`;

// A card line opens what it summarises: its tab, narrowed to the project, at the board that counts it.
const goAttrs = (facet: Facet, key: string, root: string) =>
  ` data-mtfind="${facet}" data-mtkey="${escAttr(key)}" data-mtroot="${escAttr(root)}"`
  + ` data-tip="${escAttr(`Open in ${TAB_TEXT[findingTarget({ facet, key }).tab][0]}`)}"`;

// ./pick's rule and ./dashview's mark, with Maintenance's own attribute: this file emits data-mt* alone.
const tickHtml = (f: Finding, on: boolean) => `<span class="brck pk ${on ? "all" : "none"}" role="checkbox" tabindex="0" aria-checked="${on}"`
  + ` data-mttick="${escAttr(f.key)}" data-mtroot="${escAttr(f.root)}" data-tip="Tick to brief an agent on this beside the others">${PICK_MARK[on ? "all" : "none"]}</span>`;

// A tab's row names its project, and the name is that project's door, as a card's is.
function findingHtml(f: Finding, name?: string, go = false, tick?: "on" | "off"): string {
  const detail = verbText(f)[2];
  const who = name === undefined ? "" : projHtml(f.root, name);
  return `<div class="mt-find l-${f.level}${go ? " go" : ""}"${go ? goAttrs(f.facet, f.key, f.root) : ""}>${tick ? tickHtml(f, tick === "on") : ""}<i class="mt-sev"></i>${who}
    <span class="t"${go ? ` tabindex="0" role="button"` : ""}>${esc(f.text)}</span><span class="d">${esc(detail)}</span>
    ${verbHtml(f)}</div>`;
}

// No command saves a token, so its door is Settings › Maintenance, at the kind the manifest names.
const tokenHtml = (source: string, door: TokenDoor) => {
  const t = findSource(source)?.token;
  const tip = `Settings › Maintenance: ${door === "add" ? "save" : "replace"} the ${t?.label ?? source} token, kept in this machine's keychain`;
  return t ? `<button class="aslink" data-mttoken="${escAttr(source)}" data-tip="${escAttr(tip)}">${door === "add" ? "Add token…" : "Replace token…"}</button>` : "";
};
// A forge switch is its settings page.
const settingsHtml = (url: string, label = "Settings", mark = true) =>
  `<button class="aslink" data-mturl="${escAttr(url)}" data-tip="${escAttr(`Open ${url}`)}">${esc(label)}${mark ? ` ${icon("externalLink", "solo")}` : ""}</button>`;

// Across projects a project is a chip, and the chip is the row's action for it: its check, its settings
// page, its account, else its door. The avatar is its card's.
const SHOWN = 8;
const faceHtml = (v: MaintTabView, root: string) => {
  const f = v.faces[root];
  return f?.icon ? `<img src="${escAttr(f.icon)}" alt="" />` : `<i style="background:${escAttr(f?.accent ?? "var(--muted-2)")}">${esc(nameOf(v, root).slice(0, 1))}</i>`;
};
const projChip = (v: MaintTabView, root: string, attrs: string, tip: string, tail = "", cls = "") =>
  `<button class="mt-chip${cls}"${attrs} data-tip="${escAttr(tip)}"><span class="av">${faceHtml(v, root)}</span>`
  + `<span class="nm">${esc(nameOf(v, root))}</span>${tail}</button>`;
// The account a project reads as, and the picker that changes it; the project is checked again after a pick.
const acctHtml = (v: MaintTabView, root: string, label = false) => projChip(v, root, ` data-mtacct="${escAttr(root)}"`,
  `${nameOf(v, root)} reads as ${v.accounts?.[root] ?? "the active account"}. Pick one that can see it, and the project is checked again`,
  `<span class="as">${label ? "reads as " : ""}${esc(v.accounts?.[root] ?? "")}</span>${icon("chevronDown", "solo")}`, " acct");
// A click's answer: the project, what came back in its level's colour, and the board that shows it.
// A read that failed opens nothing, since no board holds it; `one` is a narrowed row's, which names no project.
function resChip(v: MaintTabView, root: string, x: CoverResult, one = false): string {
  const name = nameOf(v, root), said = `<span class="rs l-${x.level}">${esc(x.text)}</span>`;
  const who = one ? "" : `<span class="av">${faceHtml(v, root)}</span><span class="nm">${esc(name)}</span>`;
  const tip = [`${name}: ${x.text}`, ...x.tip.slice(0, 6)];
  if (!x.board) return `<span class="mt-chip res${one ? " one" : ""}" data-tip="${escAttr(tip.join("\n"))}">${who}${said}</span>`;
  return `<button class="mt-chip res${one ? " one" : ""}" data-mtboard="${x.board}" data-mtroot="${escAttr(root)}"`
    + ` data-tip="${escAttr([...tip, `Open ${tabName(boardTab(x.board))} at its board, narrowed to ${name}`].join("\n"))}">${who}${said}</button>`;
}
function coverChip(v: MaintTabView, g: CoverGroup, root: string): string {
  const a = g.action, name = nameOf(v, root);
  const ran = g.ran?.[root];
  if (ran) return resChip(v, root, ran);
  if (a?.kind === "settings" && a.urls[root]) return projChip(v, root, ` data-mturl="${escAttr(a.urls[root])}"`, `Open ${a.urls[root]}`, icon("externalLink", "solo"));
  if (a?.kind === "fix" && v.accounts && fixPicksAccount(a.fix)) return acctHtml(v, root);
  const o = a?.kind === "run" ? v.offers.find((x) => x.source === a.source && x.root === root) : undefined;
  if (o?.busy) return projChip(v, root, ` aria-disabled="true"`, `${name}: running`, `<span class="u-spin"></span>`, " run");
  if (o) {
    const [word, tip] = verbText(o);
    return projChip(v, root, ` data-mtverb="${escAttr(o.key)}" data-mtroot="${escAttr(root)}"`, `${word} for ${name}\n${tip}`, icon("playSolid", "solo"), " run");
  }
  return projChip(v, root, ` data-mtproj="${escAttr(root)}" data-mtname="${escAttr(name)}"`, `Open ${name}`);
}
function coverChips(v: MaintTabView, g: CoverGroup): string {
  const rest = g.roots.slice(SHOWN).map((r) => nameOf(v, r));
  return g.roots.slice(0, SHOWN).map((r) => coverChip(v, g, r)).join("")
    + (rest.length ? `<span class="dim" data-tip="${escAttr(rest.join(", "))}">+${rest.length}</span>` : "");
}

// What a [maintenance] key would answer: an agent proposes it, or a person edits the file.
const setupHtml = (root: string, p: Proposing | null | undefined) => p?.kind === "maint"
  ? liveHtml(p, `data-mtcfg="stop" data-mtroot="${escAttr(root)}"`, true) : [["propose", "Propose with an agent",
  "Episko's model reads the repository in the background, read-only, and proposes [maintenance]'s trunk, tag pattern, SARIF paths and bots for you to apply or discard"],
["file", "Open file", "Open .episko/episko.toml"]].map(([what, label, tip]) =>
  `<button class="aslink" data-mtcfg="${what}" data-mtroot="${escAttr(root)}" data-tip="${escAttr(tip)}">${esc(label)}</button>`).join(" · ");

// ---------- Coverage: what could not be read, grouped by what closes the gap ----------

// Each kind says what it means and what answers it, so a row's short word never stands alone.
const COVER_HEAD: Record<CoverKind, [title: string, why: string, ic: IconName]> = {
  ask: ["Read on a click", "These read only when you click a project, so a scan never sends anything or runs anything in one. A public service gets names, never code; a tool runs in the project, on this machine. Once read, a project's chip says what came back and opens the board that shows it.", "play"],
  unread: ["Not read yet", "This session has not read these, or their read is still out.", "clock"],
  access: ["Needs a login, token or tool", "Episko asked and was refused, or has nothing to ask with. Run the command, add the token or pick the account the row offers, and the next check reads it.", "lock"],
  forge: ["Switched off on the forge", "The repository has this feature turned off, so there is nothing to read. The link on each row opens the page that switches it on.", "ban"],
  failed: ["Could not be read", "The read was tried and failed; hover a row for what it said. Checking again retries it.", "triangleAlert"],
  gap: ["Not covered here", "Nothing reads these here: a tool Episko recognises but has no reader for, a feature the forge does not offer, a setting that would answer it, or a source switched off on this machine.", "circleDashed"],
  note: ["Worth knowing", "Not gaps: nothing here stops a check.", "info"],
};
// A command is run where it is read: typed into a terminal here and never sent, or copied.
const cmdHtml = (v: MaintTabView, fix: string, root: string) => `<button class="mt-verb" data-mtterm="${escAttr(fix)}" data-mtroot="${escAttr(root)}"`
  + ` data-tip="${escAttr(`Open a terminal in ${nameOf(v, root)} with this typed in. Nothing runs until you press Enter`)}">${icon("squareTerminal")}Run in terminal</button>`
  + `<button class="aslink" data-mtcopy="${escAttr(fix)}" data-tip="Copy the command">Copy</button>`;

// A row: what it is about and why, then the sentence that explains it, its projects as chips, and the one action.
function coverRowHtml(v: MaintTabView, g: CoverGroup, one: boolean): string {
  const a = g.action, d = g.source ? findSource(g.source) : undefined;
  const pub = a?.kind === "run" && d?.cost === "public";
  const offer = a?.kind === "run" ? v.offers.find((o) => o.source === a.source) : undefined;
  const setup = one && g.source ? v.setups.find((x) => x.source === g.source) : undefined;
  const fix = a?.kind === "fix" ? a.fix : null, cmd = !!fix && fixIsCommand(fix);
  // Where the row's chips are the account picker, the sentence no longer sends you to a menu.
  const acct = !!fix && !!v.accounts && fixPicksAccount(fix);
  const said = a?.kind === "run" ? (d && disclosure(d)) ?? (d?.cost === "tool" ? `Runs ${d.label} in the project, on this machine.` : g.detail) : g.detail;
  // A command wraps between its words only, never after a flag's hyphen.
  const words = (x: string) => x.split(/\s+/).map((w) => `<span>${esc(w)}</span>`).join(" ");
  const detail = fix ? (cmd ? `<code class="mt-fix">${words(fix)}</code>` : esc(acct ? fix.replace(/\s+from the project menu$/i, "") : fix)) : esc(said);
  // Public reads may also ride every scan: that is a per-machine switch, so the door is Settings'.
  const always = pub && d ? ` <button class="aslink" data-mtpref="${escAttr(d.id)}"`
    + ` data-tip="${escAttr(`Settings › Maintenance: ask ${d.label} in every check, from this machine only`)}">Ask in every check…</button>` : "";
  // A public read across projects is one click; a tool stays one project at a time, from its chip.
  const left = g.roots.filter((r) => !g.ran?.[r]), done = g.roots.filter((r) => g.ran?.[r]);
  const all = pub && !one && left.length > 1 ? `<button class="mt-verb" data-mtrunall="${escAttr(d!.id)}"`
    + ` data-tip="${escAttr(`Check with ${d!.label} for these ${left.length} projects, once each. ${said}`)}">Check all ${left.length}</button>` : "";
  // What came back stays on the row until it is cleared; it is on the boards either way.
  const clear = done.length && g.source ? `<button class="aslink" data-mtseen="${escAttr(g.source)}" data-mtroot="${escAttr(done.join("\n"))}"`
    + ` data-tip="Take these answers off Coverage. What they found stays on its boards">Clear</button>` : "";
  const mine = one ? g.ran?.[g.roots[0]] : undefined;
  const act = (cmd ? cmdHtml(v, fix!, g.roots[0]) : "") + (acct && one ? acctHtml(v, g.roots[0], true) : "")
    + (a?.kind === "settings" && one ? settingsHtml(Object.values(a.urls)[0]) : "")
    + (a?.kind === "allow" ? allowHtml(a.host) : "")
    + (a?.kind === "token" ? tokenHtml(a.source, a.door) : "")
    + (mine ? resChip(v, g.roots[0], mine, true) : one && offer ? verbHtml(offer) : all) + clear
    + (setup ? verbHtml(setup) : "") + (one && v.dash && g.cfg ? setupHtml(g.roots[0], v.dash.proposing) : "");
  const tip = g.detail && g.detail !== said ? ` data-tip="${escAttr(g.detail)}"` : "";
  // A place the repaint holds still (./dom holdMaintPlace), keyed by tab since a row's key could recur on another.
  return `<div class="mt-cv${one ? " one" : ""}${g.quiet ? " quiet" : ""}" data-place="${escAttr(`cv:${v.sub}:${g.key}`)}"><span class="fk">${esc(facetDef(g.facet).label)}</span>`
    + `<span class="m"><span class="t"${tip}><b>${esc(g.what)}</b><em>${esc(g.why)}</em></span>`
    + `<span class="d">${detail}${always}</span></span>${one ? "" : `<span class="p">${coverChips(v, g)}</span>`}<span class="a">${act}</span></div>`;
}

// One kind's block: its icon, what it means, then its rows. The Overview's Coverage draws the same.
function coverKindsHtml(v: MaintTabView, gs: readonly CoverGroup[], one: boolean): string {
  return coverByKind(gs).map(([k, mine]) => {
    const [title, why, ic] = COVER_HEAD[k];
    const check = k === "unread" ? `<button class="aslink" data-mtscan="check" data-tip="Read what is not read yet. Nothing runs in a project">Check</button>` : "";
    return `<div class="mt-cvk k-${k}"><div class="mt-cvk-h">${icon(ic)}<b>${esc(title)}</b><span class="n">${mine.length}</span>${check}</div>`
      + `<p class="mt-cvk-w">${esc(why)}</p><div class="mt-cvs${one ? " one" : ""}">${mine.map((g) => coverRowHtml(v, g, one)).join("")}</div></div>`;
  }).join("");
}

function coverHtml(v: MaintTabView): string {
  if (!v.cover.length) return "";
  const one = !!v.filter, gaps = v.cover.filter((g) => !g.quiet);
  const kinds = coverKindsHtml(v, v.cover, one);
  const across = new Set(gaps.flatMap((g) => g.roots)).size;
  const note = !gaps.length ? "nothing missing" : one ? plural(gaps.length, "gap") : `${plural(gaps.length, "gap")} across ${plural(across, "project")}`;
  return `<section class="mt-sec mt-board mt-cover" data-place="cover:${v.sub}" tabindex="-1">${headHtml("cover", "Coverage", note)}`
    + `<p class="mt-lede">What this tab could not read, grouped by what closes the gap. A gap is never counted as fine.</p>${kinds}</section>`;
}

// A snapshot's line has no verb: a verb acts on facts, and this session has read none of them.
const pastHtml = (f: SnapFinding, root: string): string =>
  `<div class="mt-find past go"${goAttrs(f.facet, f.key, root)}><i class="mt-sev"></i><span class="t">${esc(f.text)}</span></div>`;

const avatar = (c: MaintCard) => c.icon
  ? `<span class="fc-av"><img class="picon" src="${escAttr(c.icon)}" alt="" /></span>`
  : `<span class="fc-av" style="background:${escAttr(c.accent)}">${esc(c.name.slice(0, 1))}</span>`;

// The name opens the project; a cell opens its facet's tab narrowed to this project.
function cardHtml(c: MaintCard, compact: boolean, s?: MaintSession): string {
  const sub = c.err ? `could not read: ${c.err}` : c.sub;
  const id = `<div class="mt-id" data-mtproj="${escAttr(c.path)}" data-mtname="${escAttr(c.name)}"
      data-tip="${escAttr(`Open ${c.name}`)}">${avatar(c)}<span class="mt-nm">${esc(c.name)}</span>
      <span class="mt-sub mono">${esc(sub)}</span></div>`;
  const cells = `<div class="mt-cells">${c.cells.map((x) => cellHtml(x, c)).join("")}</div>`;
  const tick = (f: Finding) => !s || !sessionPickable(f) ? undefined : s.picked.has(sessionKey(f)) ? "on" as const : "off" as const;
  const finds = compact ? ""
    : c.findings.length ? `<div class="mt-finds${s ? " ticks" : ""}">${c.findings.map((f) => findingHtml(f, undefined, true, tick(f))).join("")}</div>`
    : c.past?.findings.length ? `<div class="mt-finds">${c.past.findings.map((f) => pastHtml(f, c.path)).join("")}</div>` : "";
  const bar = c.prog === null ? "" : `<div class="mt-pbar mt-cbar" data-mtroot="${escAttr(c.path)}"><i style="width:${Math.round(c.prog * 100)}%"></i></div>`;
  const cls = `${compact ? " quiet" : ""}${c.stale ? " stale" : ""}${c.prog !== null ? " reading" : ""}`;
  return `<article class="mt-card b-${c.band}${cls}"${c.stale || c.prog !== null ? ` aria-busy="true"` : ""}>${id}${cells}${finds}${bar}</article>`;
}

// The setup sheet's sneak preview: the real card renderer over a made-up project, so it cannot drift from the board.
const SAMPLE_CELLS: [Facet, Level, string][] = [
  ["ci", "bad", "failing"], ["security", "bad", "1 critical"], ["deps", "warn", "6 behind"],
  ["release", "warn", "42 ahead"], ["git", "warn", "5 to tidy"], ["prod", "ok", ""], ["work", "info", "12 open"],
];
const SAMPLE_FINDS: [Facet, Finding["level"], Verb, string, string][] = [
  ["security", "bad", "patch", "3 advisories", "1 critical · 2 high · lodash, minimist"],
  ["ci", "bad", "fix", "Unit tests failing on main", "since 2 days · 4 runs"],
  ["release", "warn", "release", "42 commits since v1.4.0", "oldest unreleased 18d"],
  ["git", "info", "tidy", "5 branches to tidy", "merged into main"],
];
const sampleCard = (name: string, sub: string, band: Band, cells: [Facet, Level, string][], finds: typeof SAMPLE_FINDS): string => cardHtml({
  path: "example", name, accent: "var(--accent)", icon: null, sub,
  cells: cells.map(([facet, level, text]) => ({ facet, state: "read", level, text, tip: [], fix: null, asOf: null })),
  findings: finds.map(([facet, level, verb, text, detail]) => ({ root: "example", facet, key: text, level, text, detail, verb, source: "", ref: null })),
  band, reading: false, stale: false, prog: null, busy: [], err: null,
}, false);
export const maintSampleHtml = (): string => sampleCard("your-app", "github.com/you/your-app", "needs", SAMPLE_CELLS, SAMPLE_FINDS);

const CALM: [Facet, Level, string][] = SAMPLE_CELLS.map(([f]) => [f, "ok", ""]);
const withCells = (...own: [Facet, Level, string][]): [Facet, Level, string][] => CALM.map((c) => own.find(([f]) => f === c[0]) ?? c);
/** Three of them, worst first as on the board, for the tab that has nothing to show yet (./maintoffer). */
export const maintSamplesHtml = (): string => maintSampleHtml()
  + sampleCard("your-website", "github.com/you/your-website", "drifting", withCells(["deps", "warn", "11 behind"], ["prod", "warn", "cert 9d"], ["work", "info", "3 open"]), [
    ["prod", "warn", "fix", "The certificate runs out in 9 days", "your-website.example"], ["deps", "warn", "upgrade", "11 dependencies behind", "2 major"]])
  + sampleCard("your-library", "github.com/you/your-library", "quiet", withCells(["work", "info", "1 open"]), []);

// ---------- hosts ----------

// A row is its projects' Prod cells, the worst one; the host's own vitals are in them once it was read.
function hostsHtml(hosts: readonly MaintHostRow[]): string {
  if (!hosts.length) return "";
  const rows = hosts.map((h) => {
    const v = h.level === "ok" && !h.text ? `<i class="mt-dot" aria-label="healthy"></i>` : esc(h.text);
    const runs = h.projects.map((p) => projHtml(p.root, p.name)).join(", ");
    const tip = `${h.host}: the worst Prod cell of the projects it runs.${h.read ? "" : " Disk, updates and containers are not read yet"}`;
    return `<div class="mt-host"><span class="hn mono" data-tip="${escAttr(tip)}">${esc(h.host)}</span>`
      + `<span class="hl">runs ${runs}</span><span class="mt-v ${LEVEL_CLS[h.level]}">${v}</span></div>`;
  }).join("");
  return `<section class="mt-sec mt-hosts">${headHtml("hosts", "Hosts", "the worst Prod cell of the projects each runs")}${rows}</section>`;
}

// ---------- the body ----------

const CHIP_TEXT: Record<MaintChip, [string, string]> = {
  all: ["All", "Every project"], needs: ["Needs you", "Something is broken"],
  drifting: ["Drifting", "Going stale, nothing broken yet"], quiet: ["Quiet", "Nothing to do"],
};
function chipsHtml(v: MaintView): string {
  const count: Record<MaintChip, number> = { all: v.cards.length, needs: v.tally.needs, drifting: v.tally.drifting, quiet: v.tally.quiet };
  return `<div class="qchips">` + MAINT_CHIPS.map((id) => {
    const off = id !== "all" && !count[id];
    const dot = id === "needs" || id === "drifting" ? `<i class="mt-sev ${id === "needs" ? "l-bad" : "l-warn"}"></i>` : "";
    return `<button class="qchip mt-chip${id === v.chip ? " on" : ""}${off ? " off" : ""}"${off ? ` aria-disabled="true"` : ""}`
      + ` data-mtchip="${id}" data-tip="${escAttr(CHIP_TEXT[id][1])}">${dot}${esc(CHIP_TEXT[id][0])} ${count[id]}</button>`;
  }).join("") + `</div>`;
}

const soonHtml = (v: MaintView) => `<div class="mt-soon"><span class="label">Coming up</span>${v.soon.length
  ? v.soon.map((s) => `<span>${esc(s.what)} · ${esc(s.name)} <em class="mono">${esc(fmtDay(s.at * 1000))}</em></span>`).join("")
  : `<span>nothing in the next 30 days</span>`}</div>`;

// What was covered says as much as what was found: an all-clear over two facets is not one over seven.
function clearHtml(v: MaintView): string {
  const list = (caps: MaintCap[]) => caps.map((k) => CAP_TEXT[k]).join(", ");
  const week = v.week ? weekSummary(v.week) : [];
  const said = week.length ? week.map((w) => `<span>${esc(w)}</span>`).join("")
    : `<span>${v.week ? "nothing could be compared" : "nothing to compare yet"}</span>`;
  return `<div class="mt-clear"><div class="mt-clear-h"><span class="mt-ring">${icon("check", "solo")}</span><div>
      <b>Nothing needs you</b><p>${esc(plural(v.cards.length, "project"))} checked ${esc(relTime(v.checked))}.</p></div></div>
    <div class="mt-soon"><span class="label">${esc(v.week ? weekHead(v.week) : "Since last week")}</span>${said}</div>
    ${v.sees.length ? `<div class="mt-soon"><span class="label">Covered</span><span>${esc(list(v.sees))}</span></div>` : ""}
    ${v.blind.length ? `<div class="mt-soon"><span class="label">Not covered</span><span>${esc(list(v.blind))}</span></div>` : ""}
    ${soonHtml(v)}</div>`;
}

// ---------- since last week ----------


// The dashboard's since-band, over the marks finished scans left: it asks nothing. A line is a card
// line's door (its name is plain text, since the row's own door is probed first), never a verb.
function weekHtml(v: MaintView): string {
  const d = v.week;
  if (!d) return "";
  const days = Math.max(1, Math.round((d.until - d.since) / 86_400_000)), end = relTime(d.until);
  const ago = `${fmtSince(d.since)} → ${end === "just now" ? "now" : end} · ${plural(days, "day")}`;
  const figs = weekFigs(d).map((f) => `<span class="sb-fig"><span class="v${f.level ? ` ${LEVEL_CLS[f.level]}` : ""}">${f.n}</span>`
    + `<span class="k">${esc(f.text)}</span></span>`).join("");
  const rows = d.changes.slice(0, WEEK_LINES).map((c) => `<div class="mt-find l-${c.level} past go"${goAttrs(c.facet, c.key, c.root)}>`
    + `<i class="mt-sev"></i><span class="mt-rn">${esc(nameOf(v, c.root))}</span><span class="t" tabindex="0" role="button">${esc(c.text)}</span>`
    + `<span class="d">${esc(c.detail)}</span></div>`).join("");
  const rest = d.changes.slice(WEEK_LINES);
  const more = rest.length ? `<span class="mt-more dim" data-tip="${escAttr(rest.map((c) => `${nameOf(v, c.root)}: ${c.text}`).join("\n"))}">`
    + `+${rest.length} more</span>` : "";
  const said = d.quiet ? `No change in the ${plural(d.compared, "project")} compared.` : d.changes.length ? "" : "Nothing could be compared yet.";
  const gaps = weekNotCompared(d, v.names);
  // Held as the sweep found it (./maintscan maintWeek), so it says why it is not moving.
  const held = d.stale ? `<span class="sb-ago sb-held">updates when the check finishes</span>` : "";
  return `<section class="sinceb mt-week${d.stale ? " stale" : ""}" aria-label="Since last week">`
    + `<div class="sb-h"><span class="t">${esc(weekHead(d))}</span><span class="sb-ago">${esc(ago)}</span>${held}<span class="mt-grow"></span>${helpBtn("week")}</div>`
    + (figs ? `<div class="sb-figs">${figs}</div>` : "") + (said ? `<p class="mt-said">${esc(said)}</p>` : "")
    + (rows ? `<div class="mt-finds">${rows}</div>` : "") + more
    + (gaps ? `<p class="mt-said" data-tip="${escAttr(gaps.tip.join("\n"))}">${esc(gaps.line)}</p>` : "")
    + soonHtml(v) + `</section>`;
}

// ---------- the tabs ----------

const TAB_TEXT: Record<MaintSub, [string, string]> = {
  overview: ["Overview", "One card per project, worst first"],
  security: ["Security", "Advisories, scanner findings, runtimes at their end of life, update pull requests and packages behind their newest major, across every project"],
  delivery: ["Delivery", "CI on the default branch, flaky jobs and unreleased work, across every project"],
  code: ["Code", "Unpushed work, branches to tidy and stale fetches, across every project"],
  servers: ["Servers", "Where the projects run and whether it answers, across every project"],
  work: ["Work", "Open issues, pull requests and reviews waiting on you, across every project"],
};
export const tabName = (s: MaintSub): string => TAB_TEXT[s][0];
// On a project's dashboard a tab is about that project alone.
const tabTip = (v: MaintTabView, s: MaintSub) => !v.dash ? TAB_TEXT[s][1]
  : s === "overview" ? "What needs you here, where it runs, and what could be read" : `${TAB_TEXT[s][1].replace(/, across every project$/, "")}, in this project`;
const SECTION: Record<Facet, string> = {
  ci: "CI on the default branch", release: "Unreleased work", security: "Advisories and findings",
  deps: "Update pull requests", git: "Branches and pushes", prod: "Endpoints and hosts", work: "Open work",
};

// Only red and amber light a count; everything else stays muted, as on the cards.
function tabsHtml(v: MaintTabView): string {
  return `<div class="bvtabs mt-tabs"><div class="mt-tablist" role="tablist">` + MAINT_SUBS.map((id) => {
    const c = id === "overview" ? null : v.tabs[id];
    const n = c?.n ? `<span class="n${c.level === "bad" ? " l-bad" : c.level === "warn" ? " l-warn" : ""}">${c.n}</span>` : "";
    return `<button class="bvtab${id === v.sub ? " on" : ""}" role="tab" aria-selected="${id === v.sub}" data-mttab="${id}"`
      + ` data-tip="${escAttr(tabTip(v, id))}">${esc(TAB_TEXT[id][0])}${n}</button>`;
  }).join("") + `</div>` + (v.sub === "overview" ? "" : `<span class="mt-grow"></span>${pickHtml(v, v.sub)}`) + `</div>`;
}

// ---------- the tabs' boards: colour only where a value needs you, a zero is the grey dot ----------

const DOT = `<i class="mt-dot" aria-label="none"></i>`;
const nameOf = (v: MaintTabView, root: string) => v.names[root] ?? root;
const ageOf = (sec: number | null) => sec === null ? DASH : esc(span(sec));

// A number is a door to where what it counts is acted on (./maint boardDoor); a zero or an unknown is not.
type DoorAt = { [B in BoardId]: [board: B, col: BoardCol<B>, root: string] }[BoardId];
const chipName = (f: string) => BRANCH_FILTERS.find((x) => x.id === f)?.label ?? f;
function doorText(d: Door): string {
  switch (d.to) {
    case "branches": return `Click: Branches with ${chipName(d.filter)} picked, where they are swept`;
    case "checkouts": return "Click: Branches › Checkouts, where a worktree is removed";
    case "work": return `Click: every open ${d.kind === "iss" ? "issue" : "pull request"}, in the Work view`;
    case "landed": return "Click: Landed in the project's Overview, the commits since";
    case "deps": return d.tab === "stale" ? "Click: the dependency view's Out of date tab, where the package manager is asked"
      : "Click: every update pull request, in the dependency view";
    case "fetch": return "Click: git fetch here, then check this project again";
    case "url": return `Click: open ${d.url}`;
  }
}
function doorHtml(inner: string, cls: string, at: DoorAt | undefined, v: number | string | null, tip = ""): string {
  const d = at && boardDoor(at[0], at[1], v), said = [tip, d ? doorText(d) : ""].filter(Boolean).join("\n");
  const tipAttr = said ? ` data-tip="${escAttr(said)}"` : "";
  if (!d || !at) return `<span class="${cls}"${tipAttr}>${inner}</span>`;
  const to = d.to === "url" ? `data-mturl="${escAttr(d.url)}"` : `data-mtdoor="${at[0]}.${escAttr(at[1])}" data-mtroot="${escAttr(at[2])}"`;
  return `<button class="${cls} mt-door" ${to}${tipAttr}>${inner}</button>`;
}
const num = (n: number, level: Level, tip = "", at?: DoorAt) => !n ? DOT
  : at ? doorHtml(String(n), `mt-n ${LEVEL_CLS[level]}`, at, n, tip)
  : `<span class="mt-n ${LEVEL_CLS[level]}"${tip ? ` data-tip="${escAttr(tip)}"` : ""}>${n}</span>`;
// `what` is the column's question, and its tip the first names it counts.
const countHtml = (c: HygCount, what: string, at: DoorAt, unknown = "") => c.n === null
  ? `<span class="dim" data-tip="${escAttr(unknown)}">?</span>`
  : num(c.n, c.level, c.names.length ? `${what}: ${peekNames(c.names)}` : what, at);
const barHtml = (ratio: number, level: Level) =>
  `<span class="mt-bar ${LEVEL_CLS[level]}" aria-hidden="true"><i style="width:${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%"></i></span>`;
const RUN_CLS: Partial<Record<CiStatus, string>> = { fail: "l-bad", pass: "l-ok", running: "l-run" };
// Oldest to newest; each dot opens its run's page, its tip the workflow, the word and when.
function runsHtml(runs: readonly RunDot[], root: string): string {
  return `<span class="mt-runs">` + runs.map((x) => {
    const tip = [x.workflow, x.status, x.at ? relTime(x.at * 1000) : ""].filter(Boolean).join(" · ");
    return x.url ? doorHtml("", RUN_CLS[x.status] ?? "", ["ci", "run", root], x.url, tip)
      : `<i class="${RUN_CLS[x.status] ?? ""}" data-tip="${escAttr(tip)}"></i>`;
  }).join("") + `</span>`;
}

// ---------- a card's head: what it is, how it stands, and its (i) ----------

const helpBtn = (id: GuideId) => `<button class="mt-help" data-mthelp="${id}" aria-label="What this shows"`
  + ` aria-haspopup="dialog" data-tip="What this shows, and how to read it">${icon("info", "solo")}</button>`;
type Lv = Level | null | undefined;
const worse = (...ls: Lv[]): Lv => ls.includes("bad") ? "bad" : ls.includes("warn") ? "warn" : null;
// Red and amber are counted on a card's head, so the eye finds the cards that need it before reading one.
function flagOf(ls: readonly Lv[]): { html: string; cls: string } {
  const bad = ls.filter((l) => l === "bad").length, warn = ls.filter((l) => l === "warn").length;
  const pill = (n: number, l: string, w: string) => n ? `<span class="mt-flag l-${l}">${n} ${w}</span>` : "";
  return { html: pill(bad, "bad", bad === 1 ? "needs you" : "need you") + pill(warn, "warn", "drifting"), cls: bad ? " l-bad" : warn ? " l-warn" : "" };
}
// `clear` is a board read and empty: said in its head, with no body under it.
const headHtml = (id: GuideId, title: string, note: string, extra = "", flag = "", clear = "") =>
  `<div class="mt-sec-h"><span class="mt-hi">${icon(guideIcon(id))}</span><span class="mt-ht">${esc(title)}</span><span class="mt-note">${esc(note)}</span>`
  + `<span class="mt-hx">${clear ? `<span class="mt-ok">${icon("check")}${esc(clear)}</span>` : ""}${flag}${extra}${helpBtn(id)}</span></div>`;

// A board is a card of its own; its note says what it covers and how many projects were read. Its
// id is where a card line opens (./maint findingTarget); `extra` is a host's door in its head.
const board = (id: BoardId, title: string, note: string, body: string, extra = "", ls: readonly Lv[] = [], clear = "") => {
  const f = flagOf(ls);
  return `<section class="mt-sec mt-board${f.cls}${clear ? " clear" : ""}" id="mtb-${id}" tabindex="-1">`
    + `${headHtml(id, title, note, extra, f.html, clear)}${clear ? "" : body}</section>`;
};
const many = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);
const empty = (text: string) => `<p class="fl-none">${esc(text)}</p>`;
const table = (cols: string[], rows: string[]) => `<div class="mt-scroll"><table class="mt-tbl"><thead><tr>`
  + cols.map((c) => `<th${c.startsWith(">") ? ` class="r"` : ""}>${esc(c.replace(/^>/, ""))}</th>`).join("")
  + `</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const td = (html: string, cls = "") => `<td${cls ? ` class="${cls}"` : ""}>${html}</td>`;
const readNote = (n: number | undefined) => `${plural(n ?? 0, "project")} read`;
const verbTd = (f: Finding | null) => td(f ? verbHtml(f) : "", "a");
// Narrowed to one project, a Project column would only repeat its name, so the board drops it.
const projCol = (b: Boards): string[] => b.one ? [] : ["Project"];
const projTd = (v: MaintTabView, b: Boards, root: string) => b.one ? "" : td(projHtml(root, nameOf(v, root)));
const grow = (view: "deps" | "branches", tip: string) => `<button class="xb" data-mtview="${view}" aria-label="${escAttr(tip)}" data-tip="${escAttr(tip)}">${icon("arrowUpRight", "solo")}</button>`;

const SEV_TEXT: Record<SevBucket, string> = { secret: "secret", critical: "critical", high: "high", medium: "medium", low: "low", unknown: "unknown" };
// A small project chip: its avatar and name, `n` its rows here; it narrows the tab to that project.
const tinyChip = (v: MaintTabView, root: string, key: string, n?: number) =>
  `<button class="mt-chip sm" data-mtfind="security" data-mtkey="${escAttr(key)}" data-mtroot="${escAttr(root)}"`
  + ` data-tip="${escAttr(`Only ${nameOf(v, root)}`)}"><span class="av">${faceHtml(v, root)}</span><span class="nm">${esc(nameOf(v, root))}</span>`
  + `${n === undefined ? "" : `<span class="c">${n}</span>`}</button>`;

const KIND_WORD: Record<AdvRow["kind"], string> = { dependency: "advisory", code: "code finding", config: "misconfiguration", secret: "secret" };
// `who` false: the group's head already names the one project every row is from.
function advHtml(v: MaintTabView, b: Boards, r: AdvRow, who = true): string {
  const ver = r.kind === "dependency" ? `${r.installed.join(", ") || "?"} → ${r.fixed.join(", ") || "no fix published"}` : "";
  const fix = v.dash ? advFix(r, v.dash.fixes) : null; // the dashboard's own read knows what the fix takes
  const id = r.url ? settingsHtml(r.url, r.id, false) : `<span>${esc(r.id)}</span>`;
  const chips = b.one || !who ? "" : r.projects.map((p) => tinyChip(v, p.root, `security:${r.kind}`)).join("");
  const tip = [r.summary, r.aliases.length ? `also ${r.aliases.join(", ")}` : ""].filter(Boolean).join("\n");
  const sub = [ver, fix].filter(Boolean).map((x) => `${esc(x!)} · `).join("");
  return `<div class="mt-adv"><span class="m"><span class="t" data-tip="${escAttr(tip)}"><b>${esc(r.what || r.id)}</b> ${esc(r.summary)}</span>`
    + `<span class="s mono">${sub}${id}</span></span><span class="mt-pcs">${chips}${advActHtml(v, r)}</span></div>`;
}
// A row's own verb briefs an agent on that advisory alone; hitting several projects, it asks which first.
function advActHtml(v: MaintTabView, r: AdvRow): string {
  const ps = r.projects.filter((p) => p.verb), f = ps[0]?.verb;
  if (!f) return "";
  const where = ps.length === 1 ? `in ${nameOf(v, ps[0].root)}` : `in one of the ${ps.length} projects it hits`;
  return `<button class="mt-verb" data-mtadv="${escAttr([r.id, ...r.aliases].join(" "))}" data-mtkey="${escAttr(f.key)}"`
    + ` data-mtroot="${escAttr(ps.map((p) => p.root).join("\n"))}" data-tip="${escAttr(`Brief an agent ${where} on this ${KIND_WORD[r.kind]} alone\n${AGENT_TIP}`)}">`
    + `${icon("agent")}${esc(verbText(f)[0])}${ps.length > 1 ? icon("chevronDown", "solo") : ""}</button>`;
}

// A severity is a group: its head says how many and who is hit, and folds it; red ones open on their first rows.
function sevGroupHtml(v: MaintTabView, b: Boards, g: SevGroup): string {
  const f = advFold(g, v.adv[g.bucket]), open = f.fold !== "shut", n = `${g.rows.length}${b.capped ? "+" : ""}`;
  const head = `<button class="mt-sevt" data-mtsev="${g.bucket}" data-mtkey="${open ? "shut" : "open"}" aria-expanded="${open}"`
    + ` data-tip="${open ? "Fold" : "Show"} the ${SEV_TEXT[g.bucket]} rows">${icon(open ? "chevronDown" : "chevronRight", "solo")}`
    + `<span class="mt-sevl ${LEVEL_CLS[g.level]}">${esc(SEV_TEXT[g.bucket])}</span><b class="${LEVEL_CLS[g.level]}">${n}</b></button>`;
  const who = b.one ? "" : `<span class="mt-pcs">${g.projects.slice(0, SHOWN).map((p) => tinyChip(v, p.root, `security:${g.rows.find((r) => r.projects.some((x) => x.root === p.root))?.kind ?? "dependency"}`, p.n)).join("")}`
    + `${g.projects.length > SHOWN ? `<span class="dim">+${g.projects.length - SHOWN}</span>` : ""}</span>`;
  const foot = f.more ? `<button class="mt-more" data-mtsev="${g.bucket}" data-mtkey="all">Show ${f.more} more</button>`
    : f.fold === "all" && g.rows.length > ADV_PEEK ? `<button class="mt-more" data-mtsev="${g.bucket}" data-mtkey="open">Show fewer</button>` : "";
  return `<div class="mt-sevg ${LEVEL_CLS[g.level]}${open ? " open" : ""}"><div class="mt-sevh">${head}${who}</div>`
    + (open ? `<div class="mt-advs">${f.shown.map((r) => advHtml(v, b, r, g.projects.length > 1)).join("")}</div>${foot}` : "") + `</div>`;
}

// A brief is per project and kind, so its verb sits once above the groups rather than on every row.
function advVerbsHtml(v: MaintTabView, b: Boards): string {
  const vs = advVerbs(b.adv);
  if (!vs.length) return "";
  return `<div class="mt-advbar"><span class="k">All in one brief</span>` + vs.map((f) => {
    const kind = b.adv.find((r) => r.projects.some((p) => p.verb?.key === f.key))?.kind ?? "dependency";
    const word = `${verbText(f)[0]} all`;
    return verbHtml(f, `${nameOf(v, f.root)}: ${f.text}, one brief for every ${KIND_WORD[kind]} there`, b.one ? word : `${word} · ${nameOf(v, f.root)}`);
  }).join("") + `</div>`;
}

const DEPS_TIP = "Every advisory, update pull request and out-of-date package";
function securityHtml(v: MaintTabView, b: Boards): string {
  const all = b.adv.length;
  const rows = advVerbsHtml(v, b) + b.groups.map((g) => sevGroupHtml(v, b, g)).join("");
  // The overlay's ⤢ sits once, on the first board drawn; with none, Packages is drawn to carry it.
  const door = v.dash?.deps ? grow("deps", DEPS_TIP) : "", hasAdv = !!(b.advRead || all), hasPrs = !!(b.prs.length || b.read.deps);
  const advLv = b.groups.flatMap((g) => many(g.rows.length, g.level));
  const adv = hasAdv ? board("advisories", "Advisories and findings", `by severity · ${readNote(b.advRead)}`, rows, door, advLv,
    all ? "" : "none open") : "";
  const prs = b.prs.length ? table([...projCol(b), "Bot", ">Open", ">Green", ">Red", ">Oldest", ""], b.prs.map((r) => `<tr>${projTd(v, b, r.root)}`
    + td(esc(r.bot), "mono") + td(num(r.open, r.level === "warn" && !r.red ? "warn" : "info", "", ["update-prs", "open", r.root]) + (r.capped ? "+" : ""), "r")
    + td(num(r.green, "info", "checks pass and not a draft", ["update-prs", "green", r.root]), "r")
    + td(num(r.red, "warn", "update pull requests whose checks fail", ["update-prs", "red", r.root]), "r")
    + td(ageOf(r.oldest), "r mono") + verbTd(r.verb) + `</tr>`))
    : empty("No open update pull request.");
  const out = v.dash?.outdated, first = !hasAdv && !hasPrs;
  const kv = out ? `<div class="mt-kv"><span>Out of date</span><span class="mono">${esc(out)}</span></div>` : "";
  const pkgs = b.pkgRead || out || (door && first) ? board("packages", "Packages",
    b.pkgRead ? `majors behind each registry's newest · ${readNote(b.pkgRead)}` : "this project's package manager",
    b.pkgRead ? pkgsHtml(v, b) + kv : kv || empty("Every advisory and update pull request the dependency read found opens from this board's arrow."),
    first ? door : "") : "";
  const eol = b.eol.length ? board("runtimes", "Runtime end-of-life",
    `as each project declares it · ${readNote(new Set(b.eol.map((r) => r.root)).size)}`, eolHtml(v, b), "", b.eol.map((r) => r.level)) : "";
  const sweep = v.sweep ? sweepHtml(v, b, v.sweep) : "";
  const prsLv = b.prs.map((r) => worse(r.level, r.red ? "warn" : null));
  return adv + sweep + eol + (hasPrs ? board("update-prs", "Update pull requests", readNote(b.read.deps), prs, hasAdv ? "" : door, prsLv,
    b.prs.length ? "" : "none open") : "") + pkgs;
}

const kindHtml = (dev: boolean | null) => dev === false ? "shipped" : dev ? "dev" : `<span class="dim" data-tip="nothing read says whether it ships">?</span>`;
const notPlaced = (ps: readonly PkgState[]) => ps.map((p) => `${p.name} (${unplacedWhy(p)})`);
// Across projects a row per project, ordered by majors behind, a sum that says when it is a floor;
// narrowed to one, a row per package with its registry page. Behind opens where <pm> outdated is asked.
function pkgsHtml(v: MaintTabView, b: Boards): string {
  if (b.one) {
    const r = b.pkgs[0];
    if (!r) return "";
    let verb = r.verb; // once, on the first row, as one project's CI board carries its Fix
    const rows = r.behind.map((p) => {
      const mine = verb;
      verb = null;
      return `<tr>${projTd(v, b, r.root)}` + td(esc(p.name), "mono") + td(esc(p.installed.join(", ")), "mono")
        + td(doorHtml(esc(p.latest ?? ""), "mt-n", ["packages", "latest", r.root], p.url), "r mono")
        + td(`<span class="mt-n l-info">${esc(majorsText(p).replace(/ majors?$/, ""))}</span>`, "r") + td(kindHtml(p.dev)) + verbTd(mine) + `</tr>`;
    });
    const said = [`${plural(r.current, "package")} at their newest major`, ...(r.unplaced.length ? [`not placed: ${notPlaced(r.unplaced).join(", ")}`] : []),
      ...r.gaps, ...(r.capped ? ["more were not asked: a read stops at its cap"] : [])].join(" · ");
    const none = r.floor ? "None of those it could place is a major behind." : "No direct dependency is a major behind.";
    return (rows.length ? table([...projCol(b), "Package", "Installed", ">Latest", ">Majors", "Kind", ""], rows) : empty(none))
      + `<p class="fl-none">${esc(said)}</p>`;
  }
  return table([...projCol(b), ">Behind", ">Majors", "Most behind", ">Unplaced", "Effort", ""], b.pkgs.map((r) => {
    const h = r.behind[0], why = [r.unplaced.length && `${r.unplaced.length} not placed`, r.capped && "a list cut at its cap",
      ...r.gaps, r.behind.some((p) => p.floor) && "a leap from 0.x"].filter(Boolean).join(", "), floor = r.floor ? `; a floor: ${why}` : "";
    const unplaced = r.unplaced.length ? `<span class="mt-n l-muted" data-tip="${escAttr(notPlaced(r.unplaced).join("\n"))}">${r.unplaced.length}</span>` : DOT;
    // A zero only where everything was placed: below a floor it is an unknown, never the grey dot.
    const unknown = `<span class="dim" data-tip="${escAttr(`nothing behind among those it could place; a floor: ${why}`)}">?</span>`;
    return `<tr>${projTd(v, b, r.root)}`
      + td(r.floor && !r.behind.length ? unknown
        : num(r.behind.length, "info", peekNames(r.behind.map((p) => p.name)), ["packages", "behind", r.root]) + (r.partial && r.behind.length ? "+" : ""), "r")
      + td(r.majors ? `<span class="mt-n l-info">${r.majors}${r.floor ? "+" : ""}</span>` : r.floor ? unknown : DOT, "r")
      + td(h ? esc(`${h.name} ${h.from} → ${h.latest}`) : DASH, "mono") + td(unplaced, "r")
      + td(`<span class="mt-barc" data-tip="${escAttr(`majors behind, summed over its direct dependencies${floor}`)}">${barHtml(r.ratio, r.level)}</span>`)
      + verbTd(r.verb) + `</tr>`;
  }));
}

// One row per runtime cycle a project declares; its end opens the page that dates it, muted unless it needs you.
function eolHtml(v: MaintTabView, b: Boards): string {
  return table([...projCol(b), "Runtime", "Declared", ">Ends", "From", ""], b.eol.map((r) => {
    const on = typeof r.eol === "number" ? `${(r.left ?? 0) <= 0 ? "ended" : "ends"} ${fmtDay(r.eol * 1000)}`
      : r.eol === true ? "ended, no date listed" : r.eol === false ? "no end date listed" : "";
    const tip = [on, r.latest && `latest in this cycle ${r.latest}`, r.newest && `newest cycle ${r.newest}`].filter(Boolean).join("\n");
    const declared = [...new Set(r.decls.map((d) => d.declared))].join(", ");
    return `<tr>${projTd(v, b, r.root)}` + td(esc(rtName(r)), "mono")
      + td(esc(declared), "mono") + td(doorHtml(esc(r.text), `mt-n ${LEVEL_CLS[r.level]}`, ["runtimes", "ends", r.root], r.url, tip), "r")
      + td(`<span class="dim">${esc(r.decls.map((d) => d.file).join(", "))}</span>`, "mono") + verbTd(r.verb) + `</tr>`;
  }));
}

const FLOW_TEXT: Partial<Record<FlowRow["status"], string>> = { skip: "skipped" };
// Only a pass or a skip reads as fine; a cancelled, running or unknown run is unverified, so muted.
const flowCls = (w: FlowRow) => w.red !== null ? "l-bad" : w.status === "pass" || w.status === "skip" ? "l-ok" : "l-muted";
// One project's CI is its workflows, each with its own strip; the Fix covers every red one, so it sits once.
function flowsHtml(r: CiBoardRow): string {
  let verb = r.verb;
  return r.flows.map((w) => {
    const ago = w.at ? relTime(w.at * 1000) : "", mine = w.red !== null ? verb : null;
    if (mine) verb = null;
    const text = w.red !== null ? esc(`failing ${w.red}`.trim())
      : w.status === "pass" ? icon("check", ago ? "" : "solo") + esc(ago) : esc(`${FLOW_TEXT[w.status] ?? w.status} ${ago}`.trim());
    return `<div class="mt-ci wf"><span class="wn">${esc(w.workflow)}</span>`
      + `<span class="mt-v ${flowCls(w)}">${text}</span><span class="w mono"></span>${runsHtml(w.runs, r.root)}`
      + `<span class="a">${mine ? verbHtml(mine) : ""}</span></div>`;
  }).join("");
}

// A job, never a test: the step is the finest grain read, and its last log names the test.
function flakyHtml(v: MaintTabView, b: Boards): string {
  return table([...projCol(b), ">Flaked", "Job", "Workflow", "Fails at", ">Last", ""], b.flaky.rows.map((r) => `<tr>${projTd(v, b, r.root)}`
    + td(num(r.passed, r.level, `passed on re-run ${r.passed} of ${r.reruns} times`) + (r.capped ? "+" : "")
      + `<span class="dim"> of ${r.reruns}</span>`, "r")
    + td(esc(r.job), "mono") + td(`<span class="dim">${esc(r.workflow)}</span>`)
    + td(r.steps.length ? `<span class="dim">${esc(r.steps.join(", "))}</span>` : DASH)
    + td(r.last === null ? DASH : doorHtml(esc(span(r.last)), "mono dim", ["flaky", "last", r.root], r.url, "the newest failed attempt's log"), "r")
    + verbTd(r.verb) + `</tr>`));
}

// A count is a door to the commits it lacks, and one nobody counted is a `?`, never the dot.
function behindHtml(r: DeployRow): string {
  if (r.behind === null) {
    const why = !r.sha ? "nothing live was found" : r.trunk ? `not counted: this clone lacks ${r.sha.slice(0, 7)}; a fetch may bring it` : "not counted: no trunk is known. Coverage says how to set one";
    return `<span class="dim" data-tip="${escAttr(why)}">?</span>`;
  }
  const lag = r.idle ? "muted" : r.lag;
  return num(r.behind, lag, `commits on ${r.trunk ?? "the trunk"} not live`, ["deployments", "behind", r.root])
    + (r.behindAge === null ? "" : `<span class="dim"> · ${esc(span(r.behindAge))}</span>`)
    + (r.ahead ? ` <span class="mt-n ${LEVEL_CLS[lag]}" data-tip="commits live that the trunk lacks">+${r.ahead}</span>` : "");
}
function deploysHtml(v: MaintTabView, b: Boards): string {
  // The count is against each row's trunk, and a project's trunk need not be main.
  const trunks = new Set(b.deploys.flatMap((r) => r.trunk ? [r.trunk] : []));
  const behind = trunks.size === 1 ? `Behind ${[...trunks][0]}` : "Behind trunk";
  return table([...projCol(b), "Env", "Live", `>${behind}`, ">When", ""], b.deploys.map((r) => {
    const tip = [r.sha, r.branch && `from ${r.branch}`].filter(Boolean).join("\n");
    const live = r.live ? `<span data-tip="${escAttr(tip)}">${esc(r.live)}</span>` : DASH;
    const last = r.last ? ` ${doorHtml(esc(r.last.text), `mt-v ${LEVEL_CLS[r.last.level]}`, ["deployments", "log", r.root], r.last.url)}` : "";
    return `<tr>${projTd(v, b, r.root)}` + td(doorHtml(esc(r.env), r.idle ? "dim" : "", ["deployments", "site", r.root], r.url, r.idle ? r.text : ""))
      + td(live, "mono") + td(behindHtml(r), "r mono") + td(ageOf(r.age) + last, "r mono")
      + td(r.verbs.map((f) => verbHtml(f)).join(""), "a") + `</tr>`;
  }));
}
function deployNote(b: Boards): string {
  const trunks = [...new Set(b.deploys.flatMap((r) => r.trunk ? [r.trunk] : []))];
  const on = trunks.length === 1 ? `against ${trunks[0]}` : trunks.length ? "against each project's trunk" : "";
  return [on, readNote(b.deployRead), b.deployHidden ? `${plural(b.deployHidden, "preview environment")} not shown` : "", b.deployCut ? "more may exist than are listed" : ""].filter(Boolean).join(" · ");
}

const untagged = (b: Boards, r: RelRow) => {
  const on = `no release tag on ${r.trunk ?? "the trunk"}`;
  return `<span class="dim" data-tip="${escAttr(on)}">${esc(b.one ? on : "never tagged")}</span>`;
};
function deliveryHtml(v: MaintTabView, b: Boards): string {
  const ci = b.ci.map((r) => b.one && r.flows.length ? flowsHtml(r)
    : `<div class="mt-ci">${b.one ? `<span class="wn">${esc(r.branch ?? "")}</span>` : projHtml(r.root, nameOf(v, r.root))}`
    + `<span class="mt-v ${LEVEL_CLS[r.level]}">${r.level === "ok" && !r.text ? DOT : esc(r.text)}</span>`
    + `<span class="w mono">${esc(r.why)}</span>${runsHtml(r.runs, r.root)}<span class="a">${r.verb ? verbHtml(r.verb) : ""}</span></div>`).join("");
  const on = b.one && b.ci[0]?.branch ? `on ${b.ci[0].branch} · ` : "";
  const rel = table([...projCol(b), "Last tag", "Unreleased", ">Oldest", "Published", ">Changelog", ""], b.releases.map((r) => {
    const tag = !r.tagRead ? DASH : r.tag ? `${esc(r.tag)}${r.tagAge !== null ? ` <span class="dim">· ${esc(span(r.tagAge))}</span>` : ""}` : untagged(b, r);
    const asOf = r.fetched === null ? "" : ` data-tip="${escAttr(`as of the last fetch, ${span(r.fetched)} ago`)}"`;
    const pub = !r.published ? DASH : r.published.tag
      ? `${esc(r.published.tag)}${r.published.age !== null ? ` <span class="dim">· ${esc(span(r.published.age))}</span>` : ""}` : `<span class="dim">none</span>`;
    return `<tr>${projTd(v, b, r.root)}` + td(tag, "mono")
      + td(r.tag ? `<span class="mt-barc"${asOf}>${barHtml(r.ratio, r.level)}${num(r.since, r.level === "warn" ? "warn" : "info",
        `commits on ${r.trunk ?? "the trunk"} since ${r.tag}`, ["releases", "since", r.root])}</span>` : DASH)
      + td(ageOf(r.oldest), "r mono") + td(pub, "mono")
      + td(r.changelog === null ? DASH : num(r.changelog, "info", "entries under Unreleased in CHANGELOG.md"), "r") + verbTd(r.verb) + `</tr>`;
  }));
  const fl = b.flaky, part = fl.short ? " · a busy project's window is shorter" : fl.cut ? " · part of it was not read" : "";
  return (b.ci.length ? board("ci", "CI on the default branch", `${on}last ${CI_RUNS} runs · ${readNote(b.read.ci)}`, `<div class="mt-cis">${ci}</div>`, "",
    b.ci.map((r) => r.level)) : "")
    + (fl.read ? board("flaky", "Flaky jobs", `${fl.days} days · failed, then passed on a re-run of the same commit · ${fl.reran}${fl.cut ? "+" : ""} of ${fl.runs} runs re-run${part} · ${readNote(fl.read)}`,
      flakyHtml(v, b), "", fl.rows.map((r) => r.level), fl.rows.length ? "" : fl.clear) : "")
    + (b.deploys.length ? board("deployments", "Deployments", deployNote(b), deploysHtml(v, b), "", b.deploys.map((r) => worse(r.idle ? null : r.lag, r.last?.level))) : "")
    + (b.releases.length ? board("releases", "Releases", `since the last tag · ${readNote(b.read.release)}`, rel, "", b.releases.map((r) => r.level)) : "");
}

function codeHtml(v: MaintTabView, b: Boards): string {
  if (!b.hygiene.length) return "";
  const rows = b.hygiene.map((r) => {
    const at = (col: BoardCol<"hygiene">): DoorAt => ["hygiene", col, r.root];
    return `<tr>${projTd(v, b, r.root)}`
      + td(countHtml(r.unpushed, "commits on no remote", at("unpushed"), "no remote, so what is unpushed is unknown"), "r")
      + td(countHtml(r.localOnly, "branches only on this machine", at("localOnly")), "r")
      + td(countHtml(r.merged, `merged into ${r.trunk ?? "the trunk"}`, at("merged"), r.trunk
        ? "the protect list in .episko/episko.toml is unreadable, so merged branches were not read" : "no trunk, so nothing counts as merged"), "r")
      + td(countHtml(r.gone, "remote branch deleted", at("gone")), "r")
      + td(countHtml(r.stale, `branches only here, untouched ${r.staleDays}d+`, at("stale")), "r")
      + td(countHtml(r.idle, `worktrees idle ${r.staleDays}d+`, at("idle")), "r")
      + td(r.fetched.age === null ? DASH : doorHtml(esc(span(r.fetched.age)), `mt-n ${LEVEL_CLS[r.fetched.level]}`, at("fetched"), r.fetched.age,
        `last fetched ${span(r.fetched.age)} ago`), "r mono")
      + td(r.verbs.map((f) => verbHtml(f)).join(""), "a") + `</tr>`;
  });
  const against = b.one && b.hygiene[0].trunk ? `against ${b.hygiene[0].trunk} · ` : "";
  const lv = b.hygiene.map((r) => worse(...[r.unpushed, r.localOnly, r.merged, r.gone, r.stale, r.idle, r.fetched].map((c) => c.level)));
  return board("hygiene", "Git hygiene", `${against}as of each repo's last fetch · ${readNote(b.read.git)}`,
    table([...projCol(b), ">Unpushed", ">Only here", ">Merged", ">Gone", ">Untouched", ">Idle worktrees", ">Fetched", ""], rows),
    v.dash ? grow("branches", "Open Branches, where merged branches are swept") : "", lv);
}

function workHtml(v: MaintTabView, b: Boards): string {
  if (!b.work.length) return "";
  const rows = b.work.map((r) => {
    // A forge whose threads the Work view cannot list keeps plain numbers: a door to an empty list is none.
    const at = (col: BoardCol<"work">): DoorAt | undefined => r.queue ? ["work", col, r.root] : undefined;
    return `<tr>${projTd(v, b, r.root)}`
      + td(r.review === null ? `<span class="dim" data-tip="the review search failed">?</span>`
        : r.reviewPartial ? doorHtml(`${r.review}+`, `mt-n${r.review ? ` ${LEVEL_CLS.warn}` : ""}`, at("review"), r.review,
          "a review search failed, so there may be more")
        : num(r.review, "warn", "reviews requested of you", at("review")), "r")
      + td(`<span class="mt-barc">${barHtml(r.issuesRatio, "info")}${num(r.issues, "info", "open issues", at("issues"))}</span>`)
      + td(`<span class="mt-barc">${barHtml(r.prsRatio, "info")}${num(r.prs, "info", "open pull requests", at("prs"))}</span>`)
      + verbTd(r.verbs[0] ?? null) + `</tr>`;
  });
  return board("work", "Open work", `reviews waiting on you first · ${readNote(b.read.work)}`,
    table([...projCol(b), ">Review requested", "Issues", "Pull requests", ""], rows), "", b.work.map((r) => r.review ? "warn" : null));
}

// ---------- the Hosts board: a card per [deploy] host, each with its own verbs ----------

const unknownHtml = (tip: string) => `<span class="dim" data-tip="${escAttr(tip)}">?</span>`;
const vitalHtml = (k: string, v: string) => `<div class="hv"><span class="k">${esc(k)}</span><span class="v">${v}</span></div>`;

// A host's numbers have no view to open (DOORS.hosts); only red and amber are coloured, a zero is the dot, an unknown a ?.
function vitalsHtml(r: HostBoardRow, h: HostFacts, s: HostState): string {
  const root = r.projects[0] ?? "", gaps = r.gaps.join("\n");
  const part = (col: BoardCol<"hosts">, text: string, level: Level, tip = "") =>
    doorHtml(esc(text), `mt-n${level === "bad" || level === "warn" ? ` ${LEVEL_CLS[level]}` : ""}`, ["hosts", col, root], null, tip);
  const diskOf = (d: HostDisk) => part("disk", `${d.mount} ${d.pct}%`, d.level, `${d.free} free`);
  const [top, ...rest] = s.disks, other = [...rest].sort((a, b) => b.pct - a.pct)[0];
  const disk = top ? `<span class="mt-barc">${barHtml(top.pct / 100, top.level)}${diskOf(top)}</span>${other ? diskOf(other) : ""}` : unknownHtml(gaps || "No disk was read");
  const names = [h.pm ?? "", h.packages.length ? peekNames(h.packages, 6, h.updates ?? 0) : "", h.security === null ? "this package manager does not tell security updates apart" : ""];
  const count = s.pending ? part("updates", s.pending.text, s.pending.level, names.filter(Boolean).join("\n")) : DOT;
  const lists = s.lists ? part("updates", `lists ${span(s.lists.age)} old`, s.lists.level, "When this host last refreshed its package lists") : "";
  const updates = h.updates === null ? unknownHtml(gaps || "No package manager was read") : count + lists;
  const reboot = h.reboot === null ? unknownHtml(`Nothing on ${r.host} says whether it needs a reboot`)
    : h.reboot ? part("reboot", "required", s.reboot.level, h.rebootWhy.join("\n")) : DOT;
  const chips = s.failing.map((f) => `<span class="mt-n mt-hchip ${LEVEL_CLS[f.level]}" data-tip="${escAttr(f.tip)}">${esc(f.text)}</span>`).join("");
  const cut = s.containers.level === "muted" ? unknownHtml(s.tip.join("\n")) : "";
  const boxes = !h.containers ? unknownHtml(gaps || "Containers were not read")
    : !h.containers.length && !chips && !cut ? DOT : part("containers", `${s.running} up`, "muted") + cut + chips;
  const load = s.perCpu === null ? unknownHtml(gaps || "Load was not read") : part("load", `${s.perCpu.toFixed(1)}/cpu`, s.load.level, `15-minute load ${h.load?.[2]} on ${plural(h.cpus ?? 0, "CPU")}`);
  const up = h.uptime === null ? unknownHtml(gaps || "Uptime was not read") : part("uptime", upSpan(h.uptime), "muted");
  return [["Disk", disk], ["Updates", updates], ["Reboot", reboot], ["Containers", boxes], ["Load", load], ["Up", up]].map(([k, x]) => vitalHtml(k, x)).join("");
}

function hostCardHtml(v: MaintTabView, b: Boards, r: HostBoardRow): string {
  const s = r.state, root = r.projects[0] ?? "";
  const runs = b.one ? "" : `<div class="hl">runs ${r.projects.map((p) => projHtml(p, nameOf(v, p))).join(", ")}</div>`;
  const word = !r.allowed ? "not allowed on this machine" : s ? s.text : r.checking ? "checking…" : r.why ?? "not checked";
  const level = r.allowed && s ? s.level : "muted";
  const tip = [...(s?.tip ?? []), ...r.gaps].join("\n");
  const head = `<div class="hh"><span class="hn mono"${tip ? ` data-tip="${escAttr(tip)}"` : ""}>${esc(r.host)}</span>`
    + `<span class="mt-v ${LEVEL_CLS[level]}">${level === "ok" && !word ? `<i class="mt-dot" aria-label="healthy"></i>` : esc(word)}</span></div>`;
  const check = r.checking ? `<span class="fl-when mono">checking…</span>` : !r.sources.length ? ""
    : `<button class="mt-verb" data-mthost="check" data-mtkey="${escAttr(r.host)}" data-tip="${escAttr(prodTip(r.sources, [r.host]))}">Check</button>`;
  const acts = !r.allowed ? allowHtml(r.host)
    : check + sshHtml(r.host, root) + (r.verbs[0] ? verbHtml(r.verbs[0], `Everything ${nameOf(v, r.verbs[0].root)}'s read of this host found, in one brief`, "Brief") : "") + allowHtml(r.host, false);
  const when = r.at ? `checked ${relTime(r.at * 1000)}` : "";
  return `<article class="mt-hostcard">${head}${runs}${s && r.facts ? vitalsHtml(r, r.facts, s) : ""}`
    + `<div class="hfoot"><span class="mt-note mono">${esc(when)}</span>${acts}</div></article>`;
}

function hostBoardHtml(v: MaintTabView, b: Boards): string {
  return b.hosts.length ? board("hosts", "Hosts", "as last checked · nothing connects until you ask",
    `<div class="mt-hostgrid">${b.hosts.map((r) => hostCardHtml(v, b, r)).join("")}</div>`, "", b.hosts.map((r) => r.allowed ? r.state?.level : null)) : "";
}

// One card per project: the preview its page names, else its own avatar on its colour, and each address under it.
function addressCardHtml(v: MaintTabView, b: Boards, root: string, rows: readonly ProbeBoardRow[]): string {
  const shot = rows.find((r) => r.thumb && v.thumbs[r.thumb]), face = v.faces[root], name = nameOf(v, root);
  const pic = shot ? `<img src="${escAttr(v.thumbs[shot.thumb!])}" alt="" />`
    : face?.icon ? `<img class="ic" src="${escAttr(face.icon)}" alt="" />` : `<b>${esc(name.slice(0, 1))}</b>`;
  const site = shot ?? rows[0];
  const tip = shot ? `Open ${site.url}\nThe preview image the page names` : `Open ${site.url}\nThe page names no preview image, so this is the project's own icon`;
  const thumb = `<button class="mt-thumb${shot ? "" : " face"}" style="--acc:${escAttr(face?.accent ?? "var(--muted-2)")}" data-mturl="${escAttr(site.url)}" data-tip="${escAttr(tip)}">${pic}</button>`;
  const lines = rows.map((r) => `<div class="al" data-tip="${escAttr([r.url, r.err].filter(Boolean).join("\n"))}">`
    + `<span class="an mono">${esc(r.name)}</span>${doorHtml(esc(r.url), "au mono dim", ["addresses", "address", r.root], r.url)}`
    + `<span class="mt-n mono ${LEVEL_CLS[r.level]}">${esc(r.code === null ? "no answer" : String(r.code))}</span>`
    + `<span class="mono dim">${r.ms === null ? DASH : esc(`${r.ms}ms`)}</span>`
    + `<span class="mono">${r.cert ? `<span class="mt-n ${LEVEL_CLS[r.certLevel]}">${esc(r.cert)}</span>` : DASH}</span>`
    + `<span class="ax">${r.verb ? verbHtml(r.verb) : ""}</span></div>`).join("");
  const head = b.one ? "" : `<div class="hh">${projHtml(root, name)}</div>`;
  return `<article class="mt-addrcard">${thumb}<div class="ab">${head}${lines}</div></article>`;
}

function addressBoardHtml(v: MaintTabView, b: Boards): string {
  if (!b.probes.length) {
    return b.unchecked ? board("addresses", "Addresses", "from [deploy]", empty("Not checked yet: nothing connects until you ask.")
      + `<p class="fl-none">${prodHtml(v.prod, v.filter?.root)}</p>`) : "";
  }
  // probeBoard's order, worst first, kept per project: the first row of a root places its card.
  const by = new Map<string, ProbeBoardRow[]>();
  for (const r of b.probes) by.set(r.root, [...by.get(r.root) ?? [], r]);
  return board("addresses", "Addresses", `as last checked · ${readNote(by.size)}`,
    `<div class="mt-addrgrid">${[...by].map(([root, rows]) => addressCardHtml(v, b, root, rows)).join("")}</div>`, "", b.probes.map((r) => worse(r.level, r.certLevel)));
}

// One row per registered domain, as each registry last said; its registrar opens the page a renewal is paid on.
function domainBoardHtml(v: MaintTabView, b: Boards): string {
  if (!b.domains.length) return "";
  const rows = b.domains.map((r) => {
    const tip = [r.expires !== null ? `expires ${fmtDay(r.expires * 1000)}` : "the registry publishes no expiry", r.status.join(", ")].filter(Boolean).join("\n");
    return `<tr>${projTd(v, b, r.root)}` + td(esc(r.domain), "mono") + td(`<span class="dim">${esc(r.names.join(", "))}</span>`, "mono")
      + td(`<span class="mt-n ${LEVEL_CLS[r.level]}" data-tip="${escAttr(tip)}">${esc(r.text)}</span>`, "r")
      + td(doorHtml(esc(r.registrar ?? "?"), "dim", ["domains", "registrar", r.root], r.registrar ? r.url : null)) + verbTd(r.verb) + `</tr>`;
  });
  return board("domains", "Domains", `as each registry last said · ${readNote(new Set(b.domains.map((r) => r.root)).size)}`,
    table([...projCol(b), "Domain", "Behind", ">Expires", "Registrar", ""], rows), "", b.domains.map((r) => r.level));
}

// ---------- the Errors board: each linked tracker as last asked, the new and returning first ----------

const ERR_CHIP: Record<NonNullable<ErrIssueRow["why"]>, string> = { new: "new", regressed: "back", escalating: "rising" };
// Coloured only while the row needs someone: below `new_errors` a new issue is a fact, not a call.
const chipHtml = (i: ErrIssueRow, loud: Level) => i.why
  ? `<span class="mt-n mt-errchip ${LEVEL_CLS[loud === "info" ? "info" : i.bad ? "bad" : "warn"]}" data-tip="${escAttr(i.why === "new" ? "first seen since the newest release" : i.why === "regressed" ? "back after it was resolved" : "rising sharply")}">${ERR_CHIP[i.why]}</span>` : "";
const issueTip = (i: ErrIssueRow) => [i.title, i.culprit ?? "", `level ${i.rawLevel || i.level}${i.unhandled ? ", unhandled" : ""}`].filter(Boolean).join("\n");
// An issue's id opens its own page; its counts are the read's window, its first sighting the issue's own.
function issuesHtml(b: Boards, r: ErrRow, loud: Level): string {
  const hot = (i: ErrIssueRow) => loud !== "info" && i.bad;
  const rows = r.issues.map((i) => `<tr>` + td(doorHtml(esc(i.shortId), "mt-n", ["errors", "issue", r.root], i.url, issueTip(i)), "mono")
    + td(`<span class="dim" data-tip="${escAttr(issueTip(i))}">${esc(i.title)}</span>`, "u")
    + td(`<span class="mt-n${hot(i) && i.level === "fatal" ? ` ${LEVEL_CLS.bad}` : ""}">${esc(i.rawLevel || i.level)}</span>`, "mono")
    + td(`<span class="mt-n">${i.events}</span>`, "r") + td(`<span class="mt-n${hot(i) && i.level !== "fatal" ? ` ${LEVEL_CLS.bad}` : ""}">${i.users}</span>`, "r")
    + td(ageOf(i.age), "r mono") + td(chipHtml(i, loud), "a") + `</tr>`);
  const w = `${r.windowDays}d`, more = r.more + (r.floor ? "+" : "");
  const rest = r.more || r.floor ? `<p class="fl-none">${r.cut ? "The tracker's newest first seen were read, so there are more. "
    : r.floor && !r.cut ? "Kept from an earlier check: every issue that needs someone and the newest of the rest. " : ""}`
    + (r.more ? doorHtml(esc(`${more} more`), "aslink", ["errors", "unresolved", r.root], r.url, "Every unresolved issue, in the tracker") : "") + `</p>` : "";
  return r.issues.length ? table([...projCol(b), "Issue", "Title", "Level", `>Events in ${w}`, `>Users in ${w}`, ">First seen", ""], rows) + rest : "";
}
const loudOf = (r: ErrRow): Level => r.level === "bad" || r.level === "warn" ? r.level : "info";
function errorBoardHtml(v: MaintTabView, b: Boards): string {
  if (!b.errors.length) return "";
  const rows = b.errors.map((r) => {
    // A count that is a floor opens the stream, never the one issue the read happened to hold.
    const loud = loudOf(r), n = r.needy.length, one = n === 1 && !r.cut ? r.needy[0] : null, x = r.needy[0];
    const tip = r.tip.join("\n"), said = [`${n}${r.cut ? "+" : ""} ${r.word}`, ...r.needy.slice(0, 3).map((y) => `${y.shortId}: ${y.title}`)].join("\n");
    const linked = `${r.project}${r.environment ? ` · ${r.environment}` : ""}`;
    // Silence is not health: a tracker no event reached in the window has no zero to draw as the dot.
    const silent = r.level === "muted" ? `<span class="dim" data-tip="${escAttr(tip)}">${esc(r.text)}</span>` : "";
    const unresolved = r.unresolved ? doorHtml(`${r.unresolved}${r.floor ? "+" : ""}`, `mt-n ${LEVEL_CLS.info}`, ["errors", "unresolved", r.root], r.url,
      `unresolved, seen in ${r.windowDays} days`) : silent || DOT;
    const needy = n ? doorHtml(`${n}${r.cut ? "+" : ""}`, `mt-n ${LEVEL_CLS[loud]}`, ["errors", "needy", r.root], one?.url ?? r.url, said) : silent ? DASH : DOT;
    const rel = r.release ? `<span data-tip="${escAttr(r.release.version)}">${esc(relName(r.release.version))}</span> <span class="dim">${ageOf(r.releaseAge)}</span>`
      : `<span class="dim" data-tip="${escAttr("No dated release, so new is the tracker's own word: first seen in the last 7 days")}">none dated</span>`;
    const worst = x ? doorHtml(esc(x.shortId), `mt-n ${LEVEL_CLS[loud]}`, ["errors", "issue", r.root], x.url, `${x.title}${x.culprit ? `\n${x.culprit}` : ""}`) : DASH;
    return `<tr data-tip="${escAttr(tip)}">${projTd(v, b, r.root)}` + td(esc(linked), "mono u") + td(unresolved, "r") + td(needy, "r")
      + td(rel, "mono") + td(worst, "mono") + verbTd(r.verb) + `</tr>`;
  });
  const one = b.one ? b.errors.map((r) => issuesHtml(b, r, loudOf(r))).join("") : "";
  return board("errors", "Errors", `as last checked · nothing connects until you ask · ${readNote(new Set(b.errors.map((r) => r.root)).size)}`,
    table([...projCol(b), "Linked", ">Unresolved", ">New or back", "Release", "Worst", ""], rows) + one, "", b.errors.map((r) => r.level));
}

// A project whose [deploy] names nothing is invisible to Check prod, so it is named here with the door that fills it in.
function nowhereHtml(v: MaintTabView, b: Boards): string {
  const busy = new Set([...v.where.reading, ...v.where.queued, ...v.where.answering]);
  const inView = (r: string) => r in v.names && (!v.filter || v.filter.root === r);
  const shown = [...new Set([...b.nowhere, ...[...busy].filter(inView)])];
  if (!shown.length) return "";
  const idle = shown.filter((r) => !busy.has(r));
  const chips = shown.map((r) => {
    const st = v.where.reading.includes(r) ? "reading…" : v.where.answering.includes(r) ? "your answer" : v.where.queued.includes(r) ? "waiting" : "";
    return projChip(v, r, ` data-mtproj="${escAttr(r)}" data-mtname="${escAttr(nameOf(v, r))}"`, `Open ${nameOf(v, r)}`, st ? `<span class="st">${st}</span>` : "");
  }).join("");
  const tip = "Episko's model reads each project's deploy scripts, compose files and CI in the background, read-only, two at a time, and proposes"
    + " [deploy]: its addresses, ssh host and error tracker. Each answer asks before it writes. One agent run per project, so it costs tokens";
  const go = idle.length ? `<button class="mt-verb" data-mtwhere="go" data-mtroot="${escAttr(idle.join("\n"))}" data-tip="${escAttr(tip)}">${icon("sparkle")}`
    + `${esc(idle.length === 1 ? "Find where it runs" : `Find where these ${idle.length} run`)}</button>` : "";
  const live = v.where.reading.length + v.where.queued.length;
  const status = [v.where.reading.length ? `${v.where.reading.length} reading` : "", v.where.queued.length ? `${v.where.queued.length} waiting` : "",
    v.where.answering.length ? `${v.where.answering.length} to answer` : ""].filter(Boolean).join(", ");
  const stop = (status ? `<span class="fl-when mono">${esc(status)}</span>` : "")
    + (live ? `<button class="aslink" data-mtwhere="stop" data-tip="Stop every read of where a project runs; nothing is written">Stop</button>` : "");
  const said = b.nowhere.length === 1 ? "1 project names nowhere it runs" : `${b.nowhere.length} projects name nowhere they run`;
  return `<section class="mt-sec mt-nowhere"><p>${esc(b.nowhere.length ? said : "Finding where they run")}`
    + `<span class="dim">: without a [deploy] table Check prod has nothing to ask of ${b.nowhere.length === 1 ? "it" : "them"}.</span></p>`
    + `<div class="mt-nwchips">${chips}</div><div class="mt-nwacts">${go}${stop}</div></section>`;
}

function serversHtml(v: MaintTabView, b: Boards): string {
  return nowhereHtml(v, b) + hostBoardHtml(v, b) + errorBoardHtml(v, b) + addressBoardHtml(v, b) + domainBoardHtml(v, b);
}

// ---------- the advisory sweep: one question asked of every project's lockfiles ----------

const SWEEP_CLS: Record<SweepVerdict, string> = { affected: "l-bad", unsure: "l-warn", patched: "l-ok", unused: "l-muted" };
const AGENT_CLS: Record<SweepCheck["verdict"], string> = { affected: "l-bad", "not-affected": "l-ok", unsure: "l-warn" };
const SWEEP_TIP = "Look the advisory up and read every project's lockfiles. Nothing runs in a project";
const sweepBtn = (act: string, label: string, tip: string, root = "", ic?: IconName, off = false) =>
  `<button class="mt-verb" data-mtsweep="${act}"${root ? ` data-mtroot="${escAttr(root)}"` : ""} data-tip="${escAttr(tip)}"${off ? " disabled" : ""}>${ic ? icon(ic) : ""}${esc(label)}</button>`;

// What the read-only agent said, beside the row and never in place of it.
function agentHtml(a: SweepAgent | undefined): string {
  if (!a) return "";
  if (a.state === "running") return `<span class="mt-sw-ag dim">an agent is reading this project…</span>`;
  if (a.state === "error") return `<span class="mt-sw-ag dim">the agent could not answer: ${esc(a.err)}</span>`;
  return `<span class="mt-sw-ag">agent: <b class="mt-n ${AGENT_CLS[a.check.verdict]}">${esc(a.check.verdict)}</b>`
    + a.check.evidence.map((e) => `<br>${esc(e)}`).join("") + `</span>`;
}

function sweepRowHtml(v: MaintTabView, b: Boards, run: NonNullable<MaintSweepView["cur"]>, r: SweepRow): string {
  const a = run.agents[r.root];
  const verb = r.verdict === "affected" ? sweepBtn("patch", "Patch", AGENT_TIP, r.root, "agent")
    : r.verdict === "unsure" && a?.state !== "running"
      ? sweepBtn("check", a ? "Ask again" : "Check with an agent",
        "Episko's model reads this project in the background, read-only (reading and searching only), and says whether it is affected. Its answer is shown here and changes nothing", r.root)
      : "";
  return `<tr>${projTd(v, b, r.root)}` + td(`<span class="mt-n ${SWEEP_CLS[r.verdict]}">${esc(r.word)}</span>`)
    + td(r.evidence.map(esc).join("<br>") + agentHtml(a), "mt-sw-ev mono")
    + td(r.fix ? `<span class="mt-n l-warn">${esc(r.fix)}</span>` : DASH, "mono") + td(verb, "a") + `</tr>`;
}

function sweepRunHtml(v: MaintTabView, b: Boards, s: MaintSweepView, run: NonNullable<MaintSweepView["cur"]>): string {
  if (run.state === "error") return `<p class="mt-sw-err">${esc(run.err ?? "the sweep failed")}</p>`;
  if (!run.adv) return `<p class="fl-none">Looking up ${esc(run.query)}…</p>`;
  const adv = run.adv, sev = adv.severity === "unknown" ? "" : ` · ${adv.severity}`;
  const id = adv.url ? settingsHtml(adv.url, sweepTitle(adv)) : `<span>${esc(sweepTitle(adv))}</span>`;
  const level = adv.severity === "critical" || adv.severity === "high" ? "l-bad" : adv.severity === "medium" ? "l-warn" : "l-muted";
  const head = `<div class="mt-sw-adv"><span class="mono id">${id}<span class="mt-n ${level}">${esc(sev)}</span></span>`
    + (adv.id && adv.summary ? `<b>${esc(adv.summary)}</b>` : "")
    + `<span class="mono f">${[...adv.packages.map((p) => `affects ${affectedText(p)}`), ...adv.gaps].map(esc).join("<br>")}</span></div>`;
  if (run.state !== "done") return head + `<p class="fl-none">Reading ${esc(plural(s.projects, "project"))}' lockfiles…</p>`;
  const only = v.filter?.root ?? "", mine = run.rows.filter((r) => !only || r.root === only);
  const used = mine.filter((r) => r.verdict !== "unused"), unused = mine.filter((r) => r.verdict === "unused");
  const n = (k: SweepVerdict) => mine.filter((r) => r.verdict === k).length;
  const tally = SWEEP_VERDICTS.filter((k) => n(k)).map((k) => `${n(k)} ${k === "unused" ? "not using it" : k}`).join(" · ");
  const rest = unused.length ? `<p class="fl-none" data-tip="${escAttr(unused.map((r) => nameOf(v, r.root)).join(", "))}">`
    + `${esc(`${plural(unused.length, "project")} ${unused.length === 1 ? "does" : "do"} not use it: `)}${unused.slice(0, SHOWN).map((r) => projHtml(r.root, nameOf(v, r.root))).join(", ")}`
    + `${unused.length > SHOWN ? ` +${unused.length - SHOWN}` : ""}</p>` : "";
  const hit = n("affected"), over = s.tiled && hit > SESSION_MAX;
  const where = s.tiled ? "tiled on its own fix branch" : "in its own folder";
  // The reason is drawn: a disabled button's tip is never reached. A row's Patch still starts.
  const acts = `<div class="mt-sw-acts"><span class="mt-note mono">${esc(tally)}</span>`
    + (over ? `<span class="mt-sw-why mono">${esc(`${SESSION_OVER}: use each row's Patch`)}</span>` : "")
    + sweepBtn("copy", "Copy report", "Copy the verdicts drawn here as text", only)
    + (hit ? sweepBtn("brief", `Brief ${plural(hit, "agent")}`, `One agent per affected project, ${where}, each with its brief prefilled and never sent: you press Enter in each`, only, "agent", over) : "")
    + `</div>`;
  const table = used.length ? `<div class="mt-scroll"><table class="mt-tbl mt-sw-tbl"><thead><tr>`
    + [...projCol(b), "Verdict", "Evidence", "Fix", ""].map((c) => `<th>${esc(c)}</th>`).join("") + `</tr></thead><tbody>`
    + used.map((r) => sweepRowHtml(v, b, run, r)).join("") + `</tbody></table></div>` : `<p class="fl-none">No project uses it.</p>`;
  return head + table + rest + acts;
}

// The board's ask, its run and the session's recent sweeps; what leaves the machine is said beside the box.
function sweepHtml(v: MaintTabView, b: Boards, s: MaintSweepView): string {
  const ask = `<div class="mt-sw-ask"><input class="mt-sweepq mono" type="text" spellcheck="false" autocomplete="off"`
    + ` aria-label="An advisory id, or a package and its range" placeholder="CVE-2021-23337 · GHSA-… · RUSTSEC-… · lodash@&lt;4.17.21 · npm:next &gt;=15.0.0 &lt;15.5.6" />`
    + `<button class="mt-sw-go" data-mtsweep="run" data-tip="${escAttr(SWEEP_TIP)}">Sweep</button></div>`
    + `<p class="mt-sw-hint">${esc(`An id is looked up on ${sweepSends(s.service)}. A package and its range sends nothing. ${SWEEP_READS}`)}</p>`;
  const recent = s.runs.length > 1 ? `<div class="mt-sw-recent"><span class="mt-note mono">this session</span>` + s.runs.map((r) =>
    `<button class="mt-sw-past${r.n === s.cur?.n ? " on" : ""}" data-mtsweep="open" data-mtkey="${r.n}" data-tip="${escAttr(`${r.query}, ${relTime(r.at)}`)}">`
    + `<span class="mt-n ${r.hit ? "l-bad" : "l-muted"}">${r.state === "done" ? `${r.hit} hit` : r.state === "error" ? "failed" : "…"}</span>${esc(r.title)}</button>`).join("") + `</div>` : "";
  const body = s.cur ? sweepRunHtml(v, b, s, s.cur) : "";
  return `<section class="mt-sec mt-board mt-sweep">${headHtml("sweep", "Advisory sweep", `does it affect any project? · ${plural(s.projects, "project")}`)}${ask}${body}${recent}</section>`;
}

const BOARDS: Record<MaintTab, (v: MaintTabView, b: Boards) => string> = {
  security: securityHtml, delivery: deliveryHtml, code: codeHtml, servers: serversHtml, work: workHtml,
};

// The dashboard's way across: the fleet's tab, narrowed to this project, so its picker widens it.
const across = (sub: MaintSub, name?: string) => `<button class="aslink mt-across" data-mtacross="${sub}" data-tip="${escAttr(sub === "overview"
  ? "Every project's card" : `${TAB_TEXT[sub][0]} across every project, starting at ${name ?? "this one"}`)}">all projects</button>`;

// The project picker at the tab bar's end: ./maintui opens the menu, and the root it carries is the one ticked.
const pickHtml = (v: MaintTabView, tab: MaintTab) => v.dash ? across(tab, v.filter?.name)
  : `<button class="mt-pick${v.filter ? " on" : ""}" data-mtpick="${tab}" data-mtroot="${escAttr(v.filter?.root ?? "")}"`
  + ` aria-haspopup="menu" data-tip="${escAttr(v.filter ? "Show another project, or every one (Esc)" : "Show one project only")}">`
  + `<span>Project</span><b>${esc(v.filter?.name ?? "All projects")}</b>${icon("down", "car")}</button>`;

function tabHtml(v: MaintTabView, tab: MaintTab): string {
  const label = TAB_TEXT[tab][0];
  const boards = v.boards ? BOARDS[tab](v, v.boards) : "";
  // What no board carries (a facet nobody set up, a stale fetch with no git read) is still a line with its verb.
  const rest = FACETS.filter((f) => FACET_TAB[f] === tab).flatMap((f) => {
    const rows = v.rows.filter((r) => r.facet === f);
    const head = boards ? `Also · ${SECTION[f]}` : SECTION[f]; // a board above already wears the bare name
    const flag = flagOf(rows.map((r) => r.level));
    return rows.length ? [`<section class="mt-sec mt-board${flag.cls}">${headHtml("also", head, "", "", flag.html)}`
      + `<div class="mt-finds">${rows.map((r) => findingHtml(r, v.filter ? undefined : nameOf(v, r.root))).join("")}</div></section>`] : [];
  }).join("");
  const lede = `<p class="mt-tablede">${esc(tabTip(v, tab))}.</p>`;
  const none = v.read ? (v.filter ? `Nothing to do in ${label} for ${v.filter.name}.` : `Nothing to do in ${label}: ${plural(v.read, "project")} read.`)
    : v.unset ? (v.filter ? `${v.filter.name} has nothing in ${label} set up.` : `Nothing to check in ${label}: ${plural(v.unset, "project")} with none set up.`)
    : `Nothing in ${label} could be read${v.filter ? ` for ${v.filter.name}` : ""}.`;
  return lede + (boards + rest || `<p class="fl-none">${esc(none)}</p>`) + coverHtml(v);
}

export function maintBodyHtml(v: MaintView): string {
  const bar = tabsHtml(v);
  if (!v.cards.length) {
    const why = v.scanning ? "Reading every project…"
      : "Not checked this session. Check reads every project once; nothing runs in them, and the answer stays until you check again.";
    return `<div class="mt-body">${bar}<p class="fl-none">${esc(why)}</p>${v.scanning ? ""
      : `<button class="aslink" data-mtscan="check">Check every project</button>`}</div>`;
  }
  // A tab mixes projects, so it dims whole while any of its answers is an earlier one being re-read.
  if (v.sub !== "overview") return `<div class="mt-body${v.cards.some((c) => c.stale) ? " stale" : ""}">${bar}${tabHtml(v, v.sub)}</div>`;
  const quiet = v.cards.filter((c) => c.band === "quiet");
  const allClear = !v.scanning && v.checked > 0 && !v.tally.needs && !v.tally.drifting && !v.tally.unread;
  let html = cardsShown(v.cards, v.chip).map((c) => cardHtml(c, c.band === "quiet", v.session)).join("");
  if (v.chip === "all" && quiet.length) {
    const names = quiet.slice(0, 5).map((c) => c.name).join(", ") + (quiet.length > 5 ? " …" : "");
    html += v.quietOpen
      ? quiet.map((c) => cardHtml(c, true)).join("")
        + `<button class="mt-fold" data-mtfold="0">Fold the ${esc(plural(quiet.length, "quiet project"))}</button>`
      : `<button class="mt-fold" data-mtfold="1">+ ${esc(plural(quiet.length, "quiet project"))}, nothing to do · ${esc(names)}</button>`;
  }
  // The all-clear carries the week as a row of its own; anywhere else it opens the view.
  const clear = allClear && v.chip === "all";
  return `<div class="mt-body">${bar}${clear ? "" : weekHtml(v)}<div class="mt-top">${chipsHtml(v)}<span class="mt-grow"></span>`
    + `<span class="mt-note">${esc(tabTip(v, "overview"))}</span>${helpBtn("cards")}</div>`
    + (clear ? clearHtml(v) : "")
    + `<div class="mt-cards">${html || `<p class="fl-none">Nothing in this group.</p>`}</div>`
    + (v.chip === "all" ? hostsHtml(v.hosts) : "") + sessionBarHtml(v.session) + `</div>`;
}

// Last in the body, so it stays stuck to the bottom however far the cards scroll. There is no All:
// the cards are not a table, and a fleet-wide All would always pass the cap.
function sessionBarHtml(s: MaintSession | undefined): string {
  if (!s?.n) return "";
  const said = `${s.n} selected${s.text ? ` · ${s.text}` : ""}`;
  return `<div class="bvbar on mt-sbar"><span class="sel">${esc(said)}</span>${s.why ? `<span class="hint">${esc(s.why)}</span>` : ""}<span class="sp"></span>`
    + `<button class="act" data-mtpicknone="1">None</button>`
    + `<button class="act primary" data-mtsession="start" data-tip="${escAttr(s.tip)}"${s.why || !s.start ? " disabled" : ""}>${icon("layoutGrid")}Brief ${esc(plural(s.start, "agent"))}</button></div>`;
}

// ---------- the project dashboard's tab ----------

export interface MaintDash {
  card: MaintCard; // the strip is the fleet card's cells: two zoom levels of one scan
  rows: Finding[]; // the card's lines and the rows only a tab shows
  offers: Finding[]; // click-only sources nobody ran: Coverage's buttons, never To do's rows
  setups: Finding[]; // Coverage rows an agent could set up (`coverSetups`)
  checked: number; // this project's last finished scan (ms), 0 for none
  progress: MaintProgress | null; // its scan, while one is out
  tab: MaintTabView; // the sub-tabs: the fleet's boards, narrowed to this project for good
  cover: CoverRow[]; forge: string; unreadable: boolean;
  deploy: DeployCfg | null; detected: boolean; // `[deploy]`, once detection has answered
  probes: { at: number | null; rows: ProbeRow[] } | null; // null until Check prod answered
  host: HostSummary | null; // `[deploy] host` as this machine may reach it, and its last read
  domains: DomainState[]; // the registered domains its addresses are under, as each registry last said
  errors: ErrSummary | null; // the error tracker [deploy] links, as it last answered or why not
}

// The Overview's cards are boards, as a tab's are: an icon, a title, and red and amber counted on the head.
const dcard = (id: "todo" | "runs" | "sources", title: string, note: string, extra: string, body: string, ls: readonly Lv[] = []) => {
  const f = flagOf(ls);
  return `<section class="mt-sec mt-board mt-dc${f.cls}" id="mtc-${id}" data-place="mtc-${id}">${headHtml(id, title, note, extra, f.html)}${body}</section>`;
};
const kv = (k: string, v: string, cls = "") =>
  `<div class="mt-kv"><span>${esc(k)}</span><span class="mono${cls ? " " + cls : ""}">${esc(v)}</span></div>`;

// Each row is a door to the sub-tab and board that carry it, as a fleet card's line is.
function todoCard(v: MaintDash): string {
  const read = v.card.cells.filter((c) => c.state === "read" && c.level !== "muted").length;
  const none = v.card.band === "unread" ? (v.card.reading ? "Reading this project…" : "Not checked yet.")
    : `Nothing to do in the ${plural(read, "facet")} that could be read${read < FACETS.length ? "; Coverage says what could not" : ""}.`;
  const body = v.rows.length
    ? `<div class="mt-finds">${v.rows.map((f) => findingHtml(f, undefined, true)).join("")}</div>` : `<p class="fl-none mt-dnone">${esc(none)}</p>`;
  return dcard("todo", "To do", v.rows.length ? "worst first" : "", across("overview"), body, v.rows.map((f) => f.level));
}

// The doors are the project settings row's: an agent proposes, a person applies, the file is git's.
function runsCard(v: MaintDash): string {
  const d = v.deploy, name = v.card.name, extra = across("servers", name);
  const door = (what: "propose" | "file", label: string, tip: string, cls = "aslink") =>
    `<button class="${cls}" data-mtdeploy="${what}" data-mtroot="${escAttr(v.card.path)}" data-tip="${escAttr(tip)}">${cls === "aslink" ? "" : icon("sparkle")}${esc(label)}</button>`;
  const PROPOSE = "Claude reads the deploy scripts, compose files and CI in the background, read-only, and proposes [deploy] for you to apply or discard";
  // While it reads, the door is the read: what it has looked at, and its Stop.
  const p = v.tab.dash?.proposing?.kind === "deploy" ? v.tab.dash.proposing : null;
  const live = p ? liveHtml(p, `data-mtdeploy="stop" data-mtroot="${escAttr(v.card.path)}"`) : "";
  const empty = (said: string) => `<p class="fl-none mt-dnone">${esc(said)}</p>`
    + (live || `<div class="mt-dacts">${door("propose", "Propose with an agent", PROPOSE, "mt-verb")}</div>`);
  // A failed detection is not a loading one: say so, and keep the door the card exists for.
  if (!v.detected) {
    return dcard("runs", "Runs on", "", extra, v.card.err && !v.card.reading
      ? empty("Could not read this project, so its [deploy] table is unknown.") : `<p class="fl-none mt-dnone">${sk("62%", 9)}</p>`);
  }
  if (!d) return dcard("runs", "Runs on", "", extra, empty("No [deploy] table, so Episko does not know where this project runs."));
  // An address shows its last answer once one exists; until then it is the table's value.
  const probe = (n: string | null, u: string) => v.probes?.rows.find((r) => (n === null || r.name === n) && r.url === u);
  const addr = (n: string | null, u: string, label = n ?? u) => {
    const p = probe(n, u);
    return p ? probeHtml(label, p) : kv(label, u);
  };
  const named = Object.entries(d.urls);
  // DeployConfig::targets asks a version_url that is also a named url once, under that name.
  const versionName = named.some(([, u]) => u === d.versionUrl) ? null : named.some(([n]) => n === "version") ? "version_url" : "version";
  const rows = [
    v.host ? hostLineHtml(v.host, v.card.path) : d.host ? kv("Host", `${d.host} · ssh alias`) : "",
    d.compose.length ? kv("Compose", d.compose.join(", ")) : "",
    ...named.map(([n, u]) => addr(n, u)),
    ...Object.entries(d.envs).map(([n, p]) => kv(`Env ${n}`, `tagged ${p}`)),
    v.errors ? errorLineHtml(v.errors) : trackerProject(d) ? kv("Errors", `${trackerProject(d)} · switched off`) : "",
    d.versionUrl ? addr(versionName, d.versionUrl, "Version from") : "",
    ...v.domains.map(domainHtml),
  ].join("");
  const prod = v.tab.prod;
  const last = Math.max(v.probes?.at ?? 0, v.host?.allowed ? v.host.at ?? 0 : 0, v.errors?.at ?? 0);
  const checked = !prod.projects ? "" : prod.checking ? "" : last ? ` · checked ${relTime(last * 1000)}` : " · never checked";
  const doors = [prodHtml(prod, v.card.path), door("file", "Open file", "Open .episko/episko.toml"), live ? "" : door("propose", "Re-check…", PROPOSE)].filter(Boolean).join(" · ");
  // What was answered colours the head, as a board's rows do; an address nobody asked colours nothing.
  const ls = [...v.probes?.rows.flatMap((r) => [r.level, r.certLevel]) ?? [], v.host?.state?.level, ...v.domains.map((r) => r.level), v.errors?.level];
  return dcard("runs", "Runs on", "from [deploy]", extra,
    `<div class="mt-drows">${rows}</div><p class="mt-dfoot">Nothing connects to these addresses until you ask${esc(checked)}. ${doors}</p>${live}`, ls);
}

// The tracker's project and what it last said, at the cell's level; Check prod asks it, Coverage says why not.
function errorLineHtml(e: ErrSummary): string {
  const tip = e.tip.join("\n");
  return `<div class="mt-probe"${tip ? ` data-tip="${escAttr(tip)}"` : ""}><span class="k">Errors</span><span class="u mono">${esc(e.project)}</span>`
    + `<span class="mt-v ${LEVEL_CLS[e.level]}">${esc(e.text)}</span></div>`;
}

// A registration as its registry last said, at its level; the registrar opens its own page.
function domainHtml(r: DomainState): string {
  const tip = [r.expires !== null ? `expires ${fmtDay(r.expires * 1000)}` : "the registry publishes no expiry", r.status.join(", "), `behind ${r.names.join(", ")}`].filter(Boolean).join("\n");
  const page = r.url && /^https?:\/\//i.test(r.url) ? r.url : null; // a page opens only over http(s), as a board's door does
  const who = r.registrar && page ? `<button class="aslink" data-mturl="${escAttr(page)}" data-tip="${escAttr(`Click: open ${page}`)}">${esc(r.registrar)}</button>`
    : `<span class="mt-v l-muted">${esc(r.registrar ?? "")}</span>`;
  return `<div class="mt-probe mt-dom" data-tip="${escAttr(tip)}"><span class="k">Domain</span><span class="u mono">${esc(r.domain)}</span>`
    + `<span class="mt-v ${LEVEL_CLS[r.level]}">${esc(r.text)}</span>${who}</div>`;
}

// The host in one line once read, else why not; Allow or Disallow and SSH beside it, Check riding Check prod.
function hostLineHtml(h: HostSummary, root: string): string {
  const s = h.state, said = !h.allowed ? "not allowed on this machine" : s ? s.summary : h.why ?? "not checked";
  const tip = [...(s?.tip ?? []), ...(s ? h.gaps : []), h.allowed ? "" : "Check prod reaches it only once it is allowed here"].filter(Boolean).join("\n");
  return `<div class="mt-probe mt-hostl"${tip ? ` data-tip="${escAttr(tip)}"` : ""}><span class="k">Host</span>`
    + `<span class="u mono">${esc(`${h.alias} · ${said}`)}</span>`
    + `<span class="mt-v ${LEVEL_CLS[s && s.level !== "ok" ? s.level : "muted"]}">${esc(s?.text ?? "")}</span>${h.allowed ? sshHtml(h.alias, root, "aslink") : ""}${allowHtml(h.alias, !h.allowed)}</div>`;
}

function probeHtml(label: string, p: ProbeRow): string {
  const tip = [p.url, p.err].filter(Boolean).join("\n");
  return `<div class="mt-probe" data-tip="${escAttr(tip)}"><span class="k">${esc(label)}</span><span class="u mono">${esc(p.url)}</span>`
    + `<span class="mt-v ${LEVEL_CLS[p.level]}">${esc(p.status)}</span>`
    + `<span class="mt-v ${LEVEL_CLS[p.certLevel]}">${esc(p.cert)}</span></div>`;
}

// Every source and what became of it, sorted as a tab's Coverage is; what read cleanly is one line, by facet.
function sourcesCard(v: MaintDash): string {
  const { read, groups } = sourceCover(v.card.path, v.cover);
  const tv: MaintTabView = { ...v.tab, offers: v.offers, setups: v.setups }; // the Overview's own doors
  const head = v.unreadable ? `<p class="mt-lede">.episko/episko.toml does not parse, so its [maintenance] settings are not applied.</p>` : "";
  const by = FACETS.flatMap((f) => {
    const ls = read.filter((r) => r.facet === f).map((r) => r.label);
    return ls.length ? [`<span class="mt-rd"><span class="fk">${esc(facetDef(f).label)}</span>${esc(ls.join(", "))}</span>`] : [];
  });
  const ok = read.length ? `<div class="mt-cvk k-read"><div class="mt-cvk-h">${icon("check")}<b>Read</b><span class="n">${read.length}</span></div>`
    + `<div class="mt-rds">${by.join("")}</div></div>` : "";
  const gaps = groups.length, note = [v.forge, v.cover.length ? gaps ? plural(gaps, "gap") : "nothing missing" : ""].filter(Boolean).join(" · ");
  const body = v.cover.length ? head + coverKindsHtml(tv, groups, true) + ok : `<p class="fl-none mt-dnone">${sk("62%", 9)}</p>`;
  return dcard("sources", "Coverage", note, "", body);
}

/** The dashboard's Maintenance tab: the fleet card's strip, then the fleet's sub-tabs for this project. */
export function maintDashHtml(v: MaintDash): string {
  const go = (c: Cell) => `Click: ${tabName(FACET_TAB[c.facet])}${coverFirst(c) ? ", at its Coverage" : ""}`;
  const when = v.card.reading ? `<span class="fl-when mono">reading this project${v.progress ? ` · ${Math.round(v.progress.frac * 100)}%` : "…"}</span>`
    : v.checked ? `<span class="fl-when mono">checked ${esc(relTime(v.checked))}</span>`
      + `<button class="aslink" data-mtscan="force" aria-label="Check again" data-tip="Check this project again, past every cache">${icon("rotateCw", "solo")}</button>`
    : `<span class="fl-when mono">Not checked yet</span>`
      + `<button class="aslink" data-mtscan="check" data-tip="Read this project once. Nothing runs in it">Check</button>`;
  const err = v.card.err ? `<p class="fl-none">Could not read: ${esc(v.card.err)}</p>` : "";
  const body = v.tab.sub === "overview"
    ? `<div class="mt-dgrid">${todoCard(v)}${runsCard(v)}${sourcesCard(v)}</div>`
    : tabHtml(v.tab, v.tab.sub);
  return `<div class="mt-dhead"><div class="mt-cells">${v.card.cells.map((c) => cellHtml(c, v.card, go(c))).join("")}</div>`
    + `<div class="mt-dwhen">${when}${SETTINGS_BTN}</div></div>${v.progress ? progressHtml(v.progress, v.card.path) : ""}${err}${tabsHtml(v.tab)}${body}`;
}
