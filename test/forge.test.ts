import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  can, CHECK_GLYPH, checkoutHint, checksTip, checksWord, forgeLabel, hostSetup, rollupState, tokenPage, type ChecksRollup, type Forge,
} from "../src/forge";

const roll = (o: Partial<ChecksRollup>): ChecksRollup => ({ total: 0, passed: 0, failed: 0, pending: 0, skipped: 0, ...o });

describe("what a rollup is drawn as", () => {
  it("puts a failure before a wait and a wait before a pass", () => {
    expect(rollupState(roll({ total: 3, passed: 1, failed: 1, pending: 1 }))).toBe("fail");
    expect(rollupState(roll({ total: 2, passed: 1, pending: 1 }))).toBe("pending");
    expect(rollupState(roll({ total: 2, passed: 1, skipped: 1 }))).toBe("pass");
  });
  it("tells nothing ran apart from everything skipped, and neither is a pass", () => {
    expect(rollupState(roll({}))).toBe("none");
    expect(checksWord(roll({}))).toBe("no checks");
    expect(rollupState(roll({ total: 2, skipped: 2 }))).toBe("skip");
    expect(checksWord(roll({ total: 2, skipped: 2 }))).toBe("2 skipped");
  });
  it("counts what the state is about", () => {
    expect(checksWord(roll({ total: 5, passed: 2, failed: 3 }))).toBe("3 of 5 failing");
    expect(checksWord(roll({ total: 5, passed: 4, pending: 1 }))).toBe("1 of 5 running");
    expect(checksWord(roll({ total: 5, passed: 4, skipped: 1 }))).toBe("4 passed");
  });
});

describe("the words that follow the host", () => {
  it("names no host it does not know", () => {
    expect(forgeLabel({ label: "Gitea" })).toBe("Gitea");
    expect(forgeLabel(null)).toBe("the code host");
  });
  it("offers gh only where gh works", () => {
    expect(checkoutHint({ kind: "github" }, 7)).toBe("gh pr checkout 7");
    expect(checkoutHint({ kind: "forgejo" }, 7)).toBe("git fetch origin pull/7/head:pr-7 && git switch pr-7");
  });
  it("keeps a subpath install's path", () => {
    expect(tokenPage("https://x.org/git/")).toBe("https://x.org/git/user/settings/applications");
  });
});

const caps = { ranges: false, review_extras: false, advisories: false, accounts: false };
const forgejo: Forge = { kind: "forgejo", label: "Forgejo", host: "git.x.org:8443", web_url: "https://git.x.org:8443/f", slug: "o/r", login: "ana", caps };

describe("what a control may offer", () => {
  it("hides only what a known host lacks", () => {
    expect(can(null, "ranges")).toBe(true);
    expect(can(forgejo, "ranges")).toBe(false);
    expect(can({ caps: { ...caps, accounts: true } }, "accounts")).toBe(true);
  });
});

describe("what setting up a host starts from", () => {
  const f = (origin: string | null, host: string | null, forge: Forge | null = null) => hostSetup({ origin, host, forge });
  it("keeps an http remote's scheme and port, and never carries its credentials", () => {
    expect(f("http://ana:s3cret@git.x.org:3000/o/r.git", "git.x.org")).toEqual({ webUrl: "http://git.x.org:3000", sshHost: "" });
  });
  it("says an ssh remote's host as such, and guesses no address for an alias", () => {
    expect(f("git@git.x.org:o/r.git", "git.x.org")).toEqual({ webUrl: "https://git.x.org", sshHost: "git.x.org" });
    expect(f("work:o/r.git", "work")).toEqual({ webUrl: "", sshHost: "work" });
  });
  it("opens a configured host on its own address, and offers nothing where there is nothing to set up", () => {
    expect(f("git@git.x.org:o/r.git", "git.x.org", forgejo)).toEqual({ webUrl: forgejo.web_url, sshHost: "" });
    expect(f(null, null)).toBeNull();
    expect(f("git@github.com:o/r.git", "github.com")).toBeNull();
  });
});

describe("the check mark's tooltip", () => {
  it("names the first failures and counts the rest", () => {
    const checks = roll({ total: 5, passed: 2, failed: 3 });
    expect(checksTip({ number: 1, checks, failing: ["build", "e2e"] })).toBe("Checks: 3 of 5 failing · build, e2e +1");
    expect(checksTip({ number: 1, checks: roll({ total: 2, passed: 2 }), failing: [] })).toBe("Checks: 2 passed");
  });
});

// The structs and the interfaces have two authors and nothing else compares them.
describe("the wire mirrors the backend", () => {
  const ts = readFileSync(new URL("../src/forge.ts", import.meta.url), "utf8");
  const rs = (f: string) => readFileSync(new URL(`../src-tauri/src/${f}`, import.meta.url), "utf8");
  const strip = (s: string) => s.replace(/\/\/.*$/gm, "");
  const body = (src: string, head: string) => {
    const i = src.indexOf(head);
    return i < 0 ? "" : strip(src.slice(i + head.length)).split("}")[0];
  };
  const names = (b: string, re: RegExp) => [...b.matchAll(re)].map((m) => m[1]).sort();
  for (const [file, struct, iface] of [
    ["codehost.rs", "Caps", "Caps"], ["codehost.rs", "ForgeFacts", "Forge"], ["codehost.rs", "ChecksRollup", "ChecksRollup"],
    ["codehost.rs", "PrHead", "PrHead"], ["codehost.rs", "PrChecksRow", "PrChecks"], ["codehost.rs", "PrChecksRead", "PrChecksRead"],
    ["hosts.rs", "HostInfo", "HostInfo"], ["proxy.rs", "InheritedVar", "InheritedVar"],
    ["proxy.rs", "ProxyStatus", "ProxyStatus"], ["proxy.rs", "ProxyProbe", "ProxyProbe"],
  ]) {
    it(`${struct} (${file})`, () => {
      const want = names(body(rs(file), `pub(crate) struct ${struct} {`), /\bpub (\w+):/g);
      expect(want.length).toBeGreaterThan(1);
      expect(names(body(ts, `export interface ${iface} {`), /(\w+)\??:/g)).toEqual(want);
    });
  }
  it("has a glyph for every check state the backend can send", () => {
    const words = names(body(rs("codehost.rs"), "pub(crate) enum CheckState {"), /(\w+),/g).map((w) => w.toLowerCase());
    expect(words).toHaveLength(5);
    expect(Object.keys(CHECK_GLYPH).sort()).toEqual([...words, "none"].sort());
  });
});
