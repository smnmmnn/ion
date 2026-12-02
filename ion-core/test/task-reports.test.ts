import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention } = await import("../src/attention.js");
const { checkTurns } = await import("../eval/rules.js");

/** An Attention that delivers right away, with a fake ear that records what it was told to say. */
function speaking() {
  const a = new Attention();
  const said: string[] = [];
  a.attach((msg) => (said.push((msg as { text: string }).text), true));
  a.headset(true);
  const deliver = () => {
    (a as unknown as { lastDelivery: number }).lastDelivery = 0;
    a.setVoiceState("idle");
    (a as unknown as { tick(): void }).tick();
  };
  return { a, said, deliver };
}

test("an update the user talked over is said again once; not if they had already answered it", () => {
  const { a, said, deliver } = speaking();
  a.push('"list Claude chats" is done. Your latest chats are …', "now");
  deliver();
  const spokenAt = Date.now();
  a.interrupted(spokenAt - 5_000); // their last words came before the update
  assert.equal(a.pendingCount(), 1);
  deliver();
  assert.match(said.at(-1)!, /^The user talked over this update, so they may not have heard it: "list Claude chats" is done/);
  a.interrupted(spokenAt - 5_000);
  assert.equal(a.pendingCount(), 0, "only repeated once");

  a.push('"save note" is done.', "now");
  deliver();
  a.interrupted(Date.now() + 1); // they spoke after it: they heard it and moved on
  assert.equal(a.pendingCount(), 0);

  a.push("needs your OK", "now", "d1");
  deliver();
  a.interrupted(undefined);
  assert.equal(a.pendingCount(), 0, "decisions have their own reminders");
});

test("eval flags saying a task is done in the turn it was started", () => {
  const rules = (say: string) =>
    checkTurns([{ input: { kind: "user", text: "Put that into an Apple Note." }, output: [{ type: "tool", name: "dispatch_task", args: "{}" }, { type: "say", text: say }] }]).map((i) => i.rule);
  assert.deepEqual(rules("Saved a new note with the LinkedIn draft."), ["done_on_dispatch"]);
  assert.deepEqual(rules("On it, saving the draft to Notes."), []);
});
