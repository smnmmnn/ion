import assert from "node:assert/strict";
import { test } from "node:test";
import { board as vercelBoard } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { Board, BoardError } from "../src/board.js";
import { spoken } from "../src/ear.js";
import { PROFILE, follow, vercelLedger, type Team } from "../src/ledger.js";
import { peer, take } from "../src/peers.js";
import { Threads } from "../src/threads.js";
import { fakeRunner } from "./helpers.js";

async function ion() {
  const vb = vercelBoard({ backend: local({ memory: true }) });
  const team = vb.as(PROFILE);
  const board = await Board.open(vercelLedger(team));
  const { runs, runner } = fakeRunner();
  const threads = new Threads(board, runner, "/tmp");
  const stop = new AbortController();
  const failures: string[] = [];
  let seen = 0;
  void follow(team, undefined, async (inbound) => {
    await take(board, threads, inbound).catch((err) => failures.push(String(err)));
    seen++;
  }, stop.signal).catch(() => undefined);
  const caughtUp = async (count: number) => {
    for (let i = 0; i < 1000 && seen < count; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(seen, count);
  };
  return { vb, team, board, threads, runs, failures, caughtUp, reopen: () => Board.open(vercelLedger(team)), close: () => stop.abort() };
}

test("an agent hosts a thread: its question reaches the user as its own, and only the user's answer comes back", async () => {
  const at = await ion();
  const grok = peer(at.vb.as("grok"), "grok");
  const { thread } = await grok.host("deploy check", "Watching the deploy of the site.");
  await at.caughtUp(1);
  assert.equal(at.board.thread(thread).by, "grok");
  assert.equal(at.runs.length, 0);

  await assert.rejects(() => grok.post(thread, "question", "Roll back the deploy?"), /Say who a question is for/);
  await grok.post(thread, "question", "Roll back the deploy?", "user");
  await at.caughtUp(2);
  const question = at.board.openQuestion(thread)!;
  assert.equal(spoken(at.board, question), `NEEDS THE USER: grok's "deploy check" has a question for the user. Say first that it needs them, then ask it as it is: Roll back the deploy?`);

  await assert.rejects(() => grok.tell(thread, "yes, roll back"), BoardError);
  await at.board.heard([question.id]);
  assert.equal(await at.threads.tell(thread, "yes, roll it back"), "answered");
  assert.equal(at.runs.length, 0);

  const read = await grok.read(thread);
  assert.deepEqual(read.messages.at(-1), { ...read.messages.at(-1), by: "user (by voice)", kind: "answer", text: "yes, roll it back", to: question.id });

  await grok.post(thread, "result", "Rolled back.");
  await at.caughtUp(3);
  const after = await at.reopen();
  assert.equal(after.thread(thread).by, "grok");
  assert.equal(after.thread(thread).state, "done");
  assert.equal(after.item(question.id).answer, "yes, roll it back");
  assert.deepEqual(after.unheard().map((i) => i.text), ["Rolled back."]);
  at.close();
});

test("an agent asks Ion for work and reads its result; its own threads don't count as interrupted after a restart", async () => {
  const at = await ion();
  const codex = peer(at.vb.as("codex"), "codex");
  const { thread } = await codex.start("Find the release notes for 2.1", "release notes");
  await at.caughtUp(1);
  assert.equal(at.board.thread(thread).name, "release notes");
  assert.equal(at.runs[0]?.prompt, "Find the release notes for 2.1");
  at.runs[0]!.finish("They are in the wiki.");
  await new Promise((r) => setTimeout(r, 20));
  const read = await codex.read(thread);
  assert.equal(read.requestedBy, "codex");
  assert.deepEqual(read.messages.map((m) => [m.by, m.kind, m.text]), [["ion", "result", "They are in the wiki."]]);

  const { thread: own } = await codex.host("long job", "Indexing the docs.");
  await at.caughtUp(2);
  const threads = new Threads(await at.reopen(), fakeRunner().runner, "/tmp");
  await threads.recover();
  assert.equal((await at.reopen()).itemsOf(own).length, 0);
  at.close();
});

test("an agent can't answer the user's question or post news in a thread it doesn't host, even by writing to the board directly", async () => {
  const at = await ion();
  const grokTeam = at.vb.as("grok");
  const grok = peer(grokTeam, "grok");
  const started = await at.threads.start("send", "send it", "/tmp");
  const question = await at.board.add(started.id, "question", "Send it to Joachim?");
  await at.board.heard([question.id]);

  await assert.rejects(() => grok.tell(started.id, "yes"), /only the user answers/);
  await assert.rejects(() => grok.post(started.id, "result", "Sent."), /isn't one you host/);
  await grokTeam.reply(started.id, { text: "yes" });
  await grokTeam.reply(started.id, { text: "Sent.", labels: { kind: "result" } });
  await grokTeam.reply(started.id, { text: "yes send", labels: { kind: "answer", to: question.id } });
  await at.caughtUp(3);
  assert.equal(at.failures.length, 3);
  assert.equal(at.board.openQuestion(started.id)?.id, question.id);
  assert.equal(at.board.itemsOf(started.id).length, 1);

  const after = await at.reopen();
  assert.equal(after.openQuestion(started.id)?.id, question.id);
  assert.equal(after.itemsOf(started.id).length, 1);
  at.close();
});

test("an agent tells another agent's thread, and that agent reads it", async () => {
  const at = await ion();
  const grok = peer(at.vb.as("grok"), "grok");
  const codex = peer(at.vb.as("codex"), "codex");
  const { thread } = await grok.host("site copy", "Rewriting the landing page.");
  await at.caughtUp(1);
  await codex.tell(thread, "The pricing section changed this morning.");
  await at.caughtUp(2);
  assert.equal(at.board.thread(thread).state, "working");
  const read = await grok.read(thread);
  assert.deepEqual(read.messages.map((m) => [m.by, m.kind, m.text]), [["codex", "told", "The pricing section changed this morning."]]);
  assert.deepEqual((await grok.board()).map((t) => [t.name, t.host, t.state]), [["site copy", "grok", "working"]]);
  await grok.stop(thread);
  await at.caughtUp(3);
  assert.equal(at.board.thread(thread).state, "stopped");
  at.close();
});

test("an agent can't take Ion's name on the board", () => {
  const vb = vercelBoard({ backend: local({ memory: true }) });
  assert.throws(() => peer(vb.as("ion"), "Ion"), BoardError);
  assert.throws(() => peer(vb.as("user"), "user"), BoardError);
  assert.throws(() => peer(vb.as("x"), "not a name"), BoardError);
  assert.doesNotThrow(() => peer(vb.as("grok/summerhouse"), "grok/summerhouse"));
});

test("agents answer each other's questions, but never their own; those questions are never spoken and don't wait on the user", async () => {
  const at = await ion();
  const grokTeam = at.vb.as("grok");
  const grok = peer(grokTeam, "grok");
  const codex = peer(at.vb.as("codex"), "codex");
  const { thread } = await grok.host("site copy", "Rewriting the landing page.");
  await at.caughtUp(1);
  const { id: question } = await grok.post(thread, "question", "Which pricing tier is the default now?", "agents");
  await at.caughtUp(2);
  assert.equal(at.board.item(question).for, "agents");
  assert.equal(at.board.thread(thread).state, "working");
  assert.deepEqual(at.board.unheard(), []);
  assert.equal(at.board.openQuestion(thread), undefined);

  await assert.rejects(() => grok.answer(question, "Pro"), /your own question/);
  await grokTeam.reply(thread, { text: "Pro", labels: { kind: "answer", to: question } });
  await at.caughtUp(3);
  assert.match(at.failures[0] ?? "", /its own question/);
  assert.equal(at.board.item(question).answeredAt, undefined);

  await codex.answer(question, "Team, since this morning.");
  await at.caughtUp(4);
  assert.equal(at.board.item(question).answer, "Team, since this morning.");
  assert.equal(at.board.item(question).answeredBy, "codex");
  await assert.rejects(() => peer(at.vb.as("claude"), "claude").answer(question, "Pro"), /already has its answer/);
  assert.deepEqual(at.board.unheard(), []);

  const after = await at.reopen();
  assert.equal(after.item(question).answeredBy, "codex");
  assert.equal(after.thread(thread).state, "working");
  assert.deepEqual((await grok.read(thread)).messages.map((m) => [m.by, m.kind]), [["grok", "question"], ["grok", "answer"], ["codex", "answer"]]);
  at.close();
});

test("an agents' question escalated to the user is spoken as needing them, and then only the user answers it", async () => {
  const at = await ion();
  const grok = peer(at.vb.as("grok"), "grok");
  const codex = peer(at.vb.as("codex"), "codex");
  const { thread } = await grok.host("vendor pick", "Choosing a print vendor.");
  await at.caughtUp(1);
  const { id: question } = await grok.post(thread, "question", "Order from Vendor A at 400 euros?", "agents");
  await at.caughtUp(2);
  await codex.answer(question, "Yes, A.");
  await at.caughtUp(3);
  await codex.escalate(question, "This spends the user's money.");
  await at.caughtUp(4);

  const item = at.board.item(question);
  assert.equal(item.for, "user");
  assert.equal(item.answeredAt, undefined);
  assert.equal(at.board.thread(thread).state, "needs_you");
  assert.deepEqual(at.board.unheard().map((i) => i.id), [question]);
  assert.match(spoken(at.board, item), /^NEEDS THE USER: grok's "vendor pick" has a decision the agents handed to the user/);
  await assert.rejects(() => codex.answer(question, "Yes"), /for the user/);
  await assert.rejects(() => codex.tell(thread, "Yes"), /only the user answers/);

  await at.board.heard([question]);
  assert.equal(await at.threads.tell(thread, "No, ask Vendor B for a quote first."), "answered");
  assert.equal(at.board.item(question).answeredBy, undefined);
  assert.equal(at.board.thread(thread).state, "working");
  await assert.rejects(() => grok.escalate(question, "again"), /already the user's/);

  const after = await at.reopen();
  assert.equal(after.item(question).answer, "No, ask Vendor B for a quote first.");
  assert.equal(after.item(question).for, "user");
  assert.equal(after.thread(thread).state, "working");
  at.close();
});

test("the user's answer wins over an agent's on an agents' question", async () => {
  const at = await ion();
  const grok = peer(at.vb.as("grok"), "grok");
  const codex = peer(at.vb.as("codex"), "codex");
  const { thread } = await grok.host("site copy", "Rewriting the landing page.");
  await at.caughtUp(1);
  const { id: question } = await grok.post(thread, "question", "Formal or casual tone?", "agents");
  await at.caughtUp(2);
  await codex.answer(question, "Formal.");
  await at.caughtUp(3);
  await at.vb.reply(thread, { text: "Casual, it's for friends." });
  await at.caughtUp(4);
  assert.equal(at.board.item(question).answer, "Casual, it's for friends.");
  assert.equal(at.board.item(question).answeredBy, undefined);
  await assert.rejects(() => grok.escalate(question, "?"), /already answered/);
  await assert.rejects(() => at.board.answer(question, "Formal after all", undefined, "codex"), /already has its answer/);
  assert.deepEqual(at.board.unheard(), []);

  const after = await at.reopen();
  assert.equal(after.item(question).answer, "Casual, it's for friends.");
  assert.equal(after.item(question).answeredBy, undefined);
  at.close();
});

test("what is spoken is the same whoever posts it: results, failures and questions for the user; never tells or agents' questions", async () => {
  const at = await ion();
  const grok = peer(at.vb.as("grok"), "grok");
  const codex = peer(at.vb.as("codex"), "codex");
  const own = await at.threads.start("research", "look into it", "/tmp");
  const { thread: asked } = await codex.start("Find the release notes", "release notes");
  const { thread: hosted } = await grok.host("deploy check", "Watching the deploy.");
  await at.caughtUp(2);
  at.runs[0]!.finish("Here is what I found.");
  at.runs[1]!.fail("no access");
  await new Promise((r) => setTimeout(r, 20));
  await codex.tell(hosted, "The deploy is from main.");
  await grok.post(hosted, "question", "Anyone know the rollback command?", "agents");
  await grok.post(hosted, "question", "Roll back now?", "user");
  await at.caughtUp(5);

  const said = at.board.unheard().map((i) => spoken(at.board, i));
  assert.deepEqual(said, [
    `NEEDS THE USER: grok's "deploy check" has a question for the user. Say first that it needs them, then ask it as it is: Roll back now?`,
    `"release notes" failed: It stopped with an error: no access`,
    `"research" finished: Here is what I found.`,
  ]);
  assert.equal(at.board.thread(own.id).state, "done");
  at.close();
});

test("an agents' question nobody answers in time is overdue for the user, and one in a stopped thread is not", async () => {
  const { clock } = await import("./helpers.js");
  const { newBoard } = await import("./helpers.js");
  const c = clock();
  const board = await newBoard(c.now);
  const thread = await board.startThread("vendor pick", "Choosing a vendor.", "", undefined, "grok");
  const gone = await board.startThread("old", "Old work.", "", undefined, "grok");
  const question = await board.add(thread.id, "question", "Vendor A or B?", undefined, "agents");
  await board.add(gone.id, "question", "Still needed?", undefined, "agents");
  await board.stop(gone.id);
  c.pass(29 * 60_000);
  assert.deepEqual(board.overdue(30 * 60_000), []);
  c.pass(2 * 60_000);
  assert.deepEqual(board.overdue(30 * 60_000).map((i) => i.id), [question.id]);
  await board.escalate(question.id);
  assert.deepEqual(board.overdue(30 * 60_000), []);
  assert.deepEqual(board.unheard().map((i) => i.id), [question.id]);
  assert.equal(board.thread(thread.id).state, "needs_you");
});

test("handle/instance peers answer each other through the peer gateway without phantom replies", async () => {
  const { peerGateway, authenticatePeer, principalOf } = await import("../src/peer-api.js");
  const { newBoard, fakeRunner } = await import("./helpers.js");
  const board = await newBoard();
  const { runner } = fakeRunner();
  const threads = new Threads(board, runner, "/tmp");
  const api = peerGateway(board, threads);
  const degusto = principalOf("grok/degusto");
  const summerhouse = principalOf("grok/summerhouse");
  const codex = principalOf("codex");
  const { thread } = await api.host(degusto, "deploy check", "Watching the deploy.");
  const { id: question } = await api.post(degusto, thread, "question", "Which branch?", "agents");

  await assert.rejects(() => api.answer(degusto, question, "main"), /its own question/);
  assert.equal(board.item(question).answeredAt, undefined);
  assert.equal((await api.read(thread)).messages.filter((m) => m.kind === "answer").length, 0);

  const both = await Promise.allSettled([api.answer(codex, question, "A"), api.answer(summerhouse, question, "B")]);
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.ok(board.item(question).answeredBy === "codex" || board.item(question).answeredBy === "grok/summerhouse");
  assert.equal((await api.read(thread)).messages.filter((m) => m.kind === "answer").length, 1);

  await assert.rejects(() => api.stop(summerhouse, thread), /isn't one you host/);
  await assert.rejects(() => api.answer(summerhouse, question, "again"), /already has its answer/);

  const tokens = new Map([["tok_ok", principalOf("codex")]]);
  assert.equal(authenticatePeer(tokens, "Bearer tok_ok").id, "codex");
  assert.throws(() => authenticatePeer(tokens, undefined), /unauthorized/);
  assert.throws(() => authenticatePeer(tokens, "Bearer missing"), /unauthorized/);
  assert.throws(() => principalOf("ion"), BoardError);
  assert.throws(() => principalOf("user"), BoardError);
  assert.throws(() => principalOf("user/x"), BoardError);
});

test("board reports openAgentQuestions and drops them on answer, escalate, or stop", async () => {
  const { peerGateway, principalOf } = await import("../src/peer-api.js");
  const { newBoard, fakeRunner } = await import("./helpers.js");
  const board = await newBoard();
  const { runner } = fakeRunner();
  const threads = new Threads(board, runner, "/tmp");
  const api = peerGateway(board, threads);
  const grok = principalOf("grok");
  const codex = principalOf("codex");
  const { thread } = await api.host(grok, "site copy", "Rewriting the landing page.");
  assert.equal((await api.board())[0]?.openAgentQuestions, 0);
  const { id: question } = await api.post(grok, thread, "question", "Which pricing tier?", "agents");
  await api.post(grok, thread, "question", "Roll back?", "user");
  const listed = await api.board(20, { openQuestions: true } as const);
  assert.ok(!Array.isArray(listed));
  assert.equal(listed.threads[0]?.openAgentQuestions, 1);
  assert.deepEqual(
    listed.openQuestions.map((q) => [q.id, q.thread, q.text]),
    [[question, thread, "Which pricing tier?"]],
  );
  await api.answer(codex, question, "Team");
  assert.equal((await api.board())[0]?.openAgentQuestions, 0);

  const { thread: other } = await api.host(grok, "vendor", "Choosing a vendor.");
  const { id: q2 } = await api.post(grok, other, "question", "Vendor A?", "agents");
  assert.equal((await api.board()).find((t) => t.thread === other)?.openAgentQuestions, 1);
  await api.escalate(codex, q2, "Spends money.");
  assert.equal((await api.board()).find((t) => t.thread === other)?.openAgentQuestions, 0);

  const { thread: third } = await api.host(grok, "deploy", "Watching deploy.");
  await api.post(grok, third, "question", "Which branch?", "agents");
  assert.equal((await api.board()).find((t) => t.thread === third)?.openAgentQuestions, 1);
  await api.stop(grok, third);
  assert.equal((await api.board()).find((t) => t.thread === third)?.openAgentQuestions, 0);
});

test("watch blocks for matching events in cursor order without leaking user questions", async () => {
  const { peerGateway, principalOf } = await import("../src/peer-api.js");
  const { newBoard, fakeRunner } = await import("./helpers.js");
  const board = await newBoard();
  const { runner } = fakeRunner();
  const threads = new Threads(board, runner, "/tmp");
  const api = peerGateway(board, threads);
  const grok = principalOf("grok");
  const codex = principalOf("codex");
  const { thread } = await api.host(grok, "site copy", "Rewriting.");
  const waiting = api.watch(codex, { only: ["questions"], timeoutMs: 2000 });
  await new Promise((r) => setTimeout(r, 20));
  await api.post(grok, thread, "question", "For the user?", "user");
  const { id: agentsQ } = await api.post(grok, thread, "question", "For agents?", "agents");
  const first = await waiting;
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0]?.item, agentsQ);
  assert.equal(first.events[0]?.for, "agents");
  assert.ok(api.isWatching("codex") === false);

  const answers = api.watch(grok, { thread, only: ["answers"], after: first.cursor, timeoutMs: 2000 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(api.isWatching("grok"), true);
  await api.answer(codex, agentsQ, "Team.");
  const second = await answers;
  assert.equal(second.events.length, 1);
  assert.equal(second.events[0]?.type, "item.answered");
  assert.equal(second.events[0]?.text, "Team.");

  const override = api.watch(grok, { thread, only: ["answers"], after: second.cursor, timeoutMs: 2000 });
  await new Promise((r) => setTimeout(r, 20));
  await board.answer(agentsQ, "Casual, for friends.");
  const third = await override;
  assert.equal(third.events[0]?.type, "item.answered");
  assert.equal(third.events[0]?.text, "Casual, for friends.");
  assert.equal(third.events[0]?.by, undefined);

  const again = await api.watch(codex, { after: third.cursor, timeoutMs: 50 });
  assert.deepEqual(again.events, []);
  assert.equal(again.cursor, third.cursor);
  const replay = await api.watch(codex, { after: first.cursor, timeoutMs: 50 });
  assert.ok(replay.events.every((e, i, all) => i === 0 || Number(e.cursor) > Number(all[i - 1]!.cursor)));
  assert.equal(new Set(replay.events.map((e) => e.cursor)).size, replay.events.length);
});

test("follow reconnects after stream errors and resumes from the last cursor", async () => {
  const afters: Array<string | undefined> = [];
  const received: string[] = [];
  const errors: unknown[] = [];
  const stop = new AbortController();
  let calls = 0;
  const fakeTeam = {
    async *events(opts: { channel?: string; after?: string }) {
      afters.push(opts.after);
      calls++;
      if (calls === 1) {
        yield { type: "message.posted", cursor: "c1", message: { id: "m1", text: "first", by: { actor: "user" }, labels: {}, re: null } };
        throw new Error("stream dropped");
      }
      if (calls === 2) {
        yield { type: "message.posted", cursor: "c2", message: { id: "m2", text: "second", by: { actor: "user" }, labels: {}, re: null } };
        stop.abort();
      }
    },
  } as unknown as Team;
  await follow(
    fakeTeam,
    "c0",
    async (inbound) => {
      received.push(inbound.words);
    },
    stop.signal,
    undefined,
    (err) => errors.push(err),
    1,
  );
  assert.deepEqual(afters, ["c0", "c1"]);
  assert.deepEqual(received, ["first", "second"]);
  assert.equal(errors.length, 1);
});
