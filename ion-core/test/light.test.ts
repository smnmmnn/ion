import assert from "node:assert/strict";
import { test } from "node:test";
import { COLORS, encode, picture, statusFrame } from "../src/light.js";
import { clock, newBoard } from "./helpers.js";

test("an idle board shows one dim dot, a conversation a breathing white centre", async () => {
  const board = await newBoard();
  const idle = statusFrame(board, false);
  assert.equal(idle.filter(Boolean).length, 1);
  assert.equal(idle[12]?.color, "006000");
  assert.deepEqual(statusFrame(board, true)[12], { color: COLORS.w, effect: "breathe" });
});

test("each live thread gets a 2x2 corner, what needs the user first, finished news until it is heard", async () => {
  const c = clock();
  const board = await newBoard(c.now);
  const working = await board.startThread("one", "r", "/tmp");
  c.pass(1);
  const asking = await board.startThread("two", "r", "/tmp");
  c.pass(1);
  const finished = await board.startThread("three", "r", "/tmp");
  await board.add(asking.id, "question", "ok?");
  const result = await board.add(finished.id, "result", "done");
  await board.add(working.id, "failure", "broke");
  await board.told(working.id, "again");

  const frame = statusFrame(board, false);
  assert.deepEqual([0, 1, 5, 6].map((i) => frame[i]?.effect), ["flash", "flash", "flash", "flash"]);
  assert.equal(frame[3]?.color, COLORS.g);
  assert.equal(frame[15]?.effect, "breathe");
  assert.equal(frame[12], undefined);

  await board.heard([result.id]);
  assert.equal(statusFrame(board, false)[15], undefined);
});

test("threads past four light the arms of the cross, past eight nothing more", async () => {
  const board = await newBoard();
  for (let n = 0; n < 10; n++) await board.startThread(`t${n}`, "r", "/tmp");
  const frame = statusFrame(board, false);
  assert.equal(frame.filter(Boolean).length, 4 * 4 + 4);
  assert.ok([2, 10, 14, 22].every((i) => frame[i]?.effect === "breathe"));
});

test("a picture takes letters, ignores the rest, and encodes to one line", () => {
  const frame = picture(["r.g", "", "zzzzz", "", "....w"], "flash");
  assert.deepEqual(frame[0], { color: COLORS.r, effect: "flash" });
  assert.equal(frame[1], undefined);
  assert.equal(frame[24]?.color, COLORS.w);
  assert.equal(frame.filter(Boolean).length, 3);
  const line = encode(frame);
  assert.equal(line.length, 1 + 25 * 7 + 1);
  assert.ok(line.startsWith(`P${COLORS.r}f000000s${COLORS.g}f`));
});
