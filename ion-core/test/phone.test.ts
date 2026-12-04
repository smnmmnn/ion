import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "ion-test-"));
process.env.ION_HOME = home;
const { PhoneLink, phoneSessionUpdate, ensurePhoneToken, pushForTaskFinished, pushForDecision, PHONE_NOTE } = await import("../src/phone.js");
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { lastHeard } = await import("../src/heard.js");
const { currentSessionId, endSession } = await import("../src/log.js");
const { transcriptionPrompt } = await import("../src/realtime.js");

const minted = {
  backend: "realtime",
  model: "gpt-realtime-2.1",
  token: "ek_test",
  sessionUpdate: {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: "You are Ion.",
      tools: [{ name: "dispatch_task" }, { name: "give_controls" }, { name: "open_on_mac" }, { name: "answer_decision" }],
      audio: { input: { format: { type: "audio/pcm", rate: 24000 }, transcription: { model: "m" } }, output: { format: { type: "audio/pcm", rate: 24000 }, voice: "marin" } },
    },
  },
};

async function start(extra: Record<string, unknown> = {}) {
  const answered: unknown[] = [];
  const ran: string[] = [];
  const workers = {
    pendingDecisions: () => [],
    answer: (id: string, choice: string, note: string) => (answered.push({ id, choice, note }), { decision: { id }, choice, alreadyAnswered: false }),
  };
  const attention = new Attention();
  const link = new PhoneLink({
    home,
    store: new TaskStore(),
    workers: workers as never,
    attention,
    runTool: async (name: string) => (ran.push(name), { ok: name }),
    mintSession: async () => minted,
    ...extra,
  });
  const server = link.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = ensurePhoneToken(home);
  const call = (path: string, init: RequestInit = {}, auth = token) =>
    fetch(base + path, { ...init, headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), "Content-Type": "application/json", ...(init.headers as object) } });
  return { link, server, base, call, answered, ran, attention };
}

test("the page loads without a token, with a strict content policy; the API needs the phone token", async () => {
  const { call, link } = await start();
  const page = await call("/", {}, "");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy")!, /default-src 'self'/);
  assert.match(page.headers.get("content-security-policy")!, /connect-src 'self' https:\/\/api\.openai\.com;/);
  assert.equal((await call("/phone/tasks", {}, "")).status, 401);
  assert.equal((await call("/phone/tasks", {}, "x".repeat(48))).status, 401);
  assert.equal((await call("/phone/tasks")).status, 200);
  assert.equal((await call("/tasks")).status, 404, "ion-core's own API isn't reachable through the phone port");
  link.close();
});

test("rotating the token signs the phone out without a restart", async () => {
  const { call, link } = await start();
  const old = ensurePhoneToken(home);
  writeFileSync(join(home, "phone-token"), "b".repeat(48) + "\n");
  assert.equal((await call("/phone/tasks", {}, old)).status, 401);
  assert.equal((await call("/phone/tasks", {}, "b".repeat(48))).status, 200);
  link.close();
});

test("with a tailnet user set, requests from anyone else are refused", async () => {
  const { call, link } = await start({ tailnetUser: "me@example.com" });
  assert.equal((await call("/phone/tasks")).status, 401);
  assert.equal((await call("/phone/tasks", { headers: { "Tailscale-User-Login": "other@example.com" } })).status, 401);
  assert.equal((await call("/phone/tasks", { headers: { "Tailscale-User-Login": "me@example.com" } })).status, 200);
  link.close();
});

test("the phone's voice session drops Mac-screen tools, raw audio formats, and says it's the phone", async () => {
  const update = phoneSessionUpdate(minted);
  assert.deepEqual(update.session.tools.map((t) => t.name), ["dispatch_task", "answer_decision"]);
  assert.ok(update.session.instructions.endsWith(PHONE_NOTE));
  assert.ok(!JSON.stringify(update).includes("audio/pcm"));
  assert.equal(update.session.audio.output.voice, "marin");
});

