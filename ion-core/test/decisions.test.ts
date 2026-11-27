import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { ToolHandler } = await import("../src/tools.js");

type Permission = { behavior: string };

/** A Workers instance with a fake clock, plus a helper that raises a permission decision like a real worker would. */
function setup() {
  let clock = 1_000_000;
  const store = new TaskStore();
  const attention = new Attention();
  const workers = new Workers(store, attention, () => clock);
  const tools = new ToolHandler(store, workers, attention);
  const task = store.create({ title: "test task", instructions: "", cwd: "/tmp/ion-project" });
  const canUseTool = (workers as unknown as { canUseTool(t: unknown): (n: string, i: unknown, o: unknown) => Promise<Permission> }).canUseTool(task);
  const askRisky = () => canUseTool("Bash", { command: "git push" }, { signal: new AbortController().signal });
  return { workers, tools, askRisky, advance: (ms: number) => (clock += ms) };
}

test("a nod followed by answer_decision for the same id resolves the decision once", async () => {
  const { workers, tools, askRisky } = setup();
  const permission = askRisky();
  const [d] = workers.pendingDecisions();
  workers.markAnnounced(d.id);

  const nod = workers.answer(undefined, "yes", "answered with a head nod");
  assert.equal(nod.alreadyAnswered, false);
  assert.equal((await permission).behavior, "allow");

  // The voice model echoes the nod, as seen in the logs. This used to error with "no pending decision".
  const echo = (await tools.handle("answer_decision", JSON.stringify({ decision_id: d.id, choice: "yes" }))) as Record<string, unknown>;
  assert.equal(echo.already_answered, d.id);
  assert.equal(echo.choice, "yes");
  assert.equal(echo.error, undefined);
});

test("a repeat answer cannot flip the original choice", async () => {
  const { workers, askRisky } = setup();
  const permission = askRisky();
  const [d] = workers.pendingDecisions();
  workers.answer(d.id, "no");
  const again = workers.answer(d.id, "yes");
  assert.equal(again.alreadyAnswered, true);
  assert.equal(again.choice, "no");
  assert.equal((await permission).behavior, "deny");
});

test("a double nod does not also answer the next pending decision", async () => {
  const { workers, askRisky, advance } = setup();
  void askRisky();
  const second = askRisky();
  const [d1, d2] = workers.pendingDecisions();
  workers.markAnnounced(d1.id);

  assert.equal(workers.answer(undefined, "yes").decision.id, d1.id);
  advance(800);
  const repeat = workers.answer(undefined, "yes");
  assert.equal(repeat.alreadyAnswered, true);
  assert.equal(repeat.decision.id, d1.id);
  assert.deepEqual(workers.pendingDecisions().map((d) => d.id), [d2.id]);

  // Once d2 is spoken, a nod answers it straight away.
  workers.markAnnounced(d2.id);
  assert.equal(workers.answer(undefined, "yes").decision.id, d2.id);
  assert.equal((await second).behavior, "allow");
});

test("after the repeat window, an id-less answer goes to the next pending decision", () => {
  const { workers, askRisky, advance } = setup();
  void askRisky();
  void askRisky();
  const [d1, d2] = workers.pendingDecisions();
  workers.answer(d1.id, "yes");
  advance(10_000);
  const r = workers.answer(undefined, "no");
  assert.equal(r.alreadyAnswered, false);
  assert.equal(r.decision.id, d2.id);
});

test("unknown decisions still report an error", async () => {
  const { tools, workers } = setup();
  assert.throws(() => workers.answer(undefined, "yes"), /no pending decision/);
  const out = (await tools.handle("answer_decision", JSON.stringify({ decision_id: "d999", choice: "yes" })).catch((e: Error) => ({ error: e.message }))) as Record<string, unknown>;
  assert.match(String(out.error), /no pending decision d999/);
});
