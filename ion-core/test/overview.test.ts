import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { taskOverview, projectLabel } = await import("../src/overview.js");
type Task = import("../src/store.js").Task;

const now = Date.parse("2026-12-01T12:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const sid = "3f2a9c1e-1111-4222-8333-444455556666";

function task(id: string, patch: Partial<Task>): Task {
  return { id, title: `task ${id}`, instructions: "do it", cwd: "/Users/me/Dev/ion", status: "done", createdAt: ago(60), updatedAt: ago(5), followUps: [], ...patch };
}

test("decisions first, then running, then finished, newest update first", () => {
  const o = taskOverview(
    [
      task("t1", { status: "done", updatedAt: ago(1) }),
      task("t2", { status: "running", updatedAt: ago(10), lastActivity: "running npm test" }),
      task("t3", { status: "waiting_decision", updatedAt: ago(20) }),
      task("t4", { status: "failed", updatedAt: ago(2), error: "boom\nstack" }),
      task("t5", { status: "running", updatedAt: ago(3) }),
    ],
    [{ id: "d1", taskId: "t3", question: "push to main", options: ["yes", "no"], createdAt: 0, reminders: 0 }],
    now,
  );
  assert.deepEqual(
    o.tasks.map((r) => [r.id, r.group]),
    [["t3", "needs_you"], ["t5", "running"], ["t2", "running"], ["t1", "recent"], ["t4", "recent"]],
  );
  assert.deepEqual(o.counts, { needs_you: 1, running: 2, recent: 2 });
  const byId = Object.fromEntries(o.tasks.map((r) => [r.id, r]));
  assert.equal(byId.t3.detail, "Wants to push to main");
  assert.deepEqual(byId.t3.decision, { id: "d1", question: "push to main", options: ["yes", "no"] });
  assert.equal(byId.t2.detail, "running npm test");
  assert.equal(byId.t5.detail, "Starting…");
  assert.equal(byId.t4.detail, "boom");
});

test("the project falls back to the folder name", () => {
  const [a, b] = taskOverview([task("t1", { project: "goldcast" }), task("t2", { cwd: "/Users/me/Dev/tunnel-vision", updatedAt: ago(6) })], [], now).tasks;
  assert.equal(a.project, "goldcast");
  assert.equal(b.project, "tunnel-vision");
});

test("tasks run in the home folder or an improvement worktree get a readable label", () => {
  assert.equal(projectLabel({ cwd: "/Users/me", project: undefined }, "/Users/me"), "Home");
  assert.equal(projectLabel({ cwd: "/Users/me/", project: undefined }, "/Users/me"), "Home");
  assert.equal(projectLabel({ cwd: "/Users/me/.ion/worktrees/f21", feedbackId: "f21" }, "/Users/me"), "Ion");
});

test("how a task opens follows the controls handover: running tasks move to the screen", () => {
  const rows = taskOverview(
    [task("t1", { sessionId: sid, status: "done" }), task("t2", { sessionId: sid, status: "running" }), task("t3", { status: "running" })],
    [],
    now,
  ).tasks;
  const opens = Object.fromEntries(rows.map((r) => [r.id, r.opensAs]));
  assert.deepEqual(opens, { t1: "session", t2: "handover", t3: null });
});

test("a task on the user's screen stays with the running ones, however old", () => {
  const row = taskOverview([task("t1", { status: "with_you", sessionId: sid, updatedAt: ago(10 * 24 * 60) })], [], now).tasks[0];
  assert.equal(row?.group, "running");
  assert.equal(row?.detail, "On your screen");
  assert.equal(row?.opensAs, "session");
});

test("old and surplus finished tasks are left out, active ones never are", () => {
  const tasks = [
    task("t1", { status: "done", updatedAt: ago(8 * 24 * 60) }),
    task("t2", { status: "running", updatedAt: ago(9 * 24 * 60) }),
    ...Array.from({ length: 5 }, (_, i) => task(`t${10 + i}`, { updatedAt: ago(i) })),
  ];
  const o = taskOverview(tasks, [], now, { recentLimit: 3 });
  assert.deepEqual(o.tasks.map((r) => r.id), ["t2", "t10", "t11", "t12"]);
});