test("tool calls relay to ion-core, except the hidden ones", async () => {
  const { call, link, ran } = await start();
  const ok = await (await call("/phone/tool", { method: "POST", body: JSON.stringify({ name: "list_tasks", arguments: "{}" }) })).json();
  assert.deepEqual(JSON.parse(ok.output), { ok: "list_tasks" });
  const hidden = await (await call("/phone/tool", { method: "POST", body: JSON.stringify({ name: "give_controls", arguments: "{}" }) })).json();
  assert.match(JSON.parse(hidden.output).error, /isn't available from the phone/);
  assert.deepEqual(ran, ["list_tasks"]);
  link.close();
});

test("the user's words from the phone count as heard, so a spoken yes can be checked", async () => {
  const { call, link } = await start();
  await call("/phone/said", { method: "POST", body: JSON.stringify({ role: "user", text: "yes, push it" }) });
  assert.equal(lastHeard()?.text, "yes, push it");
  link.close();
});

test("tapping yes or no answers that decision; anything else is refused", async () => {
  const { call, link, answered } = await start();
  assert.equal((await call("/phone/decisions/d3", { method: "POST", body: JSON.stringify({ choice: "yes" }) })).status, 200);
  assert.equal((await call("/phone/decisions/d3", { method: "POST", body: JSON.stringify({ choice: "rm -rf" }) })).status, 400);
  assert.deepEqual(answered, [{ id: "d3", choice: "yes", note: "tapped on the phone" }]);
  link.close();
});

test("the phone is active while its event stream is open, and gets core messages on it", async () => {
  const { base, link } = await start({ graceMs: 0 });
  const changes: boolean[] = [];
  link.onActiveChange = (a) => changes.push(a);
  const abort = new AbortController();
  const res = await fetch(`${base}/phone/events`, { headers: { Authorization: `Bearer ${ensurePhoneToken(home)}` }, signal: abort.signal });
  const reader = res.body!.getReader();
  await reader.read();
  assert.ok(link.active);
  assert.ok(link.send({ type: "announce", id: "n1", text: "The login fix is done." }));
  const { value } = await reader.read();
  assert.match(Buffer.from(value!).toString(), /"text":"The login fix is done\."/);
  abort.abort();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!link.active);
  assert.deepEqual(changes, [true, false]);
  assert.ok(!link.send({ type: "end_conversation" }));
  link.close();
});

test("notifications say which task, or nothing about it with the generic setting; never the result", () => {
  const task = { id: "t4", title: "the login fix", status: "done", summary: "secret result" } as never;
  assert.deepEqual(pushForTaskFinished(task, "title"), { title: "Ion", body: "the login fix is done.", tag: "task-t4", urgent: false });
  assert.equal(pushForTaskFinished(task, "generic")!.body, "A task is done.");
  assert.equal(pushForTaskFinished({ ...(task as object), status: "running" } as never, "title"), undefined);
  const d = pushForDecision({ id: "d1", taskId: "t4", question: "run git push --force", options: [], createdAt: 0, reminders: 0 }, task, "title");
  assert.ok(!JSON.stringify(d).includes("git push"), "the risky command stays off the lock screen");
  assert.equal(d.urgent, true);
});

async function openStream(base: string) {
  const abort = new AbortController();
  const res = await fetch(`${base}/phone/events`, { headers: { Authorization: `Bearer ${ensurePhoneToken(home)}` }, signal: abort.signal });
  await res.body!.getReader().read();
  return abort;
}

test("a short drop (Tailscale switching networks) keeps the conversation; updates wait instead of going to the Mac", async () => {
  const { base, link, call } = await start({ graceMs: 300 });
  const changes: boolean[] = [];
  link.onActiveChange = (a) => changes.push(a);
  const first = await openStream(base);
  const { sessionId } = await (await call("/phone/session", { method: "POST" })).json();
  first.abort();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(link.active, "still counted as the phone's conversation");
  assert.ok(!link.connected);
  assert.equal(link.send({ type: "announce", id: "n1", text: "x" }), false, "not sent into the gap, so it stays queued");
  const second = await openStream(base);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(changes, [true]);
  assert.equal(currentSessionId(), sessionId);
  second.abort();
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(changes, [true, false]);
  assert.equal(currentSessionId(), undefined, "a phone gone for good ends its conversation");
  link.close();
});

test("ending an old conversation late doesn't end the new one (a double tap on Talk)", async () => {
  const { call, link } = await start();
  const a = await (await call("/phone/session", { method: "POST" })).json();
  const b = await (await call("/phone/session", { method: "POST" })).json();
  assert.notEqual(a.sessionId, b.sessionId);
  const late = await (await call("/phone/session/end", { method: "POST", body: JSON.stringify({ sessionId: a.sessionId }) })).json();
  assert.equal(late.ignored, true);
  assert.equal(currentSessionId(), b.sessionId);
  await call("/phone/session/end", { method: "POST", body: JSON.stringify({ sessionId: b.sessionId }) });
  assert.equal(currentSessionId(), undefined);
  link.close();
});

