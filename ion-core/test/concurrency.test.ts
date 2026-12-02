import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { checkTurns } = await import("../eval/rules.js");

test("eval flags calling a new task queued", () => {
  const rules = (text: string, tool = "dispatch_task") =>
    checkTurns([{ input: { kind: "user", text: "Also fix the login test" }, output: [{ type: "tool", name: tool, args: "{}" }, { type: "say", text }] }]).map((i) => i.rule);
  assert.deepEqual(rules("Queued the login fix; it starts after the README update."), ["false_queue"]);
  assert.deepEqual(rules("Fixing the login test. It'll start once the other one finishes."), ["false_queue"]);
  assert.deepEqual(rules("Fixing the login test now."), []);
  assert.deepEqual(rules("Queued; another improvement is building.", "act_on_feedback"), []);
});
