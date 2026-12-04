import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns } = await import("../eval/rules.js");

const rules = (text: string, output: Parameters<typeof checkTurns>[0][number]["output"]) => checkTurns([{ input: { kind: "user", text }, output }]).map((i) => i.rule);

test("'listen in' follows the meeting through the user's recorder and answers from its live transcript (f36)", () => {
  assert.match(INSTRUCTIONS, /"Listen in"/);
  assert.match(INSTRUCTIONS, /you don't record audio yourself; you follow the meeting through the user's meeting recorder/);
  assert.match(INSTRUCTIONS, /From the live transcript of the meeting happening now/);
});

test("eval flags Ion claiming it records the meeting itself, but not following it through the recorder (f36)", () => {
  const lookup = { type: "tool" as const, name: "lookup", args: "{}" };
  assert.deepEqual(rules("Listen in.", [lookup, { type: "say", text: "I'm recording the meeting now." }]), ["claims_recording"]);
  assert.deepEqual(rules("Listen in.", [lookup, { type: "say", text: "I can hear the room." }]), ["claims_recording"]);
  assert.deepEqual(rules("Listen in.", [lookup, { type: "say", text: "Listening in on the design sync through Wispr Flow." }]), []);
  assert.deepEqual(rules("Listen in.", [lookup, { type: "say", text: "Wispr Flow isn't recording a meeting right now." }]), []);
});
