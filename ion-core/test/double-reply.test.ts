import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { checkTurns } = await import("../eval/rules.js");

test("eval flags an announcement before a task plus a confirmation after it", () => {
  const rules = checkTurns([
    {
      input: { kind: "user", text: "Use GPT Live in the actual app." },
      output: [
        { type: "say", text: "I'll start a task to switch the app." },
        { type: "tool", name: "dispatch_task", args: "{}", result: { ok: true } },
        { type: "say", text: "On it, switching the app to GPT Live." },
      ],
    },
  ]).map((i) => i.rule);
  assert.ok(rules.includes("double_reply"));

  const single = checkTurns([
    {
      input: { kind: "user", text: "Use GPT Live in the actual app." },
      output: [
        { type: "tool", name: "dispatch_task", args: "{}", result: { ok: true } },
        { type: "say", text: "On it, switching the app to GPT Live." },
      ],
    },
  ]).map((i) => i.rule);
  assert.ok(!single.includes("double_reply"));
});
