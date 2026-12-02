import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { log, redact } = await import("../src/log.js");

test("email addresses and the home folder are masked in logs", () => {
  const text = `mail jane.doe+ion@example.co.uk about ${join(homedir(), "Dev", "ion")}`;
  assert.equal(redact(text), "mail [email] about ~/Dev/ion");
  log("test.redact", { text });
  const line = readFileSync(join(process.env.ION_HOME!, "core.log.jsonl"), "utf8");
  assert.doesNotMatch(line, /jane\.doe/);
  assert.match(line, /\[email\]/);
});

test("ordinary text is left alone", () => {
  assert.equal(redact("git push to origin @ 5pm"), "git push to origin @ 5pm");
});
