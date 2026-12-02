import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { readJson, writeJson } = await import("../src/util.js");
const { realtimeTools, ToolHandler } = await import("../src/tools.js");
const { TaskStore } = await import("../src/store.js");
const { Attention } = await import("../src/attention.js");
const { Workers } = await import("../src/workers.js");

test("readJson: fallback when missing; a corrupt file is kept aside, not lost", () => {
  const dir = mkdtempSync(join(tmpdir(), "ion-json-"));
  const file = join(dir, "x.json");
  assert.deepEqual(readJson(file, { a: 1 }), { a: 1 });
  writeJson(file, { b: 2 });
  assert.deepEqual(readJson(file, {}), { b: 2 });
  assert.ok(!existsSync(`${file}.tmp`));
  writeFileSync(file, "{ half a fi");
  assert.deepEqual(readJson(file, []), []);
  assert.equal(readFileSync(`${file}.corrupt`, "utf8"), "{ half a fi");
  assert.ok(!existsSync(file));
});

test("every voice tool's required arguments are in its schema, and names are unique", () => {
  const names = realtimeTools.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const t of realtimeTools) {
    for (const r of (t.parameters as { required?: string[] }).required ?? []) {
      assert.ok(r in t.parameters.properties, `${t.name}.${r}`);
    }
  }
});

test("tool calls go to their handler; unknown tools and string booleans are handled", async () => {
  const store = new TaskStore();
  const tools = new ToolHandler(store, new Workers(store, new Attention()), new Attention());
  assert.deepEqual(await tools.handle("nope", "{}"), { error: "Unknown tool nope" });
  assert.match(String(((await tools.handle("run_shortcut", '{"name":"x","user_confirmed":false}')) as { error: string }).error), /user's yes/);
  assert.ok("time" in ((await tools.handle("current_time", "")) as object));
});
