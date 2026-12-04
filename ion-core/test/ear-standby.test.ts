import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("ion-core tells the ear to stand by while the phone page is open, and again whenever the ear connects", () => {
  const server = read("../src/server.ts");
  const onActive = server.slice(server.indexOf("phone.onActiveChange = "), server.indexOf("};", server.indexOf("phone.onActiveChange = ")));
  assert.match(onActive, /sendToEar\(\{ type: "standby", on: active \}\)/);
  const connect = server.slice(server.indexOf('log("ear.connected")'), server.indexOf('ws.on("message"'));
  assert.match(connect, /if \(phone\) sendToEar\(\{ type: "standby", on: phone\.active \}\)/);
});

test("standing by, the ear lets go of the mic, opens no window, makes no sound, and still reports the AirPods", () => {
  const ear = read("../../ion-ear/Sources/IonEar/AppController.swift");
  assert.match(ear, /case "standby":\s+setStandby\(msg\["on"\] as\? Bool \?\? false\)/);
  const set = ear.slice(ear.indexOf("private func setStandby"), ear.indexOf("private func reportVoiceState"));
  assert.match(set, /if on \{[^}]*stopListening\(reason: "phone"\)/);
  assert.match(set, /if headset != nil && !paused \{ startListening\(\) \}/);
  assert.match(ear, /guard !paused, !standingBy, headset != nil/);
  const headset = ear.slice(ear.indexOf("private func headsetChanged"), ear.indexOf("private func startListening"));
  const standby = headset.slice(headset.indexOf("if standingBy {"), headset.indexOf("return", headset.indexOf("if standingBy {")));
  assert.match(standby, /core\.send\(\["type": "headset"/);
  assert.doesNotMatch(standby, /Earcon|startListening|makeDefault/);
  assert.match(ear, /\} else if !paused && !standingBy \{\s+wake\.start\(\)/);
});
