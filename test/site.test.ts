import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

// A source-parsing contract test over site/ (episko.dev): links, the sitemap, the shared
// chrome and the anchors the deploy stamp rewrites. Nothing else checks these joins.

const SITE = new URL("../site/", import.meta.url);
// Git may check the site out with CRLF on Windows; the stamp runs on LF in CI.
const read = (f: string) => readFileSync(new URL(f, SITE), "utf8").replace(/\r\n/g, "\n");
const PAGES = readdirSync(SITE).filter((f) => f.endsWith(".html")).sort();
const HTML: Record<string, string> = Object.fromEntries(PAGES.map((f) => [f, read(f)]));
const SHARED = PAGES.filter((f) => HTML[f].includes('href="/site.css"'));
const SUBPAGES = SHARED.filter((f) => f !== "index.html");
const ORIGIN = "https://episko.dev/";

/** The URL path a page is served at: "/x" serves x.html, "/" serves index.html. */
const pathOf = (f: string) => (f === "index.html" ? "" : f.replace(/\.html$/, ""));

/** The site file a root-relative path serves, the way html_handling resolves it, or null. */
function fileFor(path: string): string | null {
  const p = path.replace(/^\/+/, "").replace(/\/$/, "");
  if (p === "") return "index.html";
  for (const c of [`${p}.html`, `${p}/index.html`, p]) {
    if (existsSync(new URL(c, SITE)) && statSync(new URL(c, SITE)).isFile()) return c;
  }
  return null;
}

/** Every attribute value of `name` in a page, skipping script-built ones. */
const attrs = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((m) => m[1]).filter((v) => !/['+]/.test(v));

const outer = (html: string, tag: string, open: string) => {
  const i = html.indexOf(open);
  const j = html.indexOf(`</${tag}>`, i);
  return i < 0 || j < 0 ? "" : html.slice(i, j + tag.length + 3).replace(/\s+/g, " ");
};

describe("every page on the shared stylesheet is wired the same way", () => {
  it("finds the landing page and the feature pages", () => {
    expect(SHARED).toContain("index.html");
    expect(SUBPAGES.length).toBeGreaterThanOrEqual(4);
  });

  it.each(SHARED)("%s loads /site.js and names itself canonical", (f) => {
    expect(HTML[f]).toContain('<script src="/site.js"></script>');
    const canon = /<link rel="canonical" href="([^"]+)"/.exec(HTML[f])?.[1];
    // The 404 is served at whatever address missed, so it names none.
    expect(canon).toBe(f === "404.html" ? undefined : ORIGIN + pathOf(f));
  });

  it("carries one header and one footer", () => {
    // index.html links its own sections in-page; spelt from another page they are "/#x".
    const asSub = (h: string) => h.replace(/href="#top"/g, 'href="/"').replace(/href="#/g, 'href="/#');
    const header = (f: string) => outer(f === "index.html" ? asSub(HTML[f]) : HTML[f], "header", '<header class="top">');
    const footer = (f: string) => outer(HTML[f], "footer", "<footer>");
    expect(header("sync.html")).toMatch(/^<header class="top">/);
    expect(footer("sync.html")).toMatch(/^<footer>/);
    for (const f of SHARED) {
      expect(header(f), `${f}'s header`).toBe(header("sync.html"));
      expect(footer(f), `${f}'s footer`).toBe(footer("sync.html"));
    }
  });
});

describe("internal links resolve", () => {
  it.each(PAGES)("every href in %s reaches a file and, with a fragment, an id", (f) => {
    const dead: string[] = [];
    for (const href of attrs(HTML[f], "href")) {
      if (!/^(\/(?!\/)|#)/.test(href)) continue;
      const [path, frag] = href.split("#");
      const target = path === "" ? f : fileFor(path.split("?")[0]);
      if (!target) { dead.push(`${href}: no file`); continue; }
      if (frag && !(HTML[target] ?? "").includes(`id="${frag}"`)) dead.push(`${href}: no id="${frag}" in ${target}`);
    }
    expect(dead).toEqual([]);
  });

  it("every screenshot and font the pages and site.css name exists", () => {
    const texts = [...PAGES.map((f) => HTML[f]), read("site.css")];
    const refs = texts.flatMap((t) => [...t.matchAll(/(?<![\w.])\/?((?:shots|fonts)\/[\w.-]+\.\w+)/g)].map((m) => m[1]));
    expect(refs.length).toBeGreaterThan(10);
    expect([...new Set(refs)].filter((r) => !existsSync(new URL(r, SITE)))).toEqual([]);
  });
});

describe("the sitemap", () => {
  const SITEMAP = read("sitemap.xml");
  const locs = [...SITEMAP.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

  it("lists every indexable page", () => {
    const missing = PAGES.filter((f) => f !== "404.html").map((f) => ORIGIN + pathOf(f)).filter((u) => !locs.includes(u));
    expect(missing).toEqual([]);
  });

  it("lists nothing that is not a file", () => {
    const dead = locs.filter((u) => !u.startsWith(ORIGIN) || !fileFor(u.slice(ORIGIN.length - 1)));
    expect(dead).toEqual([]);
  });
});

describe("the release stamp still finds its anchors", () => {
  const INDEX = HTML["index.html"];
  // These mirror the patterns in scripts/stamp-site-version.mjs; change both together.
  const ONE: Record<string, RegExp> = {
    "release strip": /var REL0='[^']*'/g,
    "release heading": /(<h2 id="relHead">)[^<]*(<\/h2>)/g,
    "release cards": /(<ol class="rel-latest" id="relCards">\n)[\s\S]*?(\s*<\/ol>)/g,
    "dlPrimary link": /(id="dlPrimary" href=")[^"]*/g,
    "dlMac link": /(id="dlMac" href=")[^"]*/g,
    "dlWin link": /(id="dlWin" href=")[^"]*/g,
    dlWinSub: /(<span id="dlWinSub">)[^<]*/g,
  };

  it.each(Object.keys(ONE))("index.html has exactly one %s", (name) => {
    expect(INDEX.match(ONE[name])?.length ?? 0).toBe(1);
  });

  it("index.html has at least one [data-ver] label", () => {
    expect(INDEX.match(/(<span[^>]*\bdata-ver\b[^>]*>)v?\d+\.\d+\.\d+(?:-[\w.]+)?(<\/span>)/g)?.length ?? 0).toBeGreaterThan(0);
  });

  it("the release strip stays in index.html, the one file stamped", () => {
    expect(read("site.js")).not.toContain("REL0");
  });

  // A mock project's own tag ("12 commits since v1.2.0") is fine; Episko's release is not.
  it.each(PAGES.filter((f) => f !== "index.html"))("%s hardcodes no Episko release", (f) => {
    const current = /data-ver>v?(\d+\.\d+\.\d+)</.exec(INDEX)?.[1];
    expect(current).toMatch(/^\d+\.\d+\.\d+$/);
    expect(HTML[f]).not.toContain(current);
    expect(HTML[f]).not.toMatch(/data-ver|releases\/(download|tag)\/|Episko_\d/);
  });
});
