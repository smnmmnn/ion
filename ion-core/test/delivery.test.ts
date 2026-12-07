import assert from "node:assert/strict";
import { test } from "node:test";
import { Delivery, QUIET_MS, RETRY_MS, GIVE_UP_MS, type CoreMessage } from "../src/ear.js";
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

async function talkedOver(kind: "result" | "question", playedMs: number) {
  const { board, delivery, announces, quietFor } = await setup();
  const thread = await board.startThread("Connect AirPods", "connect my AirPods", "/tmp");
  const item = await board.add(thread.id, kind, AIRPODS);
  quietFor(QUIET_MS);
  assert.equal(announces().length, 1);
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "transcript", role: "assistant", text: SAID, status: "completed" });
  delivery.on({ type: "event", name: "interrupted", data: { playedMs } });
  delivery.on({ type: "voice_state", state: "user_speaking" });
  delivery.on({ type: "voice_state", state: "agent_speaking" });
  delivery.on({ type: "voice_state", state: "listening" });
  await settle();
  quietFor(RETRY_MS);
  return { heard: Boolean(board.item(item.id).heardAt), announces: announces().length };
}

test("talked over once its news was out, a result is heard and not said again", async () => {
  assert.deepEqual(await talkedOver("result", 7400), { heard: true, announces: 1 });
});

test("talked over before its news was out, a result comes back", async () => {
  assert.deepEqual(await talkedOver("result", 4000), { heard: false, announces: 2 });
});

test("a question talked over before its end comes back, however much was said", async () => {
  assert.deepEqual(await talkedOver("question", 10760), { heard: false, announces: 2 });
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
  test(`not heard when ${name}, and it comes back`, async () => {
    const { board, delivery, thread, announces, quietFor } = await setup();
    const item = await board.add(thread.id, "result", "Found three options.");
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

test("a briefing puts questions first and names each thread", async () => {
  const { board, thread, announces, quietFor } = await setup();
  await board.add(thread.id, "result", "Found three options.");
  const send = await board.startThread("Joachim reply", "reply", "/tmp");
  await board.add(send.id, "question", "Send it now?");
  quietFor(QUIET_MS);
  const text = (announces()[0] as { text: string }).text;
  assert.ok(text.indexOf('Question from "Joachim reply"') < text.indexOf('"research" finished'));
});
