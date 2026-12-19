import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  askIndex, buildIndex, bundledDoc, chunkMarkdown, commandChunks, DOC_ROOT, excerpt, loadDocs, search,
  settingChunks, terms, type Chunk,
} from "../src/askindex";
import { CMD_WORDS } from "../src/askepisko";
import { renderMarkdown } from "../src/markdown";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PALUI = readFileSync(join(ROOT, "src/palui.ts"), "utf8");
// The palette's commands as palui.ts declares them, with the words Ask Episko adds.
const COMMANDS = [...PALUI.matchAll(/\{ key: "(cmd:\w+)", label: ([`"])(.+?)\2/g)]
  .map((m) => ({ key: m[1], label: m[3].replace(/\$\{[^}]*\}/g, "Finder"), words: CMD_WORDS[m[1]] }));

describe("terms", () => {
  it("lower-cases, drops stop words and folds plurals", () => {
    expect(terms("How do I start Sessions in Worktrees?")).toEqual(["start", "session", "worktree"]);
  });
  it("reads common German words as the docs' English", () => {
    expect(terms("Wo sind die Einstellungen für Sitzungen")).toEqual(["setting", "session"]);
  });
  it("hears a main agent or an orchestrator as the Fleet agent", () => {
    expect(terms("main agent")).toContain("fleet");
    expect(terms("an orchestrator")).toContain("fleet");
    expect(terms("the main branch")).not.toContain("fleet");
  });
  it("splits identifiers into words", () => {
    expect(terms("start_session")).toEqual(["start", "session"]);
  });
});

describe("chunkMarkdown", () => {
  const md = [
    "# Title", "Intro.", "", "## First", "One.", "```sh", "# not a heading", "```",
    "### Deeper", "Two.", "#### Deepest", "Three.", "## First", "Again.",
  ].join("\n");
  const cs = chunkMarkdown("docs/x.md", md, "doc", "Docs");

  it("cuts at headings down to ###, never inside a code fence", () => {
    expect(cs.map((c) => c.title)).toEqual(["Title", "First", "Deeper", "First"]);
    expect(cs[1].text).toContain("# not a heading");
    expect(cs[2].text).toContain("Deepest");
  });
  it("takes the reader's slugs, repeats numbered, so a chip lands on its section", () => {
    const want = renderMarkdown(md, { docPath: "x.md", images: false, remote: false }).headings
      .filter((h) => h.depth <= 3).map((h) => h.slug);
    expect(cs.map((c) => c.slug)).toEqual(want);
    expect(cs[3].id).toBe("doc:docs/x.md#first-1");
  });
  it("labels its chip and keeps the bundled path", () => {
    expect(cs[1]).toMatchObject({ where: "Docs · First", path: `${DOC_ROOT}docs/x.md`, kind: "doc" });
  });
});

describe("the bundled documents", () => {
  it("are every userdocs page and every docs/ note on disk, and nothing else", async () => {
    const docs = await loadDocs();
    const shipped = new Set(docs.map((c) => c.path!.slice(DOC_ROOT.length)));
    const notes = readdirSync(join(ROOT, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`);
    const guide = (readdirSync(join(ROOT, "userdocs/en"), { recursive: true }) as string[])
      .filter((f) => f.endsWith(".md")).map((f) => `userdocs/en/${f.split("\\").join("/")}`);
    expect([...shipped].sort()).toEqual([...notes, ...guide].sort());
    for (const p of shipped) expect(existsSync(join(ROOT, p))).toBe(true);
  });
  it("hand the reader their text by bundled path, and nothing for a real one", async () => {
    await loadDocs();
    expect(bundledDoc(`${DOC_ROOT}docs/mcp.md`)).toContain("# The Episko MCP server");
    expect(bundledDoc(join(ROOT, "docs/mcp.md"))).toBeNull();
  });
  it("give every chunk a unique id", async () => {
    const ids = (await loadDocs()).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("search", () => {
  const top = async (q: string, extra: Chunk[] = commandChunks(COMMANDS)) =>
    search(await askIndex(extra), q, 5).map((h) => h.chunk.id);

  it("finds palui's commands to index", () => {
    expect(COMMANDS.map((c) => c.key)).toContain("cmd:fleetagent");
  });
  it("answers a main agent for worktrees with the Fleet agent and start_session", async () => {
    const ids = await top("main agent for worktrees");
    expect(["cmd:fleetagent", "doc:docs/mcp.md#fleet", "doc:docs/mcp.md#sessions"]).toContain(ids[0]);
    expect(ids).toContain("doc:docs/mcp.md#fleet");
  });
  it("ranks the Fleet material first from the documents alone, and in German", async () => {
    expect((await top("main agent for worktrees", []))[0]).toBe("doc:docs/mcp.md#fleet");
    const de = await top("wie bekomme ich einen main agent, der worktrees und andere sessions verwaltet?");
    expect(de.slice(0, 3)).toContain("doc:docs/mcp.md#fleet");
  });
  it("prefers the user guide for a how-to it covers", async () => {
    expect((await top("pair a second machine"))[0]).toMatch(/^guide:userdocs\/en\/02_sync\/02_pair-machines\.md/);
  });
  it("finds a setting row by its hint", async () => {
    const rows = settingChunks([
      { tab: "launching", row: "spawn:on", label: "Let agents start sessions of their own", hint: "start_session in the MCP server", tabLabel: "Launching" },
      { tab: "appearance", row: "font", label: "Font", hint: "The terminal's typeface", tabLabel: "Appearance" },
    ]);
    const ids = await top("can an agent start its own sessions", rows);
    expect(ids.slice(0, 3)).toContain("setting:launching/spawn:on");
  });
  it("scores nothing for words no chunk has", () => {
    const ix = buildIndex(commandChunks([{ key: "cmd:a", label: "Alpha" }]));
    expect(search(ix, "zzzz qqqq")).toEqual([]);
  });
});

describe("excerpt", () => {
  it("keeps short text whole", () => {
    expect(excerpt("short", "q", 100)).toBe("short");
  });
  it("keeps the paragraphs that share the question's words, in their order", () => {
    const text = ["Alpha talks about cats.", "Beta talks about the fleet agent.", "Gamma is about dogs."].join("\n\n");
    expect(excerpt(text, "fleet agent", 40)).toBe("Beta talks about the fleet agent.");
  });
});
