import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention, welcomeBackText } = await import("../src/attention.js");

const queueFile = () => join(mkdtempSync(join(tmpdir(), "ion-queue-")), "updates.json");

test("updates not yet spoken survive a restart, in order, and new ones get fresh ids", () => {
  const file = queueFile();
  const before = new Attention(file);
  before.push("The Mia draft is done. [ref: task t1]", "soon");
  before.push("The login fix failed. [ref: task t2]", "now");
  const after = new Attention(file);
  assert.equal(after.pendingCount(), 2);
  const fresh = after.push("The Tailscale check is done. [ref: task t3]", "soon");
  assert.equal(fresh.id, "n3");
  assert.deepEqual(after.takeAll().map((n) => n.about[0]), ["t2", "t1", "t3"]);
});

test("a question waiting for a yes or no is not restored, since its task died with the restart", () => {
  const file = queueFile();
  const before = new Attention(file);
  before.push("The cleanup needs your OK. [ref: decision d1, task t4]", "now", "d1");
  before.push("The Mia draft is done. [ref: task t1]", "soon");
  assert.equal(new Attention(file).pendingCount(), 1);
});

test("a damaged queue file doesn't stop Ion from starting", () => {
  const file = queueFile();
  new Attention(file).push("x", "soon");
  writeFileSync(file, readFileSync(file, "utf8").slice(0, 10));
  assert.equal(new Attention(file).pendingCount(), 0);
});

test("coming back with nothing waiting says nothing: putting the AirPods in is not a request to talk", () => {
  const attention = new Attention(queueFile());
  attention.headsetOn = true;
  attention.headsetOn = false;
  assert.equal(attention.welcomeBack({ text: "thanks", at: Date.now() - 60_000 }), undefined);
  assert.equal(attention.pendingCount(), 0);
});

test("coming back gets one briefing that bundles what finished, and leaves questions to be asked after it", () => {
  const attention = new Attention(queueFile());
  attention.headsetOn = true;
  const leftAt = Date.now();
  attention.headsetOn = false;
  attention.push("The Mia draft is done. [ref: task t1]", "soon");
  attention.push("The login fix failed. [ref: task t2]", "now");
  attention.push("The cleanup needs your OK. [ref: decision d1, task t4]", "now", "d1");
  attention.push("Still waiting on you for the cleanup. [ref: decision d1, task t4]", "now", "d1");
  attention.push("A new skill is available.", "digest");
  const briefing = attention.welcomeBack({ text: "let's look at the pricing page next", at: leftAt - 1000 }, leftAt + 2 * 3600_000)!;
  assert.ok(briefing);
  assert.match(briefing.text, /after 2 hours away/);
  assert.match(briefing.text, /The Mia draft is done/);
  assert.match(briefing.text, /The login fix failed/);
  assert.match(briefing.text, /One task is paused/);
  assert.match(briefing.text, /1 smaller update waits/);
  assert.match(briefing.text, /pricing page/);
  assert.doesNotMatch(briefing.text, /cleanup/);
  assert.equal(briefing.priority, "now");
  assert.equal(briefing.repeat, false, "a briefing talked over is said again, or its news would be lost");
  const left = attention.takeAll();
  assert.deepEqual(left.map((n) => n.decisionId ?? n.priority), [briefing.priority, "d1", "d1", "digest"]);
  assert.equal(left[0], briefing);
});

test("a briefing isn't dropped when the user asks about one of the tasks in it", () => {
  const attention = new Attention(queueFile());
  attention.push("The Mia draft is done. [ref: task t1]", "soon");
  attention.welcomeBack();
  assert.deepEqual(attention.forget("t1"), []);
  assert.equal(attention.pendingCount(), 1);
});

test("words said after the AirPods came out aren't taken as where the user left off", () => {
  const attention = new Attention(queueFile());
  attention.headsetOn = true;
  const leftAt = Date.now();
  attention.headsetOn = false;
  attention.push("The Mia draft is done. [ref: task t1]", "soon");
  const briefing = attention.welcomeBack({ text: "typed on the phone", at: leftAt + 5000 }, leftAt + 10_000)!;
  assert.doesNotMatch(briefing.text, /typed on the phone/);
});

test("how long the user was away survives a restart", () => {
  const file = queueFile();
  const before = new Attention(file);
  before.headsetOn = true;
  before.headsetOn = false;
  before.push("The Mia draft is done. [ref: task t1]", "soon");
  const briefing = new Attention(file).welcomeBack(undefined, Date.now() + 3 * 24 * 3600_000)!;
  assert.match(briefing.text, /after 3 days away/);
});

test("a short absence isn't mentioned", () => {
  const text = welcomeBackText({ awayMs: 30_000, updates: ["The Mia draft is done."], questions: 0, later: 0 });
  assert.doesNotMatch(text, /away\b.*\d/);
  assert.match(text, /The Mia draft is done/);
});
