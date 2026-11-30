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

test("eval flags closing offers and sign-offs, not questions that need an answer", () => {
  const said = (text: string) => checkTurns([{ input: { kind: "user", text: "how's the readme fix?" }, output: [{ type: "tool", name: "get_task", args: "{}" }, { type: "say", text }] }]).map((i) => i.rule);
  // What Realtime said in the 30 November voice benchmark.
  assert.deepEqual(said("It's still running, working through the changes. If you want, I can check again in a bit and give you an update."), ["trailing_offer"]);
  assert.deepEqual(said("Goodbye! Have a great day."), ["trailing_offer"]);
  assert.deepEqual(said("Bye, have a good one. I'll stay quiet unless something needs your attention."), ["trailing_offer"]);
  assert.deepEqual(said("It's still running, on the tests now."), []);
  assert.deepEqual(said("The improvement is built and tested on its own branch. Want me to merge it?"), []);
  assert.deepEqual(said("Your most important email is from Mia, if you want the gist: she's moved the call to Friday."), []);
});
