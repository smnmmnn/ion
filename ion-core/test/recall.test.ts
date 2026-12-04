import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "ion-test-"));
const claude = mkdtempSync(join(tmpdir(), "claude-test-"));
process.env.ION_HOME = home;
process.env.CLAUDE_CONFIG_DIR = claude;
process.env.ION_TIMEZONE = "Europe/Berlin";

const line = (t: string, event: string, data: Record<string, unknown>) => JSON.stringify({ t, event, ...data }) + "\n";
mkdirSync(join(home, "sessions"), { recursive: true });
writeFileSync(
  join(home, "sessions", "2026-12-02T09-50-00-abcd.jsonl"),
  line("2026-12-02T09:50:00Z", "session.meta", {}) +
    line("2026-12-02T09:51:00Z", "said.user", { text: "Let's prep the meeting with Alexander." }) +
    line("2026-12-02T09:51:05Z", "said.assistant", { text: "On it." }) +
    line("2026-12-02T09:52:00Z", "said.user", { text: "I was introduced through Magnus from People Ventures." }) +
    line("2026-12-02T09:52:03Z", "said.assistant", { text: "Noted, Magnus at People Ventures." }) +
    line("2026-12-02T09:52:04Z", "ear.turn_latency", { ms: 900 }),
);
writeFileSync(
  join(home, "sessions", "2026-11-28T10-00-00-efgh.jsonl"),
  line("2026-11-28T10:00:00Z", "said.user", { text: "My sister's name is Ana, spelled A N A." }) + line("2026-11-28T10:00:02Z", "said.assistant", { text: "Ana, your sister. Got it." }),
);
writeFileSync(
  join(home, "tasks.json"),
  JSON.stringify([{ id: "t7", title: "Tailscale setup", instructions: "Set up Tailscale Serve for the phone page", summary: "Tailscale Serve is on; the phone page is at the ts.net address.", status: "done", createdAt: "2026-12-01T08:00:00Z" }]),
);
writeFileSync(
  join(claude, "history.jsonl"),
  [
    { display: "deploy finn to render with postgres", timestamp: Date.parse("2026-04-04T13:00:00Z"), project: "/Users/me/Dev/finn", sessionId: "s1" },
    { display: "postgresql://finn_user:aGVqMhEZJzUtXNCA3upuIxxSn0Dfbmxc@dpg-d78gnilactks73chuoc0-a/finn_db", timestamp: Date.parse("2026-04-04T13:01:00Z"), project: "/Users/me/Dev/finn", sessionId: "s1" },
    { display: "/init", timestamp: Date.parse("2026-04-04T13:02:00Z"), project: "/Users/me/Dev/finn", sessionId: "s1" },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n") + "\n",
);
mkdirSync(join(claude, "projects", "-Users-me-Dev-ion", "memory"), { recursive: true });
writeFileSync(
  join(claude, "projects", "-Users-me-Dev-ion", "memory", "airpods.md"),
  "---\nname: airpods\ndescription: AirPods in means work, out means work stops\n---\n\nThe queue holds everything until they are back.\n",
);
utimesSync(join(claude, "projects", "-Users-me-Dev-ion", "memory", "airpods.md"), new Date("2026-11-30T09:00:00Z"), new Date("2026-11-30T09:00:00Z"));

const { RecallIndex, terms, scrubSecrets } = await import("../src/recall.js");
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { ToolHandler } = await import("../src/tools.js");
const { LOOKUP_PROMPT } = await import("../src/lookup.js");
const { settings } = await import("../src/settings.js");

const now = Date.parse("2026-12-04T12:00:00Z");
const index = () => new RecallIndex(home, claude);

test("terms drop filler and fold accents and plurals", () => {
  assert.deepEqual(terms("What did I say about the Cafés?"), ["cafe"]);
});

test("recall finds what the user said, with the turns around it and when", () => {
  const r = index().search("What did I say about Magnus?", { now });
  assert.equal(r.hits >= 1, true);
  const first = r.text.split("\n\n")[0];
  assert.match(first, /^Wed 2 Dec, 10:52, talking with Ion:/);
  assert.match(first, /you: I was introduced through Magnus from People Ventures\./);
  assert.match(first, /Ion: On it\./);
  assert.doesNotMatch(r.text, /turn_latency|900/);
});

test("recall reads tasks, Claude memory and Claude Code prompts", () => {
  const i = index();
  assert.match(i.search("Is Tailscale set up for the phone?", { now }).text, /Ion task "Tailscale setup": Tailscale Serve is on/);
  assert.match(i.search("What's my AirPods rule?", { now }).text, /Claude memory, Dev-ion \(airpods\.md\).*AirPods in means work/);
  assert.match(i.search("Where did I deploy finn?", { now }).text, /Sat 4 Apr, 15:00, in Claude Code \(finn\):\n {2}you: deploy finn to render/);
});

test("secrets the user once pasted never come back out", () => {
  const r = index().search("finn postgres", { now });
  assert.doesNotMatch(r.text, /aGVqMhEZ|finn_user/);
  assert.match(r.text, /postgresql:\/\/\[secret\]@/);
  assert.equal(scrubSecrets('Authorization: Bearer rnd_2YN5WqlpnSvRkv4kdJlPZLsVGzVl'), "Authorization: Bearer [secret]");
  assert.equal(scrubSecrets("the token expired and the password reset broke"), "the token expired and the password reset broke");
});

test("dates narrow the search", () => {
  const i = index();
  assert.doesNotMatch(i.search("Ana sister", { now, since: "2026-12-01" }).text, /Ana/);
  assert.match(i.search("Ana sister", { now, until: "2026-11-28" }).text, /^Sat 28 Nov, 11:00, talking with Ion:\n {2}you: My sister's name is Ana/);
});

test("a date range also lists the Ion tasks from that time, even when no word matches", () => {
  const r = index().search("What did we work on?", { now, since: "2026-12-01", until: "2026-12-01" });
  assert.match(r.text, /Ion tasks started in that time:\n {2}Tue 1 Dec, 09:00: "Tailscale setup": Tailscale Serve is on/);
  assert.doesNotMatch(index().search("What did we work on?", { now }).text, /Ion tasks started/);
});

test("the question being asked right now isn't its own answer", () => {
  const i = index();
  const asked = new Date(now - 10_000).toISOString();
  appendFileSync(join(home, "sessions", "2026-12-02T09-50-00-abcd.jsonl"), line(asked, "said.user", { text: "What do you know about Zanzibar?" }));
  i.refresh(true);
  assert.equal(i.search("Zanzibar", { now }).hits, 0);
  assert.equal(i.search("Zanzibar", { now: now + 120_000 }).hits, 1);
});

test("new lines and changed tasks are picked up without rebuilding", () => {
  const i = index();
  i.refresh(true);
  const before = i.size;
  appendFileSync(join(home, "sessions", "2026-11-28T10-00-00-efgh.jsonl"), line("2026-11-28T10:01:00Z", "said.user", { text: "The café was called Oslo Kaffebar." }));
  writeFileSync(join(home, "tasks.json"), JSON.stringify([{ id: "t8", title: "Lisbon trip", summary: "Hotel picked in Alfama.", createdAt: "2026-12-03T08:00:00Z" }]));
  i.refresh(true);
  assert.equal(i.size, before + 1);
  assert.match(i.search("café name", { now }).text, /Oslo Kaffebar/);
  assert.equal(i.search("Tailscale", { now }).hits, 0);
  assert.match(i.search("Lisbon hotel", { now }).text, /Alfama/);
});

type Options = { disallowedTools?: string[]; extraArgs?: Record<string, unknown>; maxBudgetUsd?: number; mcpServers?: Record<string, unknown> };

function fakeWorkers() {
  const store = new TaskStore();
  const started: { prompt: string; options: Options }[] = [];
  const startQuery = ((req: { prompt: string; options: Options }) => {
    started.push(req);
    return (async function* () {})();
  }) as unknown as ConstructorParameters<typeof Workers>[3];
  const workers = new Workers(store, new Attention(), Date.now, startQuery);
  return { store, workers, started, tools: new ToolHandler(store, workers, new Attention()) };
}

test("the recall tool answers at once from the record", async () => {
  const { started, tools } = fakeWorkers();
  const r = (await tools.handle("recall", JSON.stringify({ question: "Who introduced me to Alexander?" }))) as { passages?: string; note?: string };
  assert.match(r.passages ?? "", /Magnus from People Ventures/);
  assert.match(r.note ?? "", /deep true/);
  assert.equal(started.length, 0);
});

test("recall goes deep, as a read-only task with a budget and the record search, when asked or when nothing matches", async () => {
  for (const args of [{ question: "Who introduced me to Alexander? Quick recall found only the meeting prep.", deep: true }, { question: "What did I decide about the Quokka project?" }]) {
    const { store, started, tools } = fakeWorkers();
    const r = (await tools.handle("recall", JSON.stringify(args))) as { task_id: string };
    const task = store.get(r.task_id)!;
    assert.equal(task.readOnly, true);
    assert.equal(task.budgetUsd, 2);
    assert.match(task.instructions, /Only read/);
    assert.match(task.instructions, /search_record/);
    const { options } = started[0];
    assert.deepEqual(options.disallowedTools, ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
    assert.equal(options.extraArgs, undefined);
    assert.ok(options.mcpServers?.record);
  }
});

test("lookup searches the record first, and knows where the Claude memory and history are", () => {
  assert.match(LOOKUP_PROMPT, /call search_record first/);
  assert.ok(LOOKUP_PROMPT.includes(`${claude}/projects/*/memory/*.md`));
  assert.ok(LOOKUP_PROMPT.includes(`${claude}/history.jsonl`));
  assert.ok(LOOKUP_PROMPT.includes(`${claude}/projects/<folder>/<sessionId>.jsonl`));
  assert.match(LOOKUP_PROMPT, /say so plainly in your last sentence/);
});

test("a read-only task may read and search but never change, send or run anything, even in autonomous mode", async () => {
  settings.set({ autonomy: "autonomous" });
  const { store, workers } = fakeWorkers();
  const task = store.create({ title: "recall: pitch", instructions: "", cwd: "/tmp", readOnly: true });
  const canUseTool = (workers as unknown as { canUseTool(t: unknown): (n: string, i: unknown, o: unknown) => Promise<{ behavior: string }> }).canUseTool(task);
  const signal = new AbortController().signal;
  for (const tool of ["Read", "Grep", "Glob", "mcp__record__search_record", "mcp__claude_ai_Gmail__search_threads"]) {
    assert.equal((await canUseTool(tool, { file_path: "/tmp/x", pattern: "x" }, { signal })).behavior, "allow", tool);
  }
  for (const tool of ["Bash", "Write", "Edit", "Agent", "mcp__claude_ai_Gmail__send_message"]) {
    assert.equal((await canUseTool(tool, { command: "ls", file_path: "/tmp/x" }, { signal })).behavior, "deny", tool);
  }
  assert.equal(workers.pendingDecisions().length, 0);
  settings.set({ autonomy: "balanced" });
});
