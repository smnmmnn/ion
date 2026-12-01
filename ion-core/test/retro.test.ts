import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { analyze, Retro } = await import("../src/retro.js");
const { FeedbackLoop } = await import("../src/feedback.js");
type LogEvent = import("../src/transcript.js").LogEvent;

let clock = Date.parse("2026-11-30T10:00:00Z");
const t = () => new Date((clock += 1000)).toISOString();

/** A recorded conversation, as log() writes it. */
function session(id: string, body: Omit<LogEvent, "t">[]): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "ion-sessions-"));
  const file = join(dir, `${id}.jsonl`);
  const events = [{ event: "session.meta", sessionId: id, backend: "realtime", promptVersion: "abc" }, ...body];
  writeFileSync(file, events.map((e) => JSON.stringify({ t: t(), ...e })).join("\n") + "\n");
  return { dir, file };
}

const chatty = [
  { event: "said.user", text: "what's on my calendar" },
  { event: "said.assistant", text: "Let me check that for you." },
  { event: "said.user", text: "and tomorrow" },
  { event: "said.assistant", text: "Let me look at tomorrow too." },
  { event: "said.user", text: "thanks, goodbye" },
  { event: "said.assistant", text: "Bye." },
];

function setup(maxPerDay = 3) {
  const home = mkdtempSync(join(tmpdir(), "ion-home-"));
  const dispatched: string[] = [];
  const loop = new FeedbackLoop(
    { dispatch: (title: string) => (dispatched.push(title), { id: "t1" }) as never },
    { home, repo: home, verify: async () => ({ ok: true, output: "" }) },
  );
  const notices: string[] = [];
  const retro = new Retro(loop, { home, casesDir: join(home, "cases"), maxPerDay, notify: (text) => notices.push(text) });
  return { home, loop, retro, notices, dispatched };
}

test("analyze: rule hits need two in a conversation unless serious, and goodbye without end_conversation counts once", () => {
  const { findings, metrics } = analyze(
    chatty.map((e) => ({ t: t(), ...e })),
    "s1",
  );
  assert.equal(metrics.userTurns, 3);
  const keys = findings.map((f) => f.key).sort();
  assert.deepEqual(keys, ["rule:filler_opener", "rule:goodbye_not_ended"]);
  const filler = findings.find((f) => f.key === "rule:filler_opener")!;
  assert.equal(filler.summary, "reply opens with filler");
  assert.match(filler.evidence, /2× turn 1: "Let me check/);
});

test("analyze: voice errors grouped by what was rejected, tool errors, slow replies; sub-50 ms latencies ignored", () => {
  const err = (v: string) => ({ t: t(), event: "live.error", error: { code: "invalid_value", message: `Invalid value: '${v}'. Supported values are: 'session.start'` } });
  const events: LogEvent[] = [
    { t: t(), event: "session.meta", backend: "live" },
    ...[1, 2, 3].map(() => err("input_audio_buffer.clear")),
    err("conversation.item.create"), // only once: below the threshold
    { t: t(), event: "tool.result", name: "answer_decision", output: { error: "no pending decision d12" } },
    { t: t(), event: "tool.result", name: "answer_decision", output: { error: "no pending decision d3" } },
    ...[3000, 4000, 5000, 0, 2].map((ms) => ({ t: t(), event: "ear.turn_latency", ms })),
  ];
  const { findings, metrics } = analyze(events, "s2");
  assert.equal(metrics.latencySamples, 3);
  assert.equal(metrics.turnLatencyP50, 4000);
  const voice = findings.filter((f) => f.key.startsWith("voice_error:"));
  assert.equal(voice.length, 1);
  assert.equal(voice[0].summary, "live rejects messages Ion sends (input_audio_buffer.clear)");
  const truncated = analyze([{ t: t(), event: "session.meta", backend: "live" }, ...[1, 2, 3].map(() => err("inp...end"))], "s2b").findings[0];
  assert.equal(truncated.summary, "live rejects messages Ion sends", "the API's truncated name isn't read out");
  const tool = findings.filter((f) => f.key.startsWith("tool_error:"));
  assert.equal(tool.length, 1, "d12 and d3 are the same problem");
  assert.equal(tool[0].area, "decisions");
  assert.match(tool[0].evidence, /2× answer_decision/);
  assert.ok(findings.some((f) => f.key === "slow_turns:live"));
});

test("retro files self-found items with evidence and an eval case, never builds them, and tells the user in the digest", async () => {
  const { loop, retro, notices, dispatched, home } = setup();
  loop.setMode("auto_small"); // even here, Ion's own findings wait for the user
  const { file } = session("s3", chatty);
  const r = (await retro.review(file))!;
  assert.equal(r.created.length, 2);
  assert.deepEqual(dispatched, []);
  for (const f of r.created) {
    assert.equal(f.source, "self");
    assert.equal(f.status, "proposed");
    assert.match(f.evidence![0], /eval case retro-s3/);
  }
  assert.equal(r.evalCase, "retro-s3");
  const c = JSON.parse(readFileSync(join(home, "cases", "retro-s3.json"), "utf8"));
  assert.equal(c.turns.length, 3);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /I logged 2 things to fix in myself/);
  assert.match(notices[0], /\[ref: feedback f\d\]$/);
  assert.equal((loop.status(r.created[0].id) as { found_by?: string }).found_by, "Ion, reviewing its own conversations");
  assert.match(readFileSync(join(home, "retro.jsonl"), "utf8"), /"sessionId":"s3"/);
  // Reviewed once only.
  assert.equal(await retro.review(file), undefined);
});

