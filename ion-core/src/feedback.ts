import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, appendFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { config } from "./config.js";
import { log } from "./log.js";
import { remember } from "./memory.js";
import { notice } from "./phrasing.js";
import { settings } from "./settings.js";
import type { Task, TaskExtras } from "./store.js";

/**
 * The improvement loop: the user tells Ion by voice what to do better, which skills to gain,
 * or what bugs them. Each item is stored in ~/.ion/feedback.json, scored with the rubric
 * below, and, when the user says so (or it's small and auto mode is on), built by a worker
 * on its own branch in a separate git worktree. ion-core checks the result itself, reports
 * back by voice, and merges only after a spoken yes. Nothing is ever pushed.
 * Spec: docs/feedback-loop.md.
 */

export type FeedbackKind = "bug" | "improvement" | "skill" | "preference" | "praise";
export const FEEDBACK_KINDS: FeedbackKind[] = ["bug", "improvement", "skill", "preference", "praise"];
export const FEEDBACK_AREAS = ["voice", "tasks", "lookup", "memory", "decisions", "ear", "skills", "other"] as const;

export type FeedbackStatus =
  | "noted" // preference or praise: applied or logged straight away, nothing to build
  | "proposed" // waiting for the user to say "build it"
  | "queued" // approved, waiting for the build slot
  | "building" // a worker is on it
  | "verifying" // ion-core is running the tests on the branch
  | "ready" // built and tested on its branch, waiting for "merge"
  | "merged"
  | "failed"
  | "parked"
  | "declined";

/** careful-to-bold, like task autonomy. Merging always needs a spoken yes, in every mode. */
export type ImproveMode = "off" | "ask" | "auto_small";
export const IMPROVE_MODES: ImproveMode[] = ["off", "ask", "auto_small"];

export interface Rating {
  /** 1 nice to have · 2 noticeably better · 3 blocks the user or annoys them daily */
  impact: number;
  /** 1 rarely · 2 weekly · 3 most conversations */
  frequency: number;
  /** 1 whenever · 2 this week · 3 today */
  urgency: number;
  /** 1 small, one or two files · 2 a few files · 3 a new component or big change */
  effort: number;
}

export interface Feedback extends Rating {
  id: string; // f1, f2, ... speakable
  kind: FeedbackKind;
  area: string;
  /** The user's words, as close to verbatim as possible. */
  what: string;
  /** One speakable line. */
  summary: string;
  /** Permissions, autonomy, sending, spending or deleting: never built without a spoken yes. */
  touchesSafety: boolean;
  score: number;
  priority: 1 | 2 | 3;
  status: FeedbackStatus;
  createdAt: string;
  updatedAt: string;
  taskId?: string;
  branch?: string;
  worktree?: string;
  /** What the worker said it did, then what the checks found. */
  outcome?: string;
  /** Files the build changed that are on the protected list. */
  protectedTouched?: string[];
  costUsd?: number;
  /** "self": Ion found it in its own post-conversation review (src/retro.ts), not the user. */
  source?: "user" | "self";
  /** Where it was seen: conversations, counts, eval cases. Newest last. */
  evidence?: string[];
  notes: string[];
  history: { at: string; status: FeedbackStatus; note?: string }[];
}

/** What the voice model passes in. Ratings default to the middle when the user didn't say. */
export interface FeedbackInput extends Partial<Rating> {
  what: string;
  kind?: string;
  area?: string;
  summary?: string;
  touches_safety?: boolean;
  source?: "user" | "self";
  evidence?: string;
}

// --- Rubric ---------------------------------------------------------------------------

const clamp = (n: unknown, d = 2) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(3, Math.max(1, v)) : d;
};

/**
 * score = 2·impact + frequency + urgency − effort (+1 for bugs). Range 1–12.
 * P1 ≥ 9 (do now), P2 6–8 (this week), P3 ≤ 5 (backlog).
 */
export function score(r: Rating, kind: FeedbackKind): { score: number; priority: 1 | 2 | 3 } {
  const s = 2 * r.impact + r.frequency + r.urgency - r.effort + (kind === "bug" ? 1 : 0);
  return { score: s, priority: s >= 9 ? 1 : s >= 6 ? 2 : 3 };
}

