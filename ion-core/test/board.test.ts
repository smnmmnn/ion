import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Board, BoardError } from "../src/board.js";
import { clock, newBoard, tempFile } from "./helpers.js";

test("a result is on disk before anyone is told", () => {
  const file = tempFile();
  const board = newBoard(file);
  let onDiskWhenTold = false;
  board.onChange((event) => {
    if (event.type === "item.added") onDiskWhenTold = readFileSync(file, "utf8").includes(event.item.id);
  });
  board.add(board.startThread("mia reply", "draft a reply to Mia", "/tmp").id, "result", "The draft is ready.");
  assert.equal(onDiskWhenTold, true);
});

test("a restart loses nothing: threads, unheard results and open questions come back", () => {
  const file = tempFile();
  const before = newBoard(file);
  const research = before.startThread("research", "look into it", "/tmp");
  const send = before.startThread("send", "send it", "/tmp");
  before.add(research.id, "result", "Here is what I found.");
  const question = before.add(send.id, "question", "Send it to Joachim?");
  before.heard([question.id]);

  const after = new Board(file);
  assert.equal(after.thread(research.id).state, "done");
  assert.equal(after.thread(send.id).state, "needs_you");
  assert.deepEqual(after.unheard().map((i) => i.text), ["Here is what I found."]);
  assert.equal(after.openQuestion(send.id)?.id, question.id);
});

test("an answer is refused until the question was heard in full", () => {
  const board = newBoard();
  const thread = board.startThread("send", "send it", "/tmp");
  const question = board.add(thread.id, "question", "Send it to Joachim?");
  assert.throws(() => board.answer(question.id, "go ahead"), BoardError);
  assert.equal(board.thread(thread.id).state, "needs_you");
  board.heard([question.id]);
  assert.equal(board.answer(question.id, "yes, send it").answer, "yes, send it");
  assert.equal(board.thread(thread.id).state, "working");
});

test("a question takes one answer, and only a question takes one", () => {
  const board = newBoard();
  const thread = board.startThread("send", "send it", "/tmp");
  const question = board.add(thread.id, "question", "Send it?");
  board.heard([question.id]);
  board.answer(question.id, "yes");
  assert.throws(() => board.answer(question.id, "no"), BoardError);
  const result = board.add(thread.id, "result", "Sent.");
  board.heard([result.id]);
  assert.throws(() => board.answer(result.id, "yes"), BoardError);
  assert.throws(() => board.answer("i_gone", "yes"), BoardError);
});

test("ids never repeat, even across restarts within the same millisecond", () => {
  const file = tempFile();
  const time = clock();
  const seen = new Set<string>();
  for (let restart = 0; restart < 5; restart++) {
    const board = new Board(file, time.now);
    for (let n = 0; n < 50; n++) {
      const thread = board.startThread("same name", "x", "/tmp");
      const item = board.add(thread.id, "question", "ok?");
      assert.equal(seen.has(thread.id) || seen.has(item.id), false);
      seen.add(thread.id).add(item.id);
    }
  }
  assert.equal(seen.size, 500);
});

test("questions come before failures, and failures before results", () => {
  const time = clock();
  const board = newBoard(tempFile(), time.now);
  const a = board.startThread("a", "x", "/tmp");
  const b = board.startThread("b", "x", "/tmp");
  const c = board.startThread("c", "x", "/tmp");
  board.add(a.id, "result", "done a");
  time.pass(10);
  board.add(b.id, "failure", "b broke");
  time.pass(10);
  board.add(c.id, "question", "c?");
  assert.deepEqual(board.unheard().map((i) => i.kind), ["question", "failure", "result"]);
});

test("heard items and stopped threads leave the unheard list; an unheard item never does on its own", () => {
  const time = clock();
  const board = newBoard(tempFile(), time.now);
  const a = board.startThread("a", "x", "/tmp");
  const b = board.startThread("b", "x", "/tmp");
  const kept = board.add(a.id, "result", "done a");
  board.add(b.id, "result", "done b");
  board.stop(b.id);
  time.pass(30 * 24 * 60 * 60 * 1000);
  assert.deepEqual(board.unheard().map((i) => i.id), [kept.id]);
  assert.equal(board.recent().some((t) => t.id === a.id), true);
  board.heard([kept.id]);
  assert.deepEqual(board.unheard(), []);
});

test("the digest names each thread and says what it waits for", () => {
  const board = newBoard();
  const send = board.startThread("Joachim reply", "reply to Joachim", "/tmp");
  board.startThread("research", "look into screenless work", "/tmp");
  board.add(send.id, "question", "Send it now?");
  const digest = board.digest();
  assert.match(digest, /"Joachim reply" is waiting for the user's answer: Send it now\? \(not heard yet\)/);
  assert.match(digest, /"research" is working on: look into screenless work/);
  assert.ok(digest.indexOf("Joachim reply") < digest.indexOf("research"));
});

test("two live threads never share a name, and a thread is found by what the user calls it", () => {
  const board = newBoard();
  const first = board.startThread("research", "one", "/tmp");
  const second = board.startThread("Research", "two", "/tmp");
  assert.notEqual(first.name.toLowerCase(), second.name.toLowerCase());
  assert.equal(board.find("research")?.id, first.id);
  assert.equal(board.find("the research 2 thread")?.id, second.id);
  assert.equal(board.find("payroll"), undefined);
});
