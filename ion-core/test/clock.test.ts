import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { localNow, describeNow } = await import("../src/clock.js");
const { checkTurns } = await import("../eval/rules.js");

test("local time is spoken in the user's time zone", () => {
  const at = new Date("2026-11-30T09:39:20Z");
  assert.deepEqual(localNow(at, "Europe/Copenhagen"), { date: "Monday, 30 November 2026", time: "10:39", timezone: "Europe/Copenhagen" });
  assert.match(describeNow(at), /^It is \w+day, \d+ \w+ 2026, \d\d:\d\d \(.+\)\.$/);
});

test("eval flags not knowing the time, and answering without checking", () => {
  const rules = (turns: Parameters<typeof checkTurns>[0]) => checkTurns(turns).map((i) => i.rule);
  // What Ion actually said on 30 November.
  assert.deepEqual(rules([{ input: { kind: "user", text: "Hey Ian, what's the time?" }, output: [{ type: "say", text: "I can't see a live clock from here. Check your phone or watch for the exact time." }] }]), ["time_unknown"]);
  assert.deepEqual(rules([{ input: { kind: "user", text: "What time is it?" }, output: [{ type: "say", text: "It's ten past nine." }] }]), ["time_unknown"]);
  assert.deepEqual(rules([{ input: { kind: "user", text: "What time is it?" }, output: [{ type: "tool", name: "current_time", args: "{}" }, { type: "say", text: "It's 10:39." }] }]), []);
});
