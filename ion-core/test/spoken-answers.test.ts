import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { spokenAnswer, heardUser, forgetHeard, checkSpoken } = await import("../src/heard.js");
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { ToolHandler } = await import("../src/tools.js");

test("a clear yes or no, from what the user actually said this morning", () => {
  for (const t of ["Yes.", "Yeah, go ahead.", "Go ahead.", "Jep.", "Ja.", "Yeah, sounds good.", "Yeah, the, oh, sorry, go ahead.", "Do it.", "Yes, please, unless the yes is the answer.", "That makes sense. OK."]) {
    assert.equal(spokenAnswer(t), "yes", t);
  }
  for (const t of ["Nono.", "No.", "Nein.", "Don’t do that.", "Wait.", "Not now."]) assert.equal(spokenAnswer(t), "no", t);
  for (const t of ["Běr.", "Ice cream.", "What is a risky commit?", "No, go ahead.", "음."]) assert.equal(spokenAnswer(t), undefined, t);
  assert.equal(spokenAnswer("Yeah, you can delete that task. It's not relevant anymore."), "yes");
});

test("checkSpoken: nothing heard, unclear, the opposite, or the wanted answer", async () => {
  let now = 1_000_000;
  const clock = () => now;
  forgetHeard();
  assert.match((await checkSpoken("yes", "merge it", clock))!.error, /haven't heard/);
  heardUser("Běr.", now);
  assert.match((await checkSpoken("yes", "merge it", clock))!.error, /isn't a clear yes/);
  heardUser("Nono.", now);
  assert.match((await checkSpoken("yes", "merge it", clock))!.error, /sound like no/);
  heardUser("Yeah, go ahead.", now);
  assert.equal(await checkSpoken("yes", "merge it", clock), undefined);
  now += 120_000; // a yes from two minutes ago doesn't answer a new question
  assert.match((await checkSpoken("yes", "merge it", clock))!.error, /haven't heard/);
});

test("a yes that arrives just after the tool call still counts", async () => {
  forgetHeard();
  const pending = checkSpoken("yes", "merge it");
  setTimeout(() => heardUser("Yes."), 50);
  assert.equal(await pending, undefined);
});

function setup() {
  const store = new TaskStore();
  const attention = new Attention();
  const workers = new Workers(store, attention);
  const tools = new ToolHandler(store, workers, attention);
  const task = store.create({ title: "notes reading fix", instructions: "", cwd: "/tmp/ion-project" });
  const canUseTool = (workers as unknown as { canUseTool(t: unknown): (n: string, i: unknown, o: unknown) => Promise<{ behavior: string }> }).canUseTool(task);
  const permission = canUseTool("Bash", { command: "git push", description: "Push the branch" }, { signal: new AbortController().signal });
  const [d] = workers.pendingDecisions();
  const answer = async (choice: string) => (await tools.handle("answer_decision", JSON.stringify({ decision_id: d.id, choice }))) as Record<string, unknown>;
  return { workers, permission, d, answer };
}

test("answer_decision won't take a mumble or an answer to something else", async () => {
  const { workers, permission, answer } = setup();
  heardUser("Běr.");
  assert.equal((await answer("yes")).not_answered, true);
  // 10:34 this morning: the user asked to delete another item, and Ion said no to this decision for them.
  heardUser("Yeah, you can delete that task. It's not relevant anymore.");
  const refused = await answer("no");
  assert.equal(refused.not_answered, true);
  assert.match(String(refused.error), /sound like yes/);
  assert.equal(workers.pendingDecisions().length, 1, "still waiting for a real answer");

  heardUser("Yes.");
  assert.equal((await answer("yes")).choice, "yes");
  assert.equal((await permission).behavior, "allow");
});

test("merging and dropping an improvement need the user's own yes, not just user_confirmed", async () => {
  const { FeedbackLoop } = await import("../src/feedback.js");
  const dir = () => mkdtempSync(join(tmpdir(), "ion-fb-"));
  const loop = new FeedbackLoop({ dispatch: () => { throw new Error("no builds here"); } } as never, { repo: dir(), home: dir(), skillsDir: dir(), verify: async () => ({ ok: true, output: "" }), notify: () => {} });
  const store = new TaskStore();
  const attention = new Attention();
  const tools = new ToolHandler(store, new Workers(store, attention), attention, () => {}, loop);
  const act = async (action: string) => (await tools.handle("act_on_feedback", JSON.stringify({ feedback_id: "f1", action, user_confirmed: true }))) as Record<string, unknown>;

  heardUser("Nono."); // 09:53 this morning, taken as a yes to merge
  const merge = await act("merge");
  assert.equal(merge.not_merged, true);
  assert.match(String(merge.how_to_ask), /Name the improvement/);
  heardUser("Ice cream.");
  assert.equal((await act("discard")).not_dropped, true);
});
