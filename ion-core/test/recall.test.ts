import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { ToolHandler } = await import("../src/tools.js");
const { LOOKUP_PROMPT } = await import("../src/lookup.js");
const { settings } = await import("../src/settings.js");

type Options = { disallowedTools?: string[]; extraArgs?: Record<string, unknown>; maxBudgetUsd?: number; cwd?: string };

function fakeWorkers() {
  const store = new TaskStore();
  const started: { prompt: string; options: Options }[] = [];
  const startQuery = ((req: { prompt: string; options: Options }) => {
    started.push(req);
    return (async function* () {})();
  }) as unknown as ConstructorParameters<typeof Workers>[3];
  const workers = new Workers(store, new Attention(), Date.now, startQuery);
  return { store, workers, started, tools: new ToolHandler(store, workers, new Attention()) };
}

test("lookup knows where the user's Claude memory and Claude Code history are", () => {
  const claude = join(homedir(), ".claude");
  assert.ok(LOOKUP_PROMPT.includes(`${claude}/projects/*/memory/*.md`));
  assert.ok(LOOKUP_PROMPT.includes(`${claude}/history.jsonl`));
  assert.ok(LOOKUP_PROMPT.includes(`${claude}/projects/<folder>/<sessionId>.jsonl`));
  assert.match(LOOKUP_PROMPT, /say so plainly in your last sentence/);
});

test("recall starts a read-only task with a budget, without the browser", async () => {
  const { store, started, tools } = fakeWorkers();
  const r = (await tools.handle("recall", JSON.stringify({ question: "What did I decide about the pitch deck with Magnus?" }))) as { task_id: string };
  const task = store.get(r.task_id)!;
  assert.equal(task.readOnly, true);
  assert.equal(task.budgetUsd, 2);
  assert.match(task.instructions, /Only read/);
  assert.match(task.instructions, /pitch deck with Magnus\?$/);
  const { options } = started[0];
  assert.deepEqual(options.disallowedTools, ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
  assert.equal(options.extraArgs, undefined);
  assert.equal(options.maxBudgetUsd, 2);
});

test("a read-only task may read and search but never change, send or run anything, even in autonomous mode", async () => {
  settings.set({ autonomy: "autonomous" });
  const { store, workers } = fakeWorkers();
  const task = store.create({ title: "recall: pitch", instructions: "", cwd: "/tmp", readOnly: true });
  const canUseTool = (workers as unknown as { canUseTool(t: unknown): (n: string, i: unknown, o: unknown) => Promise<{ behavior: string }> }).canUseTool(task);
  const signal = new AbortController().signal;
  for (const tool of ["Read", "Grep", "Glob", "mcp__claude_ai_Gmail__search_threads"]) {
    assert.equal((await canUseTool(tool, { file_path: "/tmp/x", pattern: "x" }, { signal })).behavior, "allow", tool);
  }
  for (const tool of ["Bash", "Write", "Edit", "Agent", "mcp__claude_ai_Gmail__send_message"]) {
    assert.equal((await canUseTool(tool, { command: "ls", file_path: "/tmp/x" }, { signal })).behavior, "deny", tool);
  }
  assert.equal(workers.pendingDecisions().length, 0);
  settings.set({ autonomy: "balanced" });
});
