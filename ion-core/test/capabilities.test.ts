import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { checkTurns } = await import("../eval/rules.js");

test("after a restart, the last known services are used, and an unknown list never means 'not connected' (2 Dec)", async () => {
  const { writeFileSync: write } = await import("node:fs");
  const { describeServices, setServicesForTest } = await import("../src/services.js");
  setServicesForTest([]);
  assert.match(describeServices(), /hasn't loaded yet/);
  // A fresh module load reads the cached list written by the last refresh.
  write(join(process.env.ION_HOME!, "services.json"), JSON.stringify([{ name: "Slack", about: "Slack messages", connected: true }]));
  const fresh = await import(`../src/services.js?reload=${Date.now()}`);
  assert.match(fresh.describeServices(), /Connected services.*Slack/);
});

test("Ion believes the user when they say a connector is already connected", () => {
  const rules = (text: string, output: Parameters<typeof checkTurns>[0][number]["output"]) => checkTurns([{ input: { kind: "user", text }, output }]).map((i) => i.rule);
  // The real exchange from 2 Dec.
  assert.ok(rules("The connection is active. You just need to trigger a task.", [{ type: "say", text: "I'll check for new messages as soon as the system registers the connection." }]).includes("connected_service_refused"));
  assert.deepEqual(rules("I already connected it. Please fire a task for Claude to check it.", [{ type: "tool", name: "lookup", args: "{}" }]), []);
});

test("the prompt names connected services and installed skills, and nothing a tool can return (2 Dec)", async () => {
  const { instructions } = await import("../src/realtime.js");
  const text = instructions(["Gmail", "Slack"], ["linkedin-check", "mac-apps"]);
  assert.match(text, /Connected services: Gmail, Slack\./);
  assert.match(text, /Installed skills: linkedin-check, mac-apps\./);
  assert.match(text, /needs a website or app/);
  assert.doesNotMatch(text, /\d{4}|o'clock|Tasks in progress|Autonomy/);
  assert.equal(instructions([], []).includes("Connected services"), false);
});
