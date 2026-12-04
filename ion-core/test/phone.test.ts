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
  const { base, link } = await start();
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
