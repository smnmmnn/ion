import assert from "node:assert/strict";
import { test } from "node:test";
import { AWAY_MS, BYE_MS, Delivery, QUIET_MS, RETRY_MS, GIVE_UP_MS, type CoreMessage } from "../src/ear.js";
import { clock, newBoard, settle } from "./helpers.js";

async function setup() {
  const time = clock();
  const board = await newBoard(time.now);
  const sent: CoreMessage[] = [];
  const delivery = new Delivery(board, (m) => sent.push(m), time.now);
  delivery.connected = true;
  delivery.on({ type: "headset", connected: true });
  delivery.on({ type: "voice_state", state: "listening" });
  const thread = await board.startThread("research", "look into it", "/tmp");
  const announces = () => sent.filter((m) => m.type === "announce");
  const quietFor = (ms: number) => {
    time.pass(ms);
    delivery.tick();
  };
  return { time, board, delivery, thread, announces, quietFor };
}

test("news waits for a quiet moment, then goes out once", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  delivery.on({ type: "voice_state", state: "user_speaking" });
  await board.add(thread.id, "result", "Found three options.");
  delivery.tick();
  assert.equal(announces().length, 0);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "voice_state", state: "listening" });
  quietFor(QUIET_MS - 1);
  assert.equal(announces().length, 0);
  quietFor(1);
  assert.equal(announces().length, 1);
  quietFor(5000);
  assert.equal(announces().length, 1);
});

test("heard means the reply played to the end", async () => {
  const { board, delivery, thread, quietFor } = await setup();
  const item = await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  assert.equal(board.item(item.id).heardAt, undefined);
  delivery.on({ type: "transcript", role: "assistant", text: "The research found three options.", status: "completed" });
  assert.equal(board.item(item.id).heardAt, undefined);
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  assert.ok(board.item(item.id).heardAt);
});

const AIRPODS = "Your AirPods Pro are connected, and your Mac's sound now plays through them. They were already paired, but sound was still coming from the MacBook speakers, so I switched the output over and checked that it took. Both earbuds are at about 90 percent.";
const SAID = "Connect AirPods: finished. Your AirPods Pro are connected, and your Mac’s sound now plays through them. They were already paired, but the output was still set to the MacBook speakers, so it switched over and confirmed it. Both earbuds are at about 90 percent.";

async function cutInOn(kind: "result" | "question") {
  const { board, delivery, announces, quietFor } = await setup();
  const thread = await board.startThread("Connect AirPods", "connect my AirPods", "/tmp");
  const item = await board.add(thread.id, kind, AIRPODS);
  quietFor(QUIET_MS);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: SAID, status: "completed" });
  delivery.on({ type: "event", name: "interrupted", data: { playedMs: 7400 } });
  delivery.on({ type: "voice_state", state: "user_speaking" });
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "user", text: "Why didn't you do that?", status: "completed" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  quietFor(RETRY_MS * 3);
  return { board, delivery, item, announces, quietFor };
}

test("a result the user cut in on is not said again in that conversation: the voice judges whether they got it", async () => {
  const { board, delivery, item, announces } = await cutInOn("result");
  assert.equal(board.item(item.id).heardAt, undefined);
  assert.equal(delivery.talkedOver(item.id), true);
  assert.equal(announces().length, 1);
});