/** Words that mean the change could loosen what Ion is allowed to do. */
const SAFETY_WORDS = /\b(permission|autonom|approv|ask(ing)? me|confirm|policy|push|send|email|message|delete|pay|money|spend|budget|guardrail|safety|secret|password|token|api key)\w*/i;

/** Small, safe, valuable: the only items auto_small mode builds without asking. */
export function autoBuildable(f: Feedback): boolean {
  return (f.kind === "bug" || f.kind === "improvement" || f.kind === "skill") && f.effort === 1 && f.priority <= 2 && !f.touchesSafety;
}

// --- Guardrails -------------------------------------------------------------------------

/** Paths in the Ion repo a build may only change after a spoken yes, even in autonomous mode. */
export const PROTECTED_PATHS = ["ion-core/src/policy.ts", "ion-core/src/feedback.ts", "ion-core/src/workers.ts", "ion-core/.env", ".gitignore"];
const BUILD_BUDGET_USD = Number(process.env.ION_IMPROVE_BUDGET_USD ?? 3);
const MAX_OPEN_BUILDS = 1;
const MAX_ITEMS_SPOKEN = 5;

export function workerBrief(f: Feedback): string {
  return `You are improving Ion itself, from the user's spoken feedback ${f.id}.

Feedback, in the user's words: "${f.what}"
Summary: ${f.summary}
Kind: ${f.kind}. Area: ${f.area}. Priority: P${f.priority}.
${f.source === "self" ? `\nIon found this itself, reviewing its own recorded conversations; the user hasn't said it but asked for it to be built. Evidence:\n${(f.evidence ?? []).map((e) => `- ${e}`).join("\n")}\nEval cases live in ~/.ion/eval-cases (read them, don't copy them into the repo). When one is named, check your fix with \`npm run eval -- <case> --no-judge\` in ion-core.\n` : ""}
Where you are: a dedicated git worktree of the Ion repo on branch ${f.branch}, made from ${config.baseBranch}. docs/how-it-works.md explains the architecture (ion-core is TypeScript, ion-ear is Swift); docs/README.md lists the other pages. ion-core/node_modules is linked in already.

Scope:
- Make the smallest change that addresses this feedback. No refactors, upgrades or new dependencies unless there is no other way; say so if you add one.
- If it is too big or unclear, do the smallest useful part and say what's left. Don't guess at wide changes.
- Voice behaviour (what Ion says, when it calls tools): change INSTRUCTIONS or tool descriptions in ion-core/src/realtime.ts or ion-core/src/tools.ts, and add a check to ion-core/eval/rules.ts when the rule can be checked.
- A new skill: if it's a capability for workers, write skills/<kebab-name>/SKILL.md at the repo root with name and description frontmatter (it gets installed into Claude Code when the user merges). If it's a new voice tool, add it to ion-core/src/tools.ts with a test.
- Swift changes in ion-ear can't be tested here; keep them minimal and say they need a hardware check.

Safety:
- Do not push, merge, rebase or switch branches. Only commit on this branch.
- Do not loosen permissions, autonomy or the protected-path list. These files are protected and will ask the user first: ${PROTECTED_PATHS.join(", ")}.
- Do not touch .env files, ~/.claude, or anything outside this worktree.

Done means:
- A test covers the change when it's code. In ion-core, \`npm test\` and \`npm run typecheck\` both pass.
- If you changed something user-facing, update the page in docs/ it belongs to, in plain words. Keep README.md short: it only links to docs/.
- All work committed on ${f.branch} with a message starting "${f.id}: ".
- Your SPOKEN SUMMARY says what changed in user terms, not file names.`;
}

// --- Store and loop ---------------------------------------------------------------------

const run = promisify(execFile);

export interface Dispatcher {
  dispatch(title: string, instructions: string, cwd: string, project?: string, extras?: TaskExtras): Task;
}

export interface Verifier {
  (dir: string): Promise<{ ok: boolean; output: string }>;
}

/** Runs the ion-core tests and typecheck on the branch, so a worker's "tests pass" is checked, not trusted. */
export const npmVerify: Verifier = async (dir) => {
  const cwd = join(dir, "ion-core");
  try {
    const t = await run("npm", ["test"], { cwd, timeout: 180_000, maxBuffer: 10 << 20 });
    const c = await run("npm", ["run", "typecheck"], { cwd, timeout: 180_000, maxBuffer: 10 << 20 });
    return { ok: true, output: (t.stdout + c.stdout).slice(-1500) };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}${e.message ?? ""}`.slice(-1500) };
  }
};

