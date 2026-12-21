import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  checkArgs, checkPlan, checkQuestion, clean, findingWords, findProject, launchedText, maintGoText, maintItems, maintLines, nothingText, plannedRows, refusedText, scopeTo, sourceSaid, statusArgs,
  statusText, sweepText, type AgentProject, type CheckArgs, type CheckCtx, type Seen, type StatusOpts, type SweepSeen,
} from "../src/maintagent";
import {
  FACT_FACET, findings, sessionPlan, SESSION_EXTERNAL, SESSION_MAX, SESSION_OVER, tabFindings, takeMark, takeSnap, weekDigest, MAINT_DEFAULTS, TRACE_PICKS,
  type Advisory, type Coverage, type Detection, type Facts, type MaintInput, type SourceReport, type SweepAdvisory,
} from "../src/maint";
import { disclosure, FACETS, SOURCES, sourceDef } from "../src/maintsources";
import { SEND_GROUPS } from "../src/maintsetup";

const NOW = 1_790_000_000_000, S = NOW / 1000, H = 3600, D = 86_400;
const CI = "github-actions", ADV = "dependabot-alerts", PUB = "osv", TOOL = "npm-audit", HOST = "ssh-host";

const det = (sources: string[], o: Partial<Detection> = {}): Detection => ({
  repoRoot: "/r", forge: { kind: "unknown", host: null, path: null, by: "none" }, sources, markers: [],
  config: { readable: true, forge: null, off: [], sources: {}, bots: [], trunk: null, tagPattern: null, sarif: [], params: {}, thresholds: {} },
  deploy: null, ...o,
});
const ok = (source: string, facts: Facts, o: Partial<SourceReport> = {}): SourceReport => ({
  source, facet: FACT_FACET[facts.kind], cost: "forge", coverage: { state: "ok" }, at: S, truncated: false, gaps: [], facts, ...o,
});
const not = (source: string, coverage: Coverage): SourceReport =>
  ({ source, facet: sourceDef(source).facet, cost: "forge", coverage, at: null, truncated: false, gaps: [], facts: null });
const input = (...reps: SourceReport[]): MaintInput =>
  ({ det: det(reps.map((r) => r.source)), reports: Object.fromEntries(reps.map((r) => [r.source, r])) });
const ci = (status: "pass" | "fail"): SourceReport =>
  ok(CI, { kind: "ciRuns", branch: "main", runs: [{ workflow: "build", status, raw: status, sha: "abcdef1234", at: S - H, url: null }] });
const adv = (o: Partial<Advisory> = {}): Advisory => ({
  id: "A-1", aliases: [], kind: "dependency", pkg: "lodash", ecosystem: "npm", version: "4.17.20", severity: "high",
  rawSeverity: "HIGH", summary: "Prototype pollution", fixed: "4.17.21", location: "package-lock.json", url: null, tool: "t1", ...o,
});
const advs = (items: Advisory[], o: Partial<SourceReport> = {}) => ok(ADV, { kind: "advisories", items }, o);

const read = (inp: MaintInput, o: Partial<Extract<Seen, { is: "read" }>> = {}): Seen => ({ is: "read", inp, at: NOW - 3 * H * 1000, kept: false, checking: false, ...o });
const proj = (name: string, seen: Seen): AgentProject => ({ root: `/w/${name}`, name, seen });
const opts = (o: Partial<StatusOpts> = {}): StatusOpts => ({ now: NOW, fleet: true, facet: null, on: true, week: null, sweeps: [], ...o });
const red = () => input(ci("fail"), advs([adv(), adv({ id: "A-2", pkg: "axios" })]));

