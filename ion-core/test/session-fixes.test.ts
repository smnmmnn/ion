import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
process.env.ION_LULL_MS = "30";
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { settings } = await import("../src/settings.js");
const { checkTurns } = await import("../eval/rules.js");

type Permission = { behavior: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup() {
  let clock = 1_000_000;
  const store = new TaskStore();
  const attention = new Attention();
  const workers = new Workers(store, attention, () => clock);
  const task = store.create({ title: "test task", instructions: "", cwd: "/tmp/ion-project" });
  const canUseTool = (workers as unknown as { canUseTool(t: unknown): (n: string, i: unknown, o: unknown) => Promise<Permission> }).canUseTool(task);
  const bash = (command: string) => canUseTool("Bash", { command }, { signal: new AbortController().signal });
  return { store, attention, workers, task, bash, advance: (ms: number) => (clock += ms) };
}

test("a 'soon' notice is spoken during an open conversation once it has been quiet", async () => {
  const attention = new Attention();
  const sent: string[] = [];
  attention.attach((m) => (m.type === "announce" ? (sent.push(m.text), true) : true));
  attention.headsetOn = true;
  attention.setVoiceState("user_speaking");
  attention.setVoiceState("listening"); // window open, nobody talking: this used to block "soon" forever
  attention.push("Task t3 is done.", "soon");
  await sleep(60);
  (attention as unknown as { tick(): void }).tick();
  assert.deepEqual(sent, ["Task t3 is done."]);
});

test("'soon' waits while someone is speaking", async () => {
  const attention = new Attention();
  const sent: string[] = [];
  attention.attach((m) => (m.type === "announce" ? (sent.push(m.text), true) : true));
  attention.headsetOn = true;
  attention.setVoiceState("user_speaking");
  attention.push("Task t3 is done.", "soon");
  await sleep(60);
  (attention as unknown as { tick(): void }).tick();
  assert.deepEqual(sent, []);
});

test("balanced autonomy runs unfamiliar local commands but still asks before risky ones", async () => {
  settings.set({ autonomy: "balanced" });
  const { bash, workers } = setup();
  assert.equal((await bash("ffmpeg -i in.mov out.mp4")).behavior, "allow");
  void bash("git push origin main");
  assert.equal(workers.pendingDecisions().length, 1);
});

test("careful asks for unfamiliar commands; autonomous asks for nothing", async () => {
  settings.set({ autonomy: "careful" });
  const a = setup();
  void a.bash("ffmpeg -i in.mov out.mp4");
  assert.equal(a.workers.pendingDecisions().length, 1);

  settings.set({ autonomy: "autonomous" });
  const b = setup();
  assert.equal((await b.bash("git push origin main")).behavior, "allow");
  settings.set({ autonomy: "balanced" });
});

test("autonomy can be set for one task only", async () => {
  settings.set({ autonomy: "balanced" });
  const { bash, workers, task } = setup();
  workers.setAutonomy("autonomous", task.id);
  assert.equal((await bash("git push")).behavior, "allow");
  assert.equal(settings.autonomy, "balanced");
});

test("a spoken decision nobody answered is repeated after a minute", () => {
  const { bash, workers, attention, advance } = setup();
  void bash("git push");
  const [d] = workers.pendingDecisions();
  attention.takeAll(); // pretend it was delivered
  workers.markAnnounced(d.id);
  advance(30_000);
  (workers as unknown as { remind(): void }).remind();
  assert.equal(attention.pendingCount(), 0);
  advance(31_000);
  (workers as unknown as { remind(): void }).remind();
  const [reminder] = attention.takeAll();
  assert.match(reminder.text, /Still waiting on decision/);
  assert.equal(reminder.decisionId, d.id);
});

test("answering or cancelling a decision tells the ear to stop watching for nods", () => {
  const { bash, workers } = setup();
  const closed: string[] = [];
  workers.onDecisionClosed = (id) => closed.push(id);
  void bash("git push");
  const [d] = workers.pendingDecisions();
  workers.answer(d.id, "yes");
  assert.deepEqual(closed, [d.id]);
});

test("eval rules flag the problems seen in the first live session", () => {
  const issues = checkTurns([
    { input: { kind: "user", text: "Can you tell me how far we are?" }, output: [{ type: "say", text: "Let me check the latest status." }] },
    { input: { kind: "notice", text: "The user nodded: approved decision d1." }, output: [{ type: "tool", name: "answer_decision", args: "{}" }, { type: "say", text: "Approved, go ahead." }] },
    { input: { kind: "user", text: "Goodbye." }, output: [{ type: "say", text: "Bye!" }] },
  ]);
  const rules = issues.map((i) => `${i.turn}:${i.rule}`).sort();
  assert.deepEqual(rules, ["0:filler_opener", "0:status_without_tool", "1:approval_echo", "1:gesture_reanswered", "2:goodbye_not_ended"]);
});
