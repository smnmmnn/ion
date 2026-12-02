import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Attention } from "./attention.js";
import { config } from "./config.js";
import type { CoreMessage } from "./protocol.js";
import { FEEDBACK_AREAS, FEEDBACK_KINDS, IMPROVE_MODES, type FeedbackLoop, type ImproveMode } from "./feedback.js";
import { localNow } from "./clock.js";
import { COST_PERIODS, spending, type CostPeriod } from "./costs.js";
import { checkSpoken } from "./heard.js";
import { lookup } from "./lookup.js";
import { Controls } from "./controls.js";
import { findOutsideSessions } from "./sessions.js";
import { AUTONOMY_LEVELS, settings, VOICES, type Autonomy } from "./settings.js";
import { isActive, TaskStore, type Task } from "./store.js";
import { git, sh } from "./util.js";
import { Workers } from "./workers.js";

/** What a tool's `run` can reach. */
export interface ToolContext {
  store: TaskStore;
  workers: Workers;
  attention: Attention;
  /** Sends control messages (end_conversation, reset_session, dictate) to the ear. */
  control: (msg: CoreMessage) => void;
  feedback?: FeedbackLoop;
  /** Who has the controls of a task: Ion or the user on screen. */
  controls: Controls;
}

/** Arguments as the voice model sent them (parsed JSON; types are not guaranteed). */
type Args = Record<string, unknown>;