export interface LoopOptions {
  repo?: string;
  home?: string;
  verify?: Verifier;
  notify?: (text: string, urgency: "now" | "soon" | "digest") => void;
  /** An improvement was merged: its queued "ready, merge it?" update is now stale. */
  forget?: (id: string) => void;
  /** Where merged skills are installed. */
  skillsDir?: string;
  now?: () => Date;
}

const defaultRepo = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

export class FeedbackLoop {
  private items = new Map<string, Feedback>();
  private counter = 0;
  private mode: ImproveMode = "ask";
  private file: string;
  readonly repo: string;
  private worktrees: string;
  private verify: Verifier;
  private notify: NonNullable<LoopOptions["notify"]>;
  private forget: NonNullable<LoopOptions["forget"]>;
  private skillsDir: string;
  private now: () => Date;
  /** Resolves when the last finish handling (verify, notify) is done. For tests. */
  settled: Promise<void> = Promise.resolve();

  constructor(
    private workers: Dispatcher,
    opts: LoopOptions = {},
  ) {
    const home = opts.home ?? config.home;
    this.file = join(home, "feedback.json");
    this.worktrees = join(home, "worktrees");
    this.repo = opts.repo ?? process.env.ION_REPO ?? defaultRepo;
    this.verify = opts.verify ?? npmVerify;
    this.notify = opts.notify ?? (() => {});
    this.forget = opts.forget ?? (() => {});
    this.skillsDir = opts.skillsDir ?? join(homedir(), ".claude", "skills");
    this.now = opts.now ?? (() => new Date());
    if (existsSync(this.file)) {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as { mode?: ImproveMode; items: Feedback[] };
      if (data.mode && IMPROVE_MODES.includes(data.mode)) this.mode = data.mode;
      for (const f of data.items) {
        if (f.status === "building" || f.status === "verifying") {
          f.status = "failed";
          f.outcome = "ion-core restarted during the build. Say build it again to retry on the same branch.";
        }
        this.items.set(f.id, f);
        this.counter = Math.max(this.counter, Number(f.id.slice(1)) || 0);
      }
    }
  }

  get improveMode() {
    return this.mode;
  }

  setMode(mode: ImproveMode) {
    if (!IMPROVE_MODES.includes(mode)) throw new Error(`mode must be one of ${IMPROVE_MODES.join(", ")}`);
    this.mode = mode;
    this.save();
    log("feedback.mode", { mode });
    return { mode, note: MODE_NOTES[mode] };
  }

