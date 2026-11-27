import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Attention } from "./attention.js";
import { config } from "./config.js";
import { TaskStore, type Task } from "./store.js";
import { Workers } from "./workers.js";

/** Function tools exposed to the realtime voice model (OpenAI Realtime "function" tool format). */
export const realtimeTools = [
  {
    type: "function",
    name: "dispatch_task",
    description:
      "Start a background worker (a Claude Code agent on the user's Mac) for any real work: coding, files, research, email, calendar, Slack, anything that takes more than a quick answer. Returns immediately with a task id; the worker reports back later.",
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
] as const;

function listProjects(): string[] {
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
  constructor(private store: TaskStore, private workers: Workers, private attention: Attention) {}

  async handle(name: string, rawArgs: string): Promise<unknown> {
    const args = (rawArgs ? JSON.parse(rawArgs) : {}) as Record<string, string | undefined>;
    switch (name) {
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
        const d = this.workers.answer(args.decision_id, args.choice ?? "no", args.note);
        return { answered: d.id, task_id: d.taskId, choice: args.choice };
      }
      case "whats_new":
        return {
          updates: this.attention.takeAll().map((n) => n.text),
          pending_decisions: this.workers.pendingDecisions(),
          running: this.store.list().filter((t) => t.status === "running" || t.status === "waiting_decision").map(brief),
        };
      case "list_projects":
        return { projects: listProjects() };
      default:
        return { error: `Unknown tool ${name}` };
    }
  }
}
