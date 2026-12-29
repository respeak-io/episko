import { describe, expect, it } from "vitest";
import "./localstorage"; // must precede the subject imports (state.ts reads it at load)
import { forgesPanelHtml, webAddress, type ForgePanel } from "../src/forgesview";
import { networkPanelHtml, proxySummary, type NetPanel } from "../src/proxyview";
import { branchesOverlay, missingCard, workOverlay, type BranchesView, type WorkView } from "../src/dashview";
import { depsOverlay, type DepsView } from "../src/depsview";
import { depTally } from "../src/deps";
import { NO_PROTECT } from "../src/branches";
import type { HostInfo, ProxyStatus } from "../src/forge";

const host = (o: Partial<HostInfo> = {}): HostInfo =>
  ({ web_url: "https://codeberg.org", ssh_hosts: [], label: "Forgejo", version: "17.0.0", login: null, has_token: false, ...o });
const forges = (o: Partial<ForgePanel> = {}): ForgePanel =>
  ({ hosts: [], checks: {}, draft: { url: "", ssh: "", token: "" }, busy: false, err: null, ...o });
const status = (o: Partial<ProxyStatus> = {}): ProxyStatus =>
  ({ mode: "env", url: "", bypass: "", inherited: [], warnings: [], error: null, ...o });
const net = (st: ProxyStatus | null, o: Partial<NetPanel> = {}): NetPanel =>
  ({ st, draft: { mode: st?.mode ?? "env", url: st?.url ?? "", bypass: st?.bypass ?? "" }, dirty: false, busy: null, err: null, probes: null, ...o });

describe("webAddress", () => {
  it("means https unless the address says otherwise", () => {
    expect(webAddress(" codeberg.org ")).toBe("https://codeberg.org");
    expect(webAddress("git.lan:3000/")).toBe("https://git.lan:3000");
    expect(webAddress("http://git.lan:3000")).toBe("http://git.lan:3000"); // the unencrypted confirm hangs off this
    expect(webAddress("https://x.org/git/")).toBe("https://x.org/git");
  });
  it("answers nothing for what has no web address", () => {
    for (const bad of ["", "  ", "ssh://git@x.org", "git@x.org:a/b", "javascript:alert(1)", "https://"]) expect(webAddress(bad), bad).toBe("");
  });
});

describe("the code hosts panel", () => {
  it("offers to remove a token only for a host that has one", () => {
    const draft = { url: "codeberg.org", ssh: "", token: "" };
    expect(forgesPanelHtml(forges({ hosts: [host()], draft }))).not.toContain("notoken|");
    expect(forgesPanelHtml(forges({ hosts: [host({ has_token: true })], draft }))).toContain("notoken|https://codeberg.org");
  });
  it("marks an unencrypted host, and escapes what a server said", () => {
    const html = forgesPanelHtml(forges({ hosts: [host({ web_url: "http://git.lan", login: "<b>x" })] }));
    expect(html).toContain("not encrypted");
    expect(html).not.toContain("<b><b>x");
  });
});

describe("a host that cannot be settled", () => {
  it("an unreadable list is not an empty one", () => {
    const html = forgesPanelHtml(forges({ listErr: "forges.json cannot be read" }));
    expect(html).toContain("cannot be read");
    expect(html).not.toContain("None yet");
  });
  it("the dashboard gives the reason instead of offering to add the host again", () => {
    const f = { is_repo: true, root: "/r", origin: "git@git.corp:o/r", host: "git.corp", slug: null };
    expect(missingCard("git", f)).toContain("knows no code host");
    const html = missingCard("git", { ...f, problem: "two hosts <fit>" });
    expect(html).toContain("two hosts &lt;fit");
    expect(html).not.toContain("knows no code host");
    expect(html).toContain("data-dashsetup");
    expect(html).toContain("Open Code hosts");
  });
});

