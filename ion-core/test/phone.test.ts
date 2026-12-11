import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import type { IncomingMessage } from "node:http";
import { GROK } from "../src/agents.js";
import { assigneeIn, say } from "../src/phone.js";
import { Threads } from "../src/threads.js";
import { fakeRunner, newBoard, settle } from "./helpers.js";

const req = (body: object) => Readable.from([JSON.stringify(body)]) as IncomingMessage;

test("assigneeIn reads named agents the same way voice does, and ignores bare mentions", () => {
  assert.equal(assigneeIn("use grok build to investigate where the simulation stands"), GROK);
  assert.equal(assigneeIn("have Codex fix the login bug"), "codex");
  assert.equal(assigneeIn("ask any agent to find a summer house"), "any");
  assert.equal(assigneeIn("cursor: merge the open PRs"), GROK);
  assert.equal(assigneeIn("retrigger the simulation task"), undefined);
  assert.equal(assigneeIn("also find out how the orchestration of grok bot and the board works"), undefined);
});

test("phone say starts a named agent instead of the default Claude harness", async () => {
  const board = await newBoard();
  const ion = fakeRunner();
  const grok = fakeRunner();
  const threads = new Threads(board, ion.runner, "/tmp", { [GROK]: grok.runner, claude: ion.runner });
  threads.harness = "claude";

  const started = await say(board, threads, req({ words: "use grok build to investigate where the simulation task stands" }));
  await settle();
  assert.equal(started.said, "started");
  assert.equal(ion.runs.length, 0);
  assert.equal(grok.runs.length, 1);
  assert.match(grok.runs[0].prompt, /use grok build to investigate/);
});

test("phone say without an agent name still runs Ion's default harness", async () => {
  const board = await newBoard();
  const ion = fakeRunner();
  const grok = fakeRunner();
  const threads = new Threads(board, ion.runner, "/tmp", { [GROK]: grok.runner, claude: ion.runner });
  threads.harness = "claude";

  await say(board, threads, req({ words: "retrigger the simulation task" }));
  await settle();
  assert.equal(grok.runs.length, 0);
  assert.equal(ion.runs.length, 1);
});

test("phone say accepts an explicit agent field the same way voice start does", async () => {
  const board = await newBoard();
  const ion = fakeRunner();
  const grok = fakeRunner();
  const threads = new Threads(board, ion.runner, "/tmp", { [GROK]: grok.runner });

  await say(board, threads, req({ words: "investigate the simulation task", agent: "grok-build" }));
  await settle();
  assert.equal(ion.runs.length, 0);
  assert.equal(grok.runs.length, 1);
});
