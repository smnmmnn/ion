import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { Attention } = await import("../src/attention.js");
const { TaskStore } = await import("../src/store.js");
const { Workers } = await import("../src/workers.js");
const { WORKER_PERMISSIONS } = await import("../src/policy.js");

type Options = { permissionMode?: string; canUseTool?: unknown; settings?: { permissions?: unknown } };

test("a task runs in Claude Code's default permission mode, so everything not allowed comes to Ion's spoken questions", () => {
  const store = new TaskStore();
  const started: Options[] = [];
  const startQuery = ((req: { options: Options }) => {
    started.push(req.options);
    return (async function* () {})();
  }) as unknown as ConstructorParameters<typeof Workers>[3];
  new Workers(store, new Attention(), Date.now, startQuery).dispatch("fix the login", "fix the login", tmpdir());
  const [options] = started;
  assert.equal(options.permissionMode, "default", "any other mode (bypassPermissions, acceptEdits) would skip Ion's yes/no questions");
  assert.equal(typeof options.canUseTool, "function");
  assert.deepEqual(options.settings?.permissions, WORKER_PERMISSIONS);
});