/** One voice tool: its schema for the voice model and the code that answers it, side by side. */
interface Tool {
  name: string;
  description: string;
  properties?: Record<string, unknown>;
  required?: string[];
  run: (args: Args, ctx: ToolContext) => unknown;
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
/** Booleans sometimes arrive as strings. */
const yes = (v: unknown) => v === true || v === "true";
const optInt = (v: unknown) => (v === undefined ? undefined : Number(v));

const TASK_REF = { type: "string", description: "The task's id from a tool result or [ref: …] tag, or words from its title like 'login fix'." } as const;
const RATING = { type: "integer", enum: [1, 2, 3] } as const;

function loop(ctx: ToolContext): FeedbackLoop {
  if (!ctx.feedback) throw new Error("The improvement loop isn't running.");
  return ctx.feedback;
}

const FINISHED: Task["status"][] = ["done", "failed", "cancelled"];

function brief(t: Task) {
  return { id: t.id, title: t.title, status: t.status, project: t.project, activity: t.lastActivity, summary: t.summary, error: t.error };
}


/** An improvement's speakable name, for questions. */
const speakable = (l: FeedbackLoop, id: string) => {
  const f = l.get(id);
  return f ? `"${f.summary}"` : "it";
};

const firstLine = (err: unknown) => (err instanceof Error ? err.message.split("\n")[0] : String(err));

const TOOLS: Tool[] = [
  {
    name: "lookup",
    description: "Answers a question from the user's email, calendar, meeting notes, documents, files or the web. Read-only; takes 5 to 15 seconds.",
    properties: { question: { type: "string", description: "The question, complete and self-contained, with any names or dates the user mentioned." } },
    required: ["question"],
    async run(a) {
      const r = await lookup(str(a.question));
      if (r.answer) return { answer: r.answer };
      return { error: `Couldn't get a quick answer (${r.error}).` };
    },
  },
  {
    name: "dispatch_task",
    description: "Starts a background task: Claude Code on the user's Mac, which can edit files and code, run commands, browse in their Chrome, use Mac apps and their connected services. Tasks run in parallel; the result arrives later as an update.",
    properties: {
      title: { type: "string", description: "A few words, e.g. 'fix failing login test'." },
      instructions: { type: "string", description: "Everything the task needs. It can't hear this conversation." },
      project: { type: "string", description: "Project folder name if the task is about a codebase. Omit for general tasks." },
    },
    required: ["title", "instructions"],
    run(a, { workers }) {
      let cwd = config.defaultCwd;
      let project: string | undefined;
      if (a.project) {
        project = resolveProject(str(a.project));
        if (!project) return { error: `No project matching "${str(a.project)}".`, available: listProjects() };
        cwd = join(config.projectsRoot, project);
      }
      const title = str(a.title) || "untitled task";
      const task = workers.dispatch(title, str(a.instructions) || str(a.title), cwd, project);
      return {
        task_id: task.id,
        title: task.title,
        project: project ?? null,
        status: "started",
      };
    },
  },
  {
    name: "list_tasks",
    description: "Recent tasks with their status, and decisions waiting for the user.",
    run(_a, { store, workers, attention }) {
      const tasks = store.list().slice(0, 10);
      // Results queued for the user ride along here, so Ion tells them now and doesn't announce them again later.
      const untold = tasks.filter((t) => FINISHED.includes(t.status) && attention.forget(t.id).length).map((t) => t.title);
      return {
        tasks: tasks.map(brief),
        pending_decisions: workers.pendingDecisions(),
        ...(untold.length ? { not_yet_told: untold } : {}),
      };
    },
  },
  {
    name: "get_task",
    description: "One task's status, current activity and result.",
    properties: { task_id: TASK_REF },
    required: ["task_id"],
    run(a, { store, attention }) {
      const t = store.find(str(a.task_id));
      if (!t) return { error: `No task matching "${str(a.task_id)}".`, tasks: store.list().slice(0, 5).map(brief) };
      if (FINISHED.includes(t.status)) attention.forget(t.id); // Ion is about to tell them the result
      return { ...brief(t), result: t.result?.slice(-2000), cost_usd: t.costUsd };
    },
  },
  {
    name: "message_task",
    description: "Sends follow-up instructions to a task, running or finished. A running task reads it when its current step ends.",
    properties: { task_id: TASK_REF, message: { type: "string" } },
    required: ["task_id", "message"],
    run: (a, { workers }) => brief(workers.followUp(str(a.task_id), str(a.message))),
  },
  {
    name: "cancel_task",
    description: "Stops a running task.",
    properties: { task_id: TASK_REF },
    required: ["task_id"],
    run: (a, { workers }) => brief(workers.cancel(str(a.task_id))),
  },
  {
    name: "answer_decision",
    description: "Answers a decision a task is waiting on, with the user's own yes or no. Ion checks the answer against what the user said.",
    properties: {
      decision_id: { type: "string" },
      choice: { type: "string", description: "'yes', 'no', or one of the offered options." },
      note: { type: "string", description: "Anything extra the user said, e.g. 'but only push to a new branch'." },
    },
    required: ["choice"],
    async run(a, { workers, store }) {
      const choice = str(a.choice) || "no";
      // Only a decision still waiting needs the user's words; a repeat of one already answered changes nothing.
      const pending = workers.pendingDecisions();
      const id = a.decision_id ? str(a.decision_id).toLowerCase().replace(/\s+/g, "") : undefined;
      const target = id ? pending.find((d) => d.id === id) : pending.at(-1);
      const want = /^\s*yes\b/i.test(choice) ? "yes" : /^\s*no\b/i.test(choice) ? "no" : undefined;
      if (target && want) {
        const title = store.get(target.taskId)?.title;
        const refused = await checkSpoken(want, `should ${title ? `"${title}"` : "the task"} ${target.question}`);
        if (refused) return { not_answered: true, ...refused };
      }
      const r = workers.answer(a.decision_id ? str(a.decision_id) : undefined, choice, a.note ? str(a.note) : undefined);
      if (r.alreadyAnswered) {
        return {
          already_answered: r.decision.id,
          task_id: r.decision.taskId,
          choice: r.choice,
        };
      }
      return { answered: r.decision.id, task_id: r.decision.taskId, choice: r.choice };
    },
  },
  {
    name: "whats_new",
    description: "Updates and decisions not yet told to the user, and what's running.",
    run: (_a, { store, workers, attention }) => ({
      updates: attention.takeAll().map((n) => n.text),
      pending_decisions: workers.pendingDecisions(),
      running: store.list().filter(isActive).map(brief),
    }),
  },
  {
    name: "list_projects",
    description: "Project folders tasks can work in.",
    run: () => ({ projects: listProjects() }),
  },
  {
    name: "set_autonomy",
    description: "How much tasks do without asking: careful (asks before anything unfamiliar), balanced (the default; asks before risky steps like pushing, sending or deleting) or autonomous (never asks).",
    properties: {
      level: { type: "string", enum: AUTONOMY_LEVELS },
      task_id: { type: "string", description: "Only for this task. Omit to change it for all tasks." },
    },
    required: ["level"],
    run(a, { workers }) {
      const level = str(a.level) as Autonomy;
      if (!AUTONOMY_LEVELS.includes(level)) return { error: `level must be one of ${AUTONOMY_LEVELS.join(", ")}` };
      return workers.setAutonomy(level, a.task_id ? str(a.task_id) : undefined);
    },
  },
  {
    name: "open_on_mac",
    description: "Opens a website or app on the Mac's screen.",
    properties: { target: { type: "string", description: "A URL or domain, or an app name." } },
    required: ["target"],
    async run(a) {
      const target = str(a.target).trim();
      if (!target) return { error: "Nothing to open." };
      const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(target);
      const isUrl = hasScheme || /^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(target);
      const url = isUrl && !hasScheme ? `https://${target}` : target;
      try {
        await sh("open", isUrl ? [url] : ["-a", target], { timeout: 10_000 });
        return { opened: isUrl ? url : target };
      } catch (err) {
        return { error: `Could not open ${target}: ${firstLine(err)}` };
      }
    },
  },
  {
    name: "give_controls",
    description: "Opens a task's session in Terminal on the user's screen so they take it over ('my controls'). A running task keeps going there.",
    properties: { task_id: { ...TASK_REF, description: `${TASK_REF.description} Leave out when only one task is running.` } },
    async run(a, { store, controls }) {
      let ref = str(a.task_id);
      if (!ref) {
        const active = store.list().filter(isActive);
        if (active.length !== 1) return { error: "More than one task could be meant.", tasks: (active.length ? active : store.list().slice(0, 5)).map(brief) };
        ref = active[0].id;
      }
      try {
        const r = await controls.give(ref);
        if (r.alreadyOnScreen) return { task: brief(r.task), already_on_screen: true };
        if (r.keepsGoing) {
          return { task: brief(r.task), on_screen: true, still_running: true };
        }
        return { task: brief(r.task), on_screen: true };
      } catch (err) {
        return { error: firstLine(err), tasks: store.list().slice(0, 5).map(brief) };
      }
    },
  },
  {
    name: "take_controls",
    description: "Hands a task on the user's screen back to Ion ('your controls'): closes it there and carries on if work is left.",
    properties: {
      task_id: { ...TASK_REF, description: `${TASK_REF.description} Leave out when the user has only one task on screen.` },
      message: { type: "string", description: "What they want Ion to do next with it, if they said." },
    },
    async run(a, { store, controls }) {
      const ref = str(a.task_id) || controls.onlyWithUser()?.id;
      if (!ref) return { error: "More than one task could be meant.", on_their_screen: store.list().filter((t) => t.status === "with_you").map(brief) };
      try {
        const r = await controls.take(ref, a.message ? str(a.message) : undefined);
        if (!r.changed) return { task: brief(r.task), already_with_ion: true, message_passed_on: r.carryingOn };
        return { task: brief(r.task), closed_on_screen: r.closedOnScreen, carrying_on: r.carryingOn };
      } catch (err) {
        return { error: firstLine(err) };
      }
    },
  },
  {
    name: "list_outside_sessions",
    description: "Claude Code sessions on the Mac that Ion didn't start, with their folder and running time. Ion can't message or stop them.",
    async run() {
      try {
        const sessions = await findOutsideSessions();
        return { count: sessions.length, sessions: sessions.slice(0, 15) };
      } catch (err) {
        return { error: `Could not look at running sessions: ${firstLine(err)}` };
      }
    },
  },
  {
    name: "list_shortcuts",
    description: "The user's Apple Shortcuts.",
    async run() {
      const { stdout } = await sh("shortcuts", ["list"], { timeout: 15_000 });
      return { shortcuts: stdout.split("\n").filter(Boolean).slice(0, 150) };
    },
  },
  {
    name: "run_shortcut",
    description: "Runs one of the user's Apple Shortcuts by name. Shortcuts can call or message people. Needs user_confirmed after the user's yes.",
    properties: {
      name: { type: "string" },
      input: { type: "string", description: "Text passed to the shortcut as input, if it takes any." },
      user_confirmed: { type: "boolean", description: "True only after the user said yes to running it." },
    },
    required: ["name", "user_confirmed"],
    async run(a) {
      if (!yes(a.user_confirmed)) return { error: "Needs the user's yes first (user_confirmed)." };
      const dir = mkdtempSync(join(tmpdir(), "ion-shortcut-"));
      try {
        const out = join(dir, "output.txt");
        const cli = ["run", str(a.name), "--output-path", out, "--output-type", "public.plain-text"];
        if (a.input) {
          writeFileSync(join(dir, "input.txt"), str(a.input));
          cli.push("--input-path", join(dir, "input.txt"));
        }
        await sh("shortcuts", cli, { timeout: 60_000 });
        let output = "";
        try {
          output = readFileSync(out, "utf8").slice(0, 2000);
        } catch {
          // shortcut produced no output
        }
        return { ran: a.name, output };
      } catch (err) {
        return { error: `Shortcut failed: ${firstLine(err)}` };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "set_voice",
    description: `Changes Ion's voice; a fresh session starts right after this reply. Voices: ${VOICES.join(", ")}.`,
    properties: { voice: { type: "string", enum: VOICES } },
    required: ["voice"],
    run(a, { control }) {
      const voice = str(a.voice).toLowerCase();
      if (!(VOICES as readonly string[]).includes(voice)) return { error: `Unknown voice. Available: ${VOICES.join(", ")}.` };
      settings.set({ voice });
      control({ type: "reset_session" });
      return { voice };
    },
  },
  {
    name: "give_feedback",
    description: "Records feedback about Ion: a bug, an improvement, a skill to gain, or praise. Improvements and skills go on the improvement list and can be built on their own branch.",
    properties: {
      what: { type: "string", description: "The user's own words, close to verbatim, with any example they gave." },
      summary: { type: "string", description: "One short speakable line, e.g. 'shorter task updates'." },
      kind: { type: "string", enum: FEEDBACK_KINDS, description: "bug: something broke or went wrong. improvement: works, could be better. skill: a new thing to be able to do. preference: how they like things done (no code needed). praise: something to keep." },
      area: { type: "string", enum: FEEDBACK_AREAS },
      impact: { ...RATING, description: "1 nice to have, 2 noticeably better, 3 blocks them or annoys them daily." },
      frequency: { ...RATING, description: "1 rarely, 2 weekly, 3 most conversations." },
      urgency: { ...RATING, description: "1 whenever, 2 this week, 3 today." },
      effort: { ...RATING, description: "Your estimate. 1 a small tweak to wording or one tool, 2 a few files, 3 a new component or integration." },
      touches_safety: { type: "boolean", description: "True if it would change what Ion may do without asking: permissions, autonomy, sending, spending, deleting." },
    },
    required: ["what", "summary", "kind"],
    async run(a, ctx) {
      const { item, next } = await loop(ctx).add({
        what: str(a.what),
        summary: a.summary as string | undefined,
        kind: a.kind as string | undefined,
        area: a.area as string | undefined,
        impact: optInt(a.impact),
        frequency: optInt(a.frequency),
        urgency: optInt(a.urgency),
        effort: optInt(a.effort),
        touches_safety: yes(a.touches_safety),
      });
      return { ...loop(ctx).brief(item), next };
    },
  },
  {
    name: "feedback_status",
    description: "The improvement list, or one item by id or words from its summary.",
    properties: { feedback_id: { type: "string" } },
    async run(a, ctx) {
      await loop(ctx).reconcile().catch(() => []); // a git hiccup shouldn't hide the list
      return loop(ctx).status(a.feedback_id ? str(a.feedback_id) : undefined);
    },
  },
  {
    name: "act_on_feedback",
    description: "Acts on an improvement: build (on its own branch), merge or discard (both need user_confirmed after the user's yes), park, or rerate.",
    properties: {
      feedback_id: { type: "string", description: "The id from a tool result or [ref: …] tag, or words from its summary like 'shorter updates'." },
      action: { type: "string", enum: ["build", "merge", "discard", "park", "rerate"] },
      note: { type: "string", description: "Extra guidance for the build, e.g. 'only for the task notices'." },
      user_confirmed: { type: "boolean", description: "True only after the user said yes. Required for merge and discard." },
      impact: RATING,
      frequency: RATING,
      urgency: RATING,
      effort: RATING,
    },
    required: ["feedback_id", "action"],
    async run(a, ctx) {
      const l = loop(ctx);
      const id = str(a.feedback_id);
      switch (a.action) {
        case "build": {
          const f = await l.build(id, a.note ? str(a.note) : undefined);
          return l.brief(f);
        }
        case "merge":
          if (!yes(a.user_confirmed)) return { error: "Needs the user's yes first (user_confirmed)." };
          {
            const refused = await checkSpoken("yes", `merge ${speakable(l, id)}`);
            if (refused) return { not_merged: true, ...refused };
          }
          return await mergeSettingAside(l, id);
        case "discard":
          if (!yes(a.user_confirmed)) return { error: "Needs the user's yes first (user_confirmed)." };
          {
            const refused = await checkSpoken("yes", `drop ${speakable(l, id)}`);
            if (refused) return { not_dropped: true, ...refused };
          }
          return l.brief(await l.discard(id, "declined"));
        case "park":
          return l.brief(await l.discard(id, "parked"));
        case "rerate":
          return l.brief(l.rerate(id, { impact: optInt(a.impact)!, frequency: optInt(a.frequency)!, urgency: optInt(a.urgency)!, effort: optInt(a.effort)! }));
        default:
          return { error: "action must be build, merge, discard, park or rerate" };
      }
    },
  },
  {
    name: "set_improve_mode",
    description: "How improvements get built: off (only logged), ask (the default; built when the user says so) or auto_small (small, safe ones build straight away). Merging always needs a yes.",
    properties: { mode: { type: "string", enum: IMPROVE_MODES } },
    required: ["mode"],
    run(a, ctx) {
      const mode = str(a.mode) as ImproveMode;
      if (!IMPROVE_MODES.includes(mode)) return { error: `mode must be one of ${IMPROVE_MODES.join(", ")}` };
      return loop(ctx).setMode(mode);
    },
  },
  {
    name: "current_time",
    description: "The user's local time, date and time zone.",
    run: () => localNow(),
  },
  {
    name: "spending",
    description: "What Ion has cost: Claude task spend, plus OpenAI spend when an admin key is set.",
    properties: { period: { type: "string", enum: [...COST_PERIODS], description: "today, week (last 7 days), month (last 30 days) or all. Default month." } },
    run: (a, { store }) => {
      const period = (COST_PERIODS as readonly string[]).includes(str(a.period)) ? (str(a.period) as CostPeriod) : "month";
      return spending(store.list(), period);
    },
  },
  {
    name: "dictate",
    description: "Types what the user says next into the text field they have open on the Mac, cleaned up. The conversation closes while it runs.",
    run(_a, { control }) {
      control({ type: "dictate" });
      return { ok: true, conversation_closed: true };
    },
  },
  {
    name: "end_conversation",
    description: "Closes the conversation. Ion keeps listening for the wake phrase.",
    run(_a, { control }) {
      control({ type: "end_conversation" });
      return { ok: true };
    },
  },
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

/** Function tools exposed to the realtime voice model (OpenAI Realtime "function" tool format). */
export const realtimeTools = TOOLS.map(({ name, description, properties = {}, required }) => ({
  type: "function" as const,
  name,
  description,
  parameters: { type: "object", properties, ...(required ? { required } : {}) },
}));

/** Answers the voice model's tool calls. */
export class ToolHandler {
  private ctx: ToolContext;

  constructor(
    store: TaskStore,
    workers: Workers,
    attention: Attention,
    control: (msg: CoreMessage) => void = () => {},
    feedback?: FeedbackLoop,
    controls = new Controls(store, workers, attention),
  ) {
    this.ctx = { store, workers, attention, control, feedback, controls };
  }

  async handle(name: string, rawArgs: string): Promise<unknown> {
    const tool = byName.get(name);
    if (!tool) return { error: `Unknown tool ${name}` };
    return tool.run((rawArgs ? JSON.parse(rawArgs) : {}) as Args, this.ctx);
  }
}

/**
 * Merge a ready improvement even when the Ion repo has uncommitted changes, so a busy repo
 * doesn't need a round trip: set them aside in a named stash, merge, and put them back.
 * Nothing is lost: if the changes touch the same files as the merge, or can't be put back,
 * the stash is kept under its name for the user to restore on screen.
 */
export async function mergeSettingAside(loop: FeedbackLoop, id: string) {
  const repo = loop.repo;
  const dirty = (await git(repo, ["diff", "--name-only", "HEAD"])).split("\n").filter(Boolean);
  if (!dirty.length) return loop.merge(id);
  const tag = `ion: set aside to merge ${id} at ${new Date().toISOString()}`;
  await git(repo, ["stash", "push", "-m", tag]);
  // The stash stack is shared with other checkouts: always find ours by its name, never by position.
  const ours = async () =>
    (await git(repo, ["stash", "list", "--format=%gd %gs"]))
      .split("\n")
      .find((l) => l.endsWith(tag))
      ?.split(" ")[0];
  const sha = (await git(repo, ["rev-parse", (await ours()) ?? "stash@{0}"])).trim();
  const putBack = async () => {
    await git(repo, ["stash", "apply", "--index", sha]);
    const ref = await ours();
    if (ref) await git(repo, ["stash", "drop", ref]);
  };
  let result: Awaited<ReturnType<FeedbackLoop["merge"]>>;
  try {
    result = await loop.merge(id);
  } catch (err) {
    await putBack().catch(() => {});
    throw err;
  }
  const kept = `They're kept in a stash named "${tag}" to restore on screen.`;
  const overlap = dirty.filter((f) => result.files.includes(f));
  if (overlap.length) return { ...result, set_aside: `Your uncommitted changes to ${overlap.join(", ")} overlap this merge, so I didn't put them back. ${kept}` };
  try {
    await putBack();
  } catch {
    return { ...result, set_aside: `Your uncommitted changes couldn't be put back cleanly. ${kept}` };
  }
  return { ...result, set_aside: `Your uncommitted changes (${dirty.length} file${dirty.length === 1 ? "" : "s"}) were set aside for the merge and put back.` };
}

export function listProjects(): string[] {
  try {
    return readdirSync(config.projectsRoot)
      .filter((n) => !n.startsWith(".") && statSync(join(config.projectsRoot, n)).isDirectory())
      .sort();
  } catch {
    return [];
  }
}

function resolveProject(name: string): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const wanted = norm(name);
  const projects = listProjects();
  return (
    projects.find((p) => norm(p) === wanted) ??
    projects.find((p) => norm(p).includes(wanted) || wanted.includes(norm(p)))
  );
}
