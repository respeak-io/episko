import "./localstorage"; // must precede modules that read localStorage
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { Cost } from "../src/maintsources";
import { SEND_GROUPS } from "../src/maintsetup";
import { providerAdapter } from "../src/providers";
import { AGENT_NAMES, installCommand, INSTALL_PAGE, MAIN_AGENTS, roadKind, SIGN_IN } from "../src/providers/signin";
import {
  changes, needsHost, offeredModes, placed, placeOf, proxyProblem, secsOf, soundPick, toggleAsk, toggleTour,
  totalMins, usable, withSound, writerOf, type Draft, type LoginWord, type PlaceFacts,
} from "../src/setup";
import { legOf } from "../src/setupscenes";
import { soundDefaults } from "../src/sound";
import { pickerChapters } from "../src/tour";

const ALL: Cost[] = ["local", "forge", "public", "tool", "remote"];
const draft = (over: Partial<Draft> = {}): Draft => ({
  agent: "claude", modes: { claude: "default", codex: "default" }, maint: false, asks: ALL, sums: true,
  group: "subheader", sound: "always", tours: ["quickstart"], ...over,
});
const every = new Set([0, 1, 2, 3, 4, 5]);

describe("what the setup stores", () => {
  it("stores nothing when nothing was changed", () => {
    expect(changes(draft(), draft(), every, true)).toEqual({ modes: [] });
  });
  it("stores only what differs", () => {
    const c = changes(draft(), draft({ agent: "codex", modes: { claude: "plan", codex: "default" }, group: "chip", sound: "off", sums: false }), every, true);
    expect(c).toEqual({ agent: "codex", modes: [["claude", "plan"]], group: "chip", sound: "off", sums: false });
  });
  it("leaves a step alone that nobody saw", () => {
    const now = draft({ agent: "codex", modes: { claude: "plan" }, maint: true, group: "off", sound: "off" });
    expect(changes(draft(), now, new Set([0, 4]), false)).toEqual({ agent: "codex", modes: [] });
  });
  it("takes a first Maintenance off as an answer, and an unchanged later one as none", () => {
    expect(changes(draft(), draft(), every, false).maint).toEqual({ on: false, asks: ALL });
    expect(changes(draft(), draft(), every, true).maint).toBeUndefined();
  });
  it("stores Maintenance's questions only while it is on", () => {
    expect(changes(draft({ maint: true }), draft({ maint: true, asks: ["local"] }), every, true).maint).toEqual({ on: true, asks: ["local"] });
    expect(changes(draft(), draft({ asks: ["local"] }), every, true).maint).toBeUndefined();
  });
});

describe("the draft's switches", () => {
  it("switches Maintenance off with its last question, and offers them all again", () => {
    const one = toggleAsk(draft({ maint: true, asks: ["local", "forge"] }), "forge", ALL);
    expect(one).toMatchObject({ maint: true, asks: ["local"] });
    expect(toggleAsk(one, "local", ALL)).toMatchObject({ maint: false, asks: ALL });
  });
  it("brings the required chapter along, and takes the rest away with it", () => {
    const ch = pickerChapters();
    expect(toggleTour([], "cost", ch)).toEqual(["quickstart", "cost"]);
    expect(toggleTour(["quickstart", "cost"], "cost", ch)).toEqual(["quickstart"]);
    expect(toggleTour(["quickstart", "cost"], "quickstart", ch)).toEqual([]);
  });
  it("adds the chapters' lengths up", () => {
    expect([secsOf("90s"), secsOf("3 min"), secsOf("soon")]).toEqual([90, 180, 0]);
    expect(totalMins([{ mins: "3 min" }, { mins: "90s" }])).toBe("4.5 min");
    for (const c of pickerChapters()) expect(secsOf(c.mins), c.id).toBeGreaterThan(0);
  });
  it("round-trips the sound", () => {
    const p = soundDefaults();
    for (const s of ["always", "away", "off"] as const) expect(soundPick(withSound(p, s))).toBe(s);
    expect(withSound(p, "off").events).toEqual(p.events);
  });
  it("covers exactly the groups Maintenance's own dialog asks about", () => {
    expect(SEND_GROUPS.map((g) => g.cost)).toEqual(ALL);
  });
});

describe("who can work", () => {
  const says = (s: Record<string, LoginWord>) => (id: string) => s[id] ?? "missing";
  it("holds back only on a clear no", () => {
    expect((["in", "unknown", "out", "missing"] as const).map(usable)).toEqual([true, true, false, false]);
  });
  it("lets Codex write when Claude Code is signed out, and never another agent", () => {
    expect(writerOf(says({ claude: "in", codex: "in" }))).toBe("claude");
    expect(writerOf(says({ claude: "out", codex: "in" }))).toBe("codex");
    expect(writerOf(says({ claude: "out", antigravity: "unknown" }))).toBeNull();
  });
  it("can name, install and sign in each agent it lists", () => {
    for (const id of MAIN_AGENTS) {
      expect(AGENT_NAMES[id], id).toBeTruthy();
      expect(SIGN_IN[id], id).toBeTruthy();
      expect(providerAdapter(id), id).toBeTruthy();
      for (const win of [true, false]) expect(installCommand(id, win) ?? INSTALL_PAGE[id], id).toBeTruthy();
    }
  });
  it("types no command that would run itself", () => {
    const typed = [...Object.values(SIGN_IN), ...MAIN_AGENTS.flatMap((id) => [installCommand(id, true), installCommand(id, false)])];
    for (const c of typed) if (c) expect(c).not.toMatch(/[\r\n]/);
  });
});

