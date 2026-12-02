import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
process.env.ION_LULL_MS = "30";
process.env.ION_GAP_MS = "50";
process.env.ION_SOON_MAX_WAIT_MS = "150";
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { settings } = await import("../src/settings.js");
const { checkTurns } = await import("../eval/rules.js");
const { ToolHandler } = await import("../src/tools.js");
const { config } = await import("../src/config.js");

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

test("mid-conversation, a 'now' notice waits for a short gap instead of cutting into a pause (f27)", async () => {
  const attention = new Attention();
  const sent: string[] = [];
  attention.attach((m) => (m.type === "announce" ? (sent.push(m.text), true) : true));
  attention.headsetOn = true;
  attention.push("The build failed.", "now");
  attention.setVoiceState("user_speaking");
  attention.setVoiceState("listening"); // the user just paused, or Ion is about to answer them
  const tick = () => (attention as unknown as { tick(): void }).tick();
  tick();
  assert.deepEqual(sent, [], "not straight into the pause");
  await sleep(80);
  tick();
  assert.deepEqual(sent, ["The build failed."]);
});

test("with the window closed, a 'now' notice is spoken right away", () => {
  const attention = new Attention();
  const sent: string[] = [];
  attention.attach((m) => (m.type === "announce" ? (sent.push(m.text), true) : true));
  attention.headsetOn = true;
  attention.setVoiceState("idle");
  attention.push("The build failed.", "now");
  (attention as unknown as { tick(): void }).tick();
  assert.deepEqual(sent, ["The build failed."]);
});

test("a 'soon' notice that waited too long for a lull takes a short gap mid-conversation", async () => {
  const lull = config.lullMs;
  config.lullMs = 10_000; // a lively conversation: a real lull never comes
  try {
    const attention = new Attention();
    const sent: string[] = [];
    attention.attach((m) => (m.type === "announce" ? (sent.push(m.text), true) : true));
    attention.headsetOn = true;
    const tick = () => (attention as unknown as { tick(): void }).tick();
    attention.push("Task t3 is done. [ref: task t3]", "soon");
    attention.setVoiceState("user_speaking");
    attention.setVoiceState("listening");
    await sleep(70); // a short gap, but the notice is still fresh
    tick();
    assert.deepEqual(sent, [], "fresh: still waits for a lull");
    await sleep(120); // now past ION_SOON_MAX_WAIT_MS
    tick();
    assert.deepEqual(sent, ["Task t3 is done. [ref: task t3]"]);
  } finally {
    config.lullMs = lull;
  }
});

test("updates the user already got another way are dropped, decisions stay", () => {
  const attention = new Attention();
  attention.push("\"Research\" is done. Thirty voices. [ref: task t93]", "soon");
  attention.push("The improvement is built. Merge it? [ref: feedback f29]", "soon");
  attention.push("Task t93 wants to push. [ref: decision d1, task t93]", "now", "d1");
  assert.equal(attention.forget("t93").length, 1);
  assert.equal(attention.forget("f29").length, 1);
  assert.deepEqual(attention.takeAll().map((n) => n.decisionId), ["d1"]);
});

