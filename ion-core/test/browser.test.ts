import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { classify } = await import("../src/policy.js");
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { settings } = await import("../src/settings.js");

const C = "mcp__claude-in-chrome__";
const verdict = (tool: string, input: Record<string, unknown> = {}) => classify(C + tool, input, "/tmp");

test("looking around in the browser runs without asking", () => {
  for (const tool of ["tabs_context_mcp", "tabs_create_mcp", "navigate", "read_page", "get_page_text", "find"]) {
    assert.equal(verdict(tool, { url: "https://www.linkedin.com/notifications/" }).kind, "allow", tool);
  }
  assert.equal(verdict("computer", { action: "screenshot" }).kind, "allow");
  assert.equal(verdict("computer", { action: "scroll", coordinate: [400, 400] }).kind, "allow");
  assert.equal(verdict("computer", { action: "left_click", action_summary: "Opens the Messaging tab" }).kind, "allow");
  assert.equal(verdict("form_input", { action_summary: "Sets the search box to product manager Copenhagen", value: "product manager Copenhagen" }).kind, "allow");
});

test("anything that acts as the user asks, even in autonomous mode", () => {
  const sends = verdict("computer", { action: "left_click", action_summary: "Sends the message to Sam Taylor" });
  assert.equal(sends.kind, "ask");
  assert.ok(sends.kind === "ask" && sends.risky && sends.always);
  assert.equal(verdict("computer", { action: "left_click", action_summary: "Clicks Connect on Mia Berg's profile" }).kind, "ask");
  assert.equal(verdict("computer", { action: "type", text: "Thanks, sounds good!", action_summary: "Types a reply to Sam" }).kind, "ask");
  assert.equal(verdict("javascript_tool", { text: "document.title" }).kind, "ask");
  assert.equal(
    verdict("browser_batch", { actions: [{ name: "navigate", input: { url: "linkedin.com" } }, { name: "computer", input: { action: "left_click", action_summary: "Likes the post" } }] }).kind,
    "ask",
  );
});

test("workers never sign in", () => {
  assert.equal(verdict("autofill_credential").kind, "deny");
  assert.equal(verdict("request_credentials").kind, "deny");
});

test("autonomous mode still asks before sending a LinkedIn message", async () => {
  settings.set({ autonomy: "autonomous" });
  const store = new TaskStore();
  const workers = new Workers(store, new Attention());
  const task = store.create({ title: "reply to Sam", instructions: "", cwd: "/tmp" });
  const canUseTool = (workers as unknown as { canUseTool(t: unknown): (n: string, i: unknown, o: unknown) => Promise<{ behavior: string }> }).canUseTool(task);
  const signal = new AbortController().signal;
  assert.equal((await canUseTool(C + "navigate", { url: "https://www.linkedin.com/messaging/" }, { signal })).behavior, "allow");
  void canUseTool(C + "computer", { action: "left_click", action_summary: "Sends the reply to Sam" }, { signal });
  assert.equal(workers.pendingDecisions().length, 1);
  settings.set({ autonomy: "balanced" });
});
