import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const KEY = "sk-test-never-leaves-ion-core";
process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
process.env.OPENAI_API_KEY = KEY;
process.env.ION_PROJECTS_ROOT = mkdtempSync(join(tmpdir(), "ion-projects-"));
mkdirSync(join(process.env.ION_PROJECTS_ROOT, "quokka-garden"));
const { config } = await import("../src/config.js");
const { mintRealtimeSession, sessionUpdate } = await import("../src/realtime.js");
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");

function setup() {
  const store = new TaskStore();
  return { store, workers: new Workers(store, new Attention()) };
}

test("the OpenAI key goes only to OpenAI: the ear gets a short-lived token", async (t) => {
  const sent: { url: string; auth: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, auth: String((init.headers as Record<string, string>).Authorization) });
    return new Response(JSON.stringify({ value: "ek_short_lived" }), { status: 200 });
  });
  const { store, workers } = setup();
  const minted = await mintRealtimeSession(store, workers);
  assert.equal(minted.token, "ek_short_lived");
  assert.ok(!JSON.stringify(minted).includes(KEY), "the key must never be in what the ear or phone receives");
  assert.deepEqual(sent, [{ url: "https://api.openai.com/v1/realtime/client_secrets", auth: `Bearer ${KEY}` }]);
});

test("the voice model is told which models it and its helpers run, so it doesn't ask lookup", () => {
  const { store, workers } = setup();
  const { instructions } = sessionUpdate(store, workers).session;
  assert.ok(instructions.includes(config.realtimeModel));
  assert.ok(instructions.includes(config.lookupModel));
});

test("project folders are in the instructions but never in the transcription hint", () => {
  const { store, workers } = setup();
  const s = sessionUpdate(store, workers).session as { instructions: string; audio: { input: { transcription: { prompt?: string } } } };
  assert.match(s.instructions, /quokka-garden/);
  assert.doesNotMatch(s.audio.input.transcription.prompt ?? "", /quokka/);
});
