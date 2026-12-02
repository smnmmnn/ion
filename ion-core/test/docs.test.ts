import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The README describes Ion and points into docs/, where the details live, one page per topic.
 * These checks fail when something user-facing is added without being documented in docs/
 * (a voice tool, a setting, an npm script or an ion-ear setting), when a link is broken, when
 * a docs page isn't linked from the README, or when the README grows too long. They don't
 * judge the writing; the docs workflow in .github/workflows/docs.yml does that.
 */
process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { realtimeTools } = await import("../src/tools.js");

const repo = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const README_MAX_LINES = 150;

const docPages = readdirSync(join(repo, "docs"))
  .filter((f) => f.endsWith(".md"))
  .map((f) => `docs/${f}`);
const docs = docPages.map(read).join("\n");
const readme = read("README.md");

function tsFiles(dir: string): string[] {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  );
}

const missing = (items: string[], documented: (item: string) => boolean) => items.filter((i) => !documented(i));
const hint = (what: string, items: string[]) =>
  `docs/ doesn't mention these ${what}: ${items.join(", ")}. Add them to the page they belong to (see docs/README.md).`;

test("every voice tool is documented", () => {
  const tools = realtimeTools.map((t) => t.name);
  assert.ok(tools.length > 10, "found the tool list");
  const gaps = missing(tools, (t) => docs.includes(`\`${t}\``));
  assert.deepEqual(gaps, [], hint("voice tools", gaps));
});

test("every ion-core setting is documented", () => {
  const env = new Set<string>();
  for (const f of [...tsFiles("ion-core/src"), ...tsFiles("ion-core/scripts")]) {
    for (const m of read(f).matchAll(/process\.env\.(ION_[A-Z_]+|OPENAI_API_KEY)/g)) env.add(m[1]);
  }
  assert.ok(env.size > 5, "found the settings");
  const gaps = missing([...env].sort(), (e) => docs.includes(e));
  assert.deepEqual(gaps, [], hint("settings", gaps));
});

test("every npm script is documented", () => {
  const scripts = Object.keys((JSON.parse(read("ion-core/package.json")) as { scripts: Record<string, string> }).scripts);
  const gaps = missing(scripts, (s) => docs.includes(`npm run ${s}`) || docs.includes(`npm ${s}`));
  assert.deepEqual(gaps, [], hint("npm scripts", gaps));
});

test("every ion-ear setting is documented", () => {
  const swift = read("ion-ear/Sources/IonEar/Config.swift");
  const keys = [...swift.matchAll(/(?:value|flag)\("(\w+)", env: "\w+"/g)].map((m) => m[1]);
  assert.ok(keys.length > 5, "found the ear settings");
  const gaps = missing(keys, (k) => docs.includes(`"${k}"`) || docs.includes(`\`${k}\``));
  assert.deepEqual(gaps, [], hint("ion-ear settings", gaps));
});

test("the README stays short", () => {
  const lines = readme.trimEnd().split("\n").length;
  assert.ok(lines <= README_MAX_LINES, `README.md has ${lines} lines (limit ${README_MAX_LINES}). Move the detail into a page in docs/ and link to it.`);
});

test("every docs page is linked from the README and the docs index", () => {
  const pages = docPages.filter((p) => p !== "docs/README.md");
  const index = read("docs/README.md");
  const fromReadme = missing(pages, (p) => readme.includes(`](${p}`));
  assert.deepEqual(fromReadme, [], `README.md doesn't link to: ${fromReadme.join(", ")}`);
  const fromIndex = missing(pages, (p) => index.includes(`](${p.slice("docs/".length)}`));
  assert.deepEqual(fromIndex, [], `docs/README.md doesn't list: ${fromIndex.join(", ")}`);
});

test("links between the README and docs point to files that exist", () => {
  const broken: string[] = [];
  for (const page of ["README.md", ...docPages]) {
    for (const m of read(page).matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1].split("#")[0];
      if (!target || /^[a-z]+:/i.test(target)) continue; // same-page anchor or external URL
      if (!existsSync(join(repo, dirname(page), target))) broken.push(`${page} → ${m[1]}`);
    }
  }
  assert.deepEqual(broken, [], `Broken links: ${broken.join(", ")}`);
});
