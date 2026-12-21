import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";

// The agent instructions stay small and pointed: CLAUDE.md loads every session, the nested
// maps and .claude/rules/ load with the files they name. Read files, never run anything.
const ROOT = new URL("../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, ROOT), "utf8");
const RULES = ".claude/rules/";
const ruleFiles = readdirSync(new URL(RULES, ROOT)).filter((f) => f.endsWith(".md"));

const LIMITS: Record<string, number> = { "CLAUDE.md": 14_000, "src/CLAUDE.md": 18_000, "src-tauri/CLAUDE.md": 14_000 };
const RULE_LIMIT = 8_000;

function walk(dir: string): string[] {
  return readdirSync(new URL(dir, ROOT), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]);
}
const TREE = [...walk("src/"), ...walk("src-tauri/src/"), ...walk("src-tauri/integrations/"), "index.html"];

function globRe(g: string): RegExp {
  const body = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\0").replace(/\*/g, "[^/]*")
    .replace(/\0/g, ".*");
  return new RegExp(`^${body}$`);
}

function paths(md: string): string[] | null {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(md.replace(/\r\n/g, "\n"));
  if (!fm || !/^paths:/m.test(fm[1])) return null;
  return [...fm[1].matchAll(/^\s+- "([^"]+)"$/gm)].map((m) => m[1]);
}

describe("agent instructions", () => {
  it.each(Object.entries(LIMITS))("%s stays under its size", (file, max) => {
    expect(read(file).length).toBeLessThanOrEqual(max);
  });

  it.each(ruleFiles)("rule %s is path-scoped, small, and every pattern still matches a file", (f) => {
    const md = read(RULES + f);
    expect(md.length).toBeLessThanOrEqual(RULE_LIMIT);
    const globs = paths(md);
    expect(globs, "a rule without paths: loads every session").not.toBeNull();
    expect(globs!.length).toBeGreaterThan(0);
    for (const g of globs!) expect(TREE.some((p) => globRe(g).test(p)), `${f}: ${g}`).toBe(true);
  });

  it("every .claude/rules/ pointer in source names a rule that exists", () => {
    const sources = [...TREE, ...walk("test/")].filter((p) => /\.(ts|rs|css|md)$/.test(p));
    const named = new Set(sources.flatMap((p) =>
      [...read(p).matchAll(/\.claude\/rules\/([\w-]+\.md)/g)].map((m) => m[1])));
    for (const n of [...read("CLAUDE.md").matchAll(/\.claude\/rules\/([\w-]+\.md)/g)]) named.add(n[1]);
    for (const n of named) expect(existsSync(new URL(RULES + n, ROOT)), n).toBe(true);
  });
});
