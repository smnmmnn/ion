import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PAGE_EVENTS } from "../src/phone.js";

const phoneDir = fileURLToPath(new URL("../phone/", import.meta.url));
const { AwayGuard, CALL_ENDED_AWAY, CONVERSATION_ENDED_AWAY, wantsTalk, withoutTalk } = await import(pathToFileURL(`${phoneDir}away.js`).href);

test("a Talk link asks to start talking, with or without the pairing code", () => {
  assert.equal(wantsTalk("#talk"), true);
  assert.equal(wantsTalk("#pair=0123456789abcdef0123&talk"), true);
  assert.equal(wantsTalk("#talk&pair=0123456789abcdef0123"), true);
  assert.equal(wantsTalk("#pair=0123456789abcdef0123"), false);
  assert.equal(wantsTalk("#talkative"), false);
  assert.equal(wantsTalk(""), false);
});

test("starting Talk from a link takes the request out of the address, so a reload doesn't start another call", () => {
  assert.equal(withoutTalk("#pair=abc&talk"), "#pair=abc");
  assert.equal(withoutTalk("#talk"), "");
  assert.equal(withoutTalk("#talk&pair=abc"), "#pair=abc");
});

test("the pairing code is still read from a Talk link", () => {
  const app = readFileSync(`${phoneDir}app.js`, "utf8");
  const pattern = new RegExp(app.match(/location\.hash\.match\(\/(.+?)\/i\)/)![1], "i");
  assert.equal("#pair=0123456789abcdef0123&talk".match(pattern)?.[1], "0123456789abcdef0123");
});

test("leaving Ion during a call ends it, and says why once you're back", () => {
  const away = new AwayGuard();
  assert.equal(away.left({ withMic: true, stopping: false }), true);
  assert.equal(away.back(), CALL_ENDED_AWAY);
  assert.equal(away.back(), undefined, "said once, not on every return");
});

test("leaving during a typed conversation says it was the conversation, not a call", () => {
  const away = new AwayGuard();
  away.left({ withMic: false, stopping: false });
  assert.equal(away.back(), CONVERSATION_ENDED_AWAY);
});

test("leaving with no call, or one already ending, says nothing when you're back", () => {
  const away = new AwayGuard();
  assert.equal(away.left(undefined), false);
  assert.equal(away.left({ withMic: true, stopping: true }), false);
  assert.equal(away.back(), undefined);
});

test("the explanation names the limit and what to do", () => {
  assert.match(CALL_ENDED_AWAY, /locked/);
  assert.match(CALL_ENDED_AWAY, /Tap Talk/);
});

test("the page ends the call and lets go of the Mac when it's hidden, and the Mac logs why", () => {
  const app = readFileSync(`${phoneDir}app.js`, "utf8");
  assert.match(app, /visibilityState === "hidden"\) return leftIon\(\)/);
  assert.match(app, /addEventListener\("pagehide", leftIon\)/);
  assert.match(app, /keepalive: true/, "the call's end must reach the Mac as iOS suspends the page");
  assert.ok(PAGE_EVENTS.has("call_backgrounded"));
});
