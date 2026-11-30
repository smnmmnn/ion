import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { INSTRUCTIONS } = await import("../src/realtime.js");
const { checkTurns } = await import("../eval/rules.js");
const { Retro, repeatedFlows, dispatchedTitles } = await import("../src/retro.js");
const { FeedbackLoop } = await import("../src/feedback.js");

test("Ion knows it has skills and offers one for a repeated request", () => {
  assert.match(INSTRUCTIONS, /You have skills/);
  assert.match(INSTRUCTIONS, /asked for before/);
  assert.match(INSTRUCTIONS, /give_feedback with kind skill/);
});

test("eval flags denying skills and promising a skill without logging it", () => {
  const rules = (text: string, tools: string[] = []) =>
    checkTurns([{ input: { kind: "user", text: "Can you learn to do this?" }, output: [{ type: "say", text }, ...tools.map((name) => ({ type: "tool" as const, name, args: "{}" }))] }]).map((i) => i.rule);
  assert.deepEqual(rules("I don't have skills, sorry."), ["skills_denied"]);
  assert.deepEqual(rules("I can't learn new skills."), ["skills_denied"]);
  assert.deepEqual(rules("I'll make that a skill."), ["false_feedback_promise"]);
  assert.deepEqual(rules("I'll make that a skill.", ["give_feedback"]), []);
});

test("dispatchedTitles reads task titles from the session log", () => {
  const titles = dispatchedTitles([
    { t: "", event: "tool.call", name: "dispatch_task", args: JSON.stringify({ title: "check LinkedIn messages", instructions: "…" }) },
    { t: "", event: "tool.call", name: "lookup", args: "{}" },
    { t: "", event: "tool.call", name: "dispatch_task", args: "not json" },
  ]);
  assert.deepEqual(titles, ["check LinkedIn messages"]);
});

test("a kind of task asked for three times in two conversations becomes a skill proposal", () => {
  const flows: Parameters<typeof repeatedFlows>[0] = [];
  assert.deepEqual(repeatedFlows(flows, ["check LinkedIn messages", "check LinkedIn messages"], "s1"), [], "one conversation is not enough");
  assert.deepEqual(repeatedFlows(flows, ["fix the login test"], "s2"), []);
  const found = repeatedFlows(flows, ["check my new LinkedIn messages"], "s3");
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, "skill");
  assert.equal(found[0].area, "skills");
  assert.equal(found[0].key, "flow:check-linkedin-messages");
  assert.match(found[0].what, /3 times/);
  assert.match(found[0].what, /SKILL\.md/);
});

test("the retro files the skill proposal once and adds evidence after", async () => {
  const home = mkdtempSync(join(tmpdir(), "ion-home-"));
  const loop = new FeedbackLoop({ dispatch: () => ({ id: "t1" }) as never }, { home, repo: home, verify: async () => ({ ok: true, output: "" }) });
  const retro = new Retro(loop, { home, casesDir: join(home, "cases") });
  const dir = mkdtempSync(join(tmpdir(), "ion-sessions-"));
  const run = async (id: string) => {
    const file = join(dir, `${id}.jsonl`);
    const call = { t: new Date().toISOString(), event: "tool.call", name: "dispatch_task", args: JSON.stringify({ title: "weekly sales report", instructions: "…" }) };
    writeFileSync(file, [{ t: call.t, event: "session.meta", backend: "realtime" }, call].map((e) => JSON.stringify(e)).join("\n") + "\n");
    return (await retro.review(file))!;
  };
  assert.equal((await run("a")).created.length, 0);
  assert.equal((await run("b")).created.length, 0);
  const third = await run("c");
  assert.equal(third.created.length, 1);
  assert.equal(third.created[0].kind, "skill");
  assert.equal(third.created[0].source, "self");
  const fourth = await run("d");
  assert.equal(fourth.created.length, 0);
  assert.equal(fourth.updated.length, 1);
});
