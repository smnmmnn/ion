import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { ToolHandler } = await import("../src/tools.js");
const { notice } = await import("../src/phrasing.js");
const { realtimeTools } = await import("../src/tools.js");

const at = (min: number) => new Date(Date.UTC(2020, 0, 1, 9, min)).toISOString();

test("a task cut off by a restart is remembered so the user can be told (f69)", () => {
  const stamp = at(0);
  const base = { instructions: "", cwd: "/tmp", followUps: [], createdAt: stamp, updatedAt: stamp };
  writeFileSync(
    join(process.env.ION_HOME!, "tasks.json"),
    JSON.stringify([
      { ...base, id: "t1", title: "CRM pricing research", status: "running" },
      { ...base, id: "t2", title: "old note", status: "done" },
    ]),
  );
  const store = new TaskStore();
  assert.deepEqual(store.interrupted.map((t) => t.id), ["t1"]);
  assert.equal(store.get("t1")?.status, "failed");
  const text = notice("taskInterrupted", { title: "CRM pricing research" }, "t1");
  assert.match(text, /^"CRM pricing research" stopped when Ion restarted.*carry on.*\[ref: task t1\]$/);
});

test("list_tasks keeps every running task and can search all tasks by topic (f69)", async () => {
  const store = new TaskStore();
  const attention = new Attention();
  const tools = new ToolHandler(store, new Workers(store, attention), attention);
  const research = store.create({ title: "look into vendors", instructions: "Research CRM pricing for small teams", cwd: "/tmp" });
  for (let i = 0; i < 12; i++) store.update(store.create({ title: `chore ${i}`, instructions: "", cwd: "/tmp" }).id, { status: "done" });

  const listed = (await tools.handle("list_tasks", "{}")) as { tasks: { id: string }[] };
  assert.ok(listed.tasks.some((t) => t.id === research.id), "a running task never drops off the list");

  store.update(research.id, { status: "done" });
  const plain = (await tools.handle("list_tasks", "{}")) as { tasks: { id: string }[] };
  assert.ok(!plain.tasks.some((t) => t.id === research.id));
  const found = (await tools.handle("list_tasks", JSON.stringify({ query: "the CRM research" }))) as { tasks: { id: string }[] };
  assert.equal(found.tasks[0]?.id, research.id);
  const none = (await tools.handle("list_tasks", JSON.stringify({ query: "holiday flights" }))) as { no_match?: string; tasks: unknown[] };
  assert.equal(none.tasks.length, 0);
  assert.equal(none.no_match, "holiday flights");

  assert.equal(store.find("the small teams one")?.id, research.id, "task refs also match what the task was asked to do");
  const tool = realtimeTools.find((t: { name: string }) => t.name === "list_tasks") as { description: string };
  assert.match(tool.description, /query/);
});
