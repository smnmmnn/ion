import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Set before importing: an unknown voice from the environment, with an empty Ion home.
const home = mkdtempSync(join(tmpdir(), "ion-test-"));
process.env.ION_HOME = home;
process.env.ION_VOICE = "not-a-voice";
const { settings, parseVoice, FALLBACK_VOICE } = await import("../src/settings.js");

test("parseVoice accepts known voices, normalising case and spaces", () => {
  assert.equal(parseVoice("cedar"), "cedar");
  assert.equal(parseVoice(" Cedar "), "cedar");
  assert.equal(parseVoice("marin"), "marin");
});

test("parseVoice rejects unknown or missing values", () => {
  assert.equal(parseVoice("not-a-voice"), undefined);
  assert.equal(parseVoice(""), undefined);
  assert.equal(parseVoice(undefined), undefined);
  assert.equal(parseVoice(42), undefined);
});

test("an invalid ION_VOICE falls back to marin and logs why", () => {
  assert.equal(FALLBACK_VOICE, "marin");
  assert.equal(settings.voice, "marin");
  const lines = readFileSync(join(home, "core.log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const warning = lines.find((l) => l.event === "settings.voice_invalid");
  assert.ok(warning, "expected a settings.voice_invalid log line");
  assert.equal(warning.value, "not-a-voice");
  assert.equal(warning.fallback, "marin");
  assert.match(warning.message, /not a known voice/);
});
