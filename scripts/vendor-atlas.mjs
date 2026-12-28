#!/usr/bin/env node
// Copy project-atlas's built viewer into src-tauri/atlas-viewer/, where atlas.rs embeds it.
//
//   node scripts/vendor-atlas.mjs <project-atlas folder>
//
// The files lose the build's hashes, so a new version is a readable diff; files.rs is the table
// atlas.rs includes, and VERSION says which commit they are.
// Run the viewer's own build first. Never edit the copies by hand (docs/atlas.md).

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const fail = (msg) => { console.error(`vendor-atlas: ${msg}`); process.exit(1); };
const from = process.argv[2];
if (!from) fail("usage: node scripts/vendor-atlas.mjs <project-atlas folder>");
const built = join(from, "dist", "viewer");
const to = fileURLToPath(new URL("../src-tauri/atlas-viewer/", import.meta.url));

let files;
try {
  files = readdirSync(built, { recursive: true }).map((f) => f.split("\\").join("/")).filter((f) => statSync(join(built, f)).isFile());
} catch {
  fail(`${built} is missing. Build it there first: pnpm build`);
}
// Lies beside the files for whoever reads the source; nobody asks the server for it.
const NOTICES = "THIRD-PARTY-NOTICES.txt";
const assets = files.filter((f) => f !== "index.html" && f !== NOTICES);
if (!files.includes("index.html")) fail(`${built} has no index.html`);
const html = readFileSync(join(built, "index.html"), "utf8");

// `assets/index-DvN8kguq.js` becomes `viewer.js`, `assets/differ.worker-Bx1.js` becomes `differ.worker.js`.
const names = new Map(assets.map((f) => [f, basename(f).replace(/-[\w-]{8}(\.\w+)$/, "$1").replace(/^index\./, "viewer.")]));
if (new Set(names.values()).size !== assets.length) fail(`two files would get one name: ${assets.join(", ")}`);
const renamed = (text) => {
  for (const [f, to] of names) text = text.replaceAll(`./${f}`, `./${to}`).replaceAll(f, to).replaceAll(basename(f), to);
  return text;
};
const out = new Map([["index.html", renamed(html)]]);
for (const [f, name] of names) {
  const bytes = readFileSync(join(built, f));
  out.set(name, /\.(js|css)$/.test(f) ? renamed(bytes.toString("utf8")) : bytes);
}
for (const f of assets) {
  if (![...out].some(([name, text]) => name !== names.get(f) && typeof text === "string" && text.includes(names.get(f)))) fail(`nothing in the build names ${f}`);
}

const git = (...a) => execFileSync("git", ["-C", from, ...a], { encoding: "utf8" }).trim();
const sha = git("rev-parse", "--short=12", "HEAD");
const dirty = git("status", "--porcelain", "--", "viewer", "src") ? "+changes" : "";
const day = new Date(Math.max(...files.map((f) => statSync(join(built, f)).mtimeMs))).toISOString().slice(0, 10);

rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const [name, body] of out) writeFileSync(join(to, name), body);
if (files.includes(NOTICES)) writeFileSync(join(to, NOTICES), readFileSync(join(built, NOTICES)));
const rows = [...out.keys()].sort().map((n) => `    ("${n}", include_bytes!("${n}")),\n`);
writeFileSync(join(to, "files.rs"), `// Written by scripts/vendor-atlas.mjs.\n&[\n${rows.join("")}]\n`);
writeFileSync(join(to, "VERSION"), `project-atlas ${sha}${dirty}\nbuilt ${day}\n`);
console.log(`vendor-atlas: ${sha}${dirty}, built ${day}`);
