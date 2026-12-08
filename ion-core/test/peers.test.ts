import assert from "node:assert/strict";
import { test } from "node:test";
import { board as vercelBoard } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { Board, BoardError } from "../src/board.js";
import { spoken } from "../src/ear.js";
import { PROFILE, follow, vercelLedger } from "../src/ledger.js";
import { peer, take } from "../src/peers.js";
import { Threads } from "../src/threads.js";
import { fakeRunner } from "./helpers.js";

async function ion() {
  const vb = vercelBoard({ backend: local({ memory: true }) });
  const team = vb.as(PROFILE);
  const board = await Board.open(vercelLedger(team));
  const { runs, runner } = fakeRunner();
  const threads = new Threads(board, runner, "/tmp");
  const stop = new AbortController();
  const failures: string[] = [];
  let seen = 0;
  void follow(team, undefined, async (inbound) => {
    await take(board, threads, inbound).catch((err) => failures.push(String(err)));
    seen++;
  }, stop.signal).catch(() => undefined);
  const caughtUp = async (count: number) => {
    for (let i = 0; i < 1000 && seen < count; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(seen, count);
  };
  return { vb, team, board, threads, runs, failures, caughtUp, reopen: () => Board.open(vercelLedger(team)), close: () => stop.abort() };
}

test("an agent hosts a thread: its question reaches the user as its own, and only the user's answer comes back", async () => {
  const at = await ion();
  const grok = peer(at.vb.as("grok"), "grok");
  const { thread } = await grok.host("deploy check", "Watching the deploy of the site.");
  await at.caughtUp(1);
  assert.equal(at.board.thread(thread).by, "grok");
  assert.equal(at.runs.length, 0);

  await grok.post(thread, "question", "Roll back the deploy?");
  await at.caughtUp(2);
  const question = at.board.openQuestion(thread)!;
  assert.equal(spoken(at.board, question), `Question from grok's "deploy check", to ask the user as it is: Roll back the deploy?`);

  await assert.rejects(() => grok.tell(thread, "yes, roll back"), BoardError);
  await at.board.heard([question.id]);
  assert.equal(await at.threads.tell(thread, "yes, roll it back"), "answered");
  assert.equal(at.runs.length, 0);

  const read = await grok.read(thread);
  assert.deepEqual(read.messages.at(-1), { ...read.messages.at(-1), by: "user (by voice)", kind: "answer", text: "yes, roll it back", to: question.id });

  await grok.post(thread, "result", "Rolled back.");
  await at.caughtUp(3);
  const after = await at.reopen();
  assert.equal(after.thread(thread).by, "grok");
  assert.equal(after.thread(thread).state, "done");
  assert.equal(after.item(question.id).answer, "yes, roll it back");
  assert.deepEqual(after.unheard().map((i) => i.text), ["Rolled back."]);
  at.close();
});

test("an agent asks Ion for work and reads its result; its own threads don't count as interrupted after a restart", async () => {
  const at = await ion();
  const codex = peer(at.vb.as("codex"), "codex");
  const { thread } = await codex.start("Find the release notes for 2.1", "release notes");
  await at.caughtUp(1);
  assert.equal(at.board.thread(thread).name, "release notes");
  assert.equal(at.runs[0]?.prompt, "Find the release notes for 2.1");
  at.runs[0]!.finish("They are in the wiki.");
  await new Promise((r) => setTimeout(r, 20));
  const read = await codex.read(thread);
  assert.equal(read.requestedBy, "codex");
  assert.deepEqual(read.messages.map((m) => [m.by, m.kind, m.text]), [["ion", "result", "They are in the wiki."]]);

  const { thread: own } = await codex.host("long job", "Indexing the docs.");
  await at.caughtUp(2);
  const threads = new Threads(await at.reopen(), fakeRunner().runner, "/tmp");
  await threads.recover();
  assert.equal((await at.reopen()).itemsOf(own).length, 0);
  at.close();
});

test("an agent can't answer the user's question or post news in a thread it doesn't host, even by writing to the board directly", async () => {
  const at = await ion();
  const grokTeam = at.vb.as("grok");
  const grok = peer(grokTeam, "grok");
  const started = await at.threads.start("send", "send it", "/tmp");
  const question = await at.board.add(started.id, "question", "Send it to Joachim?");
  await at.board.heard([question.id]);

  await assert.rejects(() => grok.tell(started.id, "yes"), /only the user answers/);
  await assert.rejects(() => grok.post(started.id, "result", "Sent."), /isn't one you host/);
  await grokTeam.reply(started.id, { text: "yes" });
  await grokTeam.reply(started.id, { text: "Sent.", labels: { kind: "result" } });
  await grokTeam.reply(started.id, { text: "yes send", labels: { kind: "answer", to: question.id } });
  await at.caughtUp(3);
  assert.equal(at.failures.length, 3);
  assert.equal(at.board.openQuestion(started.id)?.id, question.id);
  assert.equal(at.board.itemsOf(started.id).length, 1);

  const after = await at.reopen();
  assert.equal(after.openQuestion(started.id)?.id, question.id);
  assert.equal(after.itemsOf(started.id).length, 1);
  at.close();
});

test("an agent tells another agent's thread, and that agent reads it", async () => {
  const at = await ion();
  const grok = peer(at.vb.as("grok"), "grok");
  const codex = peer(at.vb.as("codex"), "codex");
  const { thread } = await grok.host("site copy", "Rewriting the landing page.");
  await at.caughtUp(1);
  await codex.tell(thread, "The pricing section changed this morning.");
  await at.caughtUp(2);
  assert.equal(at.board.thread(thread).state, "working");
  const read = await grok.read(thread);
  assert.deepEqual(read.messages.map((m) => [m.by, m.kind, m.text]), [["codex", "told", "The pricing section changed this morning."]]);
  assert.deepEqual((await grok.board()).map((t) => [t.name, t.host, t.state]), [["site copy", "grok", "working"]]);
  await grok.stop(thread);
  await at.caughtUp(3);
  assert.equal(at.board.thread(thread).state, "stopped");
  at.close();
});

test("an agent can't take Ion's name on the board", () => {
  const vb = vercelBoard({ backend: local({ memory: true }) });
  assert.throws(() => peer(vb.as("ion"), "Ion"), BoardError);
  assert.throws(() => peer(vb.as("x"), "not a name"), BoardError);
});