test("a result cut in on and never marked heard does not come back on its own after goodbye, but in the next conversation the user opens", async () => {
  const { board, delivery, item, announces, quietFor } = await cutInOn("result");
  delivery.on({ type: "voice_state", state: "idle" });
  quietFor(QUIET_MS * 10);
  delivery.disconnected();
  delivery.connected = true;
  quietFor(RETRY_MS * 3);
  assert.equal(announces().length, 1);
  const other = await board.startThread("email", "check mail", "/tmp");
  await board.add(other.id, "result", "Nothing new.");
  delivery.on({ type: "event", name: "window_opened", data: { reason: "announce" } });
  quietFor(QUIET_MS);
  assert.equal(announces().length, 2);
  assert.doesNotMatch((announces()[1] as { text: string }).text, /AirPods/);
  delivery.on({ type: "voice_state", state: "listening" });
  delivery.on({ type: "transcript", role: "assistant", text: "Email: nothing new.", status: "completed" });
  await settle();
  delivery.on({ type: "voice_state", state: "idle" });
  delivery.on({ type: "event", name: "window_opened", data: { reason: "wake" } });
  delivery.on({ type: "voice_state", state: "listening" });
  quietFor(QUIET_MS);
  assert.equal(announces().length, 3);
  assert.match((announces()[2] as { text: string }).text, /AirPods/);
  assert.equal(delivery.talkedOver(item.id), false);
  assert.equal(board.item(item.id).heardAt, undefined);
});

test("a question cut in on comes back in the same conversation, however much of it was said", async () => {
  const { board, delivery, item, announces } = await cutInOn("question");
  assert.equal(board.item(item.id).heardAt, undefined);
  assert.equal(delivery.talkedOver(item.id), false);
  assert.equal(announces().length, 2);
});

for (const [name, cut] of [
  ["the user talks over it", { type: "voice_state", state: "user_speaking" }],
  ["the ear reports an interruption", { type: "event", name: "interrupted" }],
  ["the voice model refuses it", { type: "event", name: "announce_failed" }],
  ["the reply fails", { type: "event", name: "response_status" }],
  ["the voice session closes", { type: "event", name: "realtime_closed" }],
  ["the headphones come out", { type: "headset", connected: false }],
  ["the reply is cut short", { type: "transcript", role: "assistant", text: "The res", status: "cancelled" }],
] as const) {
  test(`a question is not heard when ${name}, and it comes back`, async () => {
    const { board, delivery, thread, announces, quietFor } = await setup();
    const item = await board.add(thread.id, "question", "Send it to Joachim now?");
    quietFor(QUIET_MS);
    delivery.on({ type: "voice_state", state: "agent_speaking" });
    delivery.on(cut);
    delivery.on({ type: "headset", connected: true });
    delivery.on({ type: "voice_state", state: "listening" });
    assert.equal(board.item(item.id).heardAt, undefined);
    quietFor(RETRY_MS - 1);
    assert.equal(announces().length, 1);
    quietFor(1);
    assert.equal(announces().length, 2);
  });
}

for (const [name, cut] of [
  ["the voice model refuses it", { type: "event", name: "announce_failed" }],
  ["the reply fails", { type: "event", name: "response_status" }],
  ["the voice session closes", { type: "event", name: "realtime_closed" }],
  ["the headphones come out", { type: "headset", connected: false }],
] as const) {
  test(`a result is not heard when ${name}, and it comes back`, async () => {
    const { board, delivery, thread, announces, quietFor } = await setup();
    const item = await board.add(thread.id, "result", "Found three options.");
    quietFor(QUIET_MS);
    delivery.on({ type: "voice_state", state: "agent_speaking" });
    delivery.on(cut);
    delivery.on({ type: "headset", connected: true });
    delivery.on({ type: "voice_state", state: "listening" });
    assert.equal(board.item(item.id).heardAt, undefined);
    quietFor(RETRY_MS);
    assert.equal(announces().length, 2);
  });
}

test("not heard when the ear's connection drops or nothing comes back at all", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  const item = await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  delivery.disconnected();
  assert.equal(board.item(item.id).heardAt, undefined);
  delivery.connected = true;
  delivery.on({ type: "voice_state", state: "listening" });
  quietFor(RETRY_MS);
  assert.equal(announces().length, 2);
  quietFor(GIVE_UP_MS + 1);
  quietFor(RETRY_MS);
  assert.equal(board.item(item.id).heardAt, undefined);
  assert.equal(announces().length, 3);
});

