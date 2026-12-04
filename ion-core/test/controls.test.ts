import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { CARRY_ON, Controls, screenCommand, screenSessions, terminalLaunch } = await import("../src/controls.js");
const { parsePs } = await import("../src/sessions.js");
const { realtimeTools, ToolHandler } = await import("../src/tools.js");
const { INSTRUCTIONS } = await import("../src/realtime.js");

const SID = "3f2a9c1e-1111-4222-8333-444455556666";
const { onScreenSettings } = await import("../src/computer-use.js");
const RULES = `'${JSON.stringify(onScreenSettings("look")).replace(/'/g, `'\\''`)}'`;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

type Call = { prompt: string; options: { resume?: string; abortController: AbortController } };

function fakeSdk() {
  const calls: Call[] = [];
  const finishers: (() => void)[] = [];
  const query = ((args: Call) => {
    calls.push(args);
    return (async function* () {
      yield { type: "system", subtype: "init", session_id: SID };
      const finished = await new Promise<boolean>((resolve, reject) => {
        finishers.push(() => resolve(true));
        args.options.abortController.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
      if (finished) yield { type: "result", subtype: "success", result: "All done.\nSPOKEN SUMMARY: Fixed it.", total_cost_usd: 0.01 };
    })();
  }) as never;
  return { query, calls, finishLatest: () => finishers.at(-1)!() };
}

function fakeScreen() {
  let clock = Date.now();
  const open = new Map<string, number[]>();
  const log: string[] = [];
  return {
    open,
    log,
    advance: (ms: number) => (clock += ms),
    deps: {
      find: async (ids: string[]) => new Map(ids.filter((id) => open.has(id)).map((id) => [id, open.get(id)!])),
      open: async (cmd: string) => void log.push(`open ${cmd}`),
      close: (pid: number, force: boolean) => {
        log.push(`close ${pid}${force ? " force" : ""}`);
        for (const [id, pids] of open) if (pids.includes(pid)) open.delete(id);
      },
      alive: (pid: number) => [...open.values()].some((p) => p.includes(pid)),
      now: () => clock,
      sleep: async () => {},
    },
  };
}

function setup() {
  rmSync(join(process.env.ION_HOME!, "tasks.json"), { force: true });
  const store = new TaskStore();
  const attention = new Attention();
  const sdk = fakeSdk();
  const workers = new Workers(store, attention, Date.now, sdk.query);
  const screen = fakeScreen();
  const controls = new Controls(store, workers, attention, screen.deps);
  const tools = new ToolHandler(store, workers, attention, () => {}, undefined, controls);
  const run = async (name: string, args: object = {}) => (await tools.handle(name, JSON.stringify(args))) as Record<string, unknown>;
  const dispatch = async (title: string) => {
    const id = String((await run("dispatch_task", { title, instructions: title })).task_id);
    await settle();
    return { id, task: () => store.get(id)! };
  };
  return { store, attention, sdk, workers, screen, controls, run, dispatch };
}

test("the screen opens the task's own session, never a copy", () => {
  assert.equal(screenCommand({ cwd: "/Users/me/Dev/ion", sessionId: SID }), `cd '/Users/me/Dev/ion' && claude --settings ${RULES} --resume ${SID}`);
  assert.equal(screenCommand({ cwd: "/tmp/it's", sessionId: SID }), `cd '/tmp/it'\\''s' && claude --settings ${RULES} --resume ${SID}`);
  assert.equal(screenCommand({ cwd: "/tmp", sessionId: SID }, "Carry on, I'm watching"), `cd '/tmp' && claude --settings ${RULES} --resume ${SID} 'Carry on, I'\\''m watching'`);
  assert.equal(screenCommand({ cwd: "/tmp" }), undefined);
  assert.equal(screenCommand({ cwd: "/tmp", sessionId: "x; rm -rf ~" }), undefined);
});

test("my controls opens in the user's own terminal app", () => {
  const cmd = `cd '/tmp' && claude --settings ${RULES} --resume ${SID}`;
  const terminal = terminalLaunch("Terminal", cmd);
  assert.equal(terminal.file, "osascript");
  assert.ok(terminal.args.some((a) => a.includes('tell application "Terminal" to do script')));
  const iterm = terminalLaunch("iTerm", cmd);
  assert.ok(iterm.args.some((a) => a.includes("write text")), "iTerm gets the command typed into a new window");
  assert.deepEqual(terminalLaunch("open -na Ghostty --args -e /bin/zsh -lc {command}", "echo it's"), {
    file: "/bin/sh",
    args: ["-c", "open -na Ghostty --args -e /bin/zsh -lc 'echo it'\\''s'"],
  });
  assert.throws(() => terminalLaunch("Ghostty", cmd), /\{command\}/);
});

test("a session open on screen is found by its id; Ion's own workers don't count", () => {
  const procs = parsePs(
    [
      `20001   600   14:05 /Users/me/.local/share/claude/versions/2.1.331 --resume ${SID}`,
      `20002   999   00:40 /Users/me/.local/share/claude/versions/2.1.331 --output-format stream-json --resume ${SID}`,
      `20003   601   00:40 claude --resume 11111111-2222-3333-4444-555555555555`,
      `20004   602   00:40 /bin/zsh -c claude --resume ${SID}`,
    ].join("\n"),
  );
  assert.deepEqual([...screenSessions(procs, [SID], 999)], [[SID, [20001]]]);
});

