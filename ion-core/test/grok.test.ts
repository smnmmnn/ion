import assert from "node:assert/strict";
import { test } from "node:test";
import { Dispatch, GROK, grokPrompt, grokText, type Agent, type Turn } from "../src/grok.js";
import { Threads } from "../src/threads.js";
import { fakeRunner, newBoard, settle } from "./helpers.js";

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check());
};

function fakeGrok() {
  const turns: Array<Turn & { finish(text: string): void; fail(error: string): void }> = [];
  const agent: Agent = (turn) =>
    new Promise((resolve, reject) => {
      turns.push({ ...turn, finish: resolve, fail: (e) => reject(new Error(e)) });
    });
  return { turns, agent };
}

async function setup() {
  const board = await newBoard();
  const threads = new Threads(board, fakeRunner().runner, "/tmp");
  const grok = fakeGrok();
  const dispatch = new Dispatch(board, GROK, grok.agent);
  return { board, threads, dispatch, turns: grok.turns };
}

test("work started for Grok Build is claimed by it and its final words are spoken as its result", async () => {
  const { board, threads, turns } = await setup();
  const thread = await threads.start("fix login", "Fix the login bug in the shop app.", "/code/shop", undefined, { assignee: GROK });
  await until(() => turns.length === 1);
  assert.equal(board.thread(thread.id).by, GROK);
  assert.equal(board.thread(thread.id).state, "working");
  assert.equal(turns[0].first, true);
  assert.equal(turns[0].prompt, "Fix the login bug in the shop app.");
  assert.equal(turns[0].session, board.thread(thread.id).sessionId);
  turns[0].finish("The login bug is fixed and the tests pass.");
  await until(() => board.thread(thread.id).state === "done");
  assert.deepEqual(board.unheard().map((i) => [i.kind, i.text]), [["result", "The login bug is fixed and the tests pass."]]);
});

test("a crash becomes a failure, never silence", async () => {
  const { board, threads, turns } = await setup();
  const thread = await threads.start("fix login", "Fix it.", undefined, undefined, { assignee: GROK });
  await until(() => turns.length === 1);
  turns[0].fail("Grok Build isn't installed on this Mac");
  await until(() => board.thread(thread.id).state === "failed");
  assert.match(board.unheard()[0].text, /isn't installed/);
});

test("Grok Build's question waits for the user, and the user's answer resumes the same session", async () => {
  const { board, threads, turns } = await setup();
  const thread = await threads.start("fix login", "Fix it and push.", undefined, undefined, { assignee: GROK });
  await until(() => turns.length === 1);
  const question = await board.add(thread.id, "question", "Push the fix to main?");
  turns[0].finish("Waiting for the user.");
  await settle();
  await settle();
  assert.equal(board.thread(thread.id).state, "needs_you");
  assert.deepEqual(board.itemsOf(thread.id).map((i) => i.kind), ["question"]);

  await board.heard([question.id]);
  assert.equal(await threads.tell(thread.id, "yes, push it"), "answered");
  await until(() => turns.length === 2);
  assert.equal(turns[1].first, false);
  assert.equal(turns[1].session, turns[0].session);
  assert.match(turns[1].prompt, /The user answered your question "Push the fix to main\?": "yes, push it"/);
  turns[1].finish("Pushed.");
  await until(() => board.thread(thread.id).state === "done");
});

test("words told to a Grok Build thread resume it, and wait their turn while it works", async () => {
  const { board, threads, turns } = await setup();
  const thread = await threads.start("fix login", "Fix it.", undefined, undefined, { assignee: GROK });
  await until(() => turns.length === 1);
  await threads.tell(thread.id, "also check the signup page");
  await settle();
  assert.equal(turns.length, 1);
  turns[0].finish("Fixed.");
  await until(() => turns.length === 2);
  assert.equal(turns[1].prompt, "also check the signup page");
  turns[1].finish("Signup is fine too.");
  await until(() => board.itemsOf(thread.id).length === 2);

  await threads.tell(thread.id, "thanks, now add a test");
  await until(() => turns.length === 3);
  assert.equal(turns[2].session, turns[0].session);
});

test("stopping a Grok Build thread aborts the run and posts nothing", async () => {
  const { board, threads, turns } = await setup();
  const thread = await threads.start("fix login", "Fix it.", undefined, undefined, { assignee: GROK });
  await until(() => turns.length === 1);
  await threads.stop(thread.id);
  assert.equal(turns[0].signal.aborted, true);
  turns[0].finish("Fixed.");
  await settle();
  assert.equal(board.itemsOf(thread.id).length, 0);
  assert.equal(board.thread(thread.id).state, "stopped");
});

test("work for other agents is left alone", async () => {
  const { board, threads, turns } = await setup();
  const thread = await threads.start("summer house", "Find a summer house.", undefined, undefined, { assignee: "grok" });
  await settle();
  assert.equal(turns.length, 0);
  assert.equal(board.thread(thread.id).state, "ready");
});

test("after a restart, waiting work is picked up and cut-off work says so", async () => {
  const board = await newBoard();
  const threads = new Threads(board, fakeRunner().runner, "/tmp");
  const waiting = await threads.start("fix login", "Fix it.", undefined, undefined, { assignee: GROK });
  const cut = await threads.start("fix signup", "Fix signup.", undefined, undefined, { assignee: GROK });
  await board.claim(cut.id, GROK);
  const grok = fakeGrok();
  await new Dispatch(board, GROK, grok.agent).recover();
  await until(() => grok.turns.length === 1);
  assert.equal(grok.turns[0].thread.id, waiting.id);
  assert.equal(board.thread(cut.id).state, "failed");
});

test("Grok Build's reply is read from its JSON output, and it learns how to ask on the board", async () => {
  assert.equal(grokText(JSON.stringify({ text: "Done.", sessionId: "abc", stopReason: "end_turn" })), "Done.");
  assert.equal(grokText("plain words\n"), "plain words");
  const prompt = grokPrompt({ id: "t1", name: "fix login" } as never, "/ion peer");
  assert.match(prompt, /\/ion peer post t1 question "<the question>" --for user/);
  assert.doesNotMatch(prompt, /ask tool/);
});
