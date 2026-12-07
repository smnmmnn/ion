import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");

type Options = { systemPrompt?: { append?: string } };

test("a task with an unclear approach comes back with options and trade-offs before the big change, small tasks just get done", () => {
  const started: Options[] = [];
  const startQuery = ((req: { options: Options }) => {
    started.push(req.options);
    return (async function* () {})();
  }) as unknown as ConstructorParameters<typeof Workers>[3];
  new Workers(new TaskStore(), new Attention(), Date.now, startQuery).dispatch("redesign sync", "redesign sync", tmpdir());
  const prompt = started[0].systemPrompt?.append ?? "";
  assert.match(prompt, /Small or clear tasks: just do them/);
  assert.match(prompt, /options, their trade-offs and which you'd pick/);
  assert.match(prompt, /stop before the big change/);
});
