import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { isClaudeSession, outsideSessions, parseCwds, parsePs, spokenAge } = await import("../src/sessions.js");
const { realtimeTools } = await import("../src/tools.js");
const { INSTRUCTIONS } = await import("../src/realtime.js");

const APP = "/Users/me/Library/Application Support/Claude/claude-code/2.1.331/abc/claude.app/Contents/MacOS/claude";
const PS = [
  ` 3667     1 06-12:14:31 /Users/me/.local/share/claude/versions/2.1.114 --chrome-native-host`,
  ` 8977     1 03-17:13:14 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- ${APP} --output-format stream-json`,
  ` 8978  8977 03-17:13:14 ${APP} --output-format stream-json --verbose --input-format stream-json`,
  `12348     1 03-19:23:50 /Applications/Claude.app/Contents/Frameworks/Claude Helper (Renderer).app/Contents/MacOS/Claude Helper (Renderer) --type=renderer`,
  `13038   500    01:02:03 /bin/zsh -c source /Users/me/.claude/shell-snapshots/snap.sh && claude --version`,
  `20001   600       14:05 /Users/me/.local/share/claude/versions/2.1.331 --resume`,
  `20002   601       00:40 claude`,
  `30000   999       05:00 /Users/me/.local/share/claude/versions/2.1.331 --output-format stream-json`,
].join("\n");

test("only real Claude Code sessions count, not helpers, shells or the Chrome bridge", () => {
  const pids = parsePs(PS).filter((p) => isClaudeSession(p.args)).map((p) => p.pid);
  assert.deepEqual(pids, [8978, 20001, 20002, 30000]);
});

test("Ion's own workers are left out, the rest report folder, place and age", () => {
  const cwds = parseCwds("p20001\nfcwd\nn/Users/me/Dev/site\np8978\nfcwd\nn/Users/me/Dev/ion\n");
  const found = outsideSessions(parsePs(PS), cwds, 999);
  assert.deepEqual(found, [
    { pid: 8978, where: "claude app", folder: "/Users/me/Dev/ion", project: "ion", running_for: "3 days" },
    { pid: 20001, where: "terminal", folder: "/Users/me/Dev/site", project: "site", running_for: "14 minutes" },
    { pid: 20002, where: "terminal", running_for: "under a minute" },
  ]);
});

test("ages read well aloud", () => {
  assert.equal(spokenAge("01:02:03"), "1 hour");
  assert.equal(spokenAge("1-00:00:00"), "1 day");
  assert.equal(spokenAge("02:00"), "2 minutes");
});

test("the voice model knows it can report outside sessions", () => {
  assert.ok(realtimeTools.some((t) => t.name === "list_outside_sessions"));
  assert.match(INSTRUCTIONS, /list_outside_sessions/);
});
