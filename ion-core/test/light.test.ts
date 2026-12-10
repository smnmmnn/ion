import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { address, COLORS, encode, Light, picture, statusFrame } from "../src/light.js";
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

test("the light is a serial port or a network address, port 7700 unless given", () => {
  assert.deepEqual(address("ion-light.local"), { host: "ion-light.local", port: 7700 });
  assert.deepEqual(address("tcp://192.168.1.40:7800"), { host: "192.168.1.40", port: 7800 });
  assert.equal(address("/dev/cu.usbserial-1"), undefined);
});

test("over the network it sends the frame, and reconnects after the light drops", async () => {
  const lines: string[] = [];
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.on("data", (chunk) => lines.push(...chunk.toString().split("\n").filter(Boolean)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const c = clock();
  const light = new Light(`127.0.0.1:${port}`, () => picture(["g"]), c.now);
  const until = async (done: () => boolean) => {
    for (let n = 0; n < 100 && !done(); n++) await new Promise((resolve) => setTimeout(resolve, 10));
  };

  light.tick();
  await until(() => lines.length === 1);
  assert.ok(lines[0]!.startsWith(`P${COLORS.g}s`));

  sockets[0]!.destroy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  c.pass(6000);
  light.tick();
  await until(() => lines.length === 2);
  assert.equal(sockets.length, 2);
  light.close();
  server.close();
});

test("the phone sees what the light shows: a drawing while it lasts, then the board", () => {
  const c = clock();
  const light = new Light("127.0.0.1:1", () => picture(["b"]), c.now);
  assert.equal(light.frame()[0]?.color, COLORS.b);
  light.show(["r"], "flash", 5);
  assert.deepEqual(light.frame()[0], { color: COLORS.r, effect: "flash" });
  c.pass(6000);
  assert.equal(light.frame()[0]?.color, COLORS.b);
  light.close();
});