test("a second result that lands while the first is being said waits its turn and is heard too", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  const first = await board.add(thread.id, "result", "First.");
  quietFor(QUIET_MS);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  const other = await board.startThread("email", "check mail", "/tmp");
  const second = await board.add(other.id, "result", "Second.");
  assert.equal(announces().length, 1);
  delivery.on({ type: "transcript", role: "assistant", text: "First.", status: "completed" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  assert.ok(board.item(first.id).heardAt);
  assert.equal(board.item(second.id).heardAt, undefined);
  quietFor(QUIET_MS);
  assert.equal(announces().length, 2);
  assert.match((announces()[1] as { text: string }).text, /"email" finished: Second\./);
});

test("nothing is said into a call, with the headphones out, or to an ear that isn't there", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  await board.add(thread.id, "question", "Send it?");
  delivery.on({ type: "mic_taken", taken: true });
  quietFor(QUIET_MS * 4);
  assert.equal(announces().length, 0);
  delivery.on({ type: "voice_state", state: "idle" });
  delivery.on({ type: "headset", connected: false });
  delivery.on({ type: "mic_taken", taken: false });
  quietFor(QUIET_MS * 4);
  assert.equal(announces().length, 0);
  delivery.on({ type: "headset", connected: true });
  quietFor(QUIET_MS);
  assert.equal(announces().length, 1);
});

test("a question goes out first, then results one at a time, each thread named", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  await board.add(thread.id, "result", "Found three options.");
  const mail = await board.startThread("email", "check mail", "/tmp");
  await board.add(mail.id, "result", "Nothing new.");
  const send = await board.startThread("Joachim reply", "reply", "/tmp");
  await board.add(send.id, "question", "Send it now?");
  quietFor(QUIET_MS);
  const first = (announces()[0] as { text: string }).text;
  assert.match(first, /NEEDS THE USER: "Joachim reply" has a question/);
  assert.doesNotMatch(first, /finished/);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Joachim reply needs you: send it now?", status: "completed" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  quietFor(QUIET_MS);
  const second = (announces()[1] as { text: string }).text;
  assert.match(second, /"research" finished: Found three options\./);
  assert.doesNotMatch(second, /"email"/);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Research found three options.", status: "completed" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  quietFor(QUIET_MS);
  const third = (announces()[2] as { text: string }).text;
  assert.match(third, /"email" finished: Nothing new\./);
});

test("stopping playback by stem press does not mark a question or result as heard", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  const question = await board.add(thread.id, "question", "Send it to Joachim now?");
  quietFor(QUIET_MS);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Research needs you: send it to Joachim now?", status: "completed" });
  delivery.on({ type: "event", name: "stopped_by_press" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  assert.equal(board.item(question.id).heardAt, undefined);
  assert.equal(delivery.talkedOver(question.id), false);
  quietFor(RETRY_MS);
  assert.equal(announces().length, 2);

  const other = await board.startThread("email", "check mail", "/tmp");
  const result = await board.add(other.id, "result", "Three unread emails.");
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Research needs you: send it to Joachim now?", status: "completed" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  quietFor(QUIET_MS);
  assert.equal(announces().length, 3);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Email: three unread emails.", status: "completed" });
  delivery.on({ type: "event", name: "stopped_by_press" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  assert.equal(board.item(result.id).heardAt, undefined);
  assert.equal(delivery.talkedOver(result.id), true);
  quietFor(RETRY_MS * 2);
  assert.equal(announces().length, 3);
});

test("user speaking before playback starts does not hold a result or drop it", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  const item = await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "voice_state", state: "user_speaking" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  assert.equal(board.item(item.id).heardAt, undefined);
  assert.equal(delivery.talkedOver(item.id), false);
  quietFor(RETRY_MS - 1);
  assert.equal(announces().length, 1);
  quietFor(1);
  assert.equal(announces().length, 2);
});

test("a cancelled or failed assistant transcript does not hold a result or mark it heard", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  const item = await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Research:", status: "cancelled" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  assert.equal(board.item(item.id).heardAt, undefined);
  assert.equal(delivery.talkedOver(item.id), false);
  quietFor(RETRY_MS);
  assert.equal(announces().length, 2);
});

test("after bye, news waits for the cooldown unless the user opens a new conversation", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  await board.add(thread.id, "result", "Found three options.");
  delivery.bye();
  delivery.on({ type: "voice_state", state: "idle" });
  quietFor(BYE_MS - 1);
  assert.equal(announces().length, 0);
  quietFor(1);
  assert.equal(announces().length, 1);

  const other = await board.startThread("email", "check mail", "/tmp");
  await board.add(other.id, "result", "Nothing new.");
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: "Research found three options.", status: "completed" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  delivery.bye();
  delivery.on({ type: "voice_state", state: "idle" });
  quietFor(QUIET_MS * 2);
  assert.equal(announces().length, 1);
  delivery.on({ type: "event", name: "window_opened", data: { reason: "wake" } });
  delivery.on({ type: "voice_state", state: "listening" });
  quietFor(QUIET_MS);
  assert.equal(announces().length, 2);
});

