import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { sessionUpdate, transcriptionPrompt } = await import("../src/realtime.js");
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");

test("the transcriber is told the names it got wrong on 1 Dec, and the user's projects", () => {
  const p = transcriptionPrompt(["ion", "ion-architecture"]);
  for (const name of ["Hey Ion", "Claude", "Claude Code", "Vercel", "tasks", "ion-architecture"]) assert.ok(p.includes(name), name);
  const store = new TaskStore();
  const s = sessionUpdate(store, new Workers(store, new Attention())).session as { audio: { input: { transcription: { prompt?: string } } }; instructions: string };
  assert.match(s.audio.input.transcription.prompt ?? "", /^Hey Ion\./);
  assert.match(s.instructions, /"Task" often comes out as "test"/);
});
