import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "ion-phone-transcripts-"));
const transcripts = join(root, "Documents", "Ion", "PhoneTranscripts");
process.env.ION_HOME = join(root, "home");
process.env.ION_PHONE = "1";
process.env.ION_PHONE_TRANSCRIPTS = transcripts;
const { endSession, log, phoneTranscriptsWritable, sessionsDir, startSession, syncPhoneTranscripts } = await import("../src/log.js");

test("a phone conversation is written to the transcripts folder as it happens", () => {
  const id = startSession({ from: "phone", model: "m" });
  log("said.user", { text: "hello from the phone", from: "phone" });
  const kept = join(transcripts, `${id}.jsonl`);
  assert.ok(existsSync(kept));
  assert.equal(readFileSync(kept, "utf8"), readFileSync(join(sessionsDir, `${id}.jsonl`), "utf8"));
  endSession("done");
  assert.match(readFileSync(kept, "utf8"), /session\.ended/);
});

test("a Mac conversation stays out of the transcripts folder", () => {
  const before = readdirSync(transcripts).length;
  const id = startSession({ model: "m" });
  log("said.user", { text: "hello from the Mac" });
  endSession("done");
  assert.equal(readdirSync(transcripts).length, before);
  assert.ok(!existsSync(join(transcripts, `${id}.jsonl`)));
});

test("startup copies missing phone sessions, extends grown ones and never overwrites a different file", () => {
  const from = join(root, "old-sessions");
  mkdirSync(from, { recursive: true });
  const meta = (id: string, extra = {}) => JSON.stringify({ event: "session.meta", sessionId: id, ...extra }) + "\n";
  writeFileSync(join(from, "a.jsonl"), meta("a", { from: "phone" }));
  writeFileSync(join(from, "b.jsonl"), meta("b", { from: "phone" }) + '{"event":"said.user"}\n');
  writeFileSync(join(from, "c.jsonl"), meta("c", { from: "phone" }));
  writeFileSync(join(from, "mac.jsonl"), meta("mac"));
  writeFileSync(join(transcripts, "b.jsonl"), meta("b", { from: "phone" }));
  writeFileSync(join(transcripts, "c.jsonl"), "something else\n");

  assert.deepEqual(syncPhoneTranscripts(from), { copied: 1, extended: 1, kept: 1 });
  assert.equal(readFileSync(join(transcripts, "a.jsonl"), "utf8"), readFileSync(join(from, "a.jsonl"), "utf8"));
  assert.equal(readFileSync(join(transcripts, "b.jsonl"), "utf8"), readFileSync(join(from, "b.jsonl"), "utf8"));
  assert.equal(readFileSync(join(transcripts, "c.jsonl"), "utf8"), "something else\n");
  assert.ok(!existsSync(join(transcripts, "mac.jsonl")));

  appendFileSync(join(from, "a.jsonl"), '{"event":"said.assistant"}\n');
  assert.deepEqual(syncPhoneTranscripts(from), { copied: 0, extended: 1, kept: 1 }, "an identical copy isn't counted as kept");
});

test("after a failed write the transcript catches up from the session, so it doesn't stop partway", () => {
  const id = startSession({ from: "phone", model: "m" });
  log("said.user", { text: "first", from: "phone" });
  const kept = join(transcripts, `${id}.jsonl`);
  rmSync(transcripts, { recursive: true });
  log("said.user", { text: "lost while the folder was missing", from: "phone" });
  mkdirSync(transcripts, { recursive: true });
  log("said.user", { text: "after", from: "phone" });
  endSession("done");
  const session = readFileSync(join(sessionsDir, `${id}.jsonl`), "utf8");
  assert.equal(readFileSync(kept, "utf8"), session);
  assert.match(session, /phone\.transcript_error/);
});

test("ion-core checks at start that it can write the transcripts folder", () => {
  assert.equal(phoneTranscriptsWritable(), true);
  assert.deepEqual(readdirSync(transcripts).filter((f) => f.startsWith(".ion-write-check")), []);
});
