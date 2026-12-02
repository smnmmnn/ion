import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns } = await import("../eval/rules.js");
const { realtimeTools } = await import("../src/tools.js");

test("Ion lands a finished task's branch through that task, not a new one", () => {
  assert.match(INSTRUCTIONS, /send it to that same task with message_task/);
  assert.match(INSTRUCTIONS, /don't start a new task for it/);
  const message = realtimeTools.find((t: { name: string }) => t.name === "message_task");
  assert.match(message?.description ?? "", /land a finished task's branch/);
});

test("eval flags a new task started to merge finished work, not a follow-up to the task", () => {
  const rules = (turns: Parameters<typeof checkTurns>[0]) => checkTurns(turns).map((i) => i.rule);
  const ask = { kind: "user" as const, text: "Merge the login fix branch." };
  assert.deepEqual(rules([{ input: ask, output: [{ type: "tool", name: "dispatch_task", args: "{}" }] }]), ["merge_dispatched"]);
  assert.deepEqual(rules([{ input: ask, output: [{ type: "tool", name: "message_task", args: "{}" }] }]), []);
  const other = { kind: "user" as const, text: "Fix the failing login test." };
  assert.deepEqual(rules([{ input: other, output: [{ type: "tool", name: "dispatch_task", args: "{}" }] }]), []);
});
