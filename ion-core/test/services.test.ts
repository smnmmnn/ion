import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { parseServices, describeServices, setServicesForTest } = await import("../src/services.js");
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns } = await import("../eval/rules.js");

const LIST = `Checking MCP server health…

claude.ai Gmail: https://gmail.mcp.claude.com/mcp - ✔ Connected
claude.ai Slack: https://mcp.slack.com/mcp - ✔ Connected
claude.ai Notion: https://mcp.notion.com/mcp - ! Needs authentication`;

test("a Slack connector is recognised and described", () => {
  const found = parseServices(LIST);
  assert.deepEqual(found.map((s) => [s.name, s.connected]), [["Gmail", true], ["Slack", true], ["Notion", false]]);
  setServicesForTest(found);
  assert.match(describeServices(), /Slack \(Slack messages, channels and DMs\)/);
  assert.match(describeServices(), /not signed in.*Notion/);
});

test("Ion knows how a missing connector gets added", () => {
  assert.match(INSTRUCTIONS, /add or connect a service.*claude\.ai under Settings, Connectors/);
});

test("eval flags a task started to add a connector, but not naming connectors when asked", () => {
  const rules = (turns: Parameters<typeof checkTurns>[0]) => checkTurns(turns).map((i) => i.rule);
  const ask = { kind: "user" as const, text: "Can you add a Slack connector?" };
  assert.deepEqual(rules([{ input: ask, output: [{ type: "tool", name: "dispatch_task", args: "{}" }] }]), ["connector_dispatched"]);
  assert.deepEqual(rules([{ input: ask, output: [{ type: "say", text: "You can add Slack at claude.ai under Settings, Connectors, and I'll pick it up." }] }]), []);
});
