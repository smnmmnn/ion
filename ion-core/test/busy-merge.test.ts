import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { FeedbackLoop } = await import("../src/feedback.js");
const { mergeSettingAside } = await import("../src/tools.js");
const { checkTurns } = await import("../eval/rules.js");
type Task = import("../src/store.js").Task;
type TaskExtras = import("../src/store.js").TaskExtras;

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

class FakeWorkers {
  dispatched: { cwd: string; task: Task }[] = [];
  dispatch(title: string, instructions: string, cwd: string, project?: string, extras?: TaskExtras): Task {
    const now = new Date().toISOString();
    const task: Task = { id: `t${this.dispatched.length + 1}`, title, instructions, cwd, project, status: "running", createdAt: now, updatedAt: now, followUps: [], ...extras };
    this.dispatched.push({ cwd, task });
    return task;
  }
}

/** A repo on main with a ready improvement that changes ion-core/src/realtime.ts. */
async function readyImprovement() {
  const repo = mkdtempSync(join(tmpdir(), "ion-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.email", "test@example.com");
  sh(repo, "config", "user.name", "test");
  mkdirSync(join(repo, "ion-core", "src"), { recursive: true });
  writeFileSync(join(repo, "ion-core", "src", "realtime.ts"), "export const X = 1;\n");
  writeFileSync(join(repo, "notes.md"), "notes\n");
  sh(repo, "add", ".");
  sh(repo, "commit", "-q", "-m", "init");
  const workers = new FakeWorkers();
  const loop = new FeedbackLoop(workers, { repo, home: mkdtempSync(join(tmpdir(), "ion-home-")), skillsDir: mkdtempSync(join(tmpdir(), "ion-skills-")), verify: async () => ({ ok: true, output: "pass" }), notify: () => {} });
  const { item } = await loop.add({ what: "x", summary: "shorter updates", kind: "improvement", effort: 1 });
  await loop.build(item.id);
  const d = workers.dispatched[0];
  writeFileSync(join(d.cwd, "ion-core", "src", "realtime.ts"), "export const X = 2;\n");
  sh(d.cwd, "commit", "-q", "-am", "change");
  loop.onTaskFinished({ ...d.task, status: "done", summary: "done" });
  await loop.settled;
  assert.equal(loop.get(item.id)!.status, "ready");
  return { repo, loop, id: item.id };
}

const stashes = (repo: string) => sh(repo, "stash", "list").trim();

test("a busy repo doesn't block a merge: changes are set aside and put back", async () => {
  const { repo, loop, id } = await readyImprovement();
  writeFileSync(join(repo, "notes.md"), "my edit\n");
  const r = await mergeSettingAside(loop, id);
  assert.equal(loop.get(id)!.status, "merged");
  assert.match(readFileSync(join(repo, "ion-core", "src", "realtime.ts"), "utf8"), /X = 2/);
  assert.equal(readFileSync(join(repo, "notes.md"), "utf8"), "my edit\n");
  assert.match((r as { set_aside?: string }).set_aside ?? "", /set aside .* put back/);
  assert.equal(stashes(repo), "");
});

test("changes that overlap the merge stay in a named stash", async () => {
  const { repo, loop, id } = await readyImprovement();
  writeFileSync(join(repo, "ion-core", "src", "realtime.ts"), "export const X = 9;\n");
  const r = await mergeSettingAside(loop, id);
  assert.equal(loop.get(id)!.status, "merged");
  assert.match((r as { set_aside?: string }).set_aside ?? "", /overlap/);
  assert.match(stashes(repo), /ion: set aside to merge/);
});

test("a clean repo merges as before, with no stash", async () => {
  const { repo, loop, id } = await readyImprovement();
  const r = await mergeSettingAside(loop, id);
  assert.equal((r as { set_aside?: string }).set_aside, undefined);
  assert.equal(stashes(repo), "");
});

test("eval: asking to confirm a stash is flagged; doing it isn't", () => {
  const input = { kind: "user" as const, text: "stash my changes in ion" };
  const asked = { type: "say" as const, text: "Do you want me to stash them?" };
  assert.deepEqual(checkTurns([{ input, output: [asked] }]).map((i) => i.rule), ["local_work_confirmed"]);
  const done = [{ type: "tool" as const, name: "dispatch_task", args: "{}" }, { type: "say" as const, text: "On it." }];
  assert.deepEqual(checkTurns([{ input, output: done }]).map((i) => i.rule), []);
});
