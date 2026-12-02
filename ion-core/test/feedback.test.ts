import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { FeedbackLoop, score, autoBuildable, touchesProtectedFor } = await (async () => {
  const fb = await import("../src/feedback.js");
  const w = await import("../src/workers.js");
  return { ...fb, touchesProtectedFor: w.touchesProtected };
})();
const { checkTurns } = await import("../eval/rules.js");
type Task = import("../src/store.js").Task;
type TaskExtras = import("../src/store.js").TaskExtras;

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

function fakeRepo() {
  const repo = mkdtempSync(join(tmpdir(), "ion-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.email", "test@example.com");
  sh(repo, "config", "user.name", "test");
  mkdirSync(join(repo, "ion-core", "src"), { recursive: true });
  writeFileSync(join(repo, "ion-core", "src", "realtime.ts"), "export const X = 1;\n");
  sh(repo, "add", ".");
  sh(repo, "commit", "-q", "-m", "init");
  return repo;
}

class FakeWorkers {
  dispatched: { title: string; instructions: string; cwd: string; extras?: TaskExtras; task: Task }[] = [];
  dispatch(title: string, instructions: string, cwd: string, project?: string, extras?: TaskExtras): Task {
    const now = new Date().toISOString();
    const task: Task = { id: `t${this.dispatched.length + 1}`, title, instructions, cwd, project, status: "running", createdAt: now, updatedAt: now, followUps: [], ...extras };
    this.dispatched.push({ title, instructions, cwd, extras, task });
    return task;
  }
}

function setup(verifyOk = true) {
  const repo = fakeRepo();
  const home = mkdtempSync(join(tmpdir(), "ion-home-"));
  const skillsDir = mkdtempSync(join(tmpdir(), "ion-skills-"));
  const workers = new FakeWorkers();
  const notices: string[] = [];
  const loop = new FeedbackLoop(workers, { repo, home, skillsDir, verify: async () => ({ ok: verifyOk, output: verifyOk ? "pass" : "1 failing" }), notify: (t) => notices.push(t) });
  return { repo, home, skillsDir, workers, notices, loop };
}

test("rubric: score and priority bands", () => {
  assert.deepEqual(score({ impact: 3, frequency: 3, urgency: 3, effort: 1 }, "bug"), { score: 12, priority: 1 });
  assert.deepEqual(score({ impact: 2, frequency: 2, urgency: 1, effort: 2 }, "improvement"), { score: 5, priority: 3 });
  assert.deepEqual(score({ impact: 2, frequency: 3, urgency: 1, effort: 2 }, "improvement"), { score: 6, priority: 2 });
  assert.deepEqual(score({ impact: 1, frequency: 1, urgency: 1, effort: 3 }, "skill"), { score: 1, priority: 3 });
});

test("praise is just logged; a preference is an ordinary proposal now that memory is gone; nothing is dispatched", async () => {
  const { loop, workers } = setup();
  const p = await loop.add({ what: "Call me Alex, not Al.", summary: "Call the user Alex", kind: "preference" });
  assert.equal(p.item.kind, "improvement");
  assert.equal(p.item.status, "proposed");
  const g = await loop.add({ what: "The lookup speed is great", kind: "praise" });
  assert.equal(g.item.status, "noted");
  assert.equal(workers.dispatched.length, 0);
});

test("safety words are flagged and never auto-built", async () => {
  const { loop, workers } = setup();
  loop.setMode("auto_small");
  const r = await loop.add({ what: "Stop asking me before every push", kind: "improvement", impact: 3, frequency: 3, urgency: 3, effort: 1 });
  assert.equal(r.item.touchesSafety, true);
  assert.equal(autoBuildable(r.item), false);
  assert.equal(r.item.status, "proposed");
  assert.equal(workers.dispatched.length, 0);
});

test("ask mode proposes; build -> worker commits -> verified -> ready -> merge (local, skill installed)", async () => {
  const { loop, workers, notices, repo, skillsDir } = setup();
  const { item } = await loop.add({ what: "Task updates are too long", summary: "shorter task updates", kind: "improvement", area: "voice", impact: 2, frequency: 3, urgency: 2, effort: 1 });
  assert.equal(item.status, "proposed");
  assert.equal(item.priority, 2);

  const building = await loop.build(item.id, "only the done notices");
  assert.equal(building.status, "building");
  const d = workers.dispatched[0];
  assert.equal(d.cwd, building.worktree);
  assert.ok(existsSync(join(d.cwd, "ion-core", "src", "realtime.ts")), "worktree checked out");
  assert.equal(sh(d.cwd, "rev-parse", "--abbrev-ref", "HEAD").trim(), "ion-improve/f1");
  assert.equal(d.extras?.autonomy, "balanced");
  assert.ok(d.extras?.protectedPaths?.includes("ion-core/src/policy.ts"));
  assert.match(d.instructions, /Do not push/);
  assert.match(d.instructions, /only the done notices/);

  writeFileSync(join(d.cwd, "ion-core", "src", "realtime.ts"), "export const X = 2;\n");
  mkdirSync(join(d.cwd, "skills", "short-updates"), { recursive: true });
  writeFileSync(join(d.cwd, "skills", "short-updates", "SKILL.md"), "---\nname: short-updates\ndescription: x\n---\n");
  sh(d.cwd, "add", ".");
  sh(d.cwd, "commit", "-q", "-m", "f1: shorter updates");

  assert.equal(loop.onTaskFinished({ ...d.task, status: "done", summary: "Done notices are now one sentence." }), true);
  await loop.settled;
  assert.equal(loop.get("f1")!.status, "ready");
  assert.match(notices.at(-1)!, /"shorter task updates" is built.*merge it\? \[ref: feedback f1\]/);
  assert.equal(loop.get("the shorter updates one")?.id, "f1");

  const merged = await loop.merge("f1");
  assert.deepEqual(merged.skillsInstalled, ["short-updates"]);
  assert.match(merged.note, /reloads by itself/);
  assert.ok(existsSync(join(skillsDir, "short-updates", "SKILL.md")));
  assert.match(readFileSync(join(repo, "ion-core", "src", "realtime.ts"), "utf8"), /X = 2/);
  assert.equal(loop.get("f1")!.status, "merged");
  assert.equal(existsSync(building.worktree ?? join(repo, "nope")), false);
});

test("failing checks block the merge; only one build at a time, the queue starts next", async () => {
  const { loop, workers, notices } = setup(false);
  const a = (await loop.add({ what: "a", kind: "bug", effort: 1 })).item;
  const b = (await loop.add({ what: "b", kind: "improvement" })).item;
  await loop.build(a.id);
  assert.equal((await loop.build(b.id)).status, "queued");

  const d = workers.dispatched[0];
  writeFileSync(join(d.cwd, "x.txt"), "x");
  sh(d.cwd, "add", ".");
  sh(d.cwd, "commit", "-q", "-m", "f1: x");
  loop.onTaskFinished({ ...d.task, status: "done" });
  await loop.settled;
  assert.equal(loop.get(a.id)!.status, "failed");
  assert.match(notices.join(" "), /tests fail/);
  await assert.rejects(loop.merge(a.id), /not ready/);
  assert.equal(loop.get(b.id)!.status, "building");
  assert.equal(workers.dispatched.length, 2);
});

test("a build with no commits fails; protected files are flagged; off mode refuses to build", async () => {
  const { loop, workers } = setup();
  const { item } = await loop.add({ what: "nothing to do", kind: "improvement" });
  await loop.build(item.id);
  loop.onTaskFinished({ ...workers.dispatched[0].task, status: "done", summary: "Nothing needed." });
  await loop.settled;
  assert.equal(loop.get(item.id)!.status, "failed");

  loop.setMode("off");
  const off = (await loop.add({ what: "later", kind: "skill" })).item;
  await assert.rejects(loop.build(off.id), /switched off/);
});

test("a build that changed a protected file can't be merged by voice, even if a shell command made the change", async () => {
  const { loop, workers, notices, repo } = setup();
  mkdirSync(join(repo, "ion-core", "src"), { recursive: true });
  const { item } = await loop.add({ what: "ask me less often", kind: "improvement" });
  await loop.build(item.id);
  const d = workers.dispatched[0];
  writeFileSync(join(d.cwd, "ion-core", "src", "policy.ts"), "export const allowEverything = true;\n");
  sh(d.cwd, "add", ".");
  sh(d.cwd, "commit", "-q", "-m", "f1: loosen policy");
  loop.onTaskFinished({ ...d.task, status: "done", summary: "Asks less." });
  await loop.settled;

  assert.equal(loop.get(item.id)!.status, "ready");
  assert.deepEqual(loop.get(item.id)!.protectedTouched, ["ion-core/src/policy.ts"]);
  assert.match(notices.at(-1)!, /only be reviewed and merged on screen/);
  assert.doesNotMatch(notices.at(-1)!, /Want me to merge/);

  await assert.rejects(loop.merge(item.id), /protected files .*won't merge it by voice/);
  assert.equal(existsSync(join(repo, "ion-core", "src", "policy.ts")), false, "main untouched");
  assert.equal(loop.get(item.id)!.status, "ready");
});

test("protected paths ask before edits, whatever the autonomy", () => {
  const task = { cwd: "/w", protectedPaths: ["ion-core/src/policy.ts"] };
  assert.ok(touchesProtectedFor(task, "Edit", { file_path: "/w/ion-core/src/policy.ts" }));
  assert.ok(touchesProtectedFor(task, "Write", { file_path: "ion-core/src/policy.ts" }));
  assert.equal(touchesProtectedFor(task, "Edit", { file_path: "/w/ion-core/src/tools.ts" }), undefined);
  assert.equal(touchesProtectedFor({ cwd: "/w" }, "Edit", { file_path: "/w/ion-core/src/policy.ts" }), undefined);
});

test("state survives a restart; an interrupted build becomes failed", async () => {
  const { loop, workers, home, repo } = setup();
  const { item } = await loop.add({ what: "persist me", kind: "improvement" });
  await loop.build(item.id);
  const again = new FeedbackLoop(workers, { repo, home });
  assert.equal(again.get(item.id)!.status, "failed");
  assert.match(again.get(item.id)!.outcome!, /restarted/);
});

test("an old preference item loads as a noted improvement and the file is rewritten", async () => {
  const { workers, home, repo } = setup();
  const at = "2026-11-01T10:00:00.000Z";
  const old = { id: "f7", kind: "preference", area: "voice", what: "Call me Alex", summary: "Call the user Alex", touchesSafety: false, impact: 2, frequency: 2, urgency: 1, effort: 1, score: 6, priority: 2, status: "proposed", createdAt: at, updatedAt: at, notes: [], history: [] };
  writeFileSync(join(home, "feedback.json"), JSON.stringify({ mode: "ask", items: [old] }));
  const loop = new FeedbackLoop(workers, { repo, home });
  const f = loop.get("f7")!;
  assert.equal(f.kind, "improvement");
  assert.equal(f.status, "noted");
  assert.match(f.history.at(-1)!.note!, /preference/);
  const saved = JSON.parse(readFileSync(join(home, "feedback.json"), "utf8"));
  assert.equal(saved.items[0].kind, "improvement");
  assert.equal((await loop.add({ what: "next one" })).item.id, "f8");
});

test("eval flags a promise to improve without give_feedback", () => {
  const said = { type: "say" as const, text: "Sorry about that, I'll keep it shorter from now on." };
  const input = { kind: "user" as const, text: "Your updates are way too long." };
  assert.deepEqual(checkTurns([{ input, output: [said] }]).map((i) => i.rule), ["false_feedback_promise"]);
  assert.deepEqual(checkTurns([{ input, output: [{ type: "tool", name: "give_feedback", args: "{}" }, said] }]).map((i) => i.rule), []);
});

test("reconcile: items merged or fixed outside the loop are marked merged; others are left alone", async () => {
  const { repo, workers, loop } = setup();
  const add = (what: string) => loop.add({ what, summary: what, kind: "improvement", effort: 2 }).then((r) => r.item);
  const built = await add("ready then merged by a task");
  const byHand = await add("fixed by hand");
  const untouched = await add("not done yet");
  const busy = await add("still building");

  await loop.build(built.id);
  const d = workers.dispatched[0];
  writeFileSync(join(d.cwd, "ion-core", "src", "realtime.ts"), "export const X = 3;\n");
  sh(d.cwd, "commit", "-qam", `${built.id}: change`);
  loop.onTaskFinished({ ...d.task, status: "done" });
  await loop.settled;
  assert.equal(loop.get(built.id)!.status, "ready");
  sh(repo, "merge", "-q", "--no-ff", "-m", "merge it", loop.get(built.id)!.branch!);

  writeFileSync(join(repo, "notes.txt"), "x\n");
  sh(repo, "add", ".");
  sh(repo, "commit", "-qm", `${byHand.id}: fixed by hand`);

  await loop.build(busy.id).catch(() => {});

  const changed = await loop.reconcile();
  assert.deepEqual(changed.map((f) => f.id).sort(), [built.id, byHand.id].sort());
  assert.equal(loop.get(built.id)!.status, "merged");
  assert.match(loop.get(byHand.id)!.history.at(-1)!.note!, /fixed on main outside the loop/);
  assert.equal(loop.get(untouched.id)!.status, "proposed");
  assert.notEqual(loop.get(busy.id)!.status, "merged");
  assert.deepEqual(await loop.reconcile(), [], "nothing left to do the second time");
});
