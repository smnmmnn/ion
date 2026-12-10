import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answerOf, answered } from "../src/agents.js";
import { ASKS, DONE, WORKING, brief, grokBot, judge, later, type ChatState } from "../src/grokbot.js";

const chat = (over: Partial<ChatState> = {}): ChatState => ({ id: "bot-1", name: "handler", seq: 10, lastYou: 10, awaiting: false, messages: [], requests: [], ...over });

test("the bot's last message ends the turn: done is the result, a question goes to the user, silence counts as done", () => {
  assert.deepEqual(judge(chat(), 0, 1000), { kind: "wait" });
  assert.deepEqual(judge(chat({ messages: [{ seq: 11, text: "On it.", streaming: false }] }), 10, 1000), { kind: "wait" });
  assert.deepEqual(judge(chat({ messages: [{ seq: 12, text: `Three flats fit. ${DONE}`, streaming: false }] }), 0, 1000), { kind: "result", text: "Three flats fit." });
  assert.deepEqual(judge(chat({ messages: [{ seq: 12, text: `Which budget? ${ASKS}`, streaming: false }] }), 0, 1000), { kind: "question", text: "Which budget?" });
  assert.deepEqual(judge(chat({ messages: [{ seq: 12, text: `Done ${DONE}`, streaming: true }] }), 5000, 1000), { kind: "wait" });
  assert.deepEqual(judge(chat({ messages: [{ seq: 12, text: "Here it is.", streaming: false }] }), 1000, 1000), { kind: "result", text: "Here it is." });
  const asking = chat({ messages: [{ seq: 12, text: "I need Gmail.", streaming: false }], requests: [{ id: "r1", kind: "permission", text: "Connect Gmail", options: ["Allow", "Deny"] }] });
  assert.deepEqual(judge(asking, 0, 1000), { kind: "question", text: "I need Gmail.\nConnect Gmail (Allow / Deny)" });
  assert.match(brief("Copenhagen flats", "Find flats."), /Find flats\.[\s\S]*\[done\][\s\S]*\[question\]/);
});

test("an answer is read back from the words that carry it to an agent", () => {
  assert.equal(answerOf(answered("The user", 'Allow "Gmail"?', "Allow")), "Allow");
  assert.equal(answerOf("Look at the other flat too."), undefined);
});

function fakeApp(state: ChatState) {
  const dir = mkdtempSync(join(tmpdir(), "ion-grokbot-"));
  const file = (name: string) => join(dir, name);
  writeFileSync(file("state.json"), JSON.stringify(state));
  writeFileSync(file("calls"), "");
  const python = file("python");
  writeFileSync(python, `#!/bin/sh\nshift 2\necho "$*" >> '${file("calls")}'\n[ "$1" = press ] && [ -f '${file("pressed.json")}' ] && cp '${file("pressed.json")}' '${file("state.json")}'\n[ "$1" = state ] && cat '${file("state.json")}'\nexit 0\n`, { mode: 0o755 });
  const ion = file("ion");
  writeFileSync(ion, `#!/bin/sh\necho "ion $*" >> '${file("calls")}'\n`, { mode: 0o755 });
  return {
    agent: grokBot({ python, drive: "drive.py", bot: "handler", ion, env: process.env, pollMs: 5, quietMs: 60_000 }),
    calls: () => readFileSync(file("calls"), "utf8").trim().split("\n"),
    set: (next: ChatState) => writeFileSync(file("state.json"), JSON.stringify(next)),
    onPress: (next: ChatState) => writeFileSync(file("pressed.json"), JSON.stringify(next)),
  };
}

const turn = (prompt: string, first: boolean) => ({ thread: { id: "t1", name: "flats" } as never, prompt, session: "s", first, signal: AbortSignal.timeout(5_000) });

test("Grok Bot gets the work in its chat, and its final message comes back as the result", async () => {
  const app = fakeApp(chat());
  const running = app.agent(turn("Find flats.", true));
  await new Promise((r) => setTimeout(r, 30));
  app.set(chat({ seq: 12, messages: [{ seq: 11, text: "On it.", streaming: false }, { seq: 12, text: `Two flats. ${DONE}`, streaming: false }] }));
  assert.deepEqual(await running, { text: "Two flats.", session: "bot-1" });
  assert.match(app.calls().find((c) => c.startsWith("send"))!, /^send handler Ion, my voice assistant, is handing you this: "flats"/);
});

test("Grok Bot's question goes to the user on the board, and an answer that names a button presses it", async () => {
  const asking = chat({ messages: [{ seq: 11, text: "Connect Gmail?", streaming: false }], requests: [{ id: "r1", kind: "permission", text: "Gmail", options: ["Allow", "Deny"] }] });
  const app = fakeApp(asking);
  assert.deepEqual(await app.agent(turn("Look again.", false)), { text: "", session: "bot-1" });
  assert.ok(app.calls().some((c) => c.startsWith("ion peer post t1 question Connect Gmail?")));
  app.onPress(chat({ seq: 13, messages: [{ seq: 13, text: `Connected. ${DONE}`, streaming: false }] }));
  assert.deepEqual(await app.agent(turn(answered("The user", "Connect Gmail?", "allow"), false)), { text: "Connected.", session: "bot-1" });
  assert.ok(app.calls().includes("press handler Allow"));
});

test("work that goes on later keeps the thread open until the bot reports back under the thread's name", () => {
  assert.deepEqual(judge(chat({ messages: [{ seq: 12, text: `I set up a bot for it. ${WORKING}`, streaming: false }] }), 5000, 1000), { kind: "working" });
  assert.deepEqual(later(chat({ messages: [{ seq: 13, text: `Here are five people. ${DONE}`, streaming: false }] }), "flats"), { kind: "wait" });
  assert.deepEqual(later(chat({ messages: [{ seq: 13, text: `Flats: two fit. ${DONE}`, streaming: false }] }), "flats"), { kind: "result", text: "two fit." });
  assert.deepEqual(later(chat({ messages: [{ seq: 13, text: `flats: which area? ${ASKS}`, streaming: false }] }), "flats"), { kind: "question", text: "which area?" });
  const late = chat({ messages: [{ seq: 12, text: "On it.", streaming: false }, { seq: 13, text: `flats: two fit. ${DONE}`, streaming: false }] });
  assert.deepEqual(judge(late, 5000, 60_000, ["flats"]), { kind: "wait" });
  assert.match(brief("flats", "Find flats."), /\[working\][\s\S]*starts with "flats:"/);
});

test("a bot still working frees the chat for the next hand-off, and its later report comes back as the result", async () => {
  const app = fakeApp(chat());
  const first = app.agent(turn("Find flats.", true));
  await new Promise((r) => setTimeout(r, 300));
  app.set(chat({ seq: 11, messages: [{ seq: 11, text: `A bot is on it. ${WORKING}`, streaming: false }] }));
  await new Promise((r) => setTimeout(r, 300));
  app.set(chat({ seq: 11, lastYou: 11 }));
  const second = app.agent({ ...turn("Plan dinner.", true), thread: { id: "t2", name: "dinner" } as never });
  await new Promise((r) => setTimeout(r, 300));
  app.set(chat({ seq: 13, messages: [{ seq: 12, text: `flats: two fit. ${DONE}`, streaming: false }, { seq: 13, text: `Pasta at eight. ${DONE}`, streaming: false }] }));
  assert.deepEqual(await second, { text: "Pasta at eight.", session: "bot-1" });
  assert.deepEqual(await first, { text: "two fit.", session: "bot-1" });
});
