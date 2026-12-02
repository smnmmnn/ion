import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

/**
 * The skills registry: a manifest (registry.json) listing skills Ion can recommend, what each
 * one lets a task do, and how it's installed. The manifest lives in a separate skills repo;
 * skills/registry.json in this repo is the seed copy. See docs/skills.md.
 *
 * This module only reads and recommends. Installing a skill is a separate step that always
 * needs the user's spoken yes, and a skill's own steps still go through the permission policy.
 */

/** read: looks only. act: sends, posts, creates or changes something. sensitive: reads private data (messages, money, health). */
export const ACCESS = ["read", "act", "sensitive"] as const;
export type Access = (typeof ACCESS)[number];

const SkillEntry = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  version: z.string(),
  description: z.string(),
  capabilities: z.array(z.string()).min(1),
  triggers: z.array(z.string()).default([]),
  requires: z.object({ services: z.array(z.string()).default([]), chrome: z.boolean().default(false) }).default({ services: [], chrome: false }),
  permissions: z.array(z.object({ access: z.enum(ACCESS), what: z.string() })).min(1),
  install: z.object({ type: z.literal("copy-dir"), path: z.string(), repo: z.string().optional(), ref: z.string().optional() }),
});
export type SkillEntry = z.infer<typeof SkillEntry>;

const Registry = z.object({ registryVersion: z.literal(1), skills: z.array(SkillEntry) });
export type Registry = z.infer<typeof Registry>;

export function parseRegistry(json: string): Registry {
  return Registry.parse(JSON.parse(json));
}

export function loadRegistry(file: string): Registry {
  return parseRegistry(readFileSync(file, "utf8"));
}

/** Names of skills already installed for Claude Code (folders with a SKILL.md). */
export function installedSkills(dir = join(homedir(), ".claude", "skills")): Set<string> {
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "SKILL.md")))
      .map((e) => e.name),
  );
}

/**
 * One line naming the installed skills and what each is for, so the voice model can answer
 * "what can you do?" concretely instead of in generalities (feedback f29). Uses the first
 * sentence of each SKILL.md description, capped so the prompt stays small.
 */
export function describeSkills(dir = join(homedir(), ".claude", "skills"), max = 25): string {
  const items = [...installedSkills(dir)]
    .sort()
    .slice(0, max)
    .map((name) => {
      const md = readFileSync(join(dir, name, "SKILL.md"), "utf8");
      const desc = md.match(/^description:\s*["']?(.+?)["']?\s*$/m)?.[1] ?? "";
      const first = desc.split(/(?<=\.)\s/)[0].replace(/\.$/, "").slice(0, 120);
      return first ? `${name} (${first})` : name;
    });
  return items.length ? `Skills installed (how-tos your tasks follow): ${items.join("; ")}.` : "";
}

export interface Recommendation {
  name: string;
  description: string;
  /** The strongest access the skill asks for. */
  access: Access;
  /** True when the skill can act as the user or read sensitive data: installing and using it needs a clear yes. */
  needsYes: boolean;
  /** One plain sentence the voice model can say. */
  say: string;
}

const RANK: Record<Access, number> = { read: 0, sensitive: 1, act: 2 };

export function strongestAccess(skill: SkillEntry): Access {
  return skill.permissions.reduce<Access>((top, p) => (RANK[p.access] > RANK[top] ? p.access : top), "read");
}

/**
 * Finds skills that would cover a request Ion can't handle yet: not installed, and a trigger
 * or capability matches the request. Read-only skills come first. Never installs anything.
 */
export function recommendSkills(request: string, registry: Registry, installed: Set<string>, max = 2): Recommendation[] {
  const text = request.toLowerCase();
  const has = (phrase: string) => new RegExp(`\\b${phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text);
  const matches = (s: SkillEntry) => s.triggers.some(has) || s.capabilities.some(has);
  return registry.skills
    .filter((s) => !installed.has(s.name) && matches(s))
    .map((s) => {
      const access = strongestAccess(s);
      const needsYes = access !== "read";
      const risk = access === "act" ? " It can also act for you, so it asks before sending or changing anything." : access === "sensitive" ? " It reads private data, so I'd only add it with your yes." : "";
      return { name: s.name, description: s.description, access, needsYes, say: `There's a skill for that, ${s.name}: ${s.description}${risk}` };
    })
    .sort((a, b) => RANK[a.access] - RANK[b.access])
    .slice(0, max);
}
