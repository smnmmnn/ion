import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Reloader, busyReason, reloadOptions, shouldReload } = await import("../src/reload.js");
type Activity = import("../src/reload.js").Activity;

const IDLE: Activity = { runningTasks: 0, pendingDecisions: 0, conversation: false };

/** A Reloader with fake timers: `flush()` runs whatever timer is due, one at a time. */
function harness(opts: { activity?: () => Activity | undefined; check?: () => string | undefined; typecheck?: boolean } = {}) {
  const events: string[] = [];
  const restarts: string[][] = [];
  let timers: (() => void)[] = [];
  const r = new Reloader(
    {
      activity: async () => (opts.activity ?? (() => IDLE))(),
      check: async () => opts.check?.(),
      restart: async (files) => void restarts.push(files),
      report: (event) => void events.push(event),
      setTimer: (fn) => (timers = [fn]), // only the latest timer matters (debounce)
      clearTimer: () => (timers = []),
    },
    { debounceMs: 10, busyPollMs: 10, typecheck: opts.typecheck ?? true },
  );
  const flush = async () => {
    const t = timers;
    timers = [];
    for (const fn of t) fn();
    await new Promise((res) => setImmediate(res));
  };
  return { r, events, restarts, flush, timersPending: () => timers.length };
}

test("only source, .env and package.json changes restart the server", () => {
  assert.equal(shouldReload("src/tools.ts"), true);
  assert.equal(shouldReload("src/sub/thing.ts"), true);
  assert.equal(shouldReload(".env"), true);
  assert.equal(shouldReload("package.json"), true);
  assert.equal(shouldReload("test/policy.test.ts"), false);
  assert.equal(shouldReload("eval/cases/x.json"), false);
  assert.equal(shouldReload("node_modules/ws/index.js"), false);
  assert.equal(shouldReload("src/.tools.ts.swp"), false);
  assert.equal(shouldReload("src/tools.ts~"), false);
  assert.equal(shouldReload("README.md"), false);
});

test("a burst of edits causes one restart, after the typecheck passes", async () => {
  const h = harness();
  h.r.changed("src/a.ts");
  h.r.changed("src/b.ts");
  h.r.changed("test/x.test.ts"); // ignored
  await h.flush();
  assert.deepEqual(h.restarts, [["src/a.ts", "src/b.ts"]]);
  assert.deepEqual(h.events, ["reload.restarting"]);
});

test("a failing typecheck keeps the old server running", async () => {
  let broken = true;
  const h = harness({ check: () => (broken ? "src/a.ts(1,1): error TS1005" : undefined) });
  h.r.changed("src/a.ts");
  await h.flush();
  assert.deepEqual(h.restarts, []);
  assert.deepEqual(h.events, ["reload.blocked"]);
  // The fix restarts it.
  broken = false;
  h.r.changed("src/a.ts");
  await h.flush();
  assert.deepEqual(h.restarts, [["src/a.ts"]]);
});

test("the restart waits while a task runs, a decision waits or a conversation is open", async () => {
  let now: Activity = { runningTasks: 1, pendingDecisions: 1, conversation: true };
  const h = harness({ activity: () => now });
  h.r.changed("src/a.ts");
  await h.flush();
  await h.flush(); // still busy: polls again without repeating the report
  assert.deepEqual(h.restarts, []);
  assert.deepEqual(h.events, ["reload.waiting"]);
  assert.equal(h.timersPending(), 1);
  now = IDLE;
  await h.flush();
  assert.deepEqual(h.restarts, [["src/a.ts"]]);
});

test("'rs' skips the busy wait but not the typecheck", async () => {
  const busy = () => ({ runningTasks: 2, pendingDecisions: 0, conversation: false });
  const h = harness({ activity: busy });
  h.r.force();
  await h.flush();
  assert.equal(h.restarts.length, 1);
  const broken = harness({ activity: busy, check: () => "error" });
  broken.r.force();
  await broken.flush();
  assert.equal(broken.restarts.length, 0);
});

test("a server that is down or unreachable doesn't block the restart", async () => {
  const h = harness({ activity: () => undefined, typecheck: false });
  h.r.changed(".env");
  await h.flush();
  assert.deepEqual(h.restarts, [[".env"]]);
});

test("busyReason says what is in flight", () => {
  assert.equal(busyReason(IDLE), undefined);
  assert.equal(busyReason(undefined), undefined);
  assert.equal(busyReason({ runningTasks: 2, pendingDecisions: 1, conversation: true }), "2 tasks running, 1 decision waiting, a conversation is open");
  assert.equal(busyReason({ ...IDLE, queuedUpdates: 2 }), "2 updates not yet spoken");
});

test("reload settings come from the environment, with safe defaults", () => {
  assert.deepEqual(reloadOptions({}), { debounceMs: 1500, busyPollMs: 5000, typecheck: true });
  assert.deepEqual(reloadOptions({ ION_RELOAD_DEBOUNCE_MS: "300", ION_RELOAD_BUSY_POLL_MS: "10", ION_RELOAD_TYPECHECK: "0" }), { debounceMs: 300, busyPollMs: 500, typecheck: false });
  assert.equal(reloadOptions({ ION_RELOAD_DEBOUNCE_MS: "nope" }).debounceMs, 1500);
});
