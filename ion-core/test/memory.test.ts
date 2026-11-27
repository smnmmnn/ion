import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { remember, readMemory, memoryFile } = await import("../src/memory.js");
const { checkTurns } = await import("../eval/rules.js");

test("remember appends a dated line that readMemory returns", () => {
  assert.equal(readMemory(), "");
  remember("Sam Taylor (with an H) is a collaborator.");
  remember("  Prefers   short answers. ");
  const mem = readMemory();
  assert.match(mem, /^- Sam Taylor \(with an H\) is a collaborator\. \(\d{4}-\d{2}-\d{2}\)$/m);
  assert.match(mem, /^- Prefers short answers\. \(/m);
  assert.match(readFileSync(memoryFile, "utf8"), /^# What Ion knows about you/);
});

test("eval flags a memory promise without remember", () => {
  const said = { type: "say" as const, text: "Understood, Sam Taylor with an H. I'll use that name going forward." };
  assert.deepEqual(checkTurns([{ input: { kind: "user", text: "Taylor with an H." }, output: [said] }]).map((i) => i.rule), ["false_memory_promise"]);
  assert.deepEqual(checkTurns([{ input: { kind: "user", text: "Taylor with an H." }, output: [{ type: "tool", name: "remember", args: "{}" }, said] }]).map((i) => i.rule), []);
});