test("'my controls' on a running task moves the work to the screen, where it keeps going", async () => {
  const { store, attention, sdk, screen, run, dispatch } = setup();
  const t = await dispatch("fix login test");
  const r = await run("give_controls");
  assert.equal(r.say_like, "Your controls. It's still going on your screen.");
  assert.match(String(r.note), /Don't say it stopped/);
  const task = t.task();
  assert.equal(task.status, "with_you");
  assert.equal(task.unfinished, true);
  assert.deepEqual(screen.log, [`open ${screenCommand(task, CARRY_ON)}`]);
  assert.equal(sdk.calls[0].options.abortController.signal.aborted, true);
  assert.deepEqual(attention.takeAll(), [], "no 'cancelled' or 'failed' notice");
});

test("a question the worker was waiting on is dropped when the user takes the controls", async () => {
  const { store, workers, run, dispatch } = setup();
  const t = await dispatch("push the fix");
  const task = t.task();
  const canUseTool = (workers as unknown as { canUseTool(t: unknown): (n: string, i: unknown, o: unknown) => Promise<{ behavior: string }> }).canUseTool(task);
  const asking = canUseTool("Bash", { command: "git push" }, { signal: new AbortController().signal });
  assert.equal(workers.pendingDecisions().length, 1);
  await run("give_controls", { task_id: "push" });
  assert.equal(workers.pendingDecisions().length, 0);
  assert.equal((await asking).behavior, "deny");
});

test("'your controls' closes the screen session first, then Ion carries on from it", async () => {
  const { store, sdk, screen, run, dispatch } = setup();
  const t = await dispatch("fix login test");
  await run("give_controls");
  screen.open.set(SID, [4242]);
  const r = await run("take_controls", { message: "also add a test for logout" });
  assert.equal(r.say_like, "My controls.");
  assert.match(String(r.note), /closed it on their screen/);
  assert.equal(screen.log.at(-1), "close 4242");
  const resumed = sdk.calls.at(-1)!;
  assert.equal(sdk.calls.length, 2);
  assert.equal(resumed.options.resume, SID);
  assert.match(resumed.prompt, /your controls/);
  assert.match(resumed.prompt, /wasn't finished when they took over/);
  assert.match(resumed.prompt, /also add a test for logout/);
  assert.equal(t.task().status, "running");
});

test("handing back a finished task with nothing to do leaves it done", async () => {
  const { store, sdk, screen, run, dispatch } = setup();
  const t = await dispatch("write the readme");
  sdk.finishLatest();
  await settle();
  assert.equal(t.task().status, "done");
  const given = await run("give_controls", { task_id: "readme" });
  assert.equal(t.task().unfinished, false);
  assert.equal(given.say_like, "Your controls.");
  assert.equal(screen.log.at(-1), `open ${screenCommand(t.task())}`, "a finished task opens without a carry-on message");
  const r = await run("take_controls");
  assert.match(String(r.note), /nothing left to do/);
  assert.equal(t.task().status, "done");
  assert.equal(sdk.calls.length, 1, "no new worker");
});

test("'show me it' with nothing running opens the task that finished last", async () => {
  const { sdk, screen, run, dispatch } = setup();
  const older = await dispatch("fix login test");
  sdk.finishLatest();
  await settle();
  const t = await dispatch("write the readme");
  sdk.finishLatest();
  await settle();
  assert.equal(t.task().status, "done");
  assert.equal(older.task().status, "done");
  const r = await run("give_controls");
  assert.equal(r.say_like, "Your controls.");
  assert.equal(t.task().status, "with_you");
  assert.equal(screen.log.at(-1), `open ${screenCommand(t.task())}`);
});

test("Ion won't message a task on the user's screen", async () => {
  const { run, dispatch } = setup();
  const t = await dispatch("fix login test");
  await run("give_controls");
  await assert.rejects(run("message_task", { task_id: "login", message: "hurry" }), /has the controls|have the controls/);
});

test("closing the session on screen gives it back to Ion, which says so and carries on", async () => {
  const { store, attention, sdk, screen, controls, run, dispatch } = setup();
  const t = await dispatch("fix login test");
  await run("give_controls");
  screen.open.set(SID, [4242]);
  await controls.tick();
  assert.equal(t.task().status, "with_you", "still open");
  screen.open.delete(SID);
  await controls.tick();
  assert.equal(t.task().status, "running");
  assert.equal(sdk.calls.length, 2);
  assert.match(attention.takeAll()[0].text, /^My controls on "fix login test"/);
});

test("a session that never shows up on screen goes back to Ion after a minute", async () => {
  const { store, screen, controls, run, dispatch } = setup();
  const t = await dispatch("fix login test");
  await run("give_controls");
  screen.advance(30_000);
  await controls.tick();
  assert.equal(t.task().status, "with_you");
  screen.advance(31_000);
  await controls.tick();
  assert.equal(t.task().status, "running");
});

test("asking for the controls of a task already on screen doesn't open a second window", async () => {
  const { screen, run, dispatch } = setup();
  const t = await dispatch("fix login test");
  await run("give_controls");
  screen.open.set(SID, [4242]);
  const r = await run("give_controls", { task_id: "login" });
  assert.match(String(r.note), /already open/);
  assert.equal(screen.log.filter((l) => l.startsWith("open")).length, 1);
});

test("the voice model knows the handover words", () => {
  const names = realtimeTools.map((t) => t.name);
  assert.ok(names.includes("give_controls") && names.includes("take_controls"));
  assert.ok(!names.includes("show_task"));
  assert.match(INSTRUCTIONS, /"My controls\." when you do/);
  assert.match(INSTRUCTIONS, /"Your controls\." when they take it/);
});
