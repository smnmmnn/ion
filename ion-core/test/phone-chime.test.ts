import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const phoneDir = fileURLToPath(new URL("../phone/", import.meta.url));
const { chimeBlockedBy, playChime, unlockChime } = await import(pathToFileURL(`${phoneDir}chime.js`).href);

class FakeAudioContext {
  static made = 0;
  static last: FakeAudioContext;
  state = "suspended";
  resumed = 0;
  currentTime = 1;
  destination = {};
  started: { hz: number; at: number }[] = [];
  constructor() {
    FakeAudioContext.made++;
    FakeAudioContext.last = this;
  }
  async resume() {
    this.resumed++;
    this.state = "running";
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (to: unknown) => to };
  }
  createOscillator() {
    const ctx = this;
    const osc = {
      type: "",
      frequency: { value: 0 },
      connect: (to: unknown) => to,
      start(at: number) {
        ctx.started.push({ hz: osc.frequency.value, at });
      },
      stop() {},
    };
    return osc;
  }
}

test("the chime never plays before a tap has unlocked sound, so it can't fire late on the next tap", () => {
  assert.equal(playChime(), false);
  assert.equal(chimeBlockedBy(), "no tap yet");
  assert.equal(FakeAudioContext.made, 0);
});

test("after a tap the chime plays a short rising two-note sound on one shared audio context", async () => {
  unlockChime(FakeAudioContext);
  await Promise.resolve();
  assert.equal(chimeBlockedBy(), undefined);
  assert.equal(playChime(), true);
  assert.equal(playChime(), true);
  assert.equal(FakeAudioContext.made, 1);
  assert.deepEqual(FakeAudioContext.last.started.slice(0, 2).map((n) => n.hz), [880, 1320]);
});

test("when iOS interrupts sound (a call, the lock screen), the chime is skipped and the next tap resumes it", async () => {
  const ctx = FakeAudioContext.last;
  ctx.state = "interrupted";
  const before = ctx.started.length;
  assert.equal(playChime(), false);
  assert.equal(chimeBlockedBy(), "interrupted");
  assert.equal(ctx.started.length, before, "nothing is scheduled to play later");
  unlockChime(FakeAudioContext);
  await Promise.resolve();
  assert.equal(playChime(), true);
  assert.equal(FakeAudioContext.made, 1);
});

test("the phone page unlocks sound on every tap, chimes a shown update before showing it, and serves its modules", () => {
  const app = readFileSync(`${phoneDir}app.js`, "utf8");
  assert.match(app, /for \(const gesture of \["touchend", "click", "keydown"\]\) document\.addEventListener\(gesture, \(\) => unlockChime\(\)/);
  const shown = app.slice(app.indexOf('msg.type === "announce"'));
  assert.ok(shown.indexOf("chime(msg.id)") >= 0 && shown.indexOf("chime(msg.id)") < shown.indexOf('say("notice"'));
  const phone = readFileSync(fileURLToPath(new URL("../src/phone.ts", import.meta.url)), "utf8");
  for (const file of ["chime", "turns", "link"]) assert.match(phone, new RegExp(`"/${file}\\.js": \\{ file: "${file}\\.js"`));
});
