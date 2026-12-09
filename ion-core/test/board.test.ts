import assert from "node:assert/strict";
import { test } from "node:test";
import { Board, BoardError } from "../src/board.js";
import { clock, stores } from "./helpers.js";

for (const [where, makeStore] of Object.entries(stores)) {
  const on = (name: string, body: (store: () => ReturnType<ReturnType<typeof makeStore>>) => Promise<void>) => test(`${name} (kept in ${where})`, () => body(makeStore()));

  on("a result is stored before anyone is told", async (store) => {
    const board = await Board.open(store());
    let storedWhenTold: Promise<boolean> | undefined;
    board.onChange((event) => {
      if (event.type === "item.added") storedWhenTold = Board.open(store()).then((other) => other.items.has(event.item.id));
    });
    await board.add((await board.startThread("mia reply", "draft a reply to Mia", "/tmp")).id, "result", "The draft is ready.");
    assert.equal(await storedWhenTold, true);
  });

  on("a restart loses nothing: threads, unheard results, open questions and answers come back", async (store) => {
    const before = await Board.open(store());
    const research = await before.startThread("research", "look into it", "/tmp/somewhere");
    const send = await before.startThread("send", "send it", "/tmp");
    const done = await before.startThread("done", "do it", "/tmp");
    const gone = await before.startThread("gone", "never mind", "/tmp");
    await before.setSession(research.id, "session-1");
    await before.add(research.id, "result", "Here is what I found.");
    const question = await before.add(send.id, "question", "Send it to Joachim?");
    await before.heard([question.id]);
    const asked = await before.add(done.id, "question", "Really?");
    await before.heard([asked.id]);
    await before.answer(asked.id, "yes really");
    await before.told(done.id, "and hurry");
    await before.stop(gone.id);

    const after = await Board.open(store());
    assert.equal(after.thread(research.id).state, "done");
    assert.equal(after.thread(research.id).sessionId, "session-1");
    assert.equal(after.thread(research.id).cwd, "/tmp/somewhere");
    assert.equal(after.thread(research.id).request, "look into it");
    assert.equal(after.thread(send.id).state, "needs_you");
    assert.equal(after.thread(done.id).state, "working");
    assert.equal(after.thread(gone.id).state, "stopped");
    assert.equal(after.item(asked.id).answer, "yes really");
    assert.deepEqual(after.unheard().map((i) => i.text), ["Here is what I found."]);
    assert.equal(after.openQuestion(send.id)?.id, question.id);
    assert.ok(after.openQuestion(send.id)?.heardAt);
  });

  on("a question for the user takes only the user's answer; one for the agents takes any other agent's, and the user's wins", async (store) => {
    const board = await Board.open(store());
    const thread = await board.startThread("vendor pick", "Choosing a vendor.", "", undefined, "grok");
    const mine = await board.add(thread.id, "question", "Spend 400 euros?");
    await board.heard([mine.id]);
    await assert.rejects(() => board.answer(mine.id, "yes", undefined, "codex"), /only the user answers/);
    const theirs = await board.add(thread.id, "question", "Vendor A or B?", undefined, "agents");
    await assert.rejects(() => board.answer(theirs.id, "A", undefined, "Grok"), /its own question/);
    await board.answer(theirs.id, "A", undefined, "codex");
    const agentAt = board.item(theirs.id).answeredAt!;
    await assert.rejects(() => board.answer(theirs.id, "B", undefined, "claude"), /already has its answer/);
    await board.answer(theirs.id, "B, it's cheaper");
    assert.deepEqual(board.item(theirs.id).superseded, { answer: "A", by: "codex", at: agentAt });
    await assert.rejects(() => board.answer(theirs.id, "A again", undefined, "codex"), BoardError);
    await assert.rejects(() => board.escalate(theirs.id), /already answered/);

    const after = await Board.open(store());
    assert.equal(after.item(theirs.id).answer, "B, it's cheaper");
    assert.equal(after.item(theirs.id).answeredBy, undefined);
    assert.equal(after.item(theirs.id).for, "agents");
    assert.equal(after.item(mine.id).answeredAt, undefined);
    assert.equal(after.thread(thread.id).state, "needs_you");
  });

  on("agentsQuestion finds an agents question even when another item followed it", async (store) => {
    const board = await Board.open(store());
    const thread = await board.startThread("vendor pick", "Choosing a vendor.", "", undefined, "grok/degusto");
    const question = await board.add(thread.id, "question", "Vendor A or B?", undefined, "agents");
    await board.answer(question.id, "A", undefined, "grok/summerhouse");
    await board.add(thread.id, "result", "Still drafting.");
    assert.equal(board.agentsQuestion(thread.id)?.id, question.id);
    await board.answer(question.id, "B from the user");
    assert.equal(board.item(question.id).answer, "B from the user");
    assert.equal(board.item(question.id).answeredBy, undefined);
    assert.equal(board.item(question.id).superseded?.by, "grok/summerhouse");
    assert.equal(board.agentsQuestion(thread.id), undefined);
  });

  on("an answer is refused until the question was heard in full", async (store) => {
    const board = await Board.open(store());
    const thread = await board.startThread("send", "send it", "/tmp");
    const question = await board.add(thread.id, "question", "Send it to Joachim?");
    await assert.rejects(() => board.answer(question.id, "go ahead"), BoardError);
    assert.equal(board.thread(thread.id).state, "needs_you");
    await board.heard([question.id]);
    assert.equal((await board.answer(question.id, "yes, send it")).answer, "yes, send it");
    assert.equal(board.thread(thread.id).state, "working");
  });

  on("a question takes one answer, even when two arrive at once, and only a question takes one", async (store) => {
    const board = await Board.open(store());
    const thread = await board.startThread("send", "send it", "/tmp");
    const question = await board.add(thread.id, "question", "Send it?");
    await board.heard([question.id]);
    const both = await Promise.allSettled([board.answer(question.id, "yes"), board.answer(question.id, "no")]);
    assert.deepEqual(both.map((r) => r.status), ["fulfilled", "rejected"]);
    assert.equal(board.item(question.id).answer, "yes");
    const result = await board.add(thread.id, "result", "Sent.");
    await board.heard([result.id]);
    await assert.rejects(() => board.answer(result.id, "yes"), BoardError);
    await assert.rejects(() => board.answer("i_gone", "yes"), BoardError);
  });

  on("ids never repeat, even across restarts within the same millisecond", async (store) => {
    const time = clock();
    const seen = new Set<string>();
    for (let restart = 0; restart < 4; restart++) {
      const board = await Board.open(store(), time.now);
      for (let n = 0; n < 20; n++) {
        const thread = await board.startThread("same name", "x", "/tmp");
        const item = await board.add(thread.id, "question", "ok?");
        assert.equal(seen.has(thread.id) || seen.has(item.id), false);
        seen.add(thread.id).add(item.id);
      }
    }
    assert.equal(seen.size, 160);
  });

  on("questions come before failures, and failures before results", async (store) => {
    const time = clock();
    const board = await Board.open(store(), time.now);
    const a = await board.startThread("a", "x", "/tmp");
    const b = await board.startThread("b", "x", "/tmp");
    const c = await board.startThread("c", "x", "/tmp");
    await board.add(a.id, "result", "done a");
    time.pass(10);
    await board.add(b.id, "failure", "b broke");
    time.pass(10);
    await board.add(c.id, "question", "c?");
    assert.deepEqual(board.unheard().map((i) => i.kind), ["question", "failure", "result"]);
  });

  on("heard items and stopped threads leave the unheard list; an unheard item never does on its own", async (store) => {
    const time = clock();
    const board = await Board.open(store(), time.now);
    const a = await board.startThread("a", "x", "/tmp");
    const b = await board.startThread("b", "x", "/tmp");
    const kept = await board.add(a.id, "result", "done a");
    await board.add(b.id, "result", "done b");
    await board.stop(b.id);
    time.pass(30 * 24 * 60 * 60 * 1000);
    assert.deepEqual(board.unheard().map((i) => i.id), [kept.id]);
    assert.equal(board.recent().some((t) => t.id === a.id), true);
    await board.heard([kept.id]);
    assert.deepEqual(board.unheard(), []);
  });

  on("the digest names each thread and says what it waits for", async (store) => {
    const board = await Board.open(store());
    const send = await board.startThread("Joachim reply", "reply to Joachim", "/tmp");
    await board.startThread("research", "look into screenless work", "/tmp");
    await board.add(send.id, "question", "Send it now?");
    const digest = board.digest();
    assert.match(digest, /"Joachim reply" is waiting for the user's answer: Send it now\? \(not heard yet\)/);
    assert.match(digest, /"research" is working on: look into screenless work/);
    assert.ok(digest.indexOf("Joachim reply") < digest.indexOf("research"));
  });

  on("the digest gives a finished thread's first sentence, not all of it", async (store) => {
    const board = await Board.open(store());
    const done = await board.startThread("Serval", "what is Serval", "/tmp");
    const item = await board.add(done.id, "result", "Serval automates IT help desks. It raised 150 million dollars in October.");
    assert.match(board.digest(), /"Serval" done \(not heard yet\): Serval automates IT help desks\.$/);
    await board.heard([item.id]);
    assert.match(board.digest(), /"Serval" done: Serval automates IT help desks\.$/);
  });

  on("two live threads never share a name, and a thread is found by what the user calls it", async (store) => {
    const board = await Board.open(store());
    const first = await board.startThread("research", "one", "/tmp");
    const second = await board.startThread("Research", "two", "/tmp");
    assert.notEqual(first.name.toLowerCase(), second.name.toLowerCase());
    assert.equal(board.find("research")?.id, first.id);
    assert.equal(board.find("the research 2 thread")?.id, second.id);
    assert.equal(board.find("payroll"), undefined);
    assert.equal(board.find(""), undefined);
    assert.equal(board.find("   "), undefined);
  });

  on("an escalated question that was heard stays heard across a restart", async (store) => {
    const before = await Board.open(store());
    const thread = await before.startThread("vendor pick", "Choosing a vendor.", "", undefined, "grok");
    const question = await before.add(thread.id, "question", "Spend 400 euros?", undefined, "agents");
    await before.escalate(question.id);
    await before.heard([question.id]);

    const after = await Board.open(store());
    assert.equal(after.item(question.id).for, "user");
    assert.ok(after.item(question.id).heardAt);
    assert.deepEqual(after.unheard(), []);
  });

  on("ready threads take one claim, match assignee by handle, and release back to ready", async (store) => {
    const before = await Board.open(store());
    const thread = await before.startThread("Fix CI", "Fix the failing checks.", "/tmp", undefined, undefined, { assignee: "codex", open: "https://example.invalid/ci" });
    assert.equal(thread.state, "ready");
    assert.equal(thread.assignee, "codex");
    assert.equal(thread.open, "https://example.invalid/ci");
    await assert.rejects(() => before.claim(thread.id, "grok"), /for codex/);
    const both = await Promise.allSettled([before.claim(thread.id, "codex/repo-a"), before.claim(thread.id, "codex/repo-b")]);
    assert.deepEqual(both.map((r) => r.status), ["fulfilled", "rejected"]);
    assert.equal(before.thread(thread.id).state, "working");
    assert.equal(before.thread(thread.id).by, "codex/repo-a");
    await before.release(thread.id, "codex/repo-a");
    assert.equal(before.thread(thread.id).state, "ready");
    assert.equal(before.thread(thread.id).by, undefined);
    await before.claim(thread.id, "codex/other");
    assert.equal(before.thread(thread.id).by, "codex/other");

    const after = await Board.open(store());
    assert.equal(after.thread(thread.id).state, "working");
    assert.equal(after.thread(thread.id).assignee, "codex");
    assert.equal(after.thread(thread.id).by, "codex/other");
    assert.equal(after.thread(thread.id).open, "https://example.invalid/ci");
  });
}
