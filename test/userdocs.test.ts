import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

// userdocs/ is Recap's docs format (sync.json + Markdown); these joins are what nothing else checks.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../userdocs");
const SETTINGS = readFileSync(new URL("../src/settings.ts", import.meta.url), "utf8");

interface Lang { file: string; keywords?: string[] }
interface Chapter { slug: string; content?: Record<string, string>; keywords?: string[]; articles: ({ slug: string } & Record<string, Lang | string>)[] }
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "sync.json"), "utf8")) as { languages: string[]; chapters: Chapter[] };

const named = MANIFEST.chapters.flatMap((c) => [
  ...Object.values(c.content ?? {}),
  ...c.articles.flatMap((a) => MANIFEST.languages.map((l) => (a[l] as Lang | undefined)?.file).filter((f): f is string => !!f)),
]);
const pages = named.map((rel) => ({ rel, text: readFileSync(join(ROOT, rel), "utf8") }));
const tabs = [...SETTINGS.matchAll(/id: "(\w+)", label: "([^"]+)"/g)].map((m) => m[2]);

describe("userdocs", () => {
  it("names every page it ships, and ships every page it names", () => {
    expect(named.filter((rel) => !existsSync(join(ROOT, rel)))).toEqual([]);
    const onDisk = MANIFEST.languages.flatMap((l) => (readdirSync(join(ROOT, l), { recursive: true }) as string[])
      .filter((f) => f.endsWith(".md")).map((f) => posix.join(l, f.split("\\").join("/"))));
    expect(onDisk.filter((rel) => !named.includes(rel))).toEqual([]);
  });

  it("keeps slugs unique and keywords inside Recap's limits", () => {
    const slugs = MANIFEST.chapters.flatMap((c) => c.articles.map((a) => a.slug));
    expect(slugs.filter((s, i) => slugs.indexOf(s) !== i)).toEqual([]);
    const kw = MANIFEST.chapters.flatMap((c) => [c.keywords ?? [], ...c.articles.flatMap((a) =>
      MANIFEST.languages.map((l) => (a[l] as Lang | undefined)?.keywords ?? []))]);
    expect(kw.filter((k) => k.length > 20 || k.some((w) => w.length > 40))).toEqual([]);
  });

  // Recap swaps the literal `media/<file>` for the uploaded URL, so any other spelling breaks the image.
  it("writes every image as media/<file>, and every one exists", () => {
    const bad: string[] = [];
    for (const p of pages) {
      for (const m of p.text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
        if (!/^media\/[\w.-]+$/.test(m[1]) || !existsSync(join(ROOT, m[1]))) bad.push(`${p.rel}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("links only to pages the manifest names", () => {
    const bad: string[] = [];
    for (const p of pages) {
      for (const m of p.text.matchAll(/(?<!!)\[[^\]]*\]\((?![a-z]+:)([^)#]+\.md)(#[^)]*)?\)/g)) {
        if (!named.includes(posix.join(posix.dirname(p.rel), m[1]))) bad.push(`${p.rel}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("names only Settings sections the app has", () => {
    const bad = pages.flatMap((p) => [...p.text.matchAll(/Settings › ([A-Za-z]+)/g)]
      .filter((m) => !tabs.includes(m[1])).map((m) => `${p.rel}: Settings › ${m[1]}`));
    expect(bad).toEqual([]);
  });
});
