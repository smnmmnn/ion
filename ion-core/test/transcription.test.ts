import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { echoesHint, sessionUpdate, transcriptionPrompt } = await import("../src/realtime.js");
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");

test("the transcriber is told the names it got wrong on 1 Dec, and a few connected services", () => {
  const p = transcriptionPrompt(["Wispr Flow"]);
  for (const name of ["Hey Ion", "Claude", "Claude Code", "Wispr Flow", "tasks"]) assert.ok(p.includes(name), name);
  assert.ok(!transcriptionPrompt([]).includes("Vercel"), "no one's own names are built in: they come from connectors");
  // 2 Dec: the transcriber wrote out the whole hint, 34 names, as the user's words.
  assert.ok(transcriptionPrompt(Array.from({ length: 30 }, (_, i) => `Service${i}`)).split(",").length <= 13);
  // 2 Dec: an example answer in the hint came back as the user's words ("Yes, go ahead."), which a yes-check would trust.
  assert.doesNotMatch(p, /go ahead|"No\."/i);
  const store = new TaskStore();
  const s = sessionUpdate(store, new Workers(store, new Attention())).session as { audio: { input: { transcription: { prompt?: string } } }; instructions: string };
  assert.match(s.audio.input.transcription.prompt ?? "", /^Hey Ion\./);
  assert.match(s.instructions, /"Task" often comes out as "test"/);
});

test("the transcriber writing out its own hint isn't taken as the user's words", () => {
  const hint = transcriptionPrompt(["Slack", "tldraw", "Attio"]);
  assert.ok(echoesHint("Hey Ion. Ion, Claude, Claude Code, Slack, tldraw, Attio, tasks.", hint));
  assert.ok(echoesHint("Ion, Claude, Claude Code, Slack, tldraw", hint), "a cut-off echo");
  assert.ok(!echoesHint("Hey Ion, check Slack.", hint), "a short request using the names");
  assert.ok(!echoesHint("Hey Ion, can you ask Claude Code to fix the tldraw export?", hint));
});