test("list_tasks hands over untold results once, get_task drops them", async () => {
  const store = new TaskStore();
  const attention = new Attention();
  const tools = new ToolHandler(store, new Workers(store, attention), attention);
  const a = store.create({ title: "voice research", instructions: "", cwd: "/tmp" });
  const b = store.create({ title: "readiness check", instructions: "", cwd: "/tmp" });
  store.update(a.id, { status: "done", summary: "thirty voices" });
  store.update(b.id, { status: "done", summary: "nearly ready" });
  attention.push(`"voice research" is done. [ref: task ${a.id}]`, "soon");
  attention.push(`"readiness check" is done. [ref: task ${b.id}]`, "soon");

  const first = (await tools.handle("get_task", JSON.stringify({ task_id: b.id }))) as Record<string, unknown>;
  assert.equal(first.status, "done");
  const listed = (await tools.handle("list_tasks", "{}")) as { not_yet_told?: string[] };
  assert.deepEqual(listed.not_yet_told, ["voice research"]);
  const again = (await tools.handle("list_tasks", "{}")) as { not_yet_told?: string[] };
  assert.equal(again.not_yet_told, undefined);
  assert.equal(attention.pendingCount(), 0);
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
  assert.match(reminder.text, /Still waiting on you.*\[ref: decision d\d+, task t\d+\]/);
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

test("ids stay out of speech: ref tags, title lookup, spoken_id eval", async () => {
  const { TaskStore } = await import("../src/store.js");
  const { ref, phrase } = await import("../src/phrasing.js");
  const { checkTurns: check } = await import("../eval/rules.js");
  assert.equal(ref("d2", "t3"), "[ref: decision d2, task t3]");
  assert.equal(ref("f4"), "[ref: feedback f4]");

  const store = new TaskStore();
  const login = store.create({ title: "fix failing login test", instructions: "", cwd: "/tmp", project: "ion" });
  const draft = store.create({ title: "draft reply to Mia", instructions: "", cwd: "/tmp" });
  assert.equal(store.find(login.id)?.id, login.id);
  assert.equal(store.find("the login fix")?.id, login.id);
  assert.equal(store.find("Mia email reply")?.id, draft.id);
  assert.equal(store.find("the task"), undefined);

  const notice = { kind: "notice" as const, text: `"fix failing login test" is done. [ref: task ${login.id}]` };
  const bad = check([{ input: notice, output: [{ type: "say", text: `Task ${login.id.slice(1)} is done.` }] }]);
  assert.deepEqual(bad.map((i) => i.rule), ["spoken_id", "unnamed_finish"]);
  for (const text of ["On it, t12.", "Decision two needs you.", "f4 is ready."]) {
    assert.deepEqual(check([{ input: notice, output: [{ type: "say", text }] }]).map((i) => i.rule).filter((r) => r !== "unnamed_finish"), ["spoken_id"], text);
  }
  assert.deepEqual(check([{ input: notice, output: [{ type: "say", text: phrase("progressDone", { title: "The login fix", detail: "all tests pass" }) }] }]).map((i) => i.rule), []);
});

test("phrasing templates: defaults, ~/.ion/phrasing.json overrides, clean placeholders", async () => {
  const { writeFileSync, rmSync } = await import("node:fs");
  const { join: j } = await import("node:path");
  const { phrase, notice, template, DEFAULT_PHRASES } = await import("../src/phrasing.js");
  const { phrasingSection } = await import("../src/realtime.js");
  assert.equal(notice("taskDone", { title: "fix login test", result: "All tests pass." }, "t3"), '"fix login test" is done. All tests pass. [ref: task t3]');
  assert.equal(phrase("taskDone", { title: "fix login test" }), '"fix login test" is done.');
  const file = j(process.env.ION_HOME!, "phrasing.json");
  writeFileSync(file, JSON.stringify({ taskDone: "Finished {title}. {result}", bogus: "x", dispatched: "" }));
  try {
    assert.equal(notice("taskDone", { title: "the README", result: "Looks good." }, "t9"), 'Finished "the README". Looks good. [ref: task t9]');
    assert.equal(template("dispatched"), DEFAULT_PHRASES.dispatched, "empty override ignored");
    assert.match(phrasingSection(), /On it, fixing the login test\./);
    assert.doesNotMatch(phrasingSection(), /\b[tdf]\d+\b|\{\w+\}/);
  } finally {
    rmSync(file);
  }
});

test("a headset reported connected twice greets once; taking it off and on greets again", () => {
  const attention = new Attention();
  assert.equal(attention.headset(true), true);
  assert.equal(attention.headset(true), false, "macOS's repeated report is not a second arrival");
  assert.equal(attention.headsetOn, true);
  assert.equal(attention.headset(false), false);
  assert.equal(attention.headset(true), true);
});

test("f32: a finished task is named when it's reported", async () => {
  const { checkTurns: check, namesTask } = await import("../eval/rules.js");
  const { INSTRUCTIONS } = await import("../src/realtime.js");
  assert.match(INSTRUCTIONS, /When a task finishes or fails[^\n]*naming it/);
  const done = { kind: "notice" as const, text: '[ion-core] "draft reply to Mia" is done. Saved in Gmail drafts. [ref: task t4]' };
  const failed = { kind: "notice" as const, text: '[ion-core] "fix failing login test" failed: tests still red. [ref: task t5]' };
  const rules = (input: typeof done, text: string) => check([{ input, output: [{ type: "say", text }] }]).map((i) => i.rule);
  assert.deepEqual(rules(done, "Done. It's saved."), ["unnamed_finish"]);
  assert.deepEqual(rules(done, "The Mia email draft is done: it's in your drafts."), []);
  assert.deepEqual(rules(failed, "The login fix failed; the tests are still red."), []);
  assert.deepEqual(rules(failed, "That didn't work, still red."), ["unnamed_finish"]);
  assert.equal(namesTask("Done.", "the task"), true);
  assert.deepEqual(check([{ input: { kind: "user", text: '"x" is done' }, output: [{ type: "say", text: "Okay." }] }]).map((i) => i.rule), []);
});
