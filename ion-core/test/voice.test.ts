import assert from "node:assert/strict";
import { test } from "node:test";
import { Threads } from "../src/threads.js";
import { TOOLS, Voice } from "../src/voice.js";
import { fakeRunner, newBoard, settle } from "./helpers.js";

async function setup() {
  const board = await newBoard();
  const fake = fakeRunner();
  const threads = new Threads(board, fake.runner, "/tmp");
  const hearing: string[][] = [];
  const talkedOver = new Set<string>();
  const shown: string[] = [];
  let closed = false;
  const voice = new Voice({
    board,
    threads,
    projectsRoot: "/nonexistent",
    hearing: (ids) => hearing.push(ids),
    talkedOver: (id) => talkedOver.has(id),
    show: async (thread, session) => void shown.push(`${thread.name}${session ? " in Terminal" : ""}`),
    bye: () => (closed = true),
  });
  const call = (name: string, args: Record<string, string> = {}) => voice.call(name, JSON.stringify(args));
  return { board, threads, runs: fake.runs, voice, call, hearing, talkedOver, shown, closed: () => closed };
}

test("the voice has six tools and none of them is a way to answer for the user", async () => {
  assert.deepEqual(TOOLS.map((t) => t.name), ["start", "tell", "board", "show", "stop", "bye"]);
});

test("start opens a thread with the user's request and returns at once", async () => {
  const { board, call, runs } = await setup();
  const out = await call("start", { name: "Joachim reply", request: "reply to Joachim that Pager is still open" });
  assert.match(out, /Started "Joachim reply"/);
  assert.equal(runs[0].prompt, "reply to Joachim that Pager is still open");
  assert.equal(board.find("joachim reply")?.state, "working");
});

test("go ahead does not answer a question the user never heard: the voice is told to ask it", async () => {
  const { board, call, runs, hearing } = await setup();
  await call("start", { name: "Joachim reply", request: "reply" });
  let answered = false;
  void runs[0].ask("Send it to Joachim now?").then(() => (answered = true));
  await settle();
  const out = await call("tell", { thread: "Joachim reply", words: "go ahead" });
  await settle();
  assert.match(out, /hasn't heard[\s\S]*Send it to Joachim now\?/);
  assert.equal(answered, false);
  const question = board.openQuestion(board.find("Joachim reply")!.id)!;
  assert.deepEqual(hearing.at(-1), [question.id]);
  await board.heard([question.id]);
  assert.match(await call("tell", { thread: "Joachim reply", words: "yes, go ahead" }), /has the answer/);
  await settle();
  assert.equal(answered, true);
});

test("board gives the overview and counts as saying what wasn't heard", async () => {
  const { board, call, runs, hearing } = await setup();
  await call("start", { name: "research", request: "look into it" });
  await call("start", { name: "email", request: "check mail" });
  runs[0].finish("Found three options.");
  await settle();
  const out = await call("board");
  assert.match(out, /"email" is working on: check mail/);
  assert.match(out, /Not heard yet, say these, one at a time:\n- "research" finished: Found three options\./);
  assert.deepEqual(hearing.at(-1), board.unheard().map((i) => i.id));
});

test("news the user cut in on is listed apart, and heard marks it once the voice judges they got it", async () => {
  const { board, call, runs, talkedOver } = await setup();
  await call("start", { name: "Connect AirPods", request: "connect my AirPods" });
  runs[0].finish("Your AirPods are connected.");
  await settle();
  const item = board.unheard()[0];
  talkedOver.add(item.id);
  const out = await call("board");
  assert.doesNotMatch(out, /Not heard yet/);
  assert.match(out, /cut in on these[\s\S]*"Connect AirPods" finished: Your AirPods are connected\./);
  assert.match(await call("board", { heard: "Connect AirPods" }), /marked heard/);
  assert.ok(board.item(item.id).heardAt);
});

test("telling a thread something after cutting in on its news shows the user got that news", async () => {
  const { board, call, runs, talkedOver } = await setup();
  await call("start", { name: "Claude chat", request: "post Lenny's episode into my chat" });
  runs[0].finish("Posted. Claude asks whether to work the Serval point into the essay.");
  await settle();
  const item = board.unheard()[0];
  talkedOver.add(item.id);
  await call("tell", { thread: "Claude chat", words: "Yes, please." });
  assert.ok(board.item(item.id).heardAt);
});

test("heard marks only news the user cut in on, never news that was not said", async () => {
  const { board, call, runs } = await setup();
  await call("start", { name: "Grok research", request: "start a Grok bot" });
  runs[0].finish("Couldn't start the bot.");
  await settle();
  assert.match(await call("board", { heard: "Grok research" }), /nothing to mark/);
  assert.equal(board.unheard().length, 1);
});

test("heard never counts a question as heard", async () => {
  const { board, call, runs } = await setup();
  await call("start", { name: "Joachim reply", request: "reply" });
  void runs[0].ask("Send it to Joachim now?");
  await settle();
  assert.match(await call("board", { heard: "Joachim reply" }), /question still has to be asked in full/);
  assert.equal(board.openQuestion(board.find("Joachim reply")!.id)!.heardAt, undefined);
});

test("board with a thread name gives that thread's latest news in full", async () => {
  const { call, runs } = await setup();
  await call("start", { name: "research", request: "look into it" });
  runs[0].finish("Found three options: A, B and C, with a long explanation.");
  await settle();
  assert.match(await call("board", { thread: "the research" }), /Latest in full: Found three options: A, B and C/);
});

test("an unknown thread name gets the board back instead of a guess", async () => {
  const { call, board } = await setup();
  await call("start", { name: "research", request: "look into it" });
  const out = await call("tell", { thread: "payroll", words: "hello" });
  assert.match(out, /no thread called "payroll"[\s\S]*"research"/);
  assert.equal(board.threads.size, 1);
});

test("show, stop and bye do what they say", async () => {
  const { board, call, shown, closed } = await setup();
  await call("start", { name: "research", request: "look into it" });
  await call("show", { thread: "research" });
  assert.deepEqual(shown, ["research"]);
  await call("stop", { thread: "research" });
  assert.equal(board.find("research")?.state, "stopped");
  await call("bye");
  assert.equal(closed(), true);
});

test("the conversation opens with the board already in the voice's head", async () => {
  const { voice, call } = await setup();
  await call("start", { name: "research", request: "look into screenless work" });
  assert.match(voice.opening(), /"research" is working on: look into screenless work/);
});