describe("the road", () => {
  it("knows where every mode stops", () => {
    const at = (p: string) => Object.fromEntries((providerAdapter(p)!.permissionModes ?? []).map((m) => [m.id, roadKind(p, m.id, m.asks)]));
    expect(at("claude")).toEqual({ default: "edit", plan: "plan", acceptEdits: "cmd", auto: "none", dontAsk: "read", bypassPermissions: "none" });
    expect(at("codex")).toEqual({ default: "cmd", "on-request": "cmd", "read-only": "read", auto: "none", bypass: "none" });
    expect(at("antigravity")).toEqual({ default: "cmd", "accept-edits": "cmd", auto: "none", plan: "plan" });
  });
  it("offers no mode without checks, unless it is the one in use", () => {
    const modes = providerAdapter("claude")!.permissionModes!;
    expect(offeredModes(modes, "default").map((m) => m.id)).toEqual(["default", "plan", "acceptEdits", "auto"]);
    expect(offeredModes(modes, "bypassPermissions").map((m) => m.id)).toContain("bypassPermissions");
  });
});

describe("where a folder's remote points", () => {
  const f = (over: Partial<PlaceFacts> = {}): PlaceFacts => ({ origin: "git@git.example.org:a/b.git", host: "git.example.org", ...over });
  const setup = { webUrl: "https://git.example.org", sshHost: "git.example.org" };
  it("asks nothing of a folder that has no host", () => {
    expect(placeOf(null, true, "in", null)).toEqual({ kind: "reading" });
    expect(placeOf(f(), false, "in", null)).toEqual({ kind: "plain" });
    expect(placeOf(f({ origin: null, host: null }), true, "in", null)).toEqual({ kind: "alone" });
  });
  it("reads GitHub through gh", () => {
    const gh = f({ origin: "git@github.com:a/b.git", host: "github.com" });
    expect(placed(placeOf(gh, true, "in", null))).toBe(true);
    expect(placeOf(gh, true, "out", null)).toEqual({ kind: "gh", missing: false });
    expect(placeOf(gh, true, "missing", null)).toEqual({ kind: "gh", missing: true });
  });
  it("offers a token for a host it may be able to read, and none for one it cannot", () => {
    expect(placeOf(f(), true, "in", setup)).toEqual({ kind: "token", host: "git.example.org", setup });
    expect(needsHost(placeOf(f(), true, "in", setup))).toBe(true);
    expect(placeOf(f({ host: "gitlab.com" }), true, "in", { webUrl: "https://gitlab.com", sshHost: "" })).toEqual({ kind: "other", host: "gitlab.com" });
  });
  it("takes a host that is set up as joined", () => {
    const p = placeOf(f({ forge: { kind: "forgejo", label: "Forgejo", host: "git.example.org" } }), true, "missing", setup);
    expect(p).toEqual({ kind: "in", host: "git.example.org", label: "Forgejo" });
  });
});

describe("the proxy's address", () => {
  it("takes what proxy.rs takes", () => {
    expect(proxyProblem("http://proxy.example.com:8080")).toBeNull();
    for (const bad of ["", "proxy:8080", "https://p:1", "http://p", "http://me:pw@p:8080"]) expect(proxyProblem(bad), bad).toBeTruthy();
  });
});

describe("the drawings", () => {
  it("joins two boxes that face each other with a straight line", () => {
    expect(legOf([0, 0, 100, 100], [200, 0, 100, 100])).toBe("M103 50C155 50 145 50 197 50".replace("155", String(103 + 94 * .55)).replace("145", String(197 - 94 * .55)));
  });
});

// Joined by string, like main.ts's dispatcher: a `data-su` verb without a branch is a dead control.
describe("every control of the setup does something", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const pages = read("src/setupview.ts"), ui = read("src/setupui.ts");
  const sources = [pages, read("src/setupscenes.ts"), read("index.html")].join("\n");
  const offered = new Set([...sources.matchAll(/data-su="([a-z]+)/g), ...pages.matchAll(/act: [`"]([a-z]+)/g), ...pages.matchAll(/\b(?:go|quiet|small)\("([a-z]+)/g), ...pages.matchAll(/\bsmall\(`([a-z]+)/g)].map((m) => m[1]));
  const table = ui.slice(ui.indexOf("const DO:"), ui.indexOf("\n};", ui.indexOf("const DO:")));
  const handled = new Set([...table.matchAll(/^ {2}([a-z]+): \(/gm)].map((m) => m[1]));

  it("finds both halves", () => { expect(offered.size).toBeGreaterThan(18); expect(handled.size).toBeGreaterThan(18); });
  it("dispatches everything it offers", () => { expect([...offered].filter((a) => !handled.has(a))).toEqual([]); });
  it("offers everything it dispatches", () => { expect([...handled].filter((a) => !offered.has(a))).toEqual([]); });
  it("sends no Enter of its own", () => {
    expect([...ui.matchAll(/write_pty", \{[^}]*data: ([\w.]+)/g)].map((m) => m[1])).toEqual(["term.cmd"]);
    expect(ui).not.toMatch(/\\r"/);
  });
});
