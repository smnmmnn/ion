import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const phoneDir = fileURLToPath(new URL("../phone/", import.meta.url));
const { Turns, ANNOUNCE_REPLY_MS } = await import(pathToFileURL(`${phoneDir}turns.js`).href);

function setup(withMic = true) {
  let t = 1000;
  const log: string[] = [];
  const turns = new Turns({
    withMic,
    now: () => t,
    setState: (s: string) => log.push(`state ${s}`),
    failed: (id: string, reason: string) => log.push(`failed ${id}: ${reason}`),
    spoken: (id: string, ms: number) => log.push(`spoken ${id} ${ms}`),
  });
  return { turns, log, advance: (ms: number) => (t += ms) };
}

test("Ion counts as busy from the end of the user's words until its answer stops playing (as the Mac ear, f38)", () => {
  const { turns, log } = setup();
  turns.onEvent({ type: "input_audio_buffer.speech_started" });
  turns.onEvent({ type: "input_audio_buffer.speech_stopped" });
  turns.onEvent({ type: "response.created", response: {} });
  turns.onEvent({ type: "response.done", response: { status: "completed", output: [{ type: "message" }] } });
  assert.deepEqual(log, ["state user_speaking", "state agent_speaking", "state agent_speaking"], "still speaking until the audio stops");
  turns.onEvent({ type: "output_audio_buffer.stopped" });
  assert.equal(log.at(-1), "state listening");
});

test("a reply cancelled before any sound doesn't leave Ion marked busy", () => {
  const { turns, log } = setup();
  turns.onEvent({ type: "response.done", response: { status: "cancelled", output: [] } });
  assert.equal(log.at(-1), "state listening");
});

test("an update counts as spoken when Ion's reply to it starts, not when it arrives", () => {
  const { turns, log, advance } = setup();
  const metadata = turns.announce("n4");
  assert.deepEqual(metadata, { ion_notice: "n4" });
  assert.deepEqual(log, []);
  advance(700);
  turns.onEvent({ type: "response.created", response: { metadata } });
  assert.deepEqual(log, ["state agent_speaking", "spoken n4 700"]);
});

test("an update refused because Ion was already replying is handed back (f38 on the phone)", () => {
  const { turns, log } = setup();
  turns.announce("n5");
  const r = turns.onEvent({ type: "error", error: { code: "conversation_already_has_active_response" } });
  assert.equal(r.handled, true);
  assert.deepEqual(log, ["failed n5: Ion was already replying"]);
  turns.onEvent({ type: "response.created", response: {} });
  assert.ok(!log.includes("spoken n5"), "a later reply isn't mistaken for the update");
});

test("a reply that belongs to another update doesn't count as this one", () => {
  const { turns, log } = setup();
  turns.announce("n6");
  turns.onEvent({ type: "response.created", response: { metadata: { ion_notice: "n2" } } });
  assert.ok(!log.some((l) => l.startsWith("spoken")));
});

test("an update with no reply in time, or cut off by a dropped connection, is handed back", () => {
  const { turns, log, advance } = setup();
  turns.announce("n7");
  advance(ANNOUNCE_REPLY_MS - 1);
  turns.checkOverdue();
  assert.deepEqual(log, []);
  advance(1);
  turns.checkOverdue();
  assert.deepEqual(log, ["failed n7: no reply started", "state listening"]);
  turns.announce("n8");
  turns.closed();
  assert.equal(log.at(-1), "failed n8: voice connection closed");
  turns.closed();
  assert.equal((log as string[]).filter((l) => l.includes("n8")).length, 1);
});

test("a newer update while one is still waiting hands the older one back instead of losing it", () => {
  const { turns, log } = setup();
  turns.announce("n9");
  turns.announce("n10");
  assert.deepEqual(log, ["failed n9: replaced by a newer update"]);
});

test("in a typed conversation Ion goes back to idle when its reply is done", () => {
  const { turns, log } = setup(false);
  turns.onEvent({ type: "response.done", response: { status: "completed", output: [] } });
  assert.equal(log.at(-1), "state idle");
});

test("the phone page never opens an audio context, which on iOS silences the mic and voice of a WebRTC call", () => {
  for (const file of ["app.js", "turns.js", "link.js"]) assert.doesNotMatch(readFileSync(`${phoneDir}${file}`, "utf8"), /AudioContext/, file);
  const phone = readFileSync(fileURLToPath(new URL("../src/phone.ts", import.meta.url)), "utf8");
  for (const file of ["turns", "link"]) assert.match(phone, new RegExp(`"/${file}\\.js": \\{ file: "${file}\\.js"`));
});
