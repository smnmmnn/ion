import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { spending, periodStart } = await import("../src/costs.js");
const { realtimeTools } = await import("../src/tools.js");
type Task = import("../src/store.js").Task;

const now = new Date(2026, 10, 30, 15, 0);
const task = (id: string, createdAt: Date, costUsd?: number) =>
  ({ id, title: `task ${id}`, instructions: "", cwd: "/", status: "done", createdAt: createdAt.toISOString(), updatedAt: "", followUps: [], costUsd }) as Task;
const tasks = [
  task("t1", new Date(2026, 10, 30, 9), 1.234),
  task("t2", new Date(2026, 10, 27, 9), 0.5),
  task("t3", new Date(2026, 9, 1, 9), 4),
  task("t4", new Date(2026, 10, 30, 10)), // no cost recorded
];

test("periods start at local midnight", () => {
  assert.equal(periodStart("today", now)?.getTime(), new Date(2026, 10, 30).getTime());
  assert.equal(periodStart("week", now)?.getTime(), new Date(2026, 10, 24).getTime());
  assert.equal(periodStart("all", now), undefined);
});

test("without an admin key, only Claude worker costs are reported", async () => {
  const today = await spending(tasks, "today", fetch, "", now);
  assert.deepEqual(today.claude_workers, { usd: 1.23, tasks: 1, priciest: [{ id: "t1", title: "task t1", usd: 1.23 }] });
  assert.ok("unavailable" in today.openai);
  assert.equal("total_usd" in today, false);
  const all = await spending(tasks, "all", fetch, "", now);
  assert.equal(all.claude_workers.usd, 5.73);
  assert.equal(all.claude_workers.priciest[0].id, "t3");
});

test("with an admin key, OpenAI costs are summed across pages and added to the total", async () => {
  const seen: string[] = [];
  const fake = (async (url: URL, init?: RequestInit) => {
    seen.push(String(url));
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer admin");
    const first = !url.searchParams.get("page");
    const body = first
      ? { data: [{ results: [{ amount: { value: 0.4 } }, { amount: { value: 0.1 } }] }], has_more: true, next_page: "p2" }
      : { data: [{ results: [{ amount: { value: 1 } }] }], has_more: false };
    return new Response(JSON.stringify(body));
  }) as typeof fetch;
  const week = await spending(tasks, "week", fake, "admin", now);
  assert.deepEqual(week.openai, { usd: 1.5 });
  assert.equal(week.claude_workers.usd, 1.73);
  assert.equal(week.total_usd, 3.23);
  assert.equal(seen.length, 2);
  assert.match(seen[0], new RegExp(`start_time=${Math.floor(new Date(2026, 10, 24).getTime() / 1000)}`));
});

test("a failing OpenAI request still reports Claude costs", async () => {
  const fail = (async () => new Response("no", { status: 403 })) as typeof fetch;
  const r = await spending(tasks, "month", fail, "admin", now);
  assert.deepEqual(r.openai, { unavailable: "OpenAI costs request failed: 403" });
  assert.equal(r.claude_workers.usd, 1.73);
});

test("the voice model has a spending tool", () => {
  assert.ok(realtimeTools.some((t) => t.name === "spending"));
});

test("eval flags answering a cost question without checking", async () => {
  const { checkTurns } = await import("../eval/rules.js");
  const rules = (output: Parameters<typeof checkTurns>[0][0]["output"]) =>
    checkTurns([{ input: { kind: "user", text: "What is Ion costing me?" }, output }]).map((i) => i.rule);
  assert.deepEqual(rules([{ type: "say", text: "I don't have access to billing." }]), ["cost_unchecked"]);
  assert.deepEqual(rules([{ type: "tool", name: "spending", args: "{}" }, { type: "say", text: "About twelve dollars this month." }]), []);
});
