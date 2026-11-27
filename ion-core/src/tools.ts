import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Attention } from "./attention.js";
import { config } from "./config.js";
import type { CoreMessage } from "./protocol.js";
import { lookup } from "./lookup.js";
import { remember } from "./memory.js";
import { AUTONOMY_LEVELS, settings, VOICES, type Autonomy } from "./settings.js";
import { TaskStore, type Task } from "./store.js";
import { Workers } from "./workers.js";

/** Function tools exposed to the realtime voice model (OpenAI Realtime "function" tool format). */
export const realtimeTools = [
  {
    type: "function",
    name: "lookup",
    description:
      "Answer a question right now from the user's email, calendar, meeting notes, documents, files or the web. Read-only, takes about 5-15 seconds, and you get the answer back to say in this turn. Use it for any question that needs real data: 'what's my most important email', 'when is my next meeting', 'what did Mia send me'.",
    parameters: {
      type: "object",
      properties: { question: { type: "string", description: "The question, complete and self-contained, with any names or dates the user mentioned." } },
      required: ["question"],
    },
  },
  {
    type: "function",
    name: "dispatch_task",
    description:
      "Start a background task for real work: anything that changes something (code, files, sending, booking), takes many steps, or needs research longer than a quick lookup. Returns at once with a task id; the result is reported later. For a plain question, use lookup instead.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Three to six words, speakable, e.g. 'fix failing login test'." },
        instructions: { type: "string", description: "Complete, self-contained instructions for the worker, including everything the user said that matters." },
        project: { type: "string", description: "Project folder name if the task is about a codebase. Omit for general tasks." },
      },
      required: ["title", "instructions"],
    },
  },
  {
    type: "function",
    name: "list_tasks",
    description: "List recent tasks with their status. Use before telling the user anything about task progress.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "get_task",
    description: "Get the status, current activity and result of one task.",
    parameters: { type: "object", properties: { task_id: { type: "string" } }, required: ["task_id"] },
  },
  {
    type: "function",
    name: "message_task",
    description: "Send follow-up instructions to an existing task. Continues the same worker session, even if the task already finished.",
    parameters: {
      type: "object",
      properties: { task_id: { type: "string" }, message: { type: "string" } },
      required: ["task_id", "message"],
    },
  },
  {
    type: "function",
    name: "cancel_task",
    description: "Stop a running task.",
    parameters: { type: "object", properties: { task_id: { type: "string" } }, required: ["task_id"] },
  },
  {
    type: "function",
    name: "answer_decision",
    description: "Answer a pending decision a worker asked for. Use the decision id from the notice (d1, d2, ...).",
    parameters: {
      type: "object",
      properties: {
        decision_id: { type: "string" },
        choice: { type: "string", description: "'yes', 'no', or one of the offered options." },
        note: { type: "string", description: "Anything extra the user said, e.g. 'but only push to a new branch'." },
      },
      required: ["choice"],
    },
  },
  {
    type: "function",
    name: "whats_new",
    description: "Get all updates and pending decisions not yet told to the user. Use when the user asks what's new, what's going on, or for a summary.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "list_projects",
    description: "List project folders the workers can work in.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "set_autonomy",
    description:
      "Change how much workers do without asking. careful: ask before anything unfamiliar. balanced (default): ask only before risky steps like pushing, sending, deleting or editing outside the project. autonomous: never ask. Use when the user says things like 'stop asking me', 'auto mode', 'I trust it', or 'ask me before everything'.",
    parameters: {
      type: "object",
      properties: {
        level: { type: "string", enum: AUTONOMY_LEVELS },
        task_id: { type: "string", description: "Only for this task. Omit to change it for all tasks." },
      },
      required: ["level"],
    },
  },
  {
    type: "function",
    name: "open_on_mac",
    description: "Open a website or an app on the user's Mac screen, e.g. 'linkedin.com' or 'Calendar'. Only useful if they will look at the screen.",
    parameters: { type: "object", properties: { target: { type: "string", description: "A URL or domain, or an app name." } }, required: ["target"] },
  },
  {
    type: "function",
    name: "list_shortcuts",
    description: "List the user's Apple Shortcuts. Shortcuts can call people, send messages, control the home, and more.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "run_shortcut",
    description: "Run one of the user's Apple Shortcuts by exact name. Shortcuts can call or message people, so say what it will do and get a clear yes first.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
        input: { type: "string", description: "Text passed to the shortcut as input, if it takes any." },
        user_confirmed: { type: "boolean", description: "True only after the user said yes to running it." },
      },
      required: ["name", "user_confirmed"],
    },
  },
  {
    type: "function",
    name: "set_voice",
    description: `Change Ion's speaking voice. Takes effect right after this reply, in a fresh session. Voices: ${VOICES.join(", ")}.`,
    parameters: { type: "object", properties: { voice: { type: "string", enum: VOICES } }, required: ["voice"] },
  },
  {
    type: "function",
    name: "remember",
    description:
      "Save a lasting fact about the user to your memory: names and spellings, people they work with, preferences, corrections. Call it whenever the user corrects you or says 'remember'. Never say you'll remember something without calling this.",
    parameters: { type: "object", properties: { fact: { type: "string", description: "One self-contained sentence, e.g. 'Sam Taylor (with an H) is a collaborator on the design project.'" } }, required: ["fact"] },
  },
  {
    type: "function",
    name: "end_conversation",
    description: "Close the conversation when the user says goodbye, thanks that's all, or is clearly done. Say a short goodbye with it. Ion keeps working and will speak up for updates.",
    parameters: { type: "object", properties: {} },
  },
] as const;

