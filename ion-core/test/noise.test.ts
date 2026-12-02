import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns, NOISE_ONLY } = await import("../eval/rules.js");

test("Ion is told to stay silent on a throat clear or cough (f33)", () => {
  assert.match(INSTRUCTIONS, /clearing their throat, a cough/);
  assert.match(INSTRUCTIONS, /is not a turn: say nothing at all and call no tool/);
});

test("noise-only transcripts are recognised, real words are not", () => {
  for (const t of ["", "Ahem.", "ahem", "*clears throat*", "[cough]", "(coughs)", "Hm.", "Hmm...", "Uh.", "Ugh", "  …  "]) {
    assert.ok(NOISE_ONLY.test(t), `should be noise: ${JSON.stringify(t)}`);
  }
  for (const t of ["Hi", "Yes.", "No", "Hmm, check my email", "What time is it?", "uh, start a task", "OK", "Mm-hmm"]) {
    assert.ok(!NOISE_ONLY.test(t), `should be words: ${JSON.stringify(t)}`);
  }
});

test("eval flags a reply to a throat clear, but not silence or a reply to words", () => {
  const rules = (text: string, output: Parameters<typeof checkTurns>[0][number]["output"]) => checkTurns([{ input: { kind: "user", text }, output }]).map((i) => i.rule);
  assert.deepEqual(rules("Ahem.", [{ type: "say", text: "Yes?" }]), ["noise_answered"]);
  assert.deepEqual(rules("*clears throat*", [{ type: "tool", name: "whats_new", args: "{}" }]), ["noise_answered"]);
  assert.deepEqual(rules("Ahem.", []), []);
  assert.deepEqual(rules("Ahem.", [{ type: "say", text: "" }]), []);
  assert.deepEqual(rules("Hi", [{ type: "say", text: "Hi." }]), []);
});
