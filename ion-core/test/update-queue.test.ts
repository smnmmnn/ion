import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
process.env.ION_LULL_MS = "30";
process.env.ION_GAP_MS = "20";
process.env.ION_SOON_MAX_WAIT_MS = "150";
const { Attention } = await import("../src/attention.js");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const attention = new Attention();
  const sent: { id: string; text: string }[] = [];
  attention.attach((m) => (m.type === "announce" ? (sent.push({ id: m.id, text: m.text }), true) : true));
  attention.headsetOn = true;
  const tick = () => (attention as unknown as { tick(): void }).tick();
  return { attention, sent, tick };
}

test("an update waits while the user has just opened the window and hasn't been heard yet (f38)", async () => {
  const { attention, sent, tick } = setup();
  attention.setVoiceState("listening");
  attention.push("Task t1 is done.", "now");
  attention.push("Task t2 is done.", "soon");
  await sleep(60);
  tick();
  assert.equal(sent.length, 0);
});

test("once the user has spoken and Ion has answered, the held update is spoken at the next lull (f38)", async () => {
  const { attention, sent, tick } = setup();
  attention.setVoiceState("listening");
  attention.push("Task t2 is done.", "soon");
  attention.setVoiceState("user_speaking");
  attention.setVoiceState("agent_speaking");
  await sleep(60);
  tick();
  assert.equal(sent.length, 0);
  attention.setVoiceState("listening");
  await sleep(60);
  tick();
  assert.deepEqual(sent.map((s) => s.text), ["Task t2 is done."]);
});

test("an update closed by the window going idle is spoken right away (f38)", async () => {
  const { attention, sent, tick } = setup();
  attention.setVoiceState("listening");
  attention.push("Task t2 is done.", "soon");
  attention.setVoiceState("idle");
  await sleep(60);
  tick();
  assert.deepEqual(sent.map((s) => s.text), ["Task t2 is done."]);
});

test("an update the voice model refused because it was mid-reply is queued again, first in line, and spoken later (f38)", async () => {
  const { attention, sent, tick } = setup();
  attention.push("Task t1 is done.", "soon");
  await sleep(60);
  tick();
  assert.equal(sent.length, 1);
  attention.push("Task t2 is done.", "soon");
  attention.notSpoken(sent[0].id);
  assert.equal(attention.pendingCount(), 2);
  attention.setVoiceState("agent_speaking");
  attention.setVoiceState("listening");
  await sleep(3100);
  tick();
  assert.deepEqual(sent.map((s) => s.text), ["Task t1 is done.", "Task t1 is done."]);
});

test("a stale or unknown failure report doesn't add anything (f38)", async () => {
  const { attention, sent, tick } = setup();
  attention.push("Task t1 is done.", "soon");
  await sleep(60);
  tick();
  attention.notSpoken("n999");
  attention.notSpoken(sent[0].id);
  attention.notSpoken(sent[0].id);
  assert.equal(attention.pendingCount(), 1);
});

test("an update handed over but never spoken comes back when the conversation ends (f53)", async () => {
  const { attention, sent, tick } = setup();
  attention.push("Task t1 is done.", "soon");
  await sleep(60);
  tick();
  assert.equal(sent.length, 1);
  assert.equal(attention.pendingCount(), 0);
  attention.conversationEnded();
  assert.equal(attention.pendingCount(), 1);
  attention.setVoiceState("idle");
  await sleep(3100);
  tick();
  assert.deepEqual(sent.map((s) => s.text), ["Task t1 is done.", "Task t1 is done."]);
});

test("an update Ion started saying is not repeated when the conversation ends (f53)", async () => {
  const { attention, sent, tick } = setup();
  attention.push("Task t1 is done.", "soon");
  await sleep(60);
  tick();
  attention.spoke();
  attention.conversationEnded();
  assert.equal(sent.length, 1);
  assert.equal(attention.pendingCount(), 0);
});