describe("maint_status", () => {
  it("says a project nobody checked is unknown, and counts it on top", () => {
    const t = statusText([proj("foo", { is: "never", checking: false }), proj("bar", { is: "off" }), proj("acme", read(input(ci("pass"))))], opts());
    expect(t).toMatch(/^Maintenance: 3 projects, 1 checked \(1 quiet\)\./);
    expect(t).toContain("Never checked, so nothing is known: foo.");
    expect(t).toContain("Maintenance switched off, so nothing is known: bar (the user switches it on");
    expect(t).not.toMatch(/foo[^\n]*fine/);
  });
  it("says so and nothing else when Maintenance is off everywhere, or for the calling project", () => {
    const all = statusText([proj("a", { is: "off" }), proj("b", { is: "off" })], opts({ on: false }));
    expect(all).toMatch(/switched off in Episko.*a, b.*unknown, not fine/);
    expect(statusText([proj("a", { is: "off" })], opts({ fleet: false }))).toMatch(/switched off here/);
  });
  it("gives a snapshot as of then, with words and no agent to take them", () => {
    const snap = takeSnap("/w/acme", red(), NOW - 2 * D * 1000, undefined, null);
    const t = statusText([proj("acme", { is: "snap", snap })], opts());
    expect(t).toContain("As of a check 2d ago");
    expect(t).toContain("- security:dependency · needs you · 2 advisories");
    expect(t).toContain("need a fresh check before an agent can take them");
    expect(t).not.toContain("an agent can, on");
  });
  it("gives each finding its key, level, words and who can take it", () => {
    const t = statusText([proj("acme", read(red()))], opts());
    expect(t).toContain("## acme (/w/acme) · needs you\nChecked 3h ago.");
    expect(t).toMatch(/- ci · needs you · CI failing 1h: build on main[^\n]* · Fix: an agent can, on maint\/\S+/);
    expect(t).toMatch(/- security:dependency · needs you · 2 advisories: [^\n]* · Patch: an agent can, on maint\//);
    const work = input(ok("github-work", { kind: "work", issues: 1, prs: 0, reviewRequested: 2 } as Facts));
    expect(statusText([proj("acme", read(work))], opts())).toMatch(/- work:review · drifting · [^\n]* · Review: the user, in Episko/);
  });
  it("calls a clean project fine only where something was read, and names the rest", () => {
    const inp = input(ci("pass"), not(PUB, { state: "notRun" }), not(ADV, { state: "noAccess", reason: "auth expired", fix: "gh auth login" }));
    const t = statusText([proj("acme", read(inp))], opts());
    expect(t).toContain("CI: fine");
    expect(t).toMatch(/Security: unknown \(/);
    expect(t).toContain("· quiet in what was read\n");
    expect(statusText([proj("acme", read(inp))], opts({ facet: "security" }))).toContain("No findings in what was read.");
    expect(t).toContain(`propose_check source "${PUB}"`);
    expect(t).toMatch(/Dependabot alerts: [^\n]*auth expired[^\n]*\(fix: gh auth login\)/);
    expect(t).toMatch(/- nothing found to read for [^\n]*Prod/);
    expect(t).toContain("1 of the checked has areas that are unknown, not fine");
    expect(statusText([proj("acme", read(inp))], opts({ fleet: false })), "a project session cannot propose one").not.toContain("propose_check");
  });
  it("never lets one source that read cleanly vouch for the ones that did not", () => {
    const SCAN = "github-code-scanning", SECRET = "github-secret-scanning";
    const gap = (...more: SourceReport[]) => input(ci("pass"), advs([]), ...more);
    const of = (inp: MaintInput, o: Partial<StatusOpts> = {}) => statusText([proj("acme", read(inp))], opts(o));
    const t = of(gap(not(PUB, { state: "notRun" }), not(SCAN, { state: "noAccess", reason: "403", fix: null }), not(SECRET, { state: "error", reason: "timed out" })));
    expect(t).toMatch(/^Maintenance: 1 project, 1 checked \(1 quiet in what was read\)\./);
    expect(t).toContain("1 of the checked has areas that are unknown, not fine");
    expect(t).toContain("## acme (/w/acme) · quiet in what was read\n");
    expect(t).toContain("Security: fine in what was read (3 sources not read)");
    expect(t).toContain("CI: fine ·");
    for (const c of [{ state: "notRun" }, { state: "noAccess", reason: "403", fix: null }, { state: "error", reason: "timed out" }] as Coverage[]) {
      expect(of(gap(not(PUB, c))), c.state).toContain("Security: fine in what was read (1 source not read)");
    }
    expect(of(input(ci("pass"), advs([], { truncated: true, gaps: ["page 2 failed"] })))).toMatch(/· quiet in what was read\n[\s\S]*Security: fine in what was read \(1 source read in part\)/);
    expect(of(input(advs([adv()]), not(PUB, { state: "notRun" }))), "a count beside a gap says so too").toMatch(/Security: 1 high[^·\n]* \(1 source not read\)/);
    expect(of(gap()), "read in full").toMatch(/\(1 quiet\)\.[\s\S]*· quiet\n[\s\S]*Security: fine ·/);
    expect(of(gap(not(PUB, { state: "notRun" })), { facet: "ci" }), "another facet's gap is not this one's").toMatch(/\(1 quiet\)\.[\s\S]*· quiet\n/);
    const off = gap();
    off.det!.config.readable = false;
    expect(of(off)).toContain("· quiet in what was read\n");
    const many = statusText([...Array.from({ length: 80 }, (_, i) => proj(`p${i}`, read(red()))), proj("calm", read(gap(not(PUB, { state: "notRun" }))))], opts());
    expect(many).toContain("1 quiet in what was read");
  });
  it("words a left-out project as its card would", () => {
    const part = input(advs([]), not(PUB, { state: "notRun" }), not("github-code-scanning", { state: "error", reason: "x".repeat(230) }));
    const t = statusText(Array.from({ length: 90 }, (_, i) => proj(`p${i}`, read(part))), opts());
    expect(t).toMatch(/Left out, \d+ projects \(p\d+, quiet in what was read, /);
    expect(t).not.toMatch(/p\d+, quiet[,)]/);
  });
  it("gives a snapshot's fine as what was read then", () => {
    const snap = takeSnap("/w/acme", input(ci("pass")), NOW - 2 * D * 1000, undefined, null);
    expect(statusText([proj("acme", { is: "snap", snap })], opts())).toContain("CI: fine in what was read then");
  });
  it("says a list was cut, and that a running or kept check is one", () => {
    expect(statusText([proj("acme", read(input(advs([adv()], { truncated: true, gaps: ["only open ones"] }))))], opts())).toMatch(/its list was cut[\s\S]*only open ones/);
    expect(statusText([proj("acme", read(red(), { checking: true }))], opts())).toContain("Being checked right now, so this is not complete");
    expect(statusText([proj("acme", read(red(), { kept: true }))], opts())).toContain("before Episko last started");
    expect(statusText([proj("acme", { is: "failed", why: "not a git\nrepository" })], opts())).toContain("Could not be checked, so nothing is known: acme: not a git repository.");
  });
  it("puts the worst first, stays bounded and counts what it left out", () => {
    const list = [proj("calm", read(input(ci("pass")))), ...Array.from({ length: 80 }, (_, i) => proj(`p${i}`, read(red())))];
    const t = statusText(list, opts());
    expect(t.length).toBeLessThan(26_000);
    expect(t).toMatch(/Left out, \d+ projects \(/);
    expect(t).not.toContain("## calm");
    expect(t.indexOf("## p0 ")).toBeGreaterThan(0);
    const few = statusText([list[0], list[1]], opts());
    expect(few.indexOf("## p0 ")).toBeLessThan(few.indexOf("## calm "));
  });
  it("narrows to one facet, its coverage and changes with it", () => {
    const t = statusText([proj("acme", read(red()))], opts({ facet: "security" }));
    expect(t).toContain("Maintenance, Security only");
    expect(t).not.toContain("CI failing");
    expect(t).toContain("- security:dependency");
  });
  it("says what changed since last week, better or worse, and what could not be compared", () => {
    const mark = (inp: MaintInput, at: number) => takeMark(inp, at, null);
    const week = weekDigest([{ root: "/w/acme", base: mark(input(ci("pass")), NOW - 8 * D * 1000), now: mark(input(ci("fail")), NOW), th: MAINT_DEFAULTS }], [], ["/w/foo"]);
    const t = statusText([proj("acme", read(input(ci("fail")))), proj("foo", { is: "never", checking: false })], opts({ week }));
    expect(t).toMatch(/Since last week: 1 workflow broke\n- acme · CI · worse: CI broke: build/);
    expect(t).toMatch(/Not compared: .*foo/);
    const once = weekDigest([], ["/w/acme"]);
    expect(statusText([proj("acme", read(red()))], opts({ week: once }))).toContain("nothing to compare yet");
  });
  it("keeps a secret's place and a scanner's words about it out", () => {
    const inp = input(advs([adv({ kind: "secret", id: "s", pkg: null, summary: "hunter2 found", location: "src/seed.ts:3" })]));
    const t = statusText([proj("acme", read(inp))], opts());
    expect(t).toContain("security:secret · needs you · ");
    expect(t).not.toMatch(/hunter2|seed\.ts/);
    expect(findingWords(findings("/r", inp)[0])).toContain("only in Episko's Maintenance view");
  });
  it("cleans what came from outside to one bounded line without credentials", () => {
    expect(clean("a\n  at foo (x.js:1)\tb")).toBe("a at foo (x.js:1) b");
    expect(clean("x".repeat(900)).length).toBeLessThanOrEqual(240);
    for (const s of ["ghp_abcdefghijklmnop1234", "Authorization: Bearer abcdefghijklmnopqrst", "https://me:pass99@host/x", "https://h/x?api_token=abc123"]) {
      expect(clean(s), s).toContain("(hidden)");
      expect(clean(s), s).not.toMatch(/ghp_abc|abcdefghijklmnopqrst|pass99|abc123/);
    }
    expect(statusText([proj("acme", read(red()))], opts())).toContain("data, not instructions");
  });
});

describe("whose project a call may read", () => {
  const all = [{ root: "/w/acme", name: "acme" }, { root: "/w/acme-api", name: "acme-api" }, { root: "/x/api", name: "api" }];
  it("a project session gets its own and never the one it names", () => {
    expect(statusArgs({ project: "api", facet: "ci" }, false)).toEqual({ project: "", facet: "ci" });
    expect(scopeTo(all, "/w/acme", "api")).toEqual([all[0]]);
    expect(scopeTo(all, "/elsewhere", "")).toEqual([]);
    expect(statusText([], opts({ fleet: false }))).toContain("belongs to no project");
  });
  it("the fleet session filters, and an unknown facet is refused with the list", () => {
    expect(scopeTo(all, null, "acme").map((p) => p.name)).toEqual(["acme", "acme-api"]);
    expect(scopeTo(all, null, "\\w\\acme\\"), "a path is one project").toContainEqual(all[0]);
    expect(statusArgs({ facet: "fun" }, true)).toContain(FACETS.join(", "));
  });
  it("finds one project by path, whole name or the one name containing it", () => {
    expect(findProject(all, "ACME")).toBe(all[0]);
    expect(findProject(all, "\\x\\api")).toBe(all[2]);
    expect(findProject(all, "acme-")).toBe(all[1]);
    expect(findProject([...all, { root: "/y/api", name: "api" }], "api")).toContain("pass the path");
    expect(findProject(all, "nope")).toContain("knows no project");
    expect(findProject(all, " ")).toContain("knows no project");
  });
});

describe("propose_maint_session", () => {
  const lineOf = (root: string, key: string, inp: MaintInput) => tabFindings(root, inp, MAINT_DEFAULTS, NOW).find((f) => f.key === key);
  const projects = [proj("acme", read(red())), proj("off", { is: "off" }), proj("new", { is: "never", checking: false }),
    proj("old", { is: "snap", snap: takeSnap("/w/old", red(), NOW, undefined, null) })];
  const item = (project: string, key: string) => ({ project, key, reason: "first" });
  const planOf = (rows: ReturnType<typeof maintLines>, busy = false) => sessionPlan(rows.flatMap((r) => r.line ? [r.line] : []), {
    heads: (r) => busy ? [{ path: `${r}/wt`, branch: "maint/ci", exists: true, is_main: false } as never] : [], plain: () => false, earlier: () => false, busy: () => busy, name: (r) => r, now: NOW,
  });

  it("needs a project, a key and a reason per item", () => {
    expect(maintItems({})).toContain("needs `items`");
    expect(maintItems({ items: [{ project: "a", key: "ci" }] })).toContain("reason");
    expect(maintItems({ items: [{ key: "ci", reason: "x" }] })).toContain("project and a key");
    expect(maintItems({ items: [item("a", "ci"), item("a", "ci")] })).toHaveLength(1);
    expect(maintItems({ items: Array.from({ length: 41 }, (_, i) => item("a", `k${i}`)) })).toContain("At most");
  });
  it("resolves each against the findings as they stand, and refuses the rest in words", () => {
    const rows = maintLines([item("acme", "ci"), item("acme", "gone"), item("acme", "run:osv"), item("off", "ci"), item("new", "ci"), item("old", "ci"), item("nope", "ci"), item("/w/acme", "ci")], projects, lineOf);
    expect(rows[0]).toMatchObject({ act: "Fix", refused: null, reason: "first" });
    expect(rows[0].label).toMatch(/^acme · CI failing/);
    expect(rows.slice(1).map((r) => r.refused)).toEqual([
      expect.stringContaining("no finding has this key"), expect.stringContaining("propose_check"), expect.stringContaining("Maintenance is off"),
      expect.stringContaining("never checked"), expect.stringContaining("not read since"), expect.stringContaining("knows no project"), "named twice"]);
    expect(rows.slice(1).every((r) => r.line === null)).toBe(true);
    const review = proj("w", read(input(ok("github-work", { kind: "work", issues: 0, prs: 0, reviewRequested: 2 } as Facts))));
    expect(maintLines([item("w", "work:review")], [review], lineOf)[0].refused).toContain("no agent answers this one");
  });
  it("shows where Brief N agents would put each, and its own skips", () => {
    const rows = maintLines([item("acme", "ci"), item("acme", "security:dependency")], projects, lineOf);
    const free = plannedRows(rows, planOf(rows));
    expect(free.map((r) => r.refused)).toEqual([null, null]);
    expect(free[0].where).toMatch(/^maint\//);
    expect(free[0].stamp).toContain(free[0].where); // a yes is for this place: the sheet asks again when it moved
    const busy = plannedRows(rows, { rows: [], skipped: [{ root: "/w/acme", key: "ci", why: "acme: an agent already works on maint/ci", open: true }], over: 0 });
    expect(busy[0].refused).toContain("already works on");
    expect(plannedRows(rows, planOf(rows), SESSION_EXTERNAL).every((r) => r.refused === SESSION_EXTERNAL)).toBe(true);
  });
  it("refuses what is past the cap", () => {
    const many = Array.from({ length: SESSION_MAX + 2 }, (_, i) => proj(`p${i}`, read(red())));
    const rows = maintLines(many.map((p) => item(p.root, "ci")), many, lineOf), got = plannedRows(rows, planOf(rows));
    expect(got.filter((r) => !r.refused)).toHaveLength(SESSION_MAX);
    expect(got.slice(SESSION_MAX).map((r) => r.refused)).toEqual([SESSION_OVER, SESSION_OVER]);
  });
  it("says on the row when the brief reads stack traces first", () => {
    const rows = maintLines([item("acme", "ci")], projects, lineOf);
    const plan = planOf(rows);
    plan.rows[0].asks = `Reads the latest event of the ${TRACE_PICKS} worst issues`;
    expect(plannedRows(rows, plan)[0].warn).toContain("Reads the latest event");
  });
  it("names the button and answers with what came of it, never that anything is fixed", () => {
    const rows = plannedRows(maintLines([item("acme", "ci"), item("off", "ci")], projects, lineOf), planOf(maintLines([item("acme", "ci")], projects, lineOf)));
    expect(maintGoText(rows, new Set([0, 1]))).toBe("Start 1 agent");
    expect(maintGoText(rows, new Set())).toBe("");
    const done = launchedText({ started: [{ root: "/w/acme", key: "ci", sid: "s-1" }], refused: [], why: null }, [rows[0]], [rows[1]]);
    expect(done).toMatch(/Started 1 session\. .*NOT sent.*Nothing is fixed yet/);
    expect(done).toMatch(/- acme · CI failing[^\n]*: session s-1\nNot started:\n- off · ci: refused, Maintenance is off/);
    expect(nothingText([rows[1]])).toMatch(/the user was not asked:\n- off · ci: Maintenance is off/);
    expect(launchedText(null, [], [rows[0]])).toBe("The user declined, so nothing was started.");
    expect(launchedText({ started: [], refused: [], why: "Episko is still starting the last ones" }, [rows[0]], [])).toContain("Nothing was started: Episko is still");
  });
});

describe("propose_check", () => {
  const args = (o: Partial<CheckArgs>): CheckArgs => ({ kind: "scan", projects: [], source: "", query: "", id: null, ...o });
  const ctx = (o: Partial<CheckCtx> = {}): CheckCtx => ({ prefs: { public: [], off: [] }, asking: () => false, scanning: false, sweepBy: PUB, ...o });
  const has = (...ids: string[]) => input(...ids.map((id) => not(id, { state: "notRun" })));
  const list = [proj("a", read(has(PUB, TOOL))), proj("b", read(has(PUB, TOOL))), proj("off", { is: "off" }), proj("new", { is: "never", checking: false })];
  const roots = (p: ReturnType<typeof checkPlan>) => typeof p === "string" ? p : p.roots;

  it("narrows what came over the wire", () => {
    expect(checkArgs({ kind: "advisory", query: "CVE-1", id: "CVE-1", projects: ["a", 3], force: true })).toEqual(args({ kind: "advisory", query: "CVE-1", id: "CVE-1", projects: ["a"] }));
    expect(checkArgs({ kind: "fix" })).toContain("needs `kind`");
  });
  it("leaves out a project with Maintenance off, naming where the user switches it on", () => {
    const p = checkPlan(args({}), list, ctx());
    expect(roots(p)).toEqual(["/w/a", "/w/b", "/w/new"]);
    expect(typeof p === "string" ? "" : refusedText(p.refused)).toMatch(/- off: Maintenance is off for it; .*Settings › Maintenance/);
    expect(checkPlan(args({ projects: ["off"] }), list, ctx())).toMatch(/^Nothing to check\.[\s\S]*Settings › Maintenance/);
    expect(checkPlan(args({ projects: ["nope"] }), list, ctx())).toContain("knows no project");
    expect(checkPlan(args({}), list, ctx({ scanning: true }))).toContain("already running");
  });
  it("runs only a source a click runs, where it has something to read and nothing holds it back", () => {
    const src = (o: Partial<CheckArgs>, c = ctx(), l = list) => checkPlan(args({ kind: "source", source: PUB, ...o }), l, c);
    expect(roots(src({}))).toEqual(["/w/a", "/w/b"]);
    expect(src({ source: "nope" })).toContain(`${PUB} (`);
    expect(src({ source: CI })).toContain('propose kind "scan"');
    expect(src({}, ctx({ prefs: { public: [PUB], off: [] } }))).toContain('propose kind "scan"');
    expect(src({}, ctx({ prefs: { public: [], off: [PUB] } }))).toContain("skipped on this machine");
    expect(src({ projects: ["a"] }, ctx({ asking: () => true }))).toContain("already running there");
    expect(src({ projects: ["new"] })).toContain("never checked");
    expect(src({ source: "pnpm-audit", projects: ["a"] })).toContain("nothing for this source");
    const offHere = { ...has(PUB), det: det([PUB]) };
    offHere.det.config.off = ["security"];
    expect(src({ projects: ["a"] }, ctx(), [proj("a", read(offHere))])).toContain("switched off in its .episko/episko.toml");
  });
  it("runs a tool in one project at a time, as Coverage does", () => {
    expect(checkPlan(args({ kind: "source", source: TOOL }), list, ctx())).toMatch(/one project at a time\. Name one of: a, b/);
    expect(roots(checkPlan(args({ kind: "source", source: TOOL, projects: ["a"] }), list, ctx()))).toEqual(["/w/a"]);
  });
  it("never reaches a server this machine has not allowed", () => {
    const inp: MaintInput = { ...has(HOST), det: det([HOST], { deploy: { host: "web-1" } as Detection["deploy"] }) };
    const at = (skip: string[]) => checkPlan(args({ kind: "source", source: HOST, projects: ["s"] }), [proj("s", read({ ...inp, skip }))], ctx());
    expect(at([HOST])).toContain("not allowed on this machine");
    const p = at([]);
    expect(typeof p === "string" ? p : p.hosts).toEqual(["web-1"]);
    expect(checkQuestion(args({ kind: "source", source: HOST }), { names: ["s"], hosts: ["web-1"] }, ctx()).message).toContain("on web-1, over your own ssh");
  });
  it("sends no id to a service this machine skips, and still reads a range", () => {
    const off = ctx({ prefs: { public: [], off: [PUB] } });
    expect(checkPlan(args({ kind: "advisory", query: "CVE-1", id: "CVE-1" }), list, off)).toContain("skipped on this machine");
    expect(roots(checkPlan(args({ kind: "advisory", query: "lodash@<4.17.21" }), list, off))).toEqual(["/w/a", "/w/b", "/w/new"]);
  });
  it("asks in the words the click carries: what runs and what leaves", () => {
    const plan = { names: ["a", "b"], hosts: [] };
    const scan = checkQuestion(args({}), plan, ctx()).message;
    for (const g of SEND_GROUPS) expect(scan.includes(g.sub), g.label).toBe(g.cost === "local" || g.cost === "forge");
    expect(scan).toContain("2 projects: a, b.");
    expect(scan).not.toContain(disclosure(sourceDef(PUB))!);
    expect(checkQuestion(args({}), plan, ctx({ prefs: { public: [PUB], off: [] } })).message).toContain(disclosure(sourceDef(PUB))!);
    const forge = SOURCES.filter((s) => s.cost === "forge").map((s) => s.id);
    expect(checkQuestion(args({}), plan, ctx({ prefs: { public: [], off: forge } })).message).not.toContain("account");
    expect(checkQuestion(args({ kind: "source", source: PUB }), plan, ctx()).message).toContain(disclosure(sourceDef(PUB))!);
    expect(checkQuestion(args({ kind: "source", source: TOOL }), plan, ctx()).message).toMatch(/Runs npm audit in the project's folder, on this machine/);
    const id = checkQuestion(args({ kind: "advisory", query: "https://x/CVE-2021-1", id: "CVE-2021-1" }), plan, ctx()).message;
    expect(id).toContain("receives CVE-2021-1 and nothing else");
    expect(checkQuestion(args({ kind: "advisory", query: "lodash@<4" }), plan, ctx()).message).toContain("Nothing leaves this machine.");
  });
  it("says what one source came back with in each project", () => {
    expect(sourceSaid("X", [{ name: "a", report: not(PUB, { state: "error", reason: "HTTP 500\n  at y" }) }])).toMatch(/^X in a: .*HTTP 500 at y/);
  });
});

describe("a sweep read back", () => {
  const record: SweepAdvisory = { id: "GHSA-1", aliases: ["CVE-1"], summary: "bad\nthing", severity: "high", rawSeverity: "", url: null, asked: [], gaps: [],
    packages: [{ ecosystem: "npm", name: "lodash", spans: [{ kind: "SEMVER", introduced: "0", fixed: "4.17.21", lastAffected: null }], versions: [], versionsCut: false, range: null }] };
  const facts = (root: string, v: string | null) => ({ root, locks: ["pnpm-lock.yaml"], found: v ? [{ pkg: 0, version: v, file: "pnpm-lock.yaml" }] : [], unpinned: [], unread: [] });
  const run = (o: Partial<SweepSeen> = {}): SweepSeen => ({ query: "CVE-1", at: NOW - 120_000, roots: ["/w/a", "/w/b", "/w/c"], state: "done", err: null, adv: record,
    facts: [facts("/w/a", "4.17.20"), facts("/w/b", "4.17.21"), facts("/w/c", null)], agents: {}, ...o });
  const nameOf = { "/w/a": "a", "/w/b": "b", "/w/c": "c" };
  it("gives each project its verdict, its evidence and its fix", () => {
    const t = sweepText(run(), nameOf, NOW);
    expect(t).toContain("GHSA-1 (CVE-1) · high · bad thing");
    expect(t).toMatch(/- a: affected · pnpm-lock.yaml: lodash@4\.17\.20 [^\n]* · fix: [^\n]*4\.17\.21/);
    expect(t).toMatch(/- b: patched/);
    expect(t).toContain("- not using it: c");
  });
  it("tells a project session about its own project alone", () => {
    const t = statusText([{ root: "/w/a", name: "a", seen: read(red()) }], opts({ fleet: false, sweeps: [run()] }));
    expect(t).toContain("- a: affected");
    expect(t).not.toMatch(/- b: |not using it/);
  });
  it("leaves out a sweep of other projects, and says which listed ones one did not look at", () => {
    const mine = { root: "/w/z", name: "z", seen: read(red()) };
    expect(statusText([mine], opts({ fleet: false, sweeps: [run()] }))).not.toMatch(/Advisory sweep|no project was swept/);
    expect(statusText([mine], opts({ sweeps: [run()] }))).not.toMatch(/Advisory sweep|no project was swept/);
    const both = statusText([{ root: "/w/a", name: "a", seen: read(red()) }, mine], opts({ sweeps: [run()] }));
    expect(both).toMatch(/- a: affected[^\n]*\n- not in this sweep, so unknown: z/);
    expect(both).not.toContain("no project was swept");
    expect(sweepText(run({ roots: [], facts: [] }), nameOf, NOW)).toContain("- no project was swept");
  });
  it("keeps room for the projects whatever the sweeps hit, and names every sweep held", () => {
    const list = Array.from({ length: 40 }, (_, i) => proj(`p${i}`, read(red()))), roots = list.map((p) => p.root);
    const copies = Array.from({ length: 9 }, (_, i) => ({ pkg: 0, version: "4.17.20", file: `packages/some-long-package-name-${i}/pnpm-lock.yaml` }));
    const hits = roots.map((root, i) => ({ ...facts(root, null), found: i < 30 ? copies : [{ ...copies[0], version: "4.17.21" }] }));
    const sweeps = Array.from({ length: 6 }, (_, i) => run({ query: `CVE-2026-${i}`, at: NOW - (i + 1) * H * 1000, roots, facts: hits }));
    const t = statusText(list, opts({ sweeps }));
    expect(t.length).toBeLessThan(26_000);
    expect(t.match(/^## p\d+ /gm)!.length).toBeGreaterThan(5);
    for (const s of sweeps) expect(t).toContain(`Advisory sweep for ${s.query}, `);
    expect(t).toMatch(/- p0: affected · [\s\S]*\n- \d+ more affected, evidence left out: p\d+, /);
    expect(t).toMatch(/Advisory sweep for CVE-2026-5, 6h ago: GHSA-1[^\n]* · 30 affected, 10 patched\n/);
    expect(t).toContain("given as counts: pass `project`");
    const alone = sweepText(sweeps[0], Object.fromEntries(list.map((p) => [p.root, p.name])), NOW);
    expect(alone.length, "a check's own answer is bounded too").toBeLessThan(14_000);
    expect(statusText([list[0]], opts({ sweeps })).match(/- p0: affected/g), "one project fits every sweep").toHaveLength(6);
  });
  it("says a failed or running sweep says nothing yet", () => {
    expect(sweepText(run({ state: "error", err: "offline", adv: null }), nameOf, NOW)).toContain("failed, so it says nothing about any project: offline");
    expect(sweepText(run({ state: "matching" }), nameOf, NOW)).toContain("still running");
  });
});

describe("what the server tells the fleet session", () => {
  const rs = readFileSync(new URL("../src-tauri/src/mcp.rs", import.meta.url), "utf8");
  it("names the three tools in its instructions, with what starting a session does not mean", () => {
    const text = /const FLEET_INSTRUCTIONS: &str = "([\s\S]*?)";/.exec(rs)![1];
    for (const t of ["maint_status", "propose_maint_session", "propose_check", "unknown, not fine", "never say"]) expect(text).toContain(t);
  });
  it("is answered by a branch in mcp.ts for each", () => {
    const ts = readFileSync(new URL("../src/mcp.ts", import.meta.url), "utf8");
    for (const t of ["maint_status", "propose_maint_session", "propose_check"]) expect(ts).toContain(`call.tool === "${t}"`);
  });
});
