import assert from "node:assert/strict";
import { test } from "node:test";
import { CODEX, Dispatch, GROK, agentPrompt, codexOut, grokText, type Agent, type Turn } from "../src/agents.js";
import { RESUMED, Threads, threadPrompt } from "../src/threads.js";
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

test("after a restart, waiting work is picked up and cut-off work carries on in its session", async () => {
  const board = await newBoard();
  const threads = new Threads(board, fakeRunner().runner, "/tmp");
  const waiting = await threads.start("fix login", "Fix it.", undefined, undefined, { assignee: GROK });
  const cut = await threads.start("fix signup", "Fix signup.", undefined, undefined, { assignee: GROK });
  await board.claim(cut.id, GROK);
  const grok = fakeGrok();
  await new Dispatch(board, GROK, grok.agent).recover();
  await until(() => grok.turns.length === 1);
  assert.equal(grok.turns[0].thread.id, waiting.id);
  await until(() => grok.turns.length === 2);
  assert.equal(grok.turns[1].thread.id, cut.id);
  assert.equal(grok.turns[1].prompt, RESUMED);
  assert.equal(board.thread(cut.id).state, "working");
});

test("Grok Build's reply is read from its JSON output, and it learns how to ask on the board", async () => {
  assert.equal(grokText(JSON.stringify({ text: "Done.", sessionId: "abc", stopReason: "end_turn" })), "Done.");
  assert.equal(grokText("plain words\n"), "plain words");
  const prompt = agentPrompt({ id: "t1", name: "fix login" } as never, "/ion peer", "Grok Build");
  assert.match(prompt, /\/ion peer post t1 question "<the question>" --for user/);
  assert.doesNotMatch(prompt, /ask tool/);
});

test("Codex's session and last message are read from its JSON lines, and a new session is kept for the next turn", async () => {
  const lines = [
    JSON.stringify({ type: "thread.started", thread_id: "019a-codex" }),
    JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "thinking" } }),
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Merged both PRs." } }),
    "not json",
  ].join("\n");
  assert.deepEqual(codexOut(lines), { session: "019a-codex", text: "Merged both PRs." });

  const board = await newBoard();
  const threads = new Threads(board, fakeRunner().runner, "/tmp");
  const turns: Turn[] = [];
  new Dispatch(board, CODEX, async (turn) => {
    turns.push(turn);
    return { text: "Done.", session: "019a-codex" };
  });
  const thread = await threads.start("merge PRs", "Merge the open PRs.", undefined, undefined, { assignee: CODEX });
  await until(() => board.thread(thread.id).state === "done");
  assert.equal(board.thread(thread.id).sessionId, "019a-codex");
  await threads.tell(thread.id, "and delete the branches");
  await until(() => turns.length === 2);
  assert.equal(turns[1].session, "019a-codex");
  assert.equal(turns[1].first, false);
});

test("work for an agent nobody can run is refused before it is put on the board, and Cursor means Grok Build", async () => {
  const board = await newBoard();
  const threads = new Threads(board, fakeRunner().runner, "/tmp");
  threads.agents = () => [GROK, "grok"];
  await assert.rejects(threads.start("merge PRs", "Merge them.", undefined, undefined, { assignee: "codex" }), /No agent called "codex"[\s\S]*grok-build, grok/);
  assert.equal(board.threads.size, 0);
  const cursor = await threads.start("merge PRs", "Merge them.", undefined, undefined, { assignee: "Cursor" });
  assert.equal(cursor.assignee, GROK);
  const any = await threads.start("summer house", "Find one.", undefined, undefined, { assignee: "any" });
  assert.equal(any.state, "ready");
});

test("work nobody took comes back to the user as needing them, and their go-ahead runs it on the Mac with the request", async () => {
  const c = { at: 1_000_000 };
  const board = await newBoard(() => c.at);
  const fake = fakeRunner();
  const threads = new Threads(board, fake.runner, "/tmp");
  const thread = await threads.start("people check", "Read PPL's latest answer.", undefined, undefined, { assignee: "grok" });
  c.at += 4 * 60_000;
  await threads.nudge(5 * 60_000);
  assert.equal(board.unheard().length, 0);
  c.at += 60_000;
  await threads.nudge(5 * 60_000);
  assert.equal(board.thread(thread.id).state, "failed");
  assert.match(board.unheard()[0].text, /No agent took this for grok within 5 minutes/);
  await threads.nudge(5 * 60_000);
  assert.equal(board.itemsOf(thread.id).length, 1);

  await threads.tell(thread.id, "go ahead");
  await until(() => fake.runs.length === 1);
  assert.equal(fake.runs[0].prompt, "go ahead");
  assert.equal(threadPrompt({ ...fake.runs[0].thread, sessionId: undefined }, "go ahead"), "Thread: people check\n\nRead PPL's latest answer.\n\ngo ahead");
});
