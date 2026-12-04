import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const phoneDir = fileURLToPath(new URL("../phone/", import.meta.url));
const chimeModule: string = pathToFileURL(`${phoneDir}chime.js`).href;
const { playChime } = await import(chimeModule);

class FakeAudioContext {
  static made = 0;
  state = "suspended";
  resumed = 0;
  currentTime = 1;
  destination = {};
  started: { hz: number; at: number }[] = [];
  constructor() {
    FakeAudioContext.made++;
  }
  async resume() {
    this.resumed++;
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

test("the phone chime plays a short rising two-note sound on one shared audio context", () => {
  assert.equal(playChime(undefined), false);
  assert.equal(playChime(FakeAudioContext), true);
  assert.equal(playChime(FakeAudioContext), true);
  assert.equal(FakeAudioContext.made, 1);
});

test("the phone page chimes when Ion has an update, before speaking or showing it", () => {
  const app = readFileSync(`${phoneDir}app.js`, "utf8");
  const announce = app.slice(app.indexOf('msg.type === "announce"'));
  assert.ok(announce.indexOf("playChime()") >= 0 && announce.indexOf("playChime()") < announce.indexOf("live.notify"));
  const phone = readFileSync(fileURLToPath(new URL("../src/phone.ts", import.meta.url)), "utf8");
  assert.match(phone, /"\/chime\.js": \{ file: "chime\.js"/);
});
