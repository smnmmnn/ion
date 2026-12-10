import assert from "node:assert/strict";
import { test } from "node:test";
import { appGate, NEEDS_YES } from "../src/app-gate.js";
import { VERBS, catalog, html, prepare } from "../src/apps.js";
import { Dispatch, type Agent } from "../src/agents.js";
import { principalOf, peerGateway } from "../src/peer-api.js";
import { Threads } from "../src/threads.js";
import { fakeRunner, newBoard, settle } from "./helpers.js";

const fakeMac = () => {
  const ran: Array<{ script: string; payload: Record<string, unknown> }> = [];
  return { ran, run: async (script: string, payload: string) => (ran.push({ script, payload: JSON.parse(payload) }), JSON.stringify({ id: "note-1" })) };
};

test("App actions are fixed verbs: arguments travel as data and never change the script", () => {
  const a = prepare("notes.create", { title: 'x"); Application("Terminal").doScript("rm -rf ~', body: "<b>hi</b>\nthere" });
  const b = prepare("notes.create", { title: "plain" });
  assert.equal(a.verb.script, b.verb.script);
  assert.ok(!a.verb.script.includes("Terminal"));
  assert.ok(JSON.parse(a.payload).html.includes("&lt;b&gt;hi&lt;/b&gt;"));
  assert.equal(html("a\n\nb"), "<div>a</div><div><br></div><div>b</div>");
  assert.throws(() => prepare("shell.run", { command: "ls" }), /no app action "shell.run"/);
  assert.throws(() => prepare("reminders.add", { title: "x", due: "someday" }), /due/);
  assert.deepEqual(prepare("mail.send", { recipients: "a@x.com, b@x.com", subject: "s", body: "b" }).args.recipients, ["a@x.com", "b@x.com"]);
  assert.deepEqual(catalog().filter((v) => v.asksUserFirst).map((v) => v.action).sort(), ["mail.send", "notes.delete"]);
  assert.equal(Object.values(VERBS).filter((v) => v.tier === "outward").length, 2);
});

test("A sandboxed agent's reads and undoable writes run at once, in its own thread only", async () => {
  const board = await newBoard();
  const mac = fakeMac();
  const apps = appGate(board, () => false, mac.run);
  const codex = principalOf("codex");
  const mine = await board.startThread("save note", "Save it.", "", undefined, "codex");
  const theirs = await board.startThread("other", "Other.", "", undefined, "gemini");
  const made = await apps.call(codex, mine.id, "notes.create", { title: "Primitives", body: "one" });
  assert.deepEqual(made, { state: "done", result: { id: "note-1" } });
  assert.equal(mac.ran.length, 1);
  await assert.rejects(apps.call(codex, theirs.id, "notes.search", { query: "x" }), /isn't one you host/);
  await assert.rejects(apps.call(principalOf("claude"), mine.id, "notes.search", { query: "x" }), /isn't one you host/);
  assert.equal(mac.ran.length, 1);
});

test("Sending or deleting waits for the user's spoken yes, asked by Ion, and the agent hears what happened", async () => {
  const board = await newBoard();
  const mac = fakeMac();
  const apps = appGate(board, () => false, mac.run);
  const told: string[] = [];
  board.onChange((e) => e.type === "thread.told" && told.push(e.words));
  const codex = principalOf("codex");
  const thread = await board.startThread("mail", "Mail Anna.", "", undefined, "codex");
  const asked = await apps.call(codex, thread.id, "mail.send", { recipients: "anna@x.com", subject: "Hi", body: "Hello" });
  assert.equal((asked as { state: string }).state, "asked");
  assert.equal(mac.ran.length, 0);
  const question = board.openQuestion(thread.id)!;
  assert.match(question.text, /send an email to anna@x\.com/);
  assert.notEqual(question.for, "agents");
  assert.ok(apps.approval(question.id));
  await board.heard([question.id]);
  await board.answer(question.id, "yes");
  await settle();
  await settle();
  assert.equal(mac.ran.length, 1);
  assert.match(told.at(-1)!, /said yes, and Ion did it/);

  await apps.call(codex, thread.id, "notes.delete", { id: "n1", title: "Old" });
  const second = board.openQuestion(thread.id)!;
  await board.heard([second.id]);
  await board.answer(second.id, "yes, but wait");
  await settle();
  assert.equal(mac.ran.length, 1);
  assert.match(told.at(-1)!, /did not do it/);
});

test("On Ion's own threads a send needs an unspent yes from the user, one per action", async () => {
  const board = await newBoard();
  const mac = fakeMac();
  let yeses = 1;
  const apps = appGate(board, () => (yeses > 0 ? (yeses--, true) : false), mac.run);
  const thread = await board.startThread("mail", "Mail Anna.", "", undefined);
  const send = { recipients: "anna@x.com", subject: "Hi", body: "Hello" };
  await apps.call(principalOf("claude"), thread.id, "mail.send", send);
  assert.equal(mac.ran.length, 1);
  await assert.rejects(apps.call(principalOf("claude"), thread.id, "mail.send", send), (err: Error) => err.message === NEEDS_YES);
  assert.equal(mac.ran.length, 1);
});

test("An agent isn't handed the user's yes to Ion's approval question as if it were its own", async () => {
  const board = await newBoard();
  const apps = appGate(board, () => false, fakeMac().run);
  const prompts: string[] = [];
  const agent: Agent = async (turn) => (prompts.push(turn.prompt), "ok");
  new Dispatch(board, "codex", agent, apps.approval);
  const thread = await board.startThread("mail", "Mail Anna.", "", undefined, "codex");
  await apps.call(principalOf("codex"), thread.id, "mail.send", { recipients: "a@x.com", subject: "s", body: "b" });
  const q = board.openQuestion(thread.id)!;
  await board.heard([q.id]);
  await board.answer(q.id, "yes");
  await settle();
  await settle();
  assert.ok(!prompts.some((p) => p.includes("answered your question")));
  assert.ok(prompts.some((p) => p.includes("Ion did it")));
});

test("App work no action covers goes to the configured Mac host, not a fixed vendor", async () => {
  const board = await newBoard();
  const { runner } = fakeRunner();
  const grok = fakeRunner();
  const threads = new Threads(board, runner, "/tmp", { "grok-build": grok.runner });
  const api = peerGateway(board, threads, [], { host: "grok-build" });
  await api.start(principalOf("codex"), "Click Export in the app.", "export", "mac");
  await settle();
  assert.equal(grok.runs.length, 1);
  const ion = fakeRunner();
  const plain = peerGateway(board, new Threads(board, ion.runner, "/tmp"), []);
  await plain.start(principalOf("codex"), "Click Export in the app.", "export", "mac");
  await settle();
  assert.equal(ion.runs.length, 1);
});
