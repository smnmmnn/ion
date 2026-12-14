import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX, Dispatch, GROK, agentPrompt, codex, codexArgs, codexOut, geminiArgs, geminiOut, grokArgs, grokText, type Agent, type Turn } from "../src/agents.js";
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

test("Grok Build starts a session with its id, then resumes that session for answers and follow-ups", () => {
  const thread = { id: "t1", name: "fix login", cwd: "/repo" } as never;
  const first = grokArgs({ thread, first: true, session: "s-1" }, "Fix it.", "/home");
  assert.deepEqual(first.slice(0, 4), ["-p", "Fix it.", "-s", "s-1"]);
  const later = grokArgs({ thread, first: false, session: "s-1" }, "Yes, push it.", "/home", "grok-4.6");
  assert.deepEqual(later.slice(0, 4), ["-p", "Yes, push it.", "-r", "s-1"]);
  assert.ok(!later.includes("-s"));
  assert.deepEqual(later.slice(-2), ["-m", "grok-4.6"]);
  assert.equal(later[later.indexOf("--cwd") + 1], "/repo");
  assert.equal(later[later.indexOf("--permission-mode") + 1], "auto");
  assert.ok(!later.includes("--always-approve"));
});

test("Codex resumes its own session and may reach the board from its sandbox", () => {
  const thread = { id: "t1", name: "merge PRs", cwd: "/repo" } as never;
  const first = codexArgs({ thread, first: true, session: "s-1" }, "Merge them.", "/home");
  assert.deepEqual(first.slice(-2), ["--json", "Merge them."]);
  assert.ok(first.includes("sandbox_workspace_write.network_access=true"));
  const later = codexArgs({ thread, first: false, session: "019a-codex" }, "Yes.", "/home", "gpt-6-luna");
  assert.deepEqual(later.slice(-4), ["resume", "019a-codex", "--json", "Yes."]);
  assert.equal(later[later.indexOf("-m") + 1], "gpt-6-luna");
  assert.equal(first[first.indexOf("--sandbox") + 1], "workspace-write");
  assert.equal(later[later.indexOf("--sandbox") + 1], "workspace-write");
});

test("Every agent is told to ask Ion for named app actions, and the Mac host for the rest, never a vendor", () => {
  const thread = { id: "t1", name: "save note", cwd: "/repo" } as never;
  for (const who of ["Codex", "Gemini", "Grok Build"]) {
    const prompt = agentPrompt(thread, "ion peer", who);
    assert.ok(prompt.includes("ion peer app <action> --thread t1"));
    assert.ok(prompt.includes("--to mac"));
    assert.ok(!/claude/i.test(prompt));
  }
});

test("Gemini starts a session with its id, resumes it after, and its reply and errors are read from JSON", () => {
  assert.deepEqual(geminiArgs({ first: true, session: "s-1" }, "Check it.").slice(0, 4), ["-p", "Check it.", "--session-id", "s-1"]);
  const later = geminiArgs({ first: false, session: "s-1" }, "Yes.", "gemini-3-pro");
  assert.deepEqual(later.slice(0, 4), ["-p", "Yes.", "-r", "s-1"]);
  assert.deepEqual(later.slice(-2), ["-m", "gemini-3-pro"]);
  assert.deepEqual(geminiOut(JSON.stringify({ session_id: "s-1", response: "Done.", stats: {} })), { session: "s-1", text: "Done.", error: undefined });
  assert.equal(geminiOut(`YOLO mode is enabled.\n${JSON.stringify({ session_id: "s-1", error: { message: "Please set an Auth method" } })}`).error, "Please set an Auth method");
  assert.deepEqual(geminiOut("not json"), {});
  const trace = `Error generating content. _ApiError: {"error":{"code":401}}\n    at run (file:///x.js:1:1) {\n  status: 401\n}\n${JSON.stringify({ session_id: "s-1", error: { message: "API key not valid." } }, null, 2)}\n`;
  assert.equal(geminiOut(trace).error, "API key not valid.");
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

test("An agent's CLI gets no stdin, so one that reads it before working doesn't wait forever", async () => {
  const bin = join(mkdtempSync(join(tmpdir(), "ion-agent-")), "codex");
  writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\necho '{"type":"thread.started","thread_id":"t-9"}'\necho '{"type":"item.completed","item":{"type":"agent_message","text":"Read it all."}}'\n`, { mode: 0o755 });
  const run = codex({ bin, peer: "/ion peer", env: process.env, cwd: tmpdir() });
  const said = await run({ thread: { id: "t1", name: "x", cwd: tmpdir() } as never, prompt: "Go.", session: "s-1", first: true, signal: AbortSignal.timeout(5_000) });
  assert.deepEqual(said, { text: "Read it all.", session: "t-9" });
});

test("A thread's own model wins over the agent's default model", async () => {
  const bin = join(mkdtempSync(join(tmpdir(), "ion-agent-")), "codex");
  writeFileSync(bin, `#!/bin/sh\necho '{"type":"item.completed","item":{"type":"agent_message","text":"'"$*"'"}}'\n`, { mode: 0o755 });
  const run = codex({ bin, peer: "/ion peer", env: process.env, cwd: tmpdir(), model: "gpt-default" });
  const turn = { prompt: "Go.", session: "s-1", first: true, signal: AbortSignal.timeout(5_000) };
  const picked = (await run({ ...turn, thread: { id: "t1", name: "x", cwd: tmpdir(), model: "gpt-fast" } as never })) as { text: string };
  assert.match(picked.text, /-m gpt-fast/);
  assert.doesNotMatch(picked.text, /gpt-default/);
  const fallback = (await run({ ...turn, thread: { id: "t2", name: "x", cwd: tmpdir() } as never })) as { text: string };
  assert.match(fallback.text, /-m gpt-default/);
});