const run = promisify(execFile);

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

function brief(t: Task) {
  return { id: t.id, title: t.title, status: t.status, project: t.project, activity: t.lastActivity, summary: t.summary, error: t.error };
}

export class ToolHandler {
  constructor(
    private store: TaskStore,
    private workers: Workers,
    private attention: Attention,
    /** Sends control messages (end_conversation, reset_session) to the ear. */
    private control: (msg: CoreMessage) => void = () => {},
  ) {}

  async handle(name: string, rawArgs: string): Promise<unknown> {
    const args = (rawArgs ? JSON.parse(rawArgs) : {}) as Record<string, string | undefined>;
    switch (name) {
      case "lookup": {
        const r = await lookup(args.question ?? "");
        if (r.answer) return { answer: r.answer };
        return { error: `Couldn't get a quick answer (${r.error}). Offer to start a task for it instead.` };
      }
      case "dispatch_task": {
        let cwd = config.defaultCwd;
        let project: string | undefined;
        if (args.project) {
          project = resolveProject(args.project);
          if (!project) return { error: `No project matching "${args.project}".`, available: listProjects() };
          cwd = join(config.projectsRoot, project);
        }
        const task = this.workers.dispatch(args.title ?? "untitled task", args.instructions ?? args.title ?? "", cwd, project);
        return { task_id: task.id, title: task.title, project: project ?? null };
      }
      case "list_tasks":
        return { tasks: this.store.list().slice(0, 10).map(brief), pending_decisions: this.workers.pendingDecisions() };
      case "get_task": {
        const t = this.store.get(args.task_id ?? "");
        if (!t) return { error: `No task ${args.task_id}.` };
        return { ...brief(t), result: t.result?.slice(-2000), cost_usd: t.costUsd };
      }
      case "message_task":
        return brief(this.workers.followUp(args.task_id ?? "", args.message ?? ""));
      case "cancel_task":
        return brief(this.workers.cancel(args.task_id ?? ""));
      case "answer_decision": {
        const r = this.workers.answer(args.decision_id, args.choice ?? "no", args.note);
        if (r.alreadyAnswered) {
          return {
            already_answered: r.decision.id,
            task_id: r.decision.taskId,
            choice: r.choice,
            note: "This decision was already answered; nothing changed. Do not answer it again.",
          };
        }
        return { answered: r.decision.id, task_id: r.decision.taskId, choice: r.choice };
      }
      case "whats_new":
        return {
          updates: this.attention.takeAll().map((n) => n.text),
          pending_decisions: this.workers.pendingDecisions(),
          running: this.store.list().filter((t) => t.status === "running" || t.status === "waiting_decision").map(brief),
        };
      case "list_projects":
        return { projects: listProjects() };
      case "set_autonomy": {
        const level = args.level as Autonomy;
        if (!AUTONOMY_LEVELS.includes(level)) return { error: `level must be one of ${AUTONOMY_LEVELS.join(", ")}` };
        return this.workers.setAutonomy(level, args.task_id);
      }
      case "open_on_mac": {
        const target = (args.target ?? "").trim();
        if (!target) return { error: "Nothing to open." };
        const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) || /^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(target);
        const url = isUrl && !/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? `https://${target}` : target;
        try {
          await run("open", isUrl ? [url] : ["-a", target], { timeout: 10_000 });
          return { opened: isUrl ? url : target };
        } catch (err) {
          return { error: `Could not open ${target}: ${err instanceof Error ? err.message.split("\n")[0] : err}` };
        }
      }
      case "list_shortcuts": {
        const { stdout } = await run("shortcuts", ["list"], { timeout: 15_000 });
        return { shortcuts: stdout.split("\n").filter(Boolean).slice(0, 150) };
      }
      case "run_shortcut": {
        if (String(args.user_confirmed) !== "true") return { error: "Tell the user what this shortcut will do and get a clear yes first, then call again with user_confirmed true." };
        const dir = mkdtempSync(join(tmpdir(), "ion-shortcut-"));
        try {
          const out = join(dir, "output.txt");
          const cli = ["run", args.name ?? "", "--output-path", out, "--output-type", "public.plain-text"];
          if (args.input) {
            writeFileSync(join(dir, "input.txt"), args.input);
            cli.push("--input-path", join(dir, "input.txt"));
          }
          await run("shortcuts", cli, { timeout: 60_000 });
          let output = "";
          try {
            output = readFileSync(out, "utf8").slice(0, 2000);
          } catch {
            // shortcut produced no output
          }
          return { ran: args.name, output };
        } catch (err) {
          return { error: `Shortcut failed: ${err instanceof Error ? err.message.split("\n")[0] : err}` };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      case "set_voice": {
        const voice = (args.voice ?? "").toLowerCase();
        if (!(VOICES as readonly string[]).includes(voice)) return { error: `Unknown voice. Available: ${VOICES.join(", ")}.` };
        settings.set({ voice });
        this.control({ type: "reset_session" });
        return { voice, note: "Say one short line; the new voice starts right after it." };
      }
      case "remember":
        return { remembered: remember(args.fact ?? "") };
      case "end_conversation":
        this.control({ type: "end_conversation" });
        return { ok: true, note: "Say a short goodbye. Ion keeps listening for the wake phrase and will speak up for updates." };
      default:
        return { error: `Unknown tool ${name}` };
    }
  }
}
