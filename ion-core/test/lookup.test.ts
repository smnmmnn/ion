import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { isReadOnlyTool } = await import("../src/policy.js");
const { checkTurns } = await import("../eval/rules.js");
const { phrase } = await import("../src/phrasing.js");

test("lookups may only read", () => {
  for (const t of ["Read", "Grep", "WebSearch", "ToolSearch", "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Google_Calendar__list_events"]) {
    assert.equal(isReadOnlyTool(t), true, t);
  }
  for (const t of ["Bash", "Edit", "Write", "mcp__claude_ai_Gmail__send_message", "mcp__claude_ai_Gmail__create_draft", "mcp__claude_ai_Gmail__trash_thread", "mcp__claude_ai_Google_Calendar__create_event"]) {
    assert.equal(isReadOnlyTool(t), false, t);
  }
});

test("eval flags worker talk and questions sent to a task", () => {
  const rules = (turns: Parameters<typeof checkTurns>[0]) => checkTurns(turns).map((i) => i.rule);
  assert.deepEqual(rules([{ input: { kind: "user", text: "Can you read my emails?" }, output: [{ type: "say", text: "I'd need a worker to access your mailbox." }] }]), ["mentions_internals"]);
  assert.deepEqual(rules([{ input: { kind: "user", text: "Where do you get those emails from?" }, output: [{ type: "say", text: "Through a worker on your Mac." }] }]), []);
  assert.deepEqual(rules([{ input: { kind: "user", text: "Just give me the most important email." }, output: [{ type: "tool", name: "dispatch_task", args: "{}" }, { type: "say", text: phrase("dispatched", { doing: "checking your inbox" }) }] }]), ["question_dispatched"]);
  assert.deepEqual(rules([{ input: { kind: "user", text: "Fix the failing test in ion." }, output: [{ type: "tool", name: "dispatch_task", args: "{}" }, { type: "say", text: phrase("dispatched", { doing: "fixing the test" }) }] }]), []);
});

test("lookup may read Apple Notes and is pointed at Ion's own docs for questions about Ion", async () => {
  for (const t of ["mcp__apple-notes__notes_find", "mcp__apple-notes__notes_read"]) assert.equal(isReadOnlyTool(t), true, t);
  const { LOOKUP_PROMPT } = await import("../src/lookup.js");
  assert.match(LOOKUP_PROMPT, /notes_find and notes_read/);
  assert.match(LOOKUP_PROMPT, /\/docs\/README\.md/);
  assert.match(LOOKUP_PROMPT, /never from general knowledge/);
});

test("questions about the past are answered from the record of conversations and tasks, not a memory file", async () => {
  const { LOOKUP_PROMPT } = await import("../src/lookup.js");
  const { config } = await import("../src/config.js");
  assert.ok(LOOKUP_PROMPT.includes(`${config.home}/sessions`));
  assert.ok(LOOKUP_PROMPT.includes(`${config.home}/tasks.json`));
  assert.match(LOOKUP_PROMPT, /"said\.user"/);
  const { INSTRUCTIONS } = await import("../src/realtime.js");
  assert.match(INSTRUCTIONS, /Questions about the past[^\n]*call recall\. It answers at once/);
  assert.doesNotMatch(INSTRUCTIONS, /Saved: /);
});