test("the same problem again adds evidence instead of a new item, and becomes frequent after three sightings", async () => {
  const { loop, retro } = setup();
  const filler = [
    { event: "said.user", text: "hi" },
    { event: "said.assistant", text: "Let me check." },
    { event: "said.user", text: "and?" },
    { event: "said.assistant", text: "Let me see." },
  ];
  const first = (await retro.review(session("a", filler).file))!;
  assert.equal(first.created.length, 1);
  const id = first.created[0].id;
  const freqBefore = loop.get(id)!.frequency;
  await retro.review(session("b", filler).file);
  const third = (await retro.review(session("c", filler).file))!;
  assert.equal(third.created.length, 0);
  assert.equal(third.updated[0].id, id);
  assert.equal(loop.list().length, 1);
  const f = loop.get(id)!;
  assert.equal(f.evidence!.length, 3);
  assert.ok(f.frequency === 3 && f.frequency >= freqBefore);
});

test("parked or dropped items stay quiet; merged ones that come back are filed again", async () => {
  const { loop, retro } = setup();
  const filler = [
    { event: "said.user", text: "hi" },
    { event: "said.assistant", text: "Let me check." },
    { event: "said.user", text: "and?" },
    { event: "said.assistant", text: "Let me see." },
  ];
  const id = (await retro.review(session("p1", filler).file))!.created[0].id;
  await loop.discard(id, "parked");
  const parked = (await retro.review(session("p2", filler).file))!;
  assert.equal(parked.created.length, 0);
  assert.match(parked.skipped[0].reason, /parked/);
  assert.equal(parked.evalCase, undefined, "no eval case for a finding nobody wants");

  // Pretend the user merged a fix, then it happened again.
  const f = loop.get(id)!;
  f.status = "merged";
  const back = (await retro.review(session("p3", filler).file))!;
  assert.equal(back.created.length, 1);
  assert.equal(back.created[0].summary, "reply opens with filler, again");
  assert.match(back.created[0].what, new RegExp(`came back after ${id}`));
});

test("at most N new items a day, worst first", async () => {
  const { retro } = setup(1);
  const events = [
    ...chatty,
    ...[1, 2, 3].map(() => ({ event: "live.error", error: { code: "x", message: "boom" } })),
  ];
  const r = (await retro.review(session("cap", events).file))!;
  assert.equal(r.created.length, 1);
  assert.equal(r.created[0].kind, "bug", "the voice errors outrank the speech rules");
  assert.equal(r.skipped.length, 2);
  assert.match(r.skipped[0].reason, /daily limit of 1/);
});

test("what the cap held back is filed first the next day, worst first", async () => {
  let now = new Date("2026-11-30T10:00:00Z");
  const home = mkdtempSync(join(tmpdir(), "ion-home-"));
  const loop = new FeedbackLoop({ dispatch: () => ({}) as never }, { home, repo: home, verify: async () => ({ ok: true, output: "" }) });
  const retro = new Retro(loop, { home, casesDir: join(home, "cases"), maxPerDay: 1, now: () => now });
  const errors = [1, 2, 3].map(() => ({ event: "live.error", error: { code: "x", message: "boom" } }));
  const day1 = (await retro.review(session("d1", [...chatty, ...errors]).file))!;
  assert.equal(day1.created[0].kind, "bug");
  assert.equal(day1.skipped.length, 2);
  assert.ok(existsSync(join(home, "cases", "retro-d1.json")), "the held-back speech finding keeps its eval case");

  now = new Date("2026-12-01T10:00:00Z");
  const day2 = (await retro.review(session("d2", [{ event: "said.user", text: "hi" }]).file))!;
  assert.equal(day2.created.length, 1, "one from the backlog, the cap again");
  assert.match(day2.created[0].evidence![0], /conversation d1/);
  assert.equal(day2.skipped.length, 1, "the other stays in the backlog");
});

test("catchUp reviews recent sessions that never got a clean end, skipping the open one", async () => {
  const { retro } = setup();
  const { dir } = session("old1", chatty);
  writeFileSync(join(dir, "open.jsonl"), JSON.stringify({ t: t(), event: "session.meta" }) + "\n");
  const done = await retro.catchUp(dir, { skip: "open" });
  assert.deepEqual(
    done.map((r) => r.sessionId),
    ["old1"],
  );
  assert.deepEqual(await retro.catchUp(dir, { skip: "open" }), []);
});

test("catchUp files the worst problems first, whichever conversation they're in", async () => {
  const { retro } = setup(1);
  const { dir } = session("a-early", chatty); // speech problems only
  writeFileSync(
    join(dir, "b-late.jsonl"),
    [1, 2, 3].map(() => JSON.stringify({ t: t(), event: "live.error", error: { code: "x", message: "boom" } })).join("\n") + "\n",
  );
  const notices: string[] = [];
  Object.assign(retro, { notify: (text: string) => notices.push(text) });
  const done = await retro.catchUp(dir);
  assert.equal(notices.length, 1, "one notice for the whole batch");
  assert.match(notices[0], /^Looking back at recent conversations, I logged one thing/);
  assert.equal(done[0].sessionId, "b-late");
  assert.equal(done[0].created[0].kind, "bug");
  assert.equal(done[1].created.length, 0);
});

test("analyze: a failed realtime reply names the server's reason when the ear sends it", () => {
  const failed = { t: t(), event: "ear.response_status", status: "failed", error: { type: "server_error", message: "The server had an error while processing your request." } };
  const events: LogEvent[] = [{ t: t(), event: "session.meta", backend: "realtime" }, failed, failed, failed];
  const f = analyze(events, "s3").findings.find((x) => x.key === "voice_error:response_failed")!;
  assert.equal(f.summary, "realtime replies failing");
  assert.match(f.what, /First: The server had an error/);
});
