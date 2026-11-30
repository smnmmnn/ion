import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { sessionCommand, realtimeTools } = await import("../src/tools.js");
const { INSTRUCTIONS } = await import("../src/realtime.js");

const id = "3f2a9c1e-1111-4222-8333-444455556666";

test("a finished task's session reopens as itself", () => {
  assert.equal(sessionCommand({ cwd: "/Users/me/Dev/ion", sessionId: id, status: "done" }), `cd '/Users/me/Dev/ion' && claude --resume ${id}`);
});

test("a running task's session opens as a copy, so it doesn't clash with the worker", () => {
  assert.match(sessionCommand({ cwd: "/tmp", sessionId: id, status: "running" })!, /--fork-session$/);
});

test("no session yet, or an odd id, opens nothing", () => {
  assert.equal(sessionCommand({ cwd: "/tmp", status: "running" }), undefined);
  assert.equal(sessionCommand({ cwd: "/tmp", sessionId: "x; rm -rf ~", status: "done" }), undefined);
});

test("folders with quotes are quoted safely", () => {
  assert.equal(sessionCommand({ cwd: "/tmp/it's", sessionId: id, status: "done" }), `cd '/tmp/it'\\''s' && claude --resume ${id}`);
});

test("the voice model knows it can pull up a task", () => {
  assert.ok(realtimeTools.some((t) => t.name === "show_task"));
  assert.match(INSTRUCTIONS, /show_task/);
});
