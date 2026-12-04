import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns } = await import("../eval/rules.js");

const reply = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ") + ".";
const rules = (userText: string, n: number) =>
  checkTurns([{ input: { kind: "user", text: userText }, output: [{ type: "say", text: reply(n) }] }]).map((i) => i.rule);

test("answer length follows what the answer needs, with no hard word cap", () => {
  assert.doesNotMatch(INSTRUCTIONS, /Never more than 40 words/);
  assert.match(INSTRUCTIONS, /Fit the length to what the answer needs/);
  assert.match(INSTRUCTIONS, /when the topic itself needs it/);
  assert.match(INSTRUCTIONS, /no padding/);
});

test("eval allows detail when the topic needs it, even unasked", () => {
  assert.deepEqual(rules("How does the phone handoff work", 100), []);
  assert.deepEqual(rules("What's the difference between the two plans", 100), []);
  assert.deepEqual(rules("How does the phone handoff work", 200), ["too_long"]);
  assert.deepEqual(rules("How many tasks are running", 60), ["too_long"]);
});

test("eval allows longer replies only when the user asked for detail", () => {
  assert.deepEqual(rules("Is the build done", 60), ["too_long"]);
  assert.deepEqual(rules("Is the build done", 20), []);
  assert.deepEqual(rules("Explain how the merge works", 100), []);
  assert.deepEqual(rules("Walk me through the new emails", 120), []);
  assert.deepEqual(rules("Explain how the merge works", 200), ["too_long"]);
});
