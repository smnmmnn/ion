import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { checkTurns } = await import("../eval/rules.js");

const reply = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ") + ".";
const rules = (userText: string, n: number) =>
  checkTurns([{ input: { kind: "user", text: userText }, output: [{ type: "say", text: reply(n) }] }]).map((i) => i.rule);

test("eval allows longer replies only when the user asked for detail", () => {
  assert.deepEqual(rules("Is the build done", 60), ["too_long"]);
  assert.deepEqual(rules("Is the build done", 20), []);
  assert.deepEqual(rules("Explain how the merge works", 100), []);
  assert.deepEqual(rules("Walk me through the new emails", 120), []);
  assert.deepEqual(rules("Explain how the merge works", 200), ["too_long"]);
});
