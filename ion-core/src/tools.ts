import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Attention } from "./attention.js";
import { config } from "./config.js";
import type { CoreMessage } from "./protocol.js";
import { FEEDBACK_AREAS, FEEDBACK_KINDS, IMPROVE_MODES, type FeedbackLoop, type ImproveMode } from "./feedback.js";
import { localNow } from "./clock.js";
import { COST_PERIODS, spending, type CostPeriod } from "./costs.js";
import { checkSpoken } from "./heard.js";
import { lookup } from "./lookup.js";
import { RECALL_TASK_PROMPT } from "./record.js";
import { recallIndex } from "./recall.js";
import { log } from "./log.js";
import { template } from "./phrasing.js";
import { Controls } from "./controls.js";
import { findOutsideSessions } from "./sessions.js";
import { AUTONOMY_LEVELS, settings, VOICES, type Autonomy } from "./settings.js";
import { isActive, TaskStore, type Task } from "./store.js";
import { git, sh } from "./util.js";
import { Workers } from "./workers.js";

export interface ToolContext {
  store: TaskStore;
  workers: Workers;
  attention: Attention;
  control: (msg: CoreMessage) => void;
  feedback?: FeedbackLoop;
  controls: Controls;
}

type Args = Record<string, unknown>;

interface Tool {
  name: string;
  description: string;
  properties?: Record<string, unknown>;
  required?: string[];
  run: (args: Args, ctx: ToolContext) => unknown;
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const yes = (v: unknown) => v === true || v === "true";
const optInt = (v: unknown) => (v === undefined ? undefined : Number(v));

const TASK_REF = { type: "string", description: "The task's id from a tool result or [ref: …] tag, or words from its title like 'login fix'." } as const;
const RATING = { type: "integer", enum: [1, 2, 3] } as const;
const RECALL_BUDGET_USD = 2;

function loop(ctx: ToolContext): FeedbackLoop {
  if (!ctx.feedback) throw new Error("The improvement loop isn't running.");
  return ctx.feedback;
}

const FINISHED: Task["status"][] = ["done", "failed", "cancelled"];

function latestFinished(store: TaskStore): Task[] {
  const finished = store.list().filter((t) => (t.status === "done" || t.status === "failed") && t.sessionId);
  finished.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || Number(b.id.slice(1)) - Number(a.id.slice(1)));
  return finished.slice(0, 1);
}

function brief(t: Task) {
  return { id: t.id, title: t.title, status: t.status, project: t.project, activity: t.lastActivity, summary: t.summary, error: t.error };
}

const MERGE_ASK =
  "Name the improvement and say in one sentence what it changes for the user, from its ready notice or feedback_status, e.g. 'The shorter updates change: finished tasks are told in one sentence. Merge it?'. Then call again with user_confirmed true after their clear yes.";

const speakable = (l: FeedbackLoop, id: string) => {
  const f = l.get(id);
  return f ? `"${f.summary}"` : "it";
};

const firstLine = (err: unknown) => (err instanceof Error ? err.message.split("\n")[0] : String(err));

