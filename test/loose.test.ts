import { describe, it, expect } from "vitest";
import "./localstorage"; // must precede the subject imports
import { inLoose, LOOSE_LABEL, looseAgent, startMode } from "../src/loose";
import { inFleet } from "../src/fleetagent";
import { providerAskMode, providerPermissionMode } from "../src/providers";
import { CLAUDE_CLI, type AgentCli } from "../src/types";

const HOME = "C:\\Users\\Me";
const FLEET = "C:\\Users\\Me\\AppData\\Roaming\\io.respeak.episko\\fleet";
const cli = (id: string, caps: AgentCli["capabilities"] = ["session-state", "launch-permissions"]): AgentCli =>
  ({ id, label: id, mark: "", bin: id, path: `/bin/${id}`, capabilities: caps });

describe("inLoose: the home folder exactly, never a prefix", () => {
  it("is home in any spelling the OS hands back", () => {
    expect(inLoose(HOME, HOME)).toBe(true);
    expect(inLoose("c:/users/me/", HOME)).toBe(true);
    expect(inLoose("/home/me", "/home/me/")).toBe(true);
  });
  it("is never a project under home, nor the fleet folder that lives there too", () => {
    expect(inLoose("C:\\Users\\Me\\code\\episko", HOME)).toBe(false);
    expect(inLoose(FLEET, HOME)).toBe(false);
    expect(inFleet(FLEET, FLEET) && !inLoose(FLEET, HOME)).toBe(true);
    expect(inLoose("C:\\Users\\Mel", HOME)).toBe(false); // a sibling sharing the prefix
  });
  it("is nothing before the backend named home, nor for an empty folder", () => {
    expect(inLoose(HOME, "")).toBe(false);
    expect(inLoose("", HOME)).toBe(false);
  });
  it("is labelled in English, like the rest of the app", () => {
    expect(LOOSE_LABEL).toBe("No project");
  });
});

describe("looseAgent: Episko's model if it is a CLI, else an agent that can be told to ask", () => {
  const codex = cli("codex");
  const terminalOnly = cli("aider", []);
  it("takes Claude when Episko's model is Claude Code, whatever the default agent", () => {
    expect(looseAgent({ kind: "claude" }, codex, providerAskMode)).toBe(CLAUDE_CLI);
  });
  it("takes the default agent when Episko's model is an API or nothing, if it can ask", () => {
    const api = { kind: "api" as const, entryId: "a", format: "openai" as const, baseUrl: "https://x", quick: "q", strong: "s" };
    expect(looseAgent(api, codex, providerAskMode)).toBe(codex);
    expect(looseAgent(null, codex, providerAskMode)).toBe(codex);
    expect(looseAgent(null, CLAUDE_CLI, providerAskMode)).toBe(CLAUDE_CLI);
  });
  it("takes Codex when Episko's model is Codex and it is installed, else the default agent", () => {
    const spec = { kind: "codex" as const, quick: "", strong: "" };
    const installed = (id: string) => (id === codex.id ? codex : undefined);
    expect(looseAgent(spec, CLAUDE_CLI, providerAskMode, installed)).toBe(codex);
    expect(looseAgent(spec, CLAUDE_CLI, providerAskMode), "not installed").toBe(CLAUDE_CLI);
  });
  it("falls back to Claude for an agent no launch flag can make ask", () => {
    expect(looseAgent(null, terminalOnly, providerAskMode)).toBe(CLAUDE_CLI);
    expect(looseAgent(null, cli("antigravity"), providerAskMode)).toBe(CLAUDE_CLI);
  });
});

describe("startMode: a session without a project always asks", () => {
  it("never sends bypass, auto or a project's own mode for one", () => {
    for (const chosen of ["bypassPermissions", "auto", "dontAsk", "acceptEdits", "plan", "default", null]) {
      const m = startMode(chosen, true, providerAskMode(CLAUDE_CLI.id));
      expect(m, String(chosen)).toBe("ask");
    }
    expect(startMode("bypass", true, providerAskMode("codex"))).toBe("ask");
  });
  it("asks with an id no Settings choice offers, so it cannot be one that runs unattended", () => {
    // Claude's is spelled out (pty.rs maps "ask" to --permission-mode default), never Manual's silence;
    // Codex's pins untrusted + read-only in agent.rs, since on-request defers to config.toml's sandbox.
    for (const p of [CLAUDE_CLI.id, "codex"]) {
      expect(providerAskMode(p), p).toBe("ask");
      expect(providerPermissionMode(p, "ask")?.id, p).not.toBe("ask");
    }
  });
  it("leaves every other launch to the chosen mode, standard as no flag", () => {
    expect(startMode("bypassPermissions", false, "ask")).toBe("bypassPermissions");
    expect(startMode("default", false, "ask")).toBe(null);
    expect(startMode(null, false, "ask")).toBe(null);
  });
});
