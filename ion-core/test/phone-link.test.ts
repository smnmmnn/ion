import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const phoneDir = fileURLToPath(new URL("../phone/", import.meta.url));
const { Outbox, OUTBOX_GIVE_UP_MS, reconnectDelay, StreamWatch } = await import(pathToFileURL(`${phoneDir}link.js`).href);

test("reconnecting backs off from 1 s to at most 15 s", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 10].map(reconnectDelay), [1000, 2000, 4000, 8000, 15000, 15000]);
});

test("an event stream that goes silent past the heartbeat is treated as dropped", () => {
  const timers = new Map<number, () => void>();
  let next = 0;
  let silent = 0;
  const watch = new StreamWatch({
    onSilent: () => silent++,
    setTimer: (fn: () => void) => (timers.set(++next, fn), next),
    clearTimer: (id: number) => timers.delete(id),
  });
  watch.heard();
  watch.heard();
  assert.equal(timers.size, 1, "each ping restarts the clock");
  [...timers.values()][0]();
  assert.equal(silent, 1);
  watch.heard();
  watch.stop();
  assert.equal(timers.size, 1, "only the fired timer's entry is left");
});

test("the watchdog's own timers work when called as methods, as browsers require", async () => {
  let silent = 0;
  const watch = new StreamWatch({ onSilent: () => silent++, silentMs: 5 });
  const unboundCalls = (fn: (...a: unknown[]) => unknown) =>
    function (this: unknown, ...args: unknown[]) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return fn(...args);
    };
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  globalThis.setTimeout = unboundCalls(realSet as never) as never;
  globalThis.clearTimeout = unboundCalls(realClear as never) as never;
  try {
    watch.heard();
    watch.heard();
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(silent, 1);
});

test("what the phone says is kept while the Mac is unreachable and sent in order once it's back", async () => {
  const sent: string[] = [];
  let up = false;
  const outbox = new Outbox({
    post: async (_path: string, body: { text: string }) => {
      if (!up) throw Object.assign(new Error("Mac unreachable"), { retry: true });
      sent.push(body.text);
    },
  });
  assert.equal(await outbox.add("/phone/said", { text: "one" }), false);
  assert.equal(await outbox.add("/phone/said", { text: "two" }), false);
  assert.equal(outbox.size, 2);
  up = true;
  assert.equal(await outbox.add("/phone/said", { text: "three" }), true);
  assert.deepEqual(sent, ["one", "two", "three"]);
  assert.equal(outbox.size, 0);
});

test("a message the Mac refuses for good, or that waited too long, is dropped and reported, not retried forever", async () => {
  let t = 0;
  const dropped: string[] = [];
  let mode = "refuse";
  const outbox = new Outbox({
    now: () => t,
    onDropped: (n: number, why: string) => dropped.push(`${n} ${why}`),
    post: async () => {
      if (mode === "refuse") throw Object.assign(new Error("not paired"), { retry: false });
      if (mode === "down") throw Object.assign(new Error("Mac unreachable"), { retry: true });
    },
  });
  assert.equal(await outbox.add("/phone/event", {}), true);
  assert.deepEqual(dropped, ["1 not paired"]);
  mode = "down";
  await outbox.add("/phone/said", {});
  t = OUTBOX_GIVE_UP_MS + 1;
  mode = "up";
  assert.equal(await outbox.flush(), true);
  assert.deepEqual(dropped, ["1 not paired", "1 too old"]);
});
