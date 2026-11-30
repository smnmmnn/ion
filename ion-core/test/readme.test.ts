import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The README is the only manual, so it must keep up with the code. These checks fail when
 * something user-facing is added without being documented: a voice tool, a setting, an npm
 * script or an ion-ear setting. They don't judge prose; the README workflow in
 * .github/workflows/readme.yml does that.
 */
const repo = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const readme = read("README.md");

function tsFiles(dir: string): string[] {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  );
}

const missing = (items: string[], documented: (item: string) => boolean) => items.filter((i) => !documented(i));
const hint = (what: string, items: string[]) => `README.md doesn't mention these ${what}: ${items.join(", ")}. Document them (or run the README workflow).`;

test("every voice tool is documented", () => {
  const tools = [...read("ion-core/src/tools.ts").matchAll(/name: "([a-z_]+)",\n/g)].map((m) => m[1]);
  assert.ok(tools.length > 10, "found the tool list");
  const gaps = missing(tools, (t) => readme.includes(`\`${t}\``));
  assert.deepEqual(gaps, [], hint("voice tools", gaps));
});

test("every ion-core setting is documented", () => {
  const env = new Set<string>();
  for (const f of [...tsFiles("ion-core/src"), ...tsFiles("ion-core/scripts")]) {
    for (const m of read(f).matchAll(/process\.env\.(ION_[A-Z_]+|OPENAI_API_KEY)/g)) env.add(m[1]);
  }
  assert.ok(env.size > 5, "found the settings");
  const gaps = missing([...env].sort(), (e) => readme.includes(e));
  assert.deepEqual(gaps, [], hint("settings", gaps));
});

test("every npm script is documented", () => {
  const scripts = Object.keys((JSON.parse(read("ion-core/package.json")) as { scripts: Record<string, string> }).scripts);
  const gaps = missing(scripts, (s) => readme.includes(`npm run ${s}`) || readme.includes(`npm ${s}`));
  assert.deepEqual(gaps, [], hint("npm scripts", gaps));
});

test("every ion-ear setting is documented", () => {
  const swift = read("ion-ear/Sources/IonEar/Config.swift");
  const keys = [...swift.matchAll(/(?:value|flag)\("(\w+)", env: "\w+"/g)].map((m) => m[1]);
  assert.ok(keys.length > 5, "found the ear settings");
  const gaps = missing(keys, (k) => readme.includes(`"${k}"`) || readme.includes(`\`${k}\``));
  assert.deepEqual(gaps, [], hint("ion-ear settings", gaps));
});
