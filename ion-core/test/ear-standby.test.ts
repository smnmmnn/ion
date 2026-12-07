import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("ion-core tells the ear to stand by while Ion is on the phone, again whenever the ear connects, and never greets on AirPods in", () => {
  const server = read("../src/server.ts");
  const onCall = server.slice(server.indexOf("phone.onCallChange = "), server.indexOf("};", server.indexOf("phone.onCallChange = ")));
  assert.match(onCall, /relocate\(\);/);
  const relocate = server.slice(server.indexOf("function relocate()"), server.indexOf("function deliver("));
  assert.match(relocate, /sendToEar\(\{ type: "standby", on: move\.standby \}\);/);
  const onActive = server.slice(server.indexOf("phone.onActiveChange = "), server.indexOf("};", server.indexOf("phone.onActiveChange = ")));
  assert.doesNotMatch(onActive, /standby/);
  const connect = server.slice(server.indexOf('log("ear.connected")'), server.indexOf('ws.on("message"'));
  assert.match(connect, /if \(phone\) sendToEar\(\{ type: "standby", on: where === "phone" \}\)/);
  assert.doesNotMatch(server, /Greet them|put their AirPods in/);
});

test("the Mac ear isn't sent an update while another app has its mic, or in the first seconds after the AirPods connect", () => {
  const server = read("../src/server.ts");
  assert.match(server, /return macMicTakenBy\.length === 0 && now >= earSettlesAt;/);
  assert.match(server, /if \(route === "mac"\) return msg\.type === "announce" && !earCanSpeak\(\) \? false : sendToEar\(msg\);/);
  assert.match(server, /if \(fresh\) earSettlesAt = Date\.now\(\) \+ HEADSET_SETTLE_MS;/);
  assert.match(server, /case "mic_taken":\s+macMicTakenBy = msg\.taken/);
});

test("standing by, or while another app has the mic, the ear lets go of the mic, opens no window, makes no sound, and still reports the AirPods", () => {
  const ear = read("../../ion-ear/Sources/IonEar/AppController.swift");
  assert.match(ear, /case "standby":\s+setStandby\(msg\["on"\] as\? Bool \?\? false\)/);
  assert.match(ear, /private var mayListen: Bool \{ headset != nil && !paused && !standingBy && micTakenBy\.isEmpty \}/);
  const set = ear.slice(ear.indexOf("private func setStandby"), ear.indexOf("private func reportVoiceState"));
  assert.match(set, /refreshListening\(reason: "phone"\)/);
  const seen = ear.slice(ear.indexOf("private func micUsersSeen"), ear.indexOf("private func startListening"));
  assert.match(seen, /core\.send\(\["type": "mic_taken"/);
  assert.match(seen, /refreshListening\(reason: "mic in use"\)/);
  assert.match(ear, /guard !paused, !standingBy, micTakenBy\.isEmpty, headset != nil/);
  const headset = ear.slice(ear.indexOf("private func headsetChanged"), ear.indexOf("private func refreshListening"));
  assert.match(headset, /core\.send\(\["type": "headset", "connected": true/);
  assert.doesNotMatch(headset, /Earcon|startListening\(\)/);
  assert.match(ear, /\} else if mayListen \{\s+wake\.start\(\)/);
});
