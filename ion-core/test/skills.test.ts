import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
const { loadRegistry, parseRegistry, installedSkills, recommendSkills } = await import("../src/skills.js");

const repo = fileURLToPath(new URL("../..", import.meta.url));
const registry = loadRegistry(join(repo, "skills", "registry.json"));

test("the seed registry is valid and every entry points at a real skill", () => {
  assert.ok(registry.skills.length >= 3);
  for (const s of registry.skills) assert.ok(existsSync(join(repo, s.install.path, "SKILL.md")), s.name);
});

test("a missing skill is recommended; an installed one isn't", () => {
  const recs = recommendSkills("can you check my LinkedIn invitations?", registry, new Set());
  assert.equal(recs[0]?.name, "linkedin-check");
  assert.deepEqual(recommendSkills("check my LinkedIn", registry, new Set(["linkedin-check"])), []);
});

test("catching up on Claude.ai chats recommends claude-chats, which needs a yes", () => {
  const rec = recommendSkills("summarize my recent Claude chats and follow-ups", registry, new Set())[0];
  assert.equal(rec?.name, "claude-chats");
  assert.equal(rec.needsYes, true);
});

test("Grok Bot chats are read from the app's local copy and sending needs a yes (f65)", () => {
  const rec = recommendSkills("what did my Grok Bot say?", registry, new Set())[0];
  assert.equal(rec?.name, "grok-bot");
  assert.equal(rec.needsYes, true);
  const skill = readFileSync(join(repo, "skills", "grok-bot", "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: grok-bot\ndescription: .+\n---/);
  assert.match(skill, /chats\.py read/);
  assert.match(skill, /Ask by voice first/);
  assert.match(skill, /my controls/);
  assert.ok(existsSync(join(repo, "skills", "grok-bot", "chats.py")));
});

test("skills that act or read private data need a yes; read-only ones come first", () => {
  const li = recommendSkills("linkedin", registry, new Set())[0];
  assert.equal(li.access, "sensitive");
  assert.equal(li.needsYes, true);
  assert.match(li.say, /with your yes/);
  const reg = parseRegistry(
    JSON.stringify({
      registryVersion: 1,
      skills: [
        { name: "w-send", version: "1", description: "sends", capabilities: ["weather.alert"], triggers: ["weather"], permissions: [{ access: "act", what: "sends" }], install: { type: "copy-dir", path: "x" } },
        { name: "w-read", version: "1", description: "reads", capabilities: ["weather.read"], triggers: ["weather"], permissions: [{ access: "read", what: "reads" }], install: { type: "copy-dir", path: "y" } },
      ],
    }),
  );
  const recs = recommendSkills("what's the weather", reg, new Set());
  assert.deepEqual(recs.map((r) => [r.name, r.needsYes]), [["w-read", false], ["w-send", true]]);
});

test("triggers match whole words only", () => {
  assert.deepEqual(recommendSkills("a retrofit question", registry, new Set()), []);
});

test("a manifest without permissions is rejected", () => {
  assert.throws(() => parseRegistry(JSON.stringify({ registryVersion: 1, skills: [{ name: "x", version: "1", description: "d", capabilities: ["c"], permissions: [], install: { type: "copy-dir", path: "p" } }] })));
});

test("installed skills are the folders with a SKILL.md", () => {
  const dir = mkdtempSync(join(tmpdir(), "ion-skills-"));
  mkdirSync(join(dir, "a"));
  writeFileSync(join(dir, "a", "SKILL.md"), "---\nname: a\n---\n");
  mkdirSync(join(dir, "b"));
  assert.deepEqual([...installedSkills(dir)], ["a"]);
});
