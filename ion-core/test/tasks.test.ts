import assert from "node:assert/strict";
import { test } from "node:test";
import { board as vercelBoard } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { Board } from "../src/board.js";
import { describe } from "../src/format.js";
import { PROFILE, vercelLedger } from "../src/ledger.js";
import { taskMirror } from "../src/tasks.js";
import { boardPrompt, stepOf } from "../src/claude.js";
import { readFileSync } from "node:fs";
import { RESUMED, Threads } from "../src/threads.js";
import { clock, fakeRunner, settle } from "./helpers.js";

const SECRET = "test-secret";

async function setup() {
  const team = vercelBoard({ backend: local({ memory: true }) }).as(PROFILE);
  const open = async () => {
    const mirror = taskMirror(team, SECRET);
    const board = await Board.open(vercelLedger(team, mirror));
    const fake = fakeRunner();
    const threads = new Threads(board, fake.runner, "/tmp");
    return { board, threads, runs: fake.runs, mirror };
  };
  const state = async (id: string) => (await team.thread(id, { limit: 1 })).message.task?.state;
  const openTasks = async () => (await team.tasks.list({ channel: "ion/" })).tasks.length;
  return { team, open, state, openTasks, ...(await open()) };
}

test("a thread Ion runs is a native task: claimed while working, blocked on the user's question, claimed again on the answer, completed with its result", async () => {
  const { board, threads, runs, state, mirror } = await setup();
  const thread = await threads.start("Joachim reply", "reply to Joachim");
  assert.equal(await state(thread.id), "claimed");

  void runs[0].ask("Send it now?");
  await settle();
  await settle();
  assert.equal(await state(thread.id), "blocked");

  await board.heard([board.openQuestion(thread.id)!.id]);
  await threads.tell(thread.id, "yes");
  assert.equal(await state(thread.id), "claimed");

  runs[0].finish("Sent.");
  await settle();
  await settle();
  assert.equal(await state(thread.id), "completed");
  mirror.close();
});

test("a failure fails the task, and stop cancels it so the board's task list is clear", async () => {
  const { threads, runs, state, openTasks, mirror } = await setup();
  const failing = await threads.start("calendar", "what is on tomorrow");
  runs[0].fail("no access");
  await settle();
  await settle();
  assert.equal(await state(failing.id), "failed");

  const stopped = await threads.start("research", "look into it");
  await threads.stop(stopped.id);
  assert.equal(await state(stopped.id), "canceled");
  assert.equal(await openTasks(), 0);
  mirror.close();
});

test("a follow-up on finished work is a new task that follows the thread, and a restart finds it", async () => {
  const { team, threads, runs, state, open, mirror } = await setup();
  const thread = await threads.start("Serval research", "what is Serval");
  runs[0].finish("An IT help desk startup.");
  await settle();
  await settle();
  await threads.tell(thread.id, "who invested in them?");
  await settle();
  const run = (await team.thread(thread.id, { limit: 1 })).message.labels?.run;
  assert.ok(run && run !== thread.id);
  assert.equal(await state(run), "claimed");
  assert.equal((await team.thread(run, { limit: 1 })).message.labels?.follows, thread.id);
  mirror.close();

  const again = await open();
  await again.threads.recover();
  await settle();
  assert.equal(again.runs.length, 1);
  assert.equal(again.runs[0].prompt, RESUMED);
  assert.equal(await state(run), "claimed");
  again.runs[0].finish("Sequoia.");
  await settle();
  await settle();
  assert.equal(await state(run), "completed");
  again.mirror.close();
});

test("after a restart Ion takes back its own claim instead of leaving a second task behind", async () => {
  const { threads, state, open, openTasks, mirror } = await setup();
  const thread = await threads.start("light firmware", "flash the light");
  mirror.close();

  const again = await open();
  await again.threads.recover();
  await settle();
  assert.equal(await state(thread.id), "claimed");
  assert.equal(await openTasks(), 1);
  again.runs[0].finish("Flashed.");
  await settle();
  await settle();
  assert.equal(await state(thread.id), "completed");
  again.mirror.close();
});

test("stopping work left ready for an agent cancels its task", async () => {
  const { threads, state, mirror } = await setup();
  const ready = await threads.start("merge PRs", "merge the open PRs", "/tmp", undefined, { assignee: "cursor" });
  assert.equal(await state(ready.id), "ready");
  await threads.stop(ready.id);
  assert.equal(await state(ready.id), "canceled");
  mirror.close();
});

test("how long a thread has worked and its last step are on the board, logged at most once a minute", async () => {
  const c = clock();
  const team = vercelBoard({ backend: local({ memory: true }) }).as(PROFILE);
  const mirror = taskMirror(team, SECRET);
  const board = await Board.open(vercelLedger(team, mirror), c.now);
  const thread = await board.startThread("light", "flash the light", "/tmp");
  c.pass(11 * 60_000);
  await board.step(thread.id, "Bash: Upload the firmware");
  c.pass(20_000);
  await board.step(thread.id, "Bash: Check the light answers");
  c.pass(40_000);
  assert.match(describe(board, board.thread(thread.id)), /working for 12 minutes; last step 40 seconds ago: Bash: Check the light answers/);
  const steps = (await team.thread(thread.id, { limit: 50 })).replies.filter((r) => r.labels?.kind === "step");
  assert.equal(steps.length, 1);

  const reopened = await Board.open(vercelLedger(team, taskMirror(team, SECRET)), c.now);
  assert.equal(reopened.thread(thread.id).step?.text, "Bash: Upload the firmware");
  mirror.close();
});

test("a step names the tool and what it was doing, in one short line", () => {
  assert.equal(stepOf("Bash", { command: "make\nmore", description: "Build the app" }), "Bash: Build the app");
  assert.equal(stepOf("mcp__Gmail__search_threads", { query: "from:joachim" }), "Gmail search threads: from:joachim");
  assert.equal(stepOf("TodoWrite", {}), "TodoWrite");
  assert.ok(stepOf("Read", { file_path: "x".repeat(400) }).length <= 161);
});

test("Claude threads are only told board commands the peer CLI has", () => {
  const usage = readFileSync(new URL("../src/peer.ts", import.meta.url), "utf8");
  const said = [...boardPrompt("PEER").matchAll(/`(?:PEER )?([a-z]+)[ `"]/g)].map((m) => m[1]!);
  assert.ok(said.length >= 5);
  for (const command of said) assert.match(usage, new RegExp(`--as <name> ${command}\\b`), command);
  for (const agent of ["grok-build", "codex"]) assert.ok(boardPrompt("PEER").includes(agent));
});