describe("the network panel", () => {
  it("shows a setting that cannot be read as blocked, never as direct", () => {
    const st = status({ mode: "manual", error: "nothing connects" });
    expect(proxySummary(st)).toBe("Blocked");
    expect(networkPanelHtml(net(st))).toContain(`<div class="sync-err">nothing connects</div>`);
  });
  it("says which of the three states is in force", () => {
    expect(proxySummary(null)).toBe("…");
    expect(proxySummary(status())).toBe("No proxy");
    expect(proxySummary(status({ inherited: [{ name: "https_proxy", value: "http://p:1" }] }))).toBe("From the environment");
    expect(proxySummary(status({ mode: "manual", url: "http://p:3128" }))).toBe("p:3128");
  });
});

// A slow host answers late or in part, and an empty list must not pass for "there is nothing".
describe("what a view says before and without a whole answer", () => {
  const work = (o: Partial<WorkView> = {}): WorkView => ({
    groups: [], slug: "o/r", total: 0, shown: 0, filter: { kind: "all", labels: new Set(), free: false, query: "" },
    tally: { kinds: { all: 0, iss: 0, pr: 0 }, free: 0, labels: [] }, holder: () => null,
    on: { label: "Forgejo", checks: new Map() }, loading: false, missing: "", ...o,
  });
  it("calls the board empty only after it was read", () => {
    expect(workOverlay(work())).toContain("Nothing is open here.");
    const reading = workOverlay(work({ loading: true }));
    expect(reading).toContain("Reading Forgejo…");
    expect(reading).not.toMatch(/nothing (is )?open/i);
    const failed = workOverlay(work({ missing: "git.lan <b> took too long" }));
    expect(failed).toContain("took too long");
    expect(failed).not.toContain("<b> took");
    expect(failed).not.toMatch(/nothing (is )?open/i);
  });

  const deps = (o: Partial<DepsView> = {}): DepsView => ({
    tab: "prs", adv: [], cleared: [], prs: [], out: [], manifests: [], tools: [], tally: depTally([], [], []),
    picked: new Set(), outPicked: new Set(), headState: "none", outHeadState: "none", slug: "o/r", loading: false,
    host: "Forgejo", feed: false, scanning: "", scanned: "", scanError: "", reason: "", dashboard: null, ...o,
  });
  it("does not deny a bot's pull request while the list is read, or after it failed", () => {
    expect(depsOverlay(deps())).toContain("No open pull request from");
    expect(depsOverlay(deps({ loading: true }))).toContain("Reading Forgejo…");
    expect(depsOverlay(deps({ loading: true }))).not.toContain("No open pull request from");
    expect(depsOverlay(deps({ reason: "it timed out" }))).not.toContain("No open pull request from");
  });

  it("never calls a bot's pull request ready when its checks were not read", () => {
    const row = (checksRead: boolean, passed: number) => depsOverlay(deps({ prs: [{
      number: 4, title: "bump", url: "", author: "renovate", branch: "renovate/x", labels: [], draft: false,
      updatedAt: "2026-12-01T00:00:00Z", mergeable: "MERGEABLE", mergeState: "CLEAN", bot: "renovate", checksRead,
      checks: { total: passed, passed, failed: 0, pending: 0, skipped: 0 },
    }] }));
    expect(row(true, 1)).toContain("ready to land");
    expect(row(false, 0)).toContain("checks could not be read");
    expect(row(false, 0)).not.toContain("ready to land");
  });

  const branches = (prs: BranchesView["prs"]): string => branchesOverlay({
    tab: "branches", root: "/w", project: "w", rows: [], checkouts: [], picked: new Set(), cpicked: new Set(),
    filter: "all", query: "", now: 0, untouchedDays: 60, trunk: "origin/main", remoteName: "origin", protect: NO_PROTECT, prs, prsLoading: false,
    busy: false, prog: new Map(), loading: false, result: null, headState: "none", coHeadState: "none",
  });
  it("says which merged pull requests are missing, with a way to read on", () => {
    expect(branches({ available: true, reason: null, prs: [] })).not.toContain("data-dashbrreadon");
    for (const available of [true, false]) {
      const html = branches({ available, reason: "7 of 90 were not read in time", prs: [] });
      expect(html).toContain("7 of 90 were not read in time");
      expect(html).toContain("data-dashbrreadon");
    }
  });
});