test("a long result is cut for the ear and points to the rest; a question never is", async () => {
  const { board, thread, announces, quietFor } = await setup();
  await board.add(thread.id, "result", "A".repeat(3000));
  quietFor(QUIET_MS);
  const text = (announces()[0] as { text: string }).text;
  assert.ok(text.length < 1200);
  assert.match(text, /there is more/);
});

test("news that waited while the user was away opens with a lead-in, once; a short blip does not", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  const say = (n: number) => (announces()[n] as { text: string }).text;
  const hear = async () => {
    delivery.on({ type: "voice_state", state: "agent_speaking" });
    delivery.on({ type: "transcript", role: "assistant", text: "Done.", status: "completed" });
    delivery.on({ type: "voice_state", state: "listening" });
    await settle();
  };
  delivery.on({ type: "headset", connected: false });
  await board.add(thread.id, "result", "Found three options.");
  const mail = await board.startThread("email", "check mail", "/tmp");
  await board.add(mail.id, "result", "Nothing new.");
  quietFor(AWAY_MS);
  delivery.on({ type: "headset", connected: true });
  quietFor(QUIET_MS);
  assert.match(say(0), /while you were away/);
  assert.match(say(0), /2 pieces of news/);
  await hear();
  quietFor(QUIET_MS);
  assert.doesNotMatch(say(1), /away/);
  await hear();

  delivery.on({ type: "headset", connected: false });
  await board.add(mail.id, "result", "One new email.");
  quietFor(1000);
  delivery.on({ type: "headset", connected: true });
  quietFor(QUIET_MS);
  assert.doesNotMatch(say(2), /away/);
});

test("the lead-in survives a catch-up that was not heard", async () => {
  const { board, delivery, thread, announces, quietFor } = await setup();
  delivery.disconnected();
  await board.add(thread.id, "result", "Found three options.");
  quietFor(AWAY_MS);
  delivery.connected = true;
  delivery.on({ type: "voice_state", state: "listening" });
  quietFor(QUIET_MS);
  delivery.on({ type: "event", name: "response_status" });
  quietFor(RETRY_MS);
  assert.equal(announces().length, 2);
  assert.match((announces()[1] as { text: string }).text, /while you were away/);
  assert.doesNotMatch((announces()[1] as { text: string }).text, /pieces of news/);
});

for (const kind of ["result", "question"] as const) {
  test(`a ${kind} said to the end just before the ear drops ${kind === "result" ? "is heard and not said again" : "still comes back"}`, async () => {
    const { board, delivery, thread, announces, quietFor } = await setup();
    const item = await board.add(thread.id, kind, "Found three options.");
    quietFor(QUIET_MS);
    delivery.on({ type: "voice_state", state: "agent_speaking" });
    delivery.on({ type: "transcript", role: "assistant", text: "Research found three options.", status: "completed" });
    delivery.disconnected();
    delivery.connected = true;
    delivery.on({ type: "voice_state", state: "listening" });
    await settle();
    quietFor(RETRY_MS);
    assert.equal(board.item(item.id).heardAt !== undefined, kind === "result");
    assert.equal(announces().length, kind === "result" ? 1 : 2);
  });
}
