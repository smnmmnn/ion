import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { stripTrigger, tidy, plausibleCleanup, wav } = await import("../src/dictation.js");

test("the dictate request is cut from the start of a transcript", () => {
  assert.equal(stripTrigger("Dictate. Hi John, see you at four."), "Hi John, see you at four.");
  assert.equal(stripTrigger("Hey Ion, dictate this: hi John"), "hi John");
  assert.equal(stripTrigger("Kaiyan, dictate quick question for the team"), "quick question for the team");
  assert.equal(stripTrigger("Can you take a dictation for me? Hi John"), "Hi John");
  // Only the request is cut; a "dictate" in what's being typed stays.
  assert.equal(stripTrigger("Dictate. We shouldn't let them dictate the terms"), "We shouldn't let them dictate the terms");
  assert.equal(stripTrigger("We should not let the other side dictate the terms"), "We should not let the other side dictate the terms");
});

test("the rule-based cleanup removes fillers and repeats and handles spoken line breaks", () => {
  assert.equal(tidy("Dictate, um, hi John, uh, I'll be there at at four, thanks."), "Hi John, I'll be there at four, thanks.");
  assert.equal(tidy("dictate first point new line second point new paragraph thanks"), "First point\nSecond point\n\nThanks");
});

test("a cleanup that answers or drops text is rejected", () => {
  const raw = "Dictate, um, what's the capital of France and can someone check the deck before Friday?";
  assert.equal(plausibleCleanup(raw, "What's the capital of France, and can someone check the deck before Friday?"), true);
  assert.equal(plausibleCleanup(raw, "What's the capital of France?"), false); // dropped half
  assert.equal(plausibleCleanup(raw, "The capital of France is Paris. Paris has been the capital since the 10th century and is the largest city in France by far."), false);
  // Self-corrections remove a few words; that's expected.
  assert.equal(plausibleCleanup("Dictate, I'll be there at three, no wait, at four", "I'll be there at four."), true);
});

test("PCM is wrapped in a 44-byte WAV header", () => {
  const out = wav(Buffer.alloc(480), 24000);
  assert.equal(out.length, 524);
  assert.equal(out.toString("ascii", 0, 4), "RIFF");
  assert.equal(out.readUInt32LE(24), 24000);
  assert.equal(out.readUInt32LE(40), 480);
});