const TOOLS: Tool[] = [
  {
    name: "lookup",
    description:
      "Answer a question right now from the user's email, calendar, meeting notes, documents, files, the web, or every past conversation and task with Ion. Read-only, takes about 5-15 seconds, and you get the answer back to say in this turn. Use it for any question that needs real data: 'what's my most important email', 'when is my next meeting', 'what did Mia send me', 'what did I say about Magnus last week'.",
    properties: { question: { type: "string", description: "The question, complete and self-contained, with any names or dates the user mentioned." } },
    required: ["question"],
    async run(a) {
      const r = await lookup(str(a.question));
      if (r.answer) return { answer: r.answer };
      return { error: `Couldn't get a quick answer (${r.error}). Offer to start a task for it instead.` };
    },
  },
  {
    name: "recall",
    description:
      "Answer a question about the past or about the user from their history: every conversation with Ion, every Ion task, their Claude memory and every prompt they typed into Claude Code. Returns at once with the best matching passages and when they were said. With deep true it instead starts a read-only task that goes through everything, including the full Claude Code sessions, and reports in a few minutes.",
    properties: {
      question: { type: "string", description: "The question, complete and self-contained, with any names, projects or dates the user mentioned." },
      since: { type: "string", description: "Only from this date on (YYYY-MM-DD), when the user named a time." },
      until: { type: "string", description: "Only up to this date (YYYY-MM-DD)." },
      deep: { type: "boolean", description: "True when the passages from a quick recall didn't answer it, or the user wants you to dig through their history. Put what the quick recall found into question." },
    },
    required: ["question"],
    run(a, { workers }) {
      const question = str(a.question);
      if (!question) return { error: "What should I look for?" };
      const started = Date.now();
      const found = yes(a.deep) ? undefined : recallIndex.search(question, { since: a.since ? str(a.since) : undefined, until: a.until ? str(a.until) : undefined });
      log("recall.search", { question, deep: !found, hits: found?.hits ?? 0, ms: Date.now() - started });
      if (found?.hits) {
        return {
          passages: found.text,
          note: "Answer from these if they answer the question, saying when it was said. If they don't, call recall again with deep true; never guess.",
        };
      }
      const task = workers.dispatch(`recall: ${question.slice(0, 40)}`, `${RECALL_TASK_PROMPT} ${question}`, homedir(), undefined, {
        readOnly: true,
        budgetUsd: RECALL_BUDGET_USD,
      });
      return {
        task_id: task.id,
        note: `${found ? "Nothing matched at once, so a" : "A"} search through all of their history has started. Say in a few words that you're going through their history; the answer comes when it finishes.`,
      };
    },
  },
  {
    name: "dispatch_task",
    description:
      "Start a background task for real work: anything that changes something (code, files, sending, booking), takes many steps, or needs research longer than a quick lookup. Returns at once with a task id; it starts right away, in parallel with any other tasks (never queued), and the result is reported later. For a plain question, use lookup instead. If the new work needs the result of a task that's still running (refine the note that task is saving), don't start a second task: send it to that task with message_task, which runs it right after, or put both steps in one task. Never use it to add or build a connector to a service: connectors are Claude connectors the user adds at claude.ai.",
    properties: {
      title: { type: "string", description: "Three to six words, speakable, e.g. 'fix failing login test'." },
      instructions: { type: "string", description: "Complete, self-contained instructions for the worker, including everything the user said that matters. The worker can't hear this conversation: put any text it needs in here word for word (a draft you just wrote, a name, an address)." },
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
        say_like: template("dispatched"),
        note: "It has only started. Say what it's doing now, by what it does, never the id, and never that it's done ('Saved…', 'Created…', 'Sent…'): you'll hear when it finishes.",
      };
    },
  },
  {
    name: "list_tasks",
    description:
      "List tasks with their status: every running one plus the latest finished ones. Use before telling the user anything about task progress. When the user asks about a task that isn't in the list (an older one, or they describe it by topic: 'the research on CRM pricing'), call again with query to search every task ever started, by title and instructions, before saying it isn't there.",
    properties: { query: { type: "string", description: "Words about the task, e.g. 'CRM research'. Omit for the usual list." } },
    run(a, { store, workers, attention }) {
      const query = a.query ? str(a.query) : "";
      const all = store.list();
      const tasks = query ? store.search(query) : [...all.filter(isActive), ...all.filter((t) => !isActive(t)).slice(0, 10)];
      const untold = tasks.filter((t) => FINISHED.includes(t.status) && attention.forget(t.id).length).map((t) => t.title);
      return {
        ...(query && !tasks.length ? { no_match: query, note: "No task ever started matches. Say so plainly and offer to start one." } : {}),
        tasks: tasks.map(brief),
        pending_decisions: workers.pendingDecisions(),
        ...(untold.length ? { not_yet_told: untold, note: "These finished and the user hasn't heard yet. Tell them each result briefly now." } : {}),
      };
    },
  },
  {
    name: "get_task",
    description: "Get the status, current activity and result of one task.",
    properties: { task_id: TASK_REF },
    required: ["task_id"],
    run(a, { store, attention }) {
      const t = store.find(str(a.task_id));
      if (!t) return { error: `No task matching "${str(a.task_id)}".`, tasks: store.list().slice(0, 5).map(brief) };
      if (FINISHED.includes(t.status)) attention.forget(t.id);
      return { ...brief(t), result: t.result?.slice(-2000), cost_usd: t.costUsd };
    },
  },
  {
    name: "message_task",
    description: "Send follow-up instructions to an existing task. Continues the same worker session, even if the task already finished. If the task is mid-step, the message is read when that step ends. Use it to land a finished task's branch ('merge your branch into main and delete it'): that task already knows its branch, so never start a new task for that.",
    properties: { task_id: TASK_REF, message: { type: "string" } },
    required: ["task_id", "message"],
    run: (a, { workers }) => brief(workers.followUp(str(a.task_id), str(a.message))),
  },
  {
    name: "cancel_task",
    description: "Stop a running task.",
    properties: { task_id: TASK_REF },
    required: ["task_id"],
    run: (a, { workers }) => brief(workers.cancel(str(a.task_id))),
  },
  {
    name: "answer_decision",
    description:
      "Answer a pending decision a worker asked for, with the user's own yes or no to that question. Never answer one yourself or from words about something else; if their answer is unclear, ask again. Use the decision id from the notice's [ref: …] tag; never say it aloud.",
    properties: {
      decision_id: { type: "string" },
      choice: { type: "string", description: "'yes', 'no', or one of the offered options." },
      note: { type: "string", description: "Anything extra the user said, e.g. 'but only push to a new branch'." },
    },
    required: ["choice"],
    async run(a, { workers, store }) {
      const choice = str(a.choice) || "no";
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
          note: "This decision was already answered; nothing changed. Do not answer it again.",
        };
      }
      return { answered: r.decision.id, task_id: r.decision.taskId, choice: r.choice };
    },
  },
  {
    name: "whats_new",
    description: "Get all updates and pending decisions not yet told to the user. Use when the user asks what's new, what's going on, or for a summary.",
    run: (_a, { store, workers, attention }) => ({
      updates: attention.takeAll().map((n) => n.text),
      pending_decisions: workers.pendingDecisions(),
      running: store.list().filter(isActive).map(brief),
    }),
  },
  {
    name: "list_projects",
    description: "List project folders the workers can work in.",
    run: () => ({ projects: listProjects() }),
  },
  {
    name: "set_autonomy",
    description:
      "Change how much workers do without asking. careful: ask before anything unfamiliar. balanced (default): ask only before risky steps like pushing, sending, deleting or editing outside the project. autonomous: never ask. Use when the user says things like 'stop asking me', 'auto mode', 'I trust it', or 'ask me before everything'.",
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
    description: "Open a website or an app on the user's Mac screen, e.g. 'github.com' or 'Calendar'. Only useful if they will look at the screen.",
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
    description:
      "The user takes a task over on the Mac's screen. Use when they say 'my controls' (as a pilot takes the controls), or want to see, pull up, open or take over a task. Opens its real session in Terminal; if Ion was working on it, the work keeps going there in front of them and they steer it. Ion says nothing more about it until they hand it back. Works the same for a finished task: they can open it to read the whole session or carry on typing, whoever had it. If they don't say which task, leave task_id out: it takes the only running task, or the one that finished last when none is running. Reply with the say_like line, as a pilot confirms the handover, plus at most a few words from the note.",
    properties: { task_id: { ...TASK_REF, description: `${TASK_REF.description} Leave out when only one task is running, or for the one that just finished.` } },
    async run(a, { store, controls }) {
      let ref = str(a.task_id);
      if (!ref) {
        const active = store.list().filter(isActive);
        const pick = active.length ? active : latestFinished(store);
        if (pick.length !== 1) return { error: "Which task? Ask the user, naming them by what they do.", tasks: (active.length ? active : store.list().slice(0, 5)).map(brief) };
        ref = pick[0].id;
      }
      try {
        const r = await controls.give(ref);
        if (r.alreadyOnScreen) return { task: brief(r.task), say_like: template("controlsGiven"), note: "It's already open on their screen." };
        if (r.keepsGoing) {
          return {
            task: brief(r.task),
            say_like: template("controlsGivenRunning"),
            note: "The work carries on in a terminal window in front of them; they watch and steer it there. Don't say it stopped. Anything it was waiting to ask is theirs to decide on screen. When they say 'your controls' or close it, Ion takes it back.",
          };
        }
        return {
          task: brief(r.task),
          say_like: template("controlsGiven"),
          note: "It's open in a terminal window, where they can carry on typing. When they say 'your controls' or close it, Ion takes it back.",
        };
      } catch (err) {
        return { error: firstLine(err), tasks: store.list().slice(0, 5).map(brief) };
      }
    },
  },
  {
    name: "take_controls",
    description:
      "The user hands a task back to Ion: 'your controls', 'take it from here', 'you can carry on'. Closes its session on their screen if it's still open, reads what they did there, and carries on if there's work left. Put anything they want done next in message. Leave task_id out when only one task is with them. Reply with the say_like line, as a pilot confirms the handover, plus at most a few words.",
    properties: {
      task_id: { ...TASK_REF, description: `${TASK_REF.description} Leave out when the user has only one task on screen.` },
      message: { type: "string", description: "What they want Ion to do next with it, if they said." },
    },
    async run(a, { store, controls }) {
      const ref = str(a.task_id) || controls.onlyWithUser()?.id;
      if (!ref) return { error: "Which task? Ask the user, naming them by what they do.", on_their_screen: store.list().filter((t) => t.status === "with_you").map(brief) };
      try {
        const r = await controls.take(ref, a.message ? str(a.message) : undefined);
        if (!r.changed) return { task: brief(r.task), note: r.carryingOn ? "Ion already had the controls of this one; the message was passed on." : "Ion already had the controls of this one." };
        return {
          task: brief(r.task),
          say_like: template("controlsTaken"),
          note: [r.closedOnScreen ? "Ion closed it on their screen." : "", r.carryingOn ? "Ion is carrying on with it and will report when done." : "There was nothing left to do on it."].filter(Boolean).join(" "),
        };
      } catch (err) {
        return { error: firstLine(err) };
      }
    },
  },
  {
    name: "list_outside_sessions",
    description:
      "List Claude Code sessions running on the Mac that Ion didn't start (in a terminal or the Claude app), with their folder and how long they've run. Use when the user asks what else is running, or about Claude sessions outside Ion's tasks. Ion can see these but not their progress, and can't message or stop them.",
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
    description: "List the user's Apple Shortcuts. Shortcuts can call people, send messages, control the home, and more.",
    async run() {
      const { stdout } = await sh("shortcuts", ["list"], { timeout: 15_000 });
      return { shortcuts: stdout.split("\n").filter(Boolean).slice(0, 150) };
    },
  },
  {
    name: "run_shortcut",
    description: "Run one of the user's Apple Shortcuts by exact name. Shortcuts can call or message people, so say what it will do and get a clear yes first.",
    properties: {
      name: { type: "string" },
      input: { type: "string", description: "Text passed to the shortcut as input, if it takes any." },
      user_confirmed: { type: "boolean", description: "True only after the user said yes to running it." },
    },
    required: ["name", "user_confirmed"],
    async run(a) {
      if (!yes(a.user_confirmed)) return { error: "Tell the user what this shortcut will do and get a clear yes first, then call again with user_confirmed true." };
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
        } catch {}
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
    description: `Change Ion's speaking voice. Takes effect right after this reply, in a fresh session. Voices: ${VOICES.join(", ")}.`,
    properties: { voice: { type: "string", enum: VOICES } },
    required: ["voice"],
    run(a, { control }) {
      const voice = str(a.voice).toLowerCase();
      if (!(VOICES as readonly string[]).includes(voice)) return { error: `Unknown voice. Available: ${VOICES.join(", ")}.` };
      settings.set({ voice });
      control({ type: "reset_session" });
      return { voice, note: "Say one short line; the new voice starts right after it." };
    },
  },
  {
    name: "give_feedback",
    description:
      "Record the user's feedback about you: something to improve, a bug, a skill or capability to gain, or praise. Call it whenever they say what you should do better or differently, 'you should be able to…', 'that was annoying', 'I wish you…'. Improvements and skills are stored, ranked and can be built on a separate branch. Rate from what they said; ask at most one short question, and only if it's unclear what should change.",
    properties: {
      what: { type: "string", description: "The user's own words, close to verbatim, with any example they gave." },
      summary: { type: "string", description: "One short speakable line, e.g. 'shorter task updates'." },
      kind: { type: "string", enum: FEEDBACK_KINDS, description: "bug: something broke or went wrong. improvement: works, could be better. skill: a new thing to be able to do. praise: something to keep." },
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
    description: "The improvement list: open feedback items by priority and their build status, or one item by its id or words from its summary. Use before saying anything about improvements.",
    properties: { feedback_id: { type: "string" } },
    async run(a, ctx) {
      await loop(ctx).reconcile().catch(() => []);
      return loop(ctx).status(a.feedback_id ? str(a.feedback_id) : undefined);
    },
  },
  {
    name: "act_on_feedback",
    description:
      "Act on a feedback item. build: start building it on its own branch (the user said 'build it', 'do it', 'go'). merge: put a built, tested improvement into Ion. First name it and say in one sentence what it changes for the user (not just 'it changes my code'), then merge only on their own clear yes. If the Ion repo has uncommitted changes, merge sets them aside and puts them back by itself; don't ask about them, just relay its set_aside note. discard: drop it and delete its branch (needs a yes). park: keep it for later. rerate: change impact, frequency, urgency or effort.",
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
          return { ...l.brief(f), note: f.status === "queued" ? "Another improvement is building; this one starts next." : "Building on its own branch. I'll report when it's tested." };
        }
        case "merge":
          if (!yes(a.user_confirmed)) return { error: MERGE_ASK };
          {
            const refused = await checkSpoken("yes", `merge ${speakable(l, id)}`);
            if (refused) return { not_merged: true, ...refused, how_to_ask: MERGE_ASK };
          }
          return await mergeSettingAside(l, id);
        case "discard":
          if (!yes(a.user_confirmed)) return { error: "Get a clear yes to drop it and delete its branch, then call again with user_confirmed true." };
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
    description:
      "How the improvement loop builds. off: only log feedback. ask (default): propose each item, build when the user says so. auto_small: build small, safe fixes straight away; bigger or permission-related ones still wait. Merging always needs a yes. Use for 'just fix small stuff yourself' or 'stop changing yourself'.",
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
    description: "The user's current local time, date and time zone. Use for 'what time is it', 'what day is it', or anything relative to now.",
    run: () => localNow(),
  },
  {
    name: "spending",
    description:
      "What Ion has cost: Claude Code task spend, plus OpenAI spend when an admin key is set. Use when the user asks what Ion costs, how much they've spent, or about the bill. Say the totals in dollars, rounded; if OpenAI is unavailable, say only Claude tasks are counted.",
    properties: { period: { type: "string", enum: [...COST_PERIODS], description: "today, week (last 7 days), month (last 30 days) or all. Default month." } },
    run: (a, { store }) => {
      const period = (COST_PERIODS as readonly string[]).includes(str(a.period)) ? (str(a.period) as CostPeriod) : "month";
      return spending(store.list(), period);
    },
  },
  {
    name: "end_conversation",
    description: "Close the conversation when the user says goodbye, thanks that's all, or is clearly done. Say a short goodbye with it. Ion keeps working and will speak up for updates.",
    run(_a, { control }) {
      control({ type: "end_conversation" });
      return { ok: true, note: "Say a short goodbye. Ion keeps listening for the wake phrase and will speak up for updates." };
    },
  },
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

export const realtimeTools = TOOLS.map(({ name, description, properties = {}, required }) => ({
  type: "function" as const,
  name,
  description,
  parameters: { type: "object", properties, ...(required ? { required } : {}) },
}));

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

export async function mergeSettingAside(loop: FeedbackLoop, id: string) {
  const repo = loop.repo;
  const dirty = (await git(repo, ["diff", "--name-only", "HEAD"])).split("\n").filter(Boolean);
  if (!dirty.length) return loop.merge(id);
  const tag = `ion: set aside to merge ${id} at ${new Date().toISOString()}`;
  await git(repo, ["stash", "push", "-m", tag]);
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