  get(id: string): Feedback | undefined {
    const byId = this.items.get(id.toLowerCase().replace(/\s+/g, ""));
    if (byId) return byId;
    // Ids aren't spoken, so the user names an item by its summary ("the shorter updates one").
    const words = id.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["the", "one", "change", "improvement", "feedback"].includes(w));
    if (!words.length) return undefined;
    return this.list()
      .map((f) => ({ f, hits: words.filter((w) => `${f.summary} ${f.what}`.toLowerCase().includes(w)).length }))
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)[0]?.f;
  }

  list(): Feedback[] {
    return [...this.items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Open items, best first: what the user hears for "what's on the improvement list". */
  open(): Feedback[] {
    const live: FeedbackStatus[] = ["proposed", "queued", "building", "verifying", "ready", "failed"];
    return this.list()
      .filter((f) => live.includes(f.status))
      .sort((a, b) => b.score - a.score);
  }

  /** Intake: store, score and route one piece of feedback. */
  async add(input: FeedbackInput): Promise<{ item: Feedback; next: string }> {
    const what = (input.what ?? "").replace(/\s+/g, " ").trim();
    if (!what) throw new Error("No feedback given.");
    const kind = (FEEDBACK_KINDS as string[]).includes(String(input.kind)) ? (input.kind as FeedbackKind) : "improvement";
    const area = (FEEDBACK_AREAS as readonly string[]).includes(String(input.area)) ? String(input.area) : "other";
    const rating: Rating = {
      impact: clamp(input.impact),
      frequency: clamp(input.frequency),
      urgency: clamp(input.urgency, 1),
      effort: clamp(input.effort),
    };
    const at = this.now().toISOString();
    const item: Feedback = {
      id: `f${++this.counter}`,
      kind,
      area,
      what,
      summary: (input.summary ?? what).replace(/\s+/g, " ").trim().slice(0, 160),
      touchesSafety: Boolean(input.touches_safety) || SAFETY_WORDS.test(what),
      ...rating,
      ...score(rating, kind),
      status: "proposed",
      ...(input.source === "self" ? { source: "self" as const, evidence: input.evidence ? [input.evidence] : [] } : {}),
      createdAt: at,
      updatedAt: at,
      notes: [],
      history: [],
    };
    this.items.set(item.id, item);
    log("feedback.added", { id: item.id, kind, area, score: item.score, priority: item.priority, safety: item.touchesSafety });

    if (kind === "preference") {
      remember(item.summary);
      this.setStatus(item, "noted", "saved to memory");
      return { item, next: "Saved to memory; it applies from the next conversation. Confirm in a few words." };
    }
    if (kind === "praise") {
      this.setStatus(item, "noted");
      return { item, next: "Logged. Thank them in two or three words." };
    }
    this.setStatus(item, "proposed");
    // What Ion finds about itself is only ever proposed: the user decides what gets built.
    if (item.source === "self") return { item, next: "Proposed from Ion's own review; waiting for the user." };
    if (this.mode === "auto_small" && autoBuildable(item)) {
      const started = await this.build(item.id);
      return { item, next: `Small and safe, so building it now (${started.status}). Say so and that you'll report back.` };
    }
    if (this.mode === "off") return { item, next: "Logged only; building is switched off. Say what you logged and its priority." };
    return {
      item,
      next: item.touchesSafety
        ? `Say what you logged and its priority, without the id. It touches what Ion is allowed to do, so ask plainly: "Build it now?"`
        : `Say what you logged and its priority in one sentence, without the id, and ask "Build it now?"`,
    };
  }

  /** Start (or queue) a build. Respects the open-build limit; queued items start by score. */
  async build(id: string, note?: string): Promise<Feedback> {
    const f = this.must(id);
    if (f.kind === "preference" || f.kind === "praise") throw new Error(`${f.id} is a ${f.kind}; there's nothing to build.`);
    if (["building", "verifying", "merged"].includes(f.status)) return f;
    if (this.mode === "off") throw new Error("Building improvements is switched off. Ask the user to turn it back on with set_improve_mode.");
    if (note) f.notes.push(note);
    if (this.list().filter((x) => x.status === "building" || x.status === "verifying").length >= MAX_OPEN_BUILDS) {
      this.setStatus(f, "queued");
      return f;
    }
    await this.prepareWorktree(f);
    const brief = workerBrief(f) + (f.notes.length ? `\n\nThe user also said: ${f.notes.join(" / ")}` : "");
    const task = this.workers.dispatch(`improve: ${f.summary.slice(0, 40)}`, brief, f.worktree!, undefined, {
      feedbackId: f.id,
      protectedPaths: PROTECTED_PATHS,
      budgetUsd: BUILD_BUDGET_USD,
      // A self-improvement build never runs fully autonomous: risky steps always ask.
      autonomy: settings.autonomy === "careful" ? "careful" : "balanced",
    });
    f.taskId = task.id;
    this.setStatus(f, "building", `task ${task.id}`);
    return f;
  }

  private async prepareWorktree(f: Feedback) {
    f.branch ??= `ion-improve/${f.id}`;
    f.worktree ??= join(this.worktrees, f.id);
    if (existsSync(f.worktree)) return;
    mkdirSync(this.worktrees, { recursive: true });
    const branchExists = await git(this.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${f.branch}`]).then(
      () => true,
      () => false,
    );
    await git(this.repo, branchExists ? ["worktree", "add", f.worktree, f.branch] : ["worktree", "add", "-b", f.branch, f.worktree, config.baseBranch]);
    // Link dependencies so the worker can run tests, and keep the link out of commits.
    const nm = join(this.repo, "ion-core", "node_modules");
    if (existsSync(nm) && existsSync(join(f.worktree, "ion-core")) && !existsSync(join(f.worktree, "ion-core", "node_modules"))) {
      symlinkSync(nm, join(f.worktree, "ion-core", "node_modules"));
      const exclude = join((await git(this.repo, ["rev-parse", "--git-common-dir"])).trim(), "info", "exclude");
      const abs = exclude.startsWith("/") ? exclude : join(this.repo, exclude);
      mkdirSync(join(abs, ".."), { recursive: true });
      if (!existsSync(abs) || !readFileSync(abs, "utf8").includes("node_modules")) appendFileSync(abs, "\nnode_modules\n");
    }
  }

  /** Workers call this for every finished task. Returns true when it was a feedback build and has been reported. */
  onTaskFinished(task: Task): boolean {
    if (!task.feedbackId) return false;
    const f = this.get(task.feedbackId);
    if (!f) return false;
    f.costUsd = task.costUsd;
    this.settled = this.afterBuild(f, task).catch((err) => {
      this.setStatus(f, "failed", String(err));
      this.notify(notice("improvementError", { summary: f.summary, error: String(err).slice(0, 120) }, f.id), "now");
    });
    return true;
  }

  private async afterBuild(f: Feedback, task: Task) {
    if (task.status === "cancelled") {
      this.setStatus(f, "parked", "build cancelled");
      this.notify(notice("improvementCancelled", { summary: f.summary }, f.id), "soon");
      return this.startNext();
    }
    if (task.status !== "done") {
      f.outcome = task.error ?? "the worker failed";
      this.setStatus(f, "failed", f.outcome);
      this.notify(notice("improvementFailed", { summary: f.summary, error: f.outcome.slice(0, 160) }, f.id), "now");
      return this.startNext();
    }
    this.setStatus(f, "verifying");
    const commits = (await git(f.worktree!, ["rev-list", "--count", `${config.baseBranch}..${f.branch}`])).trim();
    if (commits === "0") {
      f.outcome = `No changes were committed. Worker said: ${task.summary ?? ""}`;
      this.setStatus(f, "failed", "no commits");
      this.notify(notice("improvementNoChange", { summary: f.summary, result: task.summary }, f.id), "soon");
      return this.startNext();
    }
    const changed = (await git(f.worktree!, ["diff", "--name-only", `${config.baseBranch}...${f.branch}`])).split("\n").filter(Boolean);
    f.protectedTouched = changed.filter((c) => PROTECTED_PATHS.some((p) => c === p || c.startsWith(p + "/")));
    const check = await this.verify(f.worktree!);
    f.outcome = `${task.summary ?? ""}\n\nChecks: ${check.ok ? "tests and typecheck pass" : "FAILED"}\n${check.output}`.trim();
    if (!check.ok) {
      this.setStatus(f, "failed", "checks failed on the branch");
      this.notify(notice("improvementTestsFail", { summary: f.summary }, f.id), "now");
      return this.startNext();
    }
    this.setStatus(f, "ready", `${changed.length} files changed`);
    if (f.protectedTouched.length) {
      // A worker can change protected files with a shell command, which the per-edit check can't see.
      this.notify(notice("improvementReadyProtected", { summary: f.summary, files: f.protectedTouched.join(", "), result: task.summary }, f.id), "soon");
    } else {
      this.notify(notice("improvementReady", { summary: f.summary, result: task.summary, warning: "" }, f.id), "soon");
    }
    return this.startNext();
  }

  private async startNext() {
    const next = this.list()
      .filter((x) => x.status === "queued")
      .sort((a, b) => b.score - a.score)[0];
    if (next) await this.build(next.id);
  }

  /** Merge a ready branch into the main branch (ION_BASE_BRANCH) and install any new skills. Local only; never pushes. */
  async merge(id: string): Promise<{ merged: string; files: string[]; skillsInstalled: string[]; note: string }> {
    const f = this.must(id);
    if (f.status !== "ready") throw new Error(`${f.id} is ${f.status}, not ready to merge.`);
    const branch = (await git(this.repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    if (branch !== config.baseBranch) throw new Error(`The Ion repo is on ${branch}, not ${config.baseBranch}. Merge on screen instead.`);
    const dirty = (await git(this.repo, ["status", "--porcelain", "--untracked-files=no"])).trim();
    if (dirty) throw new Error("The Ion repo has uncommitted changes, so I won't merge into it. Commit or stash them first.");
    const files = (await git(this.repo, ["diff", "--name-only", `${config.baseBranch}...${f.branch}`])).split("\n").filter(Boolean);
    // Checked again here, from the branch as it is now: changes to the files that decide what Ion
    // may do never go in by voice, however they were made.
    const protectedFiles = files.filter((c) => PROTECTED_PATHS.some((p) => c === p || c.startsWith(p + "/")));
    if (protectedFiles.length) {
      f.protectedTouched = protectedFiles;
      this.save();
      throw new Error(
        `It changes protected files (${protectedFiles.join(", ")}), so I won't merge it by voice. Review it on screen and merge it there: git -C ${this.repo} merge --no-ff ${f.branch}`,
      );
    }
    await git(this.repo, ["merge", "--no-ff", "-m", `Merge ${f.id}: ${f.summary}`, f.branch!]);
    const skillsInstalled: string[] = [];
    for (const name of new Set(files.map((p) => /^skills\/([^/]+)\//.exec(p)?.[1]).filter(Boolean) as string[])) {
      const src = join(this.repo, "skills", name);
      if (!existsSync(join(src, "SKILL.md"))) continue;
      mkdirSync(this.skillsDir, { recursive: true });
      cpSync(src, join(this.skillsDir, name), { recursive: true });
      skillsInstalled.push(name);
    }
    await this.removeWorktree(f, false);
    this.setStatus(f, "merged", skillsInstalled.length ? `skills installed: ${skillsInstalled.join(", ")}` : undefined);
    const codeChanged = files.some((p) => p.startsWith("ion-core/src/"));
    const earChanged = files.some((p) => p.startsWith("ion-ear/"));
    return {
      merged: f.id,
      files,
      skillsInstalled,
      note: [
        // ion-core runs under its own reloader (scripts/dev.ts): it restarts by itself once idle.
        // Saying "restart ion-core" made the voice model start tasks to restart it, which can't.
        codeChanged ? "ion-core reloads by itself once this conversation ends and no task is running; nothing to do. Never start a task to restart it." : "",
        earChanged ? "ion-ear changed: run ./ion on screen to rebuild the app." : "",
        skillsInstalled.length ? "New skills are available to workers from the next task." : "",
      ]
        .filter(Boolean)
        .join(" ") || "Live from the next conversation.",
    };
  }

  async discard(id: string, status: "declined" | "parked" = "declined"): Promise<Feedback> {
    const f = this.must(id);
    if (f.status === "building" || f.status === "verifying") throw new Error(`${f.id} is building; cancel task ${f.taskId} first.`);
    if (f.status === "merged") throw new Error(`${f.id} is already merged; ask for a new change to undo it.`);
    if (status === "declined") await this.removeWorktree(f, true);
    this.setStatus(f, status);
    return f;
  }

  /** The retro saw an open item's problem again: keep the evidence, and rate it as frequent once it keeps coming back. */
  addEvidence(id: string, line: string) {
    const f = this.must(id);
    f.evidence = [...(f.evidence ?? []), line].slice(-10);
    if (f.evidence.length >= 3 && f.frequency < 3) Object.assign(f, { frequency: 3 }, score({ ...f, frequency: 3 }, f.kind));
    f.updatedAt = this.now().toISOString();
    this.save();
    log("feedback.evidence", { id: f.id, seen: f.evidence.length });
  }

  rerate(id: string, patch: Partial<Rating>): Feedback {
    const f = this.must(id);
    for (const k of ["impact", "frequency", "urgency", "effort"] as const) if (patch[k] !== undefined) f[k] = clamp(patch[k]);
    Object.assign(f, score(f, f.kind));
    f.updatedAt = this.now().toISOString();
    this.save();
    return f;
  }

  private async removeWorktree(f: Feedback, deleteBranch: boolean) {
    if (f.worktree && existsSync(f.worktree)) await git(this.repo, ["worktree", "remove", "--force", f.worktree]).catch(() => rmSync(f.worktree!, { recursive: true, force: true }));
    if (deleteBranch && f.branch) await git(this.repo, ["branch", "-D", f.branch]).catch(() => {});
    f.worktree = undefined;
  }

  /**
   * Notice improvements that reached main some other way: merged on screen, by a task, or
   * fixed by hand with an "fN: …" commit. Without this the list kept saying "ready" for a fix
   * that was already in (f18 on 1 Dec). Only items with no build in flight are checked, and a
   * branch counts only once it was ready, since a fresh branch already sits on main.
   */
  async reconcile(): Promise<Feedback[]> {
    const changed: Feedback[] = [];
    for (const f of this.items.values()) {
      if (!["proposed", "queued", "ready", "failed", "parked"].includes(f.status)) continue;
      let how: string | undefined;
      if (f.status === "ready" && f.branch) {
        const merged = await git(this.repo, ["merge-base", "--is-ancestor", f.branch, config.baseBranch]).then(
          () => true,
          () => false,
        );
        if (merged) how = `merged into ${config.baseBranch} outside the loop (${f.branch})`;
      }
      if (!how) {
        const commit = (await git(this.repo, ["log", config.baseBranch, "-E", `--grep=^(Merge )?${f.id}:`, "--format=%h", "-1"]).catch(() => "")).trim();
        if (commit) how = `fixed on ${config.baseBranch} outside the loop (commit ${commit})`;
      }
      if (!how) continue;
      await this.removeWorktree(f, false);
      this.setStatus(f, "merged", how);
      changed.push(f);
    }
    return changed;
  }

  /** Short, speakable view for the voice model. */
  brief(f: Feedback) {
    return {
      id: f.id,
      summary: f.summary,
      kind: f.kind,
      priority: `P${f.priority}`,
      status: f.status,
      found_by: f.source === "self" ? "Ion, reviewing its own conversations" : undefined,
      seen: f.evidence?.length ? `${f.evidence.length} time${f.evidence.length > 1 ? "s" : ""}` : undefined,
      task_id: f.taskId,
      outcome: f.outcome?.slice(0, 400),
      protected_files_changed: f.protectedTouched?.length ? f.protectedTouched : undefined,
    };
  }

  status(id?: string) {
    if (id) {
      const f = this.get(id);
      return f ? { ...this.brief(f), what: f.what, score: f.score, cost_usd: f.costUsd, evidence: f.evidence?.slice(-3) } : { error: `No feedback ${id}.` };
    }
    const open = this.open();
    return {
      improve_mode: this.mode,
      open: open.slice(0, MAX_ITEMS_SPOKEN).map((f) => this.brief(f)),
      more: Math.max(0, open.length - MAX_ITEMS_SPOKEN),
      recently_merged: this.list()
        .filter((f) => f.status === "merged")
        .slice(0, 3)
        .map((f) => ({ id: f.id, summary: f.summary })),
    };
  }

  private must(id: string): Feedback {
    const f = this.get(id);
    if (!f) throw new Error(`No feedback ${id}.`);
    return f;
  }

  private setStatus(f: Feedback, status: FeedbackStatus, note?: string) {
    const at = this.now().toISOString();
    f.status = status;
    f.updatedAt = at;
    f.history.push({ at, status, ...(note ? { note } : {}) });
    this.save();
    log("feedback.status", { id: f.id, status, note });
    if (status === "merged") this.forget(f.id);
  }

  private save() {
    mkdirSync(join(this.file, ".."), { recursive: true });
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify({ mode: this.mode, items: [...this.items.values()] }, null, 2));
    renameSync(tmp, this.file);
  }
}

const MODE_NOTES: Record<ImproveMode, string> = {
  off: "Feedback is only logged; nothing gets built.",
  ask: "I propose each improvement and build it when you say so.",
  auto_small: "Small, safe fixes get built right away; anything bigger or touching permissions still waits for you. Merging always asks.",
};

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd, timeout: 60_000, maxBuffer: 10 << 20 });
  return stdout;
}
