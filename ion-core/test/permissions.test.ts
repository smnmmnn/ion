import assert from "node:assert/strict";
import { test } from "node:test";
import { allProbes, probes, report, runProbes } from "../src/permissions.js";

test("permission probes only read, and cover the apps workers script", () => {
  const list = probes();
  for (const app of ["Notes", "Calendar", "Mail", "Messages", "Finder", "System Events"]) {
    assert.ok(list.some((p) => p.what === `control ${app}`), app);
  }
  for (const p of list) assert.match(p.script, /to count (windows|processes)$/);
});

test("probes run one by one and a denial says where to allow it", async () => {
  const ran: string[] = [];
  const results = await runProbes(probes(["Notes", "Mail", "Music"]), async (s) => {
    ran.push(s);
    if (s.includes("Mail")) throw new Error("Not authorized to send Apple events to Mail. (-1743)");
    if (s.includes("Music")) throw new Error("Application isn't running");
  });
  assert.equal(ran.length, 3);
  const text = report(results);
  assert.match(text, /ok +control Notes/);
  assert.match(text, /DENIED +control Mail: allow it in System Settings > Privacy & Security > Automation/);
  assert.match(text, /skipped +control Music/);
});

test("screen recording and accessibility are asked up front, and a denial names the right pane", async () => {
  const list = allProbes();
  const screen = list.find((p) => /record the screen/.test(p.what));
  const ax = list.find((p) => /accessibility/.test(p.what));
  assert.ok(screen && ax);
  assert.equal(screen.language, "JavaScript");
  assert.match(screen.script, /CGRequestScreenCaptureAccess/);
  assert.doesNotMatch(ax.script, /click|keystroke/);
  const seen: (string | undefined)[] = [];
  const results = await runProbes([screen, ax], async (_s, language) => {
    seen.push(language);
    throw new Error(language ? "Error: not authorized" : "osascript is not allowed assistive access. (-1719)");
  });
  assert.deepEqual(seen, ["JavaScript", undefined]);
  const text = report(results);
  assert.match(text, /DENIED +record the screen.*Privacy & Security > Screen Recording/);
  assert.match(text, /DENIED +use accessibility.*Privacy & Security > Accessibility/);
});