test("words said after ion-core restarted mid-conversation go into a new phone session that names the old one", async () => {
  const { call, link } = await start();
  endSession("core restarted");
  await call("/phone/said", { method: "POST", body: JSON.stringify({ role: "user", text: "still there?", sessionId: "2026-12-04T08-28-31-oesu" }) });
  const id = currentSessionId();
  assert.ok(id);
  const { readFileSync } = await import("node:fs");
  const lines = readFileSync(join(home, "sessions", `${id}.jsonl`), "utf8");
  assert.match(lines.split("\n")[0], /"from":"phone","continues":"2026-12-04T08-28-31-oesu"/);
  assert.match(lines, /still there\?/);
  endSession("done");
  link.close();
});

test("the transcription hint echoed back as speech is logged as noise and doesn't count as heard", async () => {
  const { call, link } = await start();
  await call("/phone/said", { method: "POST", body: JSON.stringify({ role: "user", text: "yes" }) });
  const r = await (await call("/phone/said", { method: "POST", body: JSON.stringify({ role: "user", text: transcriptionPrompt() }) })).json();
  assert.equal(r.noise, true);
  assert.equal(lastHeard()?.text, "yes");
  link.close();
});

test("an update the phone's voice model refused goes back to the front of the queue", async () => {
  const { call, link, attention } = await start();
  const sent: string[] = [];
  attention.attach((m) => (m.type === "announce" && sent.push(m.id), true));
  attention.headsetOn = true;
  attention.push("Task t1 is done.", "now");
  (attention as unknown as { tick(): void }).tick();
  assert.deepEqual(sent, ["n1"]);
  assert.equal(attention.pendingCount(), 0);
  const r = await call("/phone/event", { method: "POST", body: JSON.stringify({ name: "announce_failed", id: "n1", reason: "Ion was already replying" }) });
  assert.equal(r.status, 200);
  assert.equal(attention.pendingCount(), 1);
  link.close();
});

test("the page reports audio and voice problems; only known events with tidy fields are logged", async () => {
  const { call, link } = await start();
  assert.equal((await call("/phone/event", { method: "POST", body: JSON.stringify({ name: "audio_blocked", reason: "NotAllowedError <script>", token: "secret" }) })).status, 200);
  assert.equal((await call("/phone/event", { method: "POST", body: JSON.stringify({ name: "rm_rf" }) })).status, 400);
  const { readFileSync } = await import("node:fs");
  const lines = readFileSync(join(home, "core.log.jsonl"), "utf8").split("\n").filter((l) => l.includes("phone.audio_blocked"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /"reason":"NotAllowedError script"/);
  assert.ok(!lines[0].includes("secret"));
  link.close();
});

test("the phone counts as in a call from Talk until it ends the call or goes away, not while the page is merely open", async () => {
  const { base, link, call } = await start({ graceMs: 100 });
  const calls: boolean[] = [];
  link.onCallChange = (c) => calls.push(c);
  const stream = await openStream(base);
  assert.ok(link.active && !link.inCall);
  const { sessionId } = await (await call("/phone/session", { method: "POST" })).json();
  assert.ok(link.inCall);
  await call("/phone/session/end", { method: "POST", body: JSON.stringify({ sessionId }) });
  assert.ok(!link.inCall && link.active);
  await call("/phone/session", { method: "POST" });
  stream.abort();
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(!link.inCall, "the call ends when the phone is gone");
  assert.deepEqual(calls, [true, false, true, false]);
  link.close();
});

test("the phone's task list says where Ion is and how many updates wait", async () => {
  const { call, link } = await start({ whereIon: () => ({ where: "mac", waiting: 2 }) });
  const body = await (await call("/phone/tasks")).json();
  assert.equal(body.where, "mac");
  assert.equal(body.waiting, 2);
  assert.equal((await call("/where.js", {}, "")).status, 200);
  link.close();
});

test("Talk on the phone starts no voice call while the AirPods are on the Mac, but typing still works", async () => {
  const { call, link } = await start({ whereIon: () => ({ where: "mac", waiting: 0, airpodsOnMac: true }) });
  const talk = await call("/phone/session", { method: "POST", body: JSON.stringify({ mic: true }) });
  assert.equal(talk.status, 409);
  assert.match((await talk.json()).error, /AirPods are on your Mac/);
  assert.ok(!link.inCall, "the Mac keeps Ion");
  const typed = await call("/phone/session", { method: "POST", body: JSON.stringify({ mic: false }) });
  assert.equal(typed.status, 200);
  link.close();
});
