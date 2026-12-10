import assert from "node:assert/strict";
import { test } from "node:test";
import { Delivery, type CoreMessage } from "../src/ear.js";
import { Threads } from "../src/threads.js";
import { BoardError } from "../src/board.js";
import { SAME_START_MS, TOOLS, TRANSCRIBE_HINT, Voice } from "../src/voice.js";
import { readFileSync } from "node:fs";
import { clock, fakeRunner, newBoard, settle } from "./helpers.js";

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

test("board gives the overview without marking unspoken or talked-over items heard", async () => {
  const { board, call, runs, hearing, talkedOver } = await setup();
  await call("start", { name: "research", request: "look into it" });
  await call("start", { name: "email", request: "check mail" });
  await call("start", { name: "Joachim reply", request: "reply" });
  runs[0].finish("Found three options.");
  void runs[2].ask("Send it now?");
  await settle();
  const result = board.unheard().find((i) => i.kind === "result")!;
  talkedOver.add(result.id);
  const out = await call("board");
  assert.match(out, /"email" is working on: check mail/);
  assert.match(out, /"Joachim reply" is waiting for the user's answer: Send it now\? \(not heard yet\)/);
  assert.match(out, /cut in on these[\s\S]*"research" finished: Found three options\./);
  assert.deepEqual(hearing, []);
});

test("calling board during a short reply does not mark unasked questions or cut-in results heard", async () => {
  const time = clock();
  const board = await newBoard(time.now);
  const fake = fakeRunner();
  const threads = new Threads(board, fake.runner, "/tmp");
  const sent: CoreMessage[] = [];
  const delivery = new Delivery(board, (m) => sent.push(m), time.now);
  delivery.connected = true;
  delivery.on({ type: "headset", connected: true });
  delivery.on({ type: "voice_state", state: "listening" });
  const voice = new Voice({
    board,
    threads,
    projectsRoot: "/nonexistent",
    hearing: (ids) => delivery.begin(ids),
    talkedOver: (id) => delivery.talkedOver(id),
    show: async () => undefined,
    bye: () => delivery.bye(),
  });
  const t1 = await threads.start("Connect AirPods", "connect my AirPods");
  const t2 = await threads.start("Joachim reply", "reply");
  fake.runs[0].finish("Your AirPods are connected.");
  await settle();
  const cutItem = board.unheard()[0];
  time.pass(1500);
  delivery.tick();
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "event", name: "interrupted" });
  delivery.on({ type: "voice_state", state: "user_speaking" });
  void fake.runs[1].ask("Send it now?");
  await settle();
  const question = board.openQuestion(t2.id)!;
  await voice.call("board", "{}");
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Joachim reply is waiting on you.", status: "completed" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  assert.equal(board.item(cutItem.id).heardAt, undefined);
  assert.equal(board.item(question.id).heardAt, undefined);
  assert.equal(board.thread(t1.id).state, "done");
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

test("board with a thread name ignores agents-only questions and never marks them heard", async () => {
  const { board, call, hearing } = await setup();
  const hosted = await board.startThread("vendor pick", "Choosing a vendor.", "", undefined, "grok");
  const agentsQ = await board.add(hosted.id, "question", "Vendor A or B?", undefined, "agents");
  const out = await call("board", { thread: "vendor pick" });
  assert.doesNotMatch(out, /Vendor A or B/);
  assert.deepEqual(hearing, []);
  assert.equal(board.item(agentsQ.id).heardAt, undefined);
});

test("board with a thread name on a working thread shows answered questions as answered, not pending", async () => {
  const { board, call, runs, hearing } = await setup();
  await call("start", { name: "Grok integration", request: "build the integration" });
  void runs[0].ask("Which board do you mean?");
  await settle();
  const q = board.openQuestion(board.find("Grok integration")!.id)!;
  await board.heard([q.id]);
  await call("tell", { thread: "Grok integration", words: "The Ion board" });
  const out = await call("board", { thread: "Grok integration" });
  assert.match(out, /"Grok integration" is working on: build the integration/);
  assert.match(out, /Previous question \(already answered\): Which board do you mean\?/);
  assert.match(out, /User answered: The Ion board/);
  assert.doesNotMatch(out, /Latest in full/);
  assert.deepEqual(hearing, []);
});

test("board with a thread name does not mark a talked-over result or open question as in-flight", async () => {
  const { board, call, runs, hearing, talkedOver } = await setup();
  await call("start", { name: "research", request: "look into it" });
  runs[0].finish("Done.");
  await settle();
  const item = board.unheard()[0];
  talkedOver.add(item.id);
  await call("board", { thread: "research" });
  assert.deepEqual(hearing, []);

  await call("start", { name: "Joachim reply", request: "reply" });
  void runs[1].ask("Send it now?");
  await settle();
  await call("board", { thread: "Joachim reply" });
  assert.deepEqual(hearing, []);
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

test("tell on a peer-hosted thread reports posted and whether the peer is listening", async () => {
  const board = await newBoard();
  const fake = fakeRunner();
  const threads = new Threads(board, fake.runner, "/tmp");
  let online = false;
  const voice = new Voice({
    board,
    threads,
    projectsRoot: "/nonexistent",
    hearing: () => undefined,
    talkedOver: () => false,
    show: async () => undefined,
    bye: () => undefined,
    peerOnline: () => online,
  });
  const hosted = await board.startThread("deploy check", "Watching the deploy.", "", undefined, "grok");
  const offline = await voice.call("tell", JSON.stringify({ thread: "deploy check", words: "Ship from main." }));
  assert.match(offline, /Posted to grok's "deploy check"/);
  assert.match(offline, /aren't listening/);
  assert.doesNotMatch(offline, /picked it up and is working/);
  online = true;
  const listening = await voice.call("tell", JSON.stringify({ thread: hosted.name, words: "And tag it." }));
  assert.equal(listening, `Posted to grok's "deploy check".`);
  assert.doesNotMatch(listening, /aren't listening|picked it up/);
});

test("voice start with agent leaves work ready, and show opens a peer link or says when there is none", async () => {
  const board = await newBoard();
  const fake = fakeRunner();
  const threads = new Threads(board, fake.runner, "/tmp");
  const shown: Array<{ name: string; session: boolean; open?: string }> = [];
  const voice = new Voice({
    board,
    threads,
    projectsRoot: "/nonexistent",
    hearing: () => undefined,
    talkedOver: () => false,
    show: async (thread, session) => {
      shown.push({ name: thread.name, session, open: thread.open });
      if (session && !thread.open && !thread.sessionId) throw new BoardError(`"${thread.name}" is ${thread.by}'s thread and has no open link yet.`);
    },
    bye: () => undefined,
  });
  const ready = await voice.call("start", JSON.stringify({ name: "Fix CI", request: "Fix the failing checks.", agent: "codex" }));
  assert.match(ready, /Handed "[^"]+" to codex/);
  assert.equal(fake.runs.length, 0);
  assert.equal(board.find("Fix CI")?.state, "ready");
  await board.claim(board.find("Fix CI")!.id, "codex");
  await board.startThread("linked", "Open me.", "", undefined, "grok", { open: "https://example.invalid/run" });
  assert.match(await voice.call("show", JSON.stringify({ thread: "linked", where: "session" })), /is open/);
  assert.deepEqual(shown.at(-1), { name: "linked", session: true, open: "https://example.invalid/run" });
  assert.match(await voice.call("show", JSON.stringify({ thread: "Fix CI", where: "session" })), /no open link yet/);
});

test("the same start twice within a few seconds starts one thread; later, it starts another", async () => {
  const time = clock();
  const board = await newBoard(time.now);
  const fake = fakeRunner();
  const voice = new Voice({ board, threads: new Threads(board, fake.runner, "/tmp"), projectsRoot: "/nonexistent", hearing: () => {}, talkedOver: () => false, show: async () => {}, bye: () => {} });
  const start = () => voice.call("start", JSON.stringify({ name: "LinkedIn messages", request: "Check my LinkedIn messages" }));
  assert.match(await start(), /Started/);
  time.pass(SAME_START_MS - 1);
  assert.match(await start(), /nothing new was started/);
  assert.equal(fake.runs.length, 1);
  time.pass(SAME_START_MS);
  assert.match(await start(), /Started/);
  assert.equal(fake.runs.length, 2);
});

test("two voices sharing sharedStart deduplicate the same start across ears within a few seconds", async () => {
  const time = clock();
  const board = await newBoard(time.now);
  const fake = fakeRunner();
  const sharedStart = { last: undefined as { request: string; name: string; at: number } | undefined };
  const macVoice = new Voice({ board, threads: new Threads(board, fake.runner, "/tmp"), projectsRoot: "/nonexistent", hearing: () => {}, talkedOver: () => false, show: async () => {}, bye: () => {}, sharedStart });
  const phoneVoice = new Voice({ board, threads: new Threads(board, fake.runner, "/tmp"), projectsRoot: "/nonexistent", hearing: () => {}, talkedOver: () => false, show: async () => {}, bye: () => {}, sharedStart });

  // Phone ear starts weather check
  const phoneStart = await phoneVoice.call("start", JSON.stringify({ name: "Copenhagen weather", request: "What's the weather in Copenhagen?" }));
  assert.match(phoneStart, /Started "Copenhagen weather"/);
  assert.equal(fake.runs.length, 1);

  // Mac ear also heard it 100ms later and starts
  time.pass(100);
  const macStart = await macVoice.call("start", JSON.stringify({ name: "Copenhagen weather 2", request: "what's the weather in copenhagen" }));
  assert.match(macStart, /nothing new was started/);
  assert.equal(fake.runs.length, 1);
});

test("the ear drops the transcription hint when it comes back as the user's words", async () => {
  const swift = readFileSync(new URL("../../ion-ear/Sources/IonEar/Replies.swift", import.meta.url), "utf8");
  const markers = [...swift.matchAll(/static let markers = \[(.*)\]/g)][0]![1]!.match(/"[^"]+"/g)!.map((m) => m.slice(1, -1));
  assert.ok(markers.length);
  for (const marker of markers) assert.ok(TRANSCRIBE_HINT.toLowerCase().includes(marker), marker);
});
