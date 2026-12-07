import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { handoff, isArrival, routeFor, whereIonIs } from "../src/where.js";

const { whereText } = await import(pathToFileURL(fileURLToPath(new URL("../phone/where.js", import.meta.url))).href);

test("Ion is on the Mac when its AirPods are on it, else on the phone during a call there, else nowhere", () => {
  assert.equal(whereIonIs({ phoneInCall: true, macHeadset: true, earConnected: true }), "mac", "the phone is only a relay for when the Mac can't be reached");
  assert.equal(whereIonIs({ phoneInCall: true, macHeadset: false, earConnected: true }), "phone");
  assert.equal(whereIonIs({ phoneInCall: true, macHeadset: true, earConnected: false }), "phone");
  assert.equal(whereIonIs({ phoneInCall: false, macHeadset: true, earConnected: true }), "mac");
  assert.equal(whereIonIs({ phoneInCall: false, macHeadset: true, earConnected: false }), "nowhere");
  assert.equal(whereIonIs({ phoneInCall: false, macHeadset: false, earConnected: true }), "nowhere", "an open phone page without a call isn't work mode");
});

test("updates go where Ion is and wait in the queue when it's nowhere; conversation messages follow the conversation", () => {
  assert.equal(routeFor("announce", "mac"), "mac");
  assert.equal(routeFor("announce", "phone"), "phone");
  assert.equal(routeFor("announce", "nowhere"), "queue");
  assert.equal(routeFor("end_conversation", "nowhere"), "mac", "a talk-shortcut conversation on the Mac has no AirPods");
  assert.equal(routeFor("end_conversation", "phone"), "phone");
});

test("the Mac stands by only while Ion is on the phone, and AirPods reaching the Mac end the phone call", () => {
  assert.deepEqual(handoff("nowhere", "phone"), { standby: true, endPhoneCall: false });
  assert.deepEqual(handoff("mac", "phone"), { standby: true, endPhoneCall: false });
  assert.deepEqual(handoff("phone", "mac"), { standby: false, endPhoneCall: true });
  assert.deepEqual(handoff("phone", "nowhere"), { standby: false, endPhoneCall: false });
  assert.deepEqual(handoff("nowhere", "mac"), { standby: false, endPhoneCall: false });
});

test("only coming from nowhere is an arrival that gets the catch-up briefing", () => {
  assert.ok(isArrival("nowhere", "mac"));
  assert.ok(isArrival("nowhere", "phone"));
  assert.ok(!isArrival("mac", "phone"), "taking the AirPods to the phone mid-work isn't coming back");
  assert.ok(!isArrival("phone", "mac"));
  assert.ok(!isArrival("mac", "nowhere"));
});

test("ion-core routes every update through one record of where Ion is, and briefs on arrival", () => {
  const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const relocate = server.slice(server.indexOf("function relocate()"), server.indexOf("function deliver("));
  assert.match(relocate, /attention\.headsetOn = next !== "nowhere";/);
  assert.match(relocate, /if \(isArrival\(from, next\) && process\.uptime\(\) > 15\) attention\.welcomeBack\(lastHeard\(\)\);/);
  const onCall = server.slice(server.indexOf("phone.onCallChange = "), server.indexOf("};", server.indexOf("phone.onCallChange = ")));
  assert.match(onCall, /relocate\(\);/);
  assert.doesNotMatch(onCall, /standby/, "stand-by follows where Ion is, not whether the phone has a call");
  assert.match(relocate, /const move = handoff\(from, next\);/);
  assert.match(relocate, /sendToEar\(\{ type: "standby", on: move\.standby \}\);/);
  assert.match(relocate, /if \(move\.endPhoneCall\) phone\?\.send\(\{ type: "end_conversation" \}\);/);
  assert.doesNotMatch(server, /phone\?\.active/, "an open page no longer decides where updates go");
  assert.doesNotMatch(server, /attention\.headset\(/);
});

test("the phone page says where Ion is, and how many updates wait while it's nowhere", () => {
  assert.equal(whereText({ where: "phone" }), "Ion is on this phone.");
  assert.match(whereText({ where: "mac" }), /on your Mac/);
  assert.equal(whereText({ where: "nowhere", waiting: 3 }), "3 updates waiting for you. Tap Talk to hear them.");
  assert.equal(whereText({ where: "nowhere", waiting: 0 }), "");
  assert.match(whereText({ where: "mac", airpodsOnMac: true }), /AirPods are on your Mac: say "Hey Ion" there/);
  assert.equal(whereText({ where: "phone", airpodsOnMac: true }), "Ion is on this phone.");
});
