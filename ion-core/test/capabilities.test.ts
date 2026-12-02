import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { describeSkills } = await import("../src/skills.js");
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns } = await import("../eval/rules.js");

test("installed skills are named with what they're for (f29)", () => {
  const dir = mkdtempSync(join(tmpdir(), "ion-skills-"));
  mkdirSync(join(dir, "linkedin-check"));
  writeFileSync(join(dir, "linkedin-check", "SKILL.md"), "---\nname: linkedin-check\ndescription: Check the user's LinkedIn in Chrome. Use when asked.\n---\nbody");
  mkdirSync(join(dir, "bare"));
  writeFileSync(join(dir, "bare", "SKILL.md"), "no frontmatter");
  mkdirSync(join(dir, "not-a-skill"));
  assert.equal(describeSkills(dir), "Skills installed (how-tos your tasks follow): bare; linkedin-check (Check the user's LinkedIn in Chrome).");
  assert.equal(describeSkills(join(dir, "missing")), "");
});

test("Ion answers 'what can you do' from its prompt, naming real services and skills", () => {
  assert.match(INSTRUCTIONS, /When asked what you can do, which connectors, services or skills you have/);
  assert.match(INSTRUCTIONS, /Don't call lookup or start a task for it/);
});

test("eval flags a lookup for 'what can you do', but not a direct answer or an unrelated question", () => {
  const rules = (text: string, output: Parameters<typeof checkTurns>[0][number]["output"]) => checkTurns([{ input: { kind: "user", text }, output }]).map((i) => i.rule);
  const lookup = [{ type: "tool" as const, name: "lookup", args: "{}" }];
  assert.deepEqual(rules("What can you do?", lookup), ["capabilities_looked_up"]);
  assert.deepEqual(rules("Which connectors do you have?", lookup), ["capabilities_looked_up"]);
  assert.deepEqual(rules("What can you do?", [{ type: "say", text: "I can read your Gmail and Slack, and check LinkedIn." }]), []);
  assert.ok(!rules("What can you do about the login bug?", lookup).includes("capabilities_looked_up"));
});

test("after a restart, the last known services are used, and an unknown list never means 'not connected' (2 Dec)", async () => {
  const { writeFileSync: write } = await import("node:fs");
  const { describeServices, setServicesForTest } = await import("../src/services.js");
  setServicesForTest([]);
  assert.match(describeServices(), /hasn't loaded yet. Don't tell the user a service is missing/);
  // A fresh module load reads the cached list written by the last refresh.
  write(join(process.env.ION_HOME!, "services.json"), JSON.stringify([{ name: "Slack", about: "Slack messages", connected: true }]));
  const fresh = await import(`../src/services.js?reload=${Date.now()}`);
  assert.match(fresh.describeServices(), /Connected services.*Slack/);
});

test("Ion believes the user when they say a connector is already connected", () => {
  assert.match(INSTRUCTIONS, /If the user says it's already connected, believe them/);
  const rules = (text: string, output: Parameters<typeof checkTurns>[0][number]["output"]) => checkTurns([{ input: { kind: "user", text }, output }]).map((i) => i.rule);
  // The real exchange from 2 Dec.
  assert.ok(rules("The connection is active. You just need to trigger a task.", [{ type: "say", text: "I'll check for new messages as soon as the system registers the connection." }]).includes("connected_service_refused"));
  assert.deepEqual(rules("I already connected it. Please fire a task for Claude to check it.", [{ type: "tool", name: "lookup", args: "{}" }]), []);
});
