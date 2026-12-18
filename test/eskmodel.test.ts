import { describe, expect, it } from "vitest";
import {
  clampApis, clampChoice, entryProblem, modelOptions, modelsOf, newEntryId, resolveBackend, sameServer, specOf, urlProblem, validEntryId,
  type ApiEntry,
} from "../src/eskmodel";

const api = (id: string, over: Partial<ApiEntry> = {}): ApiEntry =>
  ({ id, name: `API ${id}`, format: "openai", baseUrl: "https://api.example/v1", quick: "small", strong: "big", ...over });

describe("Episko's model", () => {
  it("narrows a stored choice, and anything unknown is Auto", () => {
    expect(clampChoice("claude")).toBe("claude");
    expect(clampChoice("api:api-1x2y3z")).toBe("api:api-1x2y3z");
    for (const bad of [null, "", "codex", "api:", "api:../x", 3, { kind: "claude" }]) expect(clampChoice(bad)).toBe("auto");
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
