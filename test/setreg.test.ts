import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { SYNC_KEYS } from "../src/sync";
import {
  allowedText, checkSet, denied, DENY_KEY_PATTERN, DENY_KEYS, DENY_SETS, registryOf, valueLabel, type RegControl, type RegTab,
} from "../src/setreg";

const SRC = new URL("../src/", import.meta.url);
const ALL_SRC = readdirSync(SRC).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(new URL(f, SRC), "utf8")).join("\n");
const SETTINGS = readFileSync(new URL("settings.ts", SRC), "utf8");

// A miniature of SET_TABS: the shapes the registry reads, with their live values in `now`.
const now = { sort: "manual", sound: true, closeAsk: true, fetch: false, every: "300000", model: "auto", tools: false, ask: false };
const tabs: RegTab[] = [
  { id: "sidebar", label: "Sidebar", controls: () => [
    { kind: "seg", set: "sort", key: "cc-sort", label: "Sort", active: () => now.sort,
      segs: () => [{ value: "manual", label: "Manual" }, { value: "active", label: "Active" }] },
    { kind: "wtpreview", id: "wtgroup", key: "cc-worktree-group", label: "Worktree grouping", active: () => "subheader",
      segs: () => [{ value: "off", label: "Off" }, { value: "subheader", label: "Subheader" }] },
    { kind: "title", id: "title", key: "cc-title", label: "Clean up session names" },
  ] },
  { id: "launching", label: "Launching", controls: () => [
    { kind: "toggle", set: "agenttools", key: "cc-agent-tools", label: "Let agents run tasks through Episko", on: () => now.tools },
    { kind: "toggle", set: "spawn:on", key: "cc-agent-spawn", label: "Let agents start sessions of their own", on: () => true,
      cadence: { set: "spawn:depth", label: "Levels deep", active: () => "3", segs: () => [{ value: "1", label: "1" }, { value: "3", label: "3" }] } },
    { kind: "toggle", set: "spawn:ask", key: "cc-agent-spawn", label: "Ask before an agent starts a session", on: () => now.ask },
    { kind: "seg", set: "permmode:claude", key: "cc-perm-modes", label: "Permission mode", active: () => "default",
      segs: () => [{ value: "default", label: "Ask" }, { value: "bypassPermissions", label: "Bypass" }] },
    { kind: "toggle", set: "closeask", key: "cc-close-ask", label: "Ask before closing a finished session", on: () => now.closeAsk },
    { kind: "toggle", id: "plugin:x", set: "plugin:x", label: "X plugin", on: () => false, disabled: () => true },
  ] },
  { id: "model", label: "Model", controls: () => [
    { kind: "seg", set: "eskmodel", key: "cc-episko-model", label: "Episko's model", active: () => now.model,
      segs: () => [{ value: "auto", label: "Auto" }, { value: "claude", label: "Claude Code" }, { value: "api:k1", label: "Local" }] },
    { kind: "eskApis", id: "eskapis", key: "cc-episko-apis", label: "Model APIs" },
  ] },
  { id: "attention", label: "Attention", controls: () => [
    { kind: "sound", id: "sound", key: "cc-sound", label: "Sounds" },
    { kind: "toggle", set: "fetch:on", key: "cc-autofetch", label: "Fetch for the session on screen", on: () => now.fetch,
      cadence: { set: "fetch:every", label: "At most every", active: () => now.every,
        segs: () => [{ value: "60000", label: "1 min" }, { value: "300000", label: "5 min" }] } },
    { kind: "multi", set: "untrust", key: "cc-trusted", label: "Trusted projects", on: () => [], segs: () => [] } as RegControl,
    { kind: "action", set: "perf:reload", label: "Reload the interface" },
    { kind: "sync", id: "syncserver", label: "Sync server" },
  ] },
];
const PANELS = { sound: () => now.sound, title: () => true };
const reg = () => registryOf(tabs, PANELS);
const find = (k: string) => reg().find((e) => e.key === k);

describe("registryOf", () => {
  it("lists a seg with its values and reads it live", () => {
    const e = find("sort")!;
    expect(e).toMatchObject({ tab: "sidebar", tabLabel: "Sidebar", row: "sort", store: "cc-sort", kind: "choice", label: "Sort" });
    expect(e.values).toEqual([{ value: "manual", label: "Manual" }, { value: "active", label: "Active" }]);
    now.sort = "active";
    expect(e.read()).toBe("active");
    now.sort = "manual";
    expect(find("wtgroup")).toMatchObject({ row: "wtgroup", kind: "choice", values: [{ value: "off", label: "Off" }, { value: "subheader", label: "Subheader" }] });
  });
  it("lists a toggle as on or off, and its cadence as a choice on the same row", () => {
    expect(find("closeask")).toMatchObject({ kind: "switch", row: "closeask", values: [{ value: "on", label: "On" }, { value: "off", label: "Off" }] });
    expect(find("closeask")!.read()).toBe("on");
    expect(find("fetch:on")!.read()).toBe("off");
    expect(find("fetch:every")).toMatchObject({ row: "fetch:on", store: "cc-autofetch", label: "Fetch for the session on screen · At most every", kind: "choice" });
    expect(find("fetch:every")!.read()).toBe("300000");
  });
  it("lists a panel's own switch under the panel's id, flipped by the panel", () => {
    expect(find("sound")).toMatchObject({ kind: "switch", panel: "sound", row: "sound", tab: "attention", label: "Sounds" });
    expect(find("sound")!.read()).toBe("on");
    expect(find("title")).toMatchObject({ panel: "title", tab: "sidebar" });
  });
  it("allows Episko's model, a plain choice", () => {
    expect(find("eskmodel")).toMatchObject({ store: "cc-episko-model", values: [{ value: "auto", label: "Auto" }, { value: "claude", label: "Claude Code" }, { value: "api:k1", label: "Local" }] });
  });
  it("leaves out the denylist, lists of items, actions, credentials, sync and a disabled switch", () => {
    const keys = reg().map((e) => e.key);
    for (const k of ["agenttools", "spawn:on", "spawn:depth", "spawn:ask", "permmode:claude", "plugin:x", "untrust", "perf:reload", "syncserver", "eskapis"]) {
      expect(keys).not.toContain(k);
    }
    expect(keys).toEqual(["sort", "wtgroup", "title", "closeask", "eskmodel", "sound", "fetch:on", "fetch:every"]);
  });
});

