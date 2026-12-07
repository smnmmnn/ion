import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns } = await import("../eval/rules.js");

test("Ion knows tasks can use the Mac's installed apps, not only the browser", () => {
  assert.match(INSTRUCTIONS, /Tasks can also use the apps installed on the Mac/);
  assert.match(INSTRUCTIONS, /don't say you can only use the browser/);
  assert.doesNotMatch(INSTRUCTIONS, /click around in desktop apps/);
});

test("workers get a skill for using Mac apps", () => {
  const skill = fileURLToPath(new URL("../../skills/mac-apps/SKILL.md", import.meta.url));
  assert.ok(existsSync(skill));
  const text = readFileSync(skill, "utf8");
  assert.match(text, /^---\nname: mac-apps\ndescription: .+\n---/);
  assert.match(text, /osascript/);
  assert.match(text, /acts as the user/);
});

test("the Mac apps skill reads Notes through AppleScript, not the locked database", () => {
  const skill = fileURLToPath(new URL("../../skills/mac-apps/SKILL.md", import.meta.url));
  const text = readFileSync(skill, "utf8");
  assert.match(text, /get plaintext of first note whose name is/);
  assert.match(text, /Never open the Notes database/);
});

test("installers go to a task that installs without clicking, never typing the Mac password (f37)", () => {
  assert.match(INSTRUCTIONS, /Installing a Mac app doesn't need clicking/);
  const skill = readFileSync(fileURLToPath(new URL("../../skills/mac-apps/SKILL.md", import.meta.url)), "utf8");
  assert.match(skill, /brew install --cask/);
  assert.match(skill, /hdiutil attach/);
  assert.match(skill, /administrator password .*must never type/);
  assert.match(skill, /my controls/);
});

test("tasks work in apps that are already open, not only installed ones (f66)", () => {
  assert.match(INSTRUCTIONS, /apps already open on the Mac/);
  assert.match(INSTRUCTIONS, /don't say you can't see what's open/);
  const skill = readFileSync(fileURLToPath(new URL("../../skills/mac-apps/SKILL.md", import.meta.url)), "utf8");
  assert.match(skill, /## Apps that are already open/);
  assert.match(skill, /whose frontmost is true/);
  assert.match(skill, /get selection/);
  const rules = (text: string) => checkTurns([{ input: { kind: "user", text: "What's in the email I have open?" }, output: [{ type: "say", text }] }]).map((i) => i.rule);
  assert.deepEqual(rules("Sorry, I can't see what's open on your Mac."), ["apps_refused"]);
  assert.deepEqual(rules("I'm unable to tell which apps are open."), ["apps_refused"]);
  assert.deepEqual(rules("Reading the email you have open."), []);
});

test("eval flags saying apps can't be used", () => {
  const rules = (text: string) => checkTurns([{ input: { kind: "user", text: "Use the Claude app for that" }, output: [{ type: "say", text }] }]).map((i) => i.rule);
  assert.deepEqual(rules("Sorry, I can't use desktop apps."), ["apps_refused"]);
  assert.deepEqual(rules("I can only use the browser for that."), ["apps_refused"]);
  assert.deepEqual(rules("Starting that in the Claude app."), []);
  assert.deepEqual(rules("I can't click in that app without full control switched on."), []);
});

test("Ion knows tasks can't click in apps, and the current computer-use mode (2 Dec)", async () => {
  const { INSTRUCTIONS, sessionUpdate } = await import("../src/realtime.js");
  const { TaskStore } = await import("../src/store.js");
  const { Workers } = await import("../src/workers.js");
  const { Attention } = await import("../src/attention.js");
  assert.match(INSTRUCTIONS, /Tasks can't click around in an app's window/);
  assert.match(INSTRUCTIONS, /menus and keyboard shortcuts/);
  const store = new TaskStore();
  const s = sessionUpdate(store, new Workers(store, new Attention())).session as { instructions: string };
  assert.match(s.instructions, /Computer use on screen: (look-only|full control|off)\./);
});
