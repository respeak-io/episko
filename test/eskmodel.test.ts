import { describe, expect, it } from "vitest";
import {
  clampApis, clampChoice, clampCodex, codexModelsText, codexProblem, contextOf, entryProblem, modelOptions, modelsOf, newEntryId, NO_MODEL, noModelText, resolveBackend,
  sameServer, specOf, urlProblem, validEntryId, windowText, windowWarning, type ApiEntry, type ApiWindow, type CodexState,
} from "../src/eskmodel";

const api = (id: string, over: Partial<ApiEntry> = {}): ApiEntry =>
  ({ id, name: `API ${id}`, format: "openai", baseUrl: "https://api.example/v1", quick: "small", strong: "big", ...over });

describe("Episko's model", () => {
  it("narrows a stored choice, and anything unknown is Auto", () => {
    expect(clampChoice("claude")).toBe("claude");
    expect(clampChoice("codex")).toBe("codex");
    expect(clampChoice("api:api-1x2y3z")).toBe("api:api-1x2y3z");
    for (const bad of [null, "", "Codex", "gemini", "api:", "api:../x", 3, { kind: "claude" }]) expect(clampChoice(bad)).toBe("auto");
  });

  it("passes over a CLI that is signed out, and says which one", () => {
    const cx: CodexState = { found: true, quick: "", strong: "" };
    expect(resolveBackend("auto", [], true, cx, ["claude"])?.kind).toBe("codex");
    expect(resolveBackend("auto", [api("a")], true, cx, ["claude", "codex"])?.kind).toBe("api");
    expect(resolveBackend("claude", [api("a")], true, cx, ["claude"])).toBeNull();
    expect(resolveBackend("codex", [], true, cx, ["codex"])).toBeNull();
    expect(resolveBackend("auto", [], true, cx, [])?.kind).toBe("claude");
    expect(noModelText(true, ["claude"])).toContain("Claude Code is not signed in");
    expect(noModelText(false, ["codex"])).toContain("Codex is not signed in");
    expect(noModelText(false, [])).toBe(NO_MODEL);
    expect(modelOptions([], true, cx, ["claude"]).find((o) => o.value === "claude")?.sub).toContain("claude auth login");
  });

  it("keeps only API entries it can send", () => {
    const raw = [
      api("a"), api("a", { name: "dup" }), { ...api("b"), format: "grpc" }, { ...api("c"), name: " " },
      { ...api("d"), baseUrl: "ftp://x" }, api("../e"), null, "x", { ...api("f"), quick: 4, name: "  F  " },
    ];
    const out = clampApis(raw);
    expect(out.map((e) => e.id)).toEqual(["a", "f"]);
    expect(out[1]).toMatchObject({ name: "F", quick: "", strong: "big" });
    expect(clampApis("[]")).toEqual([]);
    expect(clampApis(null)).toEqual([]);
    expect(clampApis(Array.from({ length: 20 }, (_, i) => api(`k${i}`)))).toHaveLength(12);
  });

  it("narrows a context window and sends it only when the entry has one", () => {
    const wins = [200_000, 4096.5, "8192", 10, 20_000_000, -4096, null].map((context, i) => ({ ...api(`w${i}`), context }));
    expect(clampApis(wins).map((e) => e.context)).toEqual([200_000, undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(specOf(api("a", { context: 200_000 }))).toMatchObject({ contextWindow: 200_000 });
    expect("contextWindow" in specOf(api("a"))).toBe(false);
    expect(contextOf("")).toEqual({ problem: null });
    expect(contextOf(" 200,000 ")).toEqual({ context: 200_000, problem: null });
    expect(contextOf("200.000").context).toBe(200_000);
    for (const bad of ["lots", "0", "512", "99999999999"]) expect(contextOf(bad).problem, bad).toMatch(/whole number/);
  });

  it("says what Test found about the window, and warns when a read would crawl", () => {
    const w = (over: Partial<ApiWindow>): ApiWindow => ({ tokens: 4096, server: "ollama", basis: "running", ...over });
    expect(windowText(w({}))).toBe("Context: 4,096 tokens (Ollama, loaded)");
    expect(windowText(w({ basis: "default" }))).toBe("Context: 4,096 tokens (Ollama, not loaded, so its default)");
    expect(windowText(w({ tokens: 32_768, server: "lmstudio", basis: "max" }))).toBe("Context: 32,768 tokens (LM Studio, not loaded, so a guess)");
    expect(windowText(w({ tokens: 32_768, server: null, basis: "assumed" }))).toBe("Context: 32,768 tokens (assumed: the server does not say)");
    expect(windowWarning(w({}))).toMatch(/num_ctx.*OLLAMA_CONTEXT_LENGTH/);
    expect(windowWarning(w({ server: "lmstudio" }))).toMatch(/LM Studio/);
    expect(windowWarning(w({ server: null, basis: "entry" }))).toMatch(/Context window/);
    expect(windowWarning(w({ tokens: 8192 }))).toBeNull();
  });

  it("resolves Auto to Claude when it is there, else the first API, else nothing", () => {
    const apis = [api("one"), api("two")];
    expect(resolveBackend("auto", apis, true)).toEqual({ kind: "claude" });
    expect(resolveBackend("auto", apis, null), "before the probe answers nothing changes").toEqual({ kind: "claude" });
    expect(resolveBackend("auto", apis, false)).toEqual(specOf(apis[0]));
    expect(resolveBackend("auto", [], false)).toBeNull();
    expect(resolveBackend("api:two", apis, true)).toEqual(specOf(apis[1]));
    expect(resolveBackend("api:gone", apis, true), "a removed API reads as Auto").toEqual({ kind: "claude" });
    expect(resolveBackend("claude", apis, false)).toBeNull();
    expect(specOf(apis[0])).toEqual({ kind: "api", entryId: "one", format: "openai", baseUrl: "https://api.example/v1", quick: "small", strong: "big" });
  });

  const codex = (over: Partial<CodexState> = {}): CodexState => ({ found: true, quick: "", strong: "", ...over });

  it("takes Codex when chosen, and in Auto after Claude and before any API", () => {
    const apis = [api("one")];
    const spec = { kind: "codex", quick: "mini", strong: "" };
    expect(resolveBackend("codex", apis, true, codex({ quick: "mini" }))).toEqual(spec);
    expect(resolveBackend("codex", apis, true, codex({ found: null })), "before the agent list answers nothing changes").toEqual({ kind: "codex", quick: "", strong: "" });
    expect(resolveBackend("codex", apis, true, codex({ found: false }))).toBeNull();
    expect(resolveBackend("codex", apis, true), "no Codex at all").toBeNull();
    expect(resolveBackend("auto", apis, true, codex())).toEqual({ kind: "claude" });
    expect(resolveBackend("auto", apis, false, codex())).toMatchObject({ kind: "codex" });
    expect(resolveBackend("auto", apis, false, codex({ found: null })), "Auto waits to know").toEqual(specOf(apis[0]));
    expect(resolveBackend("auto", [], false, codex({ found: false }))).toBeNull();
  });

  it("offers Codex only while it is installed, its blank ids reading as Codex's own default", () => {
    expect(modelOptions([], true, codex()).map((o) => o.value)).toEqual(["auto", "claude", "codex"]);
    expect(modelOptions([], true, codex({ found: false })).map((o) => o.value)).toEqual(["auto", "claude"]);
    expect(modelOptions([], false, codex())[0].sub).toMatch(/^Codex, since Claude Code is not installed/);
    expect(codexModelsText({ quick: "", strong: "" })).toMatch(/own default/);
    expect(codexModelsText({ quick: "a", strong: "a" })).toBe("a for every job");
    expect(codexModelsText({ quick: "", strong: "big" })).toBe("its default for quick jobs, big for the rest");
    expect(clampCodex({ quick: " gpt-5.3-codex ", strong: "two words" })).toEqual({ quick: "gpt-5.3-codex", strong: "" });
    expect(clampCodex(null)).toEqual({ quick: "", strong: "" });
    expect(codexProblem({ quick: "", strong: "" })).toBeNull();
    expect(codexProblem({ quick: "a b", strong: "" })).toMatch(/spaces/);
  });

  it("says on the page what Auto runs on now", () => {
    expect(modelOptions([], true).map((o) => o.value)).toEqual(["auto", "claude"]);
    expect(modelOptions([], true)[0].sub).toMatch(/^Claude Code/);
    const only = modelOptions([api("x", { name: "Local" })], false);
    expect(only.map((o) => o.value)).toEqual(["auto", "claude", "api:x"]);
    expect(only[0].sub).toMatch(/^Local, since Claude Code is not installed/);
    expect(only[1].sub).toMatch(/not installed/i);
    expect(modelOptions([], false)[0].sub).toMatch(/^Nothing/);
  });

  it("refuses an entry it could not use", () => {
    const ok = { name: "Mine", baseUrl: "http://localhost:11434/v1", quick: "llama3.1:8b", strong: "" };
    expect(entryProblem(ok)).toBeNull();
    expect(entryProblem({ ...ok, name: " " })).toMatch(/Name/);
    expect(entryProblem({ ...ok, baseUrl: "localhost:11434" })).toMatch(/https/);
    expect(entryProblem({ ...ok, quick: "", strong: " " })).toMatch(/model id/);
    expect(entryProblem({ ...ok, strong: "two words" })).toMatch(/spaces/);
    expect(entryProblem({ ...ok, quick: "anthropic/claude-x@2025", strong: "models/gemini-pro" })).toBeNull();
    expect(urlProblem("https://user:pw@x/v1")).toMatch(/alone/);
    expect(urlProblem("https://x/v1?key=1")).toMatch(/alone/);
  });

  it("tells a moved server from a moved path", () => {
    expect(sameServer("https://api.openai.com/v1", "https://API.openai.com:443/other")).toBe(true);
    expect(sameServer("https://api.openai.com/v1", "https://openrouter.ai/api/v1")).toBe(false);
    expect(sameServer("http://localhost:11434/v1", "http://localhost:1234/v1")).toBe(false);
    expect(sameServer("https://x/v1", "http://x/v1")).toBe(false);
    expect(sameServer("not a url", "not a url")).toBe(false);
  });

  it("mints ids the keychain can hold and no entry has", () => {
    let n = 0;
    const seq = [0, 0, 0.5];
    const id = newEntryId(["api-000000"], () => seq[n++]);
    expect(id).not.toBe("api-000000");
    expect(validEntryId(id)).toBe(true);
    expect(validEntryId(newEntryId([]))).toBe(true);
  });

  it("names the models once when both tiers share one", () => {
    expect(modelsOf({ quick: "m", strong: "m" })).toBe("m");
    expect(modelsOf({ quick: "", strong: "big" })).toBe("big");
    expect(modelsOf({ quick: "s", strong: "b" })).toBe("s for quick jobs, b for the rest");
  });
});