describe("the denylist", () => {
  it("names the tools agents get, what they may start, permission modes, sync, accounts, tokens and APIs", () => {
    for (const k of ["cc-agent-tools", "cc-agent-spawn", "cc-perm-modes", "cc-perm-mode", "cc-claude-accounts", "cc-episko-apis", "cc-memory-sync"]) {
      expect(denied("anything", k), k).toBe(true);
      expect(denied(k), k).toBe(true);
    }
    for (const k of ["cc-sync-devices", "cc-sync-exclude", "cc-sync-memory"]) expect(denied("x", k), k).toBe(true);
    for (const v of ["agenttools", "spawn:on", "spawn:ask", "spawn:depth", "permmode:claude", "permmode:codex", "plugin:antigravity", "introspect", "md:remote", "maint:on", "channel"]) {
      expect(denied(v), v).toBe(true);
    }
  });
  it("lets the rest through, Episko's model included", () => {
    for (const v of ["sort", "eskmodel", "sound", "fetch:every", "md:width", "closeask"]) expect(denied(v), v).toBe(false);
    expect(denied("eskmodel", "cc-episko-model")).toBe(false);
  });
  it("names keys and verbs the app still has", () => {
    for (const k of DENY_KEYS) expect(ALL_SRC, k).toContain(`"${k}"`);
    expect(Object.keys(SYNC_KEYS).filter((k) => DENY_KEY_PATTERN.test(k)).length).toBeGreaterThan(5);
    for (const v of DENY_SETS) expect(SETTINGS, v).toMatch(new RegExp(`set: [\`"]${v.replace(/[:]/g, "\\:")}`));
    // The ask-before-start switch is a row of cc-agent-spawn, which the denylist names.
    expect(SETTINGS).toMatch(/set: "spawn:ask", key: "cc-agent-spawn"/);
  });
});

describe("checkSet", () => {
  it("takes a known key and one of its values", () => {
    const r = checkSet(reg(), "sort", "active");
    expect(r.ok && r.entry.key === "sort" && r.value).toBe("active");
  });
  it("reads a switch from the words and types an agent sends", () => {
    for (const [v, want] of [["off", "off"], [false, "off"], ["False", "off"], [0, "off"], ["on", "on"], [true, "on"], ["yes", "on"]] as const) {
      const r = checkSet(reg(), "sound", v);
      expect(r.ok ? r.value : r.reason, String(v)).toBe(want);
    }
  });
  it("takes an option's label when it names exactly one", () => {
    const r = checkSet(reg(), "eskmodel", "claude code");
    expect(r.ok && r.value).toBe("claude");
  });
  it("refuses a denied key with the reason, never the list", () => {
    for (const k of ["agenttools", "spawn:ask", "permmode:claude", "cc-agent-tools", "cc-sync-devices"]) {
      const r = checkSet(reg(), k, "on");
      expect(r.ok, k).toBe(false);
      if (!r.ok) { expect(r.miss).toBe(false); expect(r.reason).toContain("not a setting an agent may change"); }
    }
  });
  it("calls an unknown key, a bad value or no key a miss", () => {
    for (const [k, v] of [["nope", "on"], ["sort", "sideways"], ["sound", "maybe"], ["", "on"], [undefined, "on"], ["sort", null], ["sort", ["manual"]]] as const) {
      const r = checkSet(reg(), k, v);
      expect(!r.ok && r.miss, `${k}=${v}`).toBe(true);
    }
    const r = checkSet(reg(), "sort", "sideways");
    expect(!r.ok && r.reason).toContain("it takes manual, active");
  });
});

describe("what an agent is told", () => {
  it("lists every setting it may change with its values and what is set now", () => {
    const t = allowedText(reg());
    expect(t).toContain("sort · Sidebar › Sort: manual | active; now manual");
    expect(t).toContain("fetch:every · Attention › Fetch for the session on screen · At most every: 60000 (1 min) | 300000 (5 min); now 300000");
    expect(t).toContain("eskmodel · Model › Episko's model: auto | claude (Claude Code) | api:k1 (Local); now auto");
    expect(t).not.toContain("agenttools");
  });
  it("names a value by its label", () => {
    expect(valueLabel(find("fetch:every")!, "60000")).toBe("1 min");
    expect(valueLabel(find("fetch:every")!, "7")).toBe("7");
  });
});
