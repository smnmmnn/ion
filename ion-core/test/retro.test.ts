import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

function setup() {
  const home = mkdtempSync(join(tmpdir(), "ion-home-"));
  const dispatched: string[] = [];
  const loop = new FeedbackLoop(
    { dispatch: (title: string) => (dispatched.push(title), { id: "t1" }) as never },
    { home, repo: home, verify: async () => ({ ok: true, output: "" }) },
  );
  const notices: string[] = [];
  const retro = new Retro(loop, { home, notify: (text) => notices.push(text) });
  return { home, loop, retro, notices, dispatched };
}

const failing = (n = 3) => Array.from({ length: n }, () => ({ event: "ear.response_status", status: "failed", error: { type: "server_error", message: "boom" } }));

test("analyze: rule hits, tool errors and slow replies are numbers, not findings", () => {
  const events: LogEvent[] = [
    ...chatty.map((e) => ({ t: t(), ...e })),
    { t: t(), event: "tool.result", name: "answer_decision", output: { error: "no pending decision d12" } },
    ...[3000, 4000, 5000, 0, 2].map((ms) => ({ t: t(), event: "ear.turn_latency", ms })),
  ];
  const { findings, metrics } = analyze(events, "s1");
  assert.deepEqual(findings, []);
  assert.equal(metrics.userTurns, 3);
  assert.equal(metrics.ruleHits.filler_opener, 2);
  assert.equal(metrics.toolErrors, 1);
  assert.equal(metrics.latencySamples, 3, "sub-50 ms latencies are measurement errors");
  assert.equal(metrics.turnLatencyP50, 4000);
});

test("analyze: voice errors grouped by what was rejected; three of a kind is a finding", () => {
  const err = (v: string) => ({ t: t(), event: "live.error", error: { code: "invalid_value", message: `Invalid value: '${v}'. Supported values are: 'session.start'` } });
  const events: LogEvent[] = [
    { t: t(), event: "session.meta", backend: "live" },
    ...[1, 2, 3].map(() => err("input_audio_buffer.clear")),
    err("conversation.item.create"), // only once: below the threshold
  ];
  const { findings } = analyze(events, "s2");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].summary, "live rejects messages Ion sends (input_audio_buffer.clear)");
  const truncated = analyze([{ t: t(), event: "session.meta", backend: "live" }, ...[1, 2, 3].map(() => err("inp...end"))], "s2b").findings[0];
  assert.equal(truncated.summary, "live rejects messages Ion sends", "the API's truncated name isn't read out");
});

test("analyze: a failed realtime reply names the server's reason when the ear sends it", () => {
  const failed = { t: t(), event: "ear.response_status", status: "failed", error: { type: "server_error", message: "The server had an error while processing your request." } };
  const events: LogEvent[] = [{ t: t(), event: "session.meta", backend: "realtime" }, failed, failed, failed];
  const f = analyze(events, "s3").findings.find((x) => x.key === "voice_error:response_failed")!;
  assert.equal(f.summary, "realtime replies failing");
  assert.match(f.what, /First: The server had an error/);
});

test("retro records every conversation's numbers, files voice errors as Ion's own items, never builds them, and tells the user in the digest", async () => {
  const { loop, retro, notices, dispatched, home } = setup();
  loop.setMode("auto_small"); // even here, Ion's own findings wait for the user
  const quiet = (await retro.review(session("s0", chatty).file))!;
  assert.equal(quiet.created.length, 0, "speech slips aren't filed");
  const { file } = session("s3", [...chatty, ...failing()]);
  const r = (await retro.review(file))!;
  assert.equal(r.created.length, 1);
  assert.deepEqual(dispatched, []);
  assert.equal(r.created[0].source, "self");
  assert.equal(r.created[0].status, "proposed");
  assert.equal(notices.length, 1);
  assert.match(notices[0], /I logged one thing to fix in myself/);
  assert.match(notices[0], /\[ref: feedback f\d\]$/);
  const lines = readFileSync(join(home, "retro.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[1], /"sessionId":"s3"/);
  assert.equal(await retro.review(file), undefined, "reviewed once only");
});

test("the same problem again adds evidence instead of a new item", async () => {
  const { loop, retro } = setup();
  const id = (await retro.review(session("a", failing()).file))!.created[0].id;
  await retro.review(session("b", failing()).file);
  const third = (await retro.review(session("c", failing()).file))!;
  assert.equal(third.created.length, 0);
  assert.equal(third.updated[0].id, id);
  assert.equal(loop.list().length, 1);
  assert.equal(loop.get(id)!.evidence!.length, 3);
});

test("parked or dropped items stay quiet; merged ones that come back are filed again", async () => {
  const { loop, retro } = setup();
  const id = (await retro.review(session("p1", failing()).file))!.created[0].id;
  await loop.discard(id, "parked");
  const parked = (await retro.review(session("p2", failing()).file))!;
  assert.equal(parked.created.length, 0);
  assert.match(parked.skipped[0].reason, /parked/);

  loop.get(id)!.status = "merged"; // pretend the fix was merged, then it happened again
  const back = (await retro.review(session("p3", failing()).file))!;
  assert.equal(back.created.length, 1);
  assert.equal(back.created[0].summary, "realtime replies failing, again");
  assert.match(back.created[0].what, new RegExp(`came back after ${id}`));
});

test("catchUp reviews recent sessions that never got a clean end, skipping the open one, with one notice", async () => {
  const { retro, notices } = setup();
  const { dir } = session("old1", [...chatty, ...failing()]);
  writeFileSync(join(dir, "open.jsonl"), JSON.stringify({ t: t(), event: "session.meta" }) + "\n");
  const done = await retro.catchUp(dir, { skip: "open" });
  assert.deepEqual(done.map((r) => r.sessionId), ["old1"]);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^Looking back at our last conversation, I logged one thing/);
  assert.deepEqual(await retro.catchUp(dir, { skip: "open" }), []);
});
