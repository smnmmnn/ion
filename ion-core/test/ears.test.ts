import assert from "node:assert/strict";
import { test } from "node:test";
import { Ears, QUIET_MS, type CoreMessage, type Delivery } from "../src/ear.js";
import { clock, newBoard, settle } from "./helpers.js";

async function setup() {
  const time = clock();
  const board = await newBoard(time.now);
  const ears = new Ears(board, time.now);
  const said: Record<string, CoreMessage[]> = {};
  const connect = (kind: string, headset = true) => {
    said[kind] = [];
    const ear = ears.add((m) => said[kind].push(m), () => ears.remove(ear));
    ears.hello(ear, kind);
    ear.on({ type: "headset", connected: headset });
    return ear;
  };
  const announces = (kind: string) => said[kind].filter((m) => m.type === "announce").length;
  const quietFor = (ms: number) => {
    time.pass(ms);
    ears.tick();
  };
  const thread = await board.startThread("research", "look into it", "/tmp");
  return { time, board, ears, connect, announces, quietFor, thread, said: (kind: string) => said[kind] };
}

const hearOut = async (ear: Delivery) => {
  ear.on({ type: "voice_state", state: "agent_speaking" });
  ear.on({ type: "transcript", role: "assistant", text: "done", status: "completed" });
  ear.on({ type: "voice_state", state: "listening" });
  await settle();
};

test("with two ears, news is said once, on the ear last used", async () => {
  const { board, connect, announces, quietFor, thread } = await setup();
  const mac = connect("mac");
  const totem = connect("totem");
  mac.on({ type: "voice_state", state: "listening" });
  mac.on({ type: "voice_state", state: "idle" });
  quietFor(1000);
  totem.on({ type: "voice_state", state: "listening" });
  totem.on({ type: "voice_state", state: "idle" });
  await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  quietFor(QUIET_MS);
  assert.equal(announces("totem"), 1);
  assert.equal(announces("mac"), 0);
});

test("an ear in a conversation keeps the news, even if another was used later", async () => {
  const { board, connect, announces, quietFor, thread } = await setup();
  const mac = connect("mac");
  const totem = connect("totem");
  totem.on({ type: "voice_state", state: "listening" });
  mac.on({ type: "voice_state", state: "listening" });
  mac.on({ type: "voice_state", state: "idle" });
  await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  assert.equal(announces("totem"), 1);
  assert.equal(announces("mac"), 0);
});

test("news goes to an ear that can be heard when the one last used cannot", async () => {
  const { board, connect, announces, quietFor, thread } = await setup();
  const mac = connect("mac", false);
  connect("totem");
  mac.on({ type: "voice_state", state: "listening" });
  mac.on({ type: "voice_state", state: "idle" });
  await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  assert.equal(announces("totem"), 1);
  assert.equal(announces("mac"), 0);
});

test("news heard on one ear is not said again on another", async () => {
  const { board, connect, announces, quietFor, thread } = await setup();
  const totem = connect("totem");
  totem.on({ type: "voice_state", state: "listening" });
  await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  await hearOut(totem);
  const mac = connect("mac");
  mac.on({ type: "voice_state", state: "listening" });
  quietFor(QUIET_MS * 10);
  assert.equal(announces("totem"), 1);
  assert.equal(announces("mac"), 0);
});

test("news lost when an ear goes away comes back on the other", async () => {
  const { board, ears, connect, announces, quietFor, thread } = await setup();
  const mac = connect("mac");
  const totem = connect("totem");
  totem.on({ type: "voice_state", state: "listening" });
  const item = await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  assert.equal(announces("totem"), 1);
  ears.remove(totem);
  mac.on({ type: "voice_state", state: "listening" });
  quietFor(QUIET_MS);
  assert.equal(announces("mac"), 1);
  await hearOut(mac);
  assert.ok(board.item(item.id).heardAt);
});

test("an ear that says hello again replaces the old one of its kind, so news never goes to a dead connection", async () => {
  const { board, ears, connect, announces, quietFor, thread } = await setup();
  const stale = connect("mac");
  stale.on({ type: "voice_state", state: "listening" });
  stale.on({ type: "voice_state", state: "idle" });
  connect("mac");
  assert.deepEqual(ears.kinds, ["mac"]);
  await board.add(thread.id, "result", "Found three options.");
  quietFor(QUIET_MS);
  assert.equal(announces("mac"), 1);
  assert.equal(ears.inUse() === stale, false);
});

test("opening a conversation on one ear ends the one open on another, so one question is heard once", async () => {
  const { connect, said } = await setup();
  const mac = connect("mac");
  const phone = connect("phone");
  const ended = (ear: Delivery) => (ear === mac ? said("mac") : said("phone")).filter((m) => m.type === "end_conversation").length;
  mac.on({ type: "voice_state", state: "listening" });
  phone.on({ type: "event", name: "window_opened", data: { reason: "press" } });
  phone.on({ type: "voice_state", state: "listening" });
  assert.equal(ended(mac), 1);
  assert.equal(ended(phone), 0);
});

test("news opening a window on one ear leaves a conversation on another alone", async () => {
  const { connect, said } = await setup();
  const mac = connect("mac");
  const phone = connect("phone");
  mac.on({ type: "voice_state", state: "listening" });
  phone.on({ type: "event", name: "window_opened", data: { reason: "announce" } });
  assert.equal(said("mac").filter((m) => m.type === "end_conversation").length, 0);
});

test("when the user speaks on one ear, a conversation open on another is ended", async () => {
  const { connect, said } = await setup();
  const mac = connect("mac");
  const phone = connect("phone");
  mac.on({ type: "voice_state", state: "listening" });
  phone.on({ type: "voice_state", state: "user_speaking" });
  assert.equal(said("mac").filter((m) => m.type === "end_conversation").length, 1);
  assert.equal(said("phone").filter((m) => m.type === "end_conversation").length, 0);
});
