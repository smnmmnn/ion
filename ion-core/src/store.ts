import { join } from "node:path";
import { config } from "./config.js";
import type { Autonomy } from "./settings.js";
import { readJson, writeJson } from "./util.js";

export type TaskStatus = "running" | "waiting_decision" | "with_you" | "done" | "failed" | "cancelled";

export interface Task {
  id: string;
  title: string;
  instructions: string;
  project?: string;
  cwd: string;
  status: TaskStatus;
  sessionId?: string;
  createdAt: string;
  updatedAt: string;
  lastActivity?: string;
  summary?: string;
  result?: string;
  error?: string;
  costUsd?: number;
  followUps: string[];
  autonomy?: Autonomy;
  feedbackId?: string;
  protectedPaths?: string[];
  budgetUsd?: number;
  withYouSince?: string;
  unfinished?: boolean;
  statusBefore?: TaskStatus;
  readOnly?: boolean;
}

export const isActive = (t: Pick<Task, "status">) => t.status === "running" || t.status === "waiting_decision";

export type TaskExtras = Pick<Task, "feedbackId" | "protectedPaths" | "budgetUsd" | "autonomy" | "readOnly">;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const STOP = new Set(["the", "a", "an", "task", "tasks", "one", "about", "that", "this", "for", "on", "of", "to", "and", "with"]);

export class TaskStore {
  private file = join(config.home, "tasks.json");
  private tasks = new Map<string, Task>();
  private counter = 0;
  readonly interrupted: Task[] = [];

  constructor() {
    const list = readJson<Task[]>(this.file, []);
    if (list.length) {
      for (const t of list) {
        if (isActive(t)) {
          t.status = "failed";
          t.error = "ion-core restarted while this task was running; ask to continue it.";
          this.interrupted.push(t);
        }
        this.tasks.set(t.id, t);
        this.counter = Math.max(this.counter, Number(t.id.slice(1)) || 0);
      }
      this.save();
    }
  }

  create(fields: Pick<Task, "title" | "instructions" | "cwd" | "project"> & TaskExtras): Task {
    const now = new Date().toISOString();
    const task: Task = { ...fields, id: `t${++this.counter}`, status: "running", createdAt: now, updatedAt: now, followUps: [] };
    this.tasks.set(task.id, task);
    this.save();
    return task;
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id.toLowerCase().replace(/\s+/g, ""));
  }

  update(id: string, patch: Partial<Task>): Task {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`unknown task ${id}`);
    Object.assign(task, patch, { updatedAt: new Date().toISOString() });
    this.save();
    return task;
  }

  find(ref: string): Task | undefined {
    const byId = this.get(ref);
    if (byId) return byId;
    const words = norm(ref).split(" ").filter((w) => w && !STOP.has(w));
    if (!words.length) return undefined;
    const scored = this.list()
      .map((t) => {
        const hay = norm(`${t.title} ${t.project ?? ""}`);
        const body = norm(t.instructions);
        return { t, hits: words.filter((w) => hay.includes(w)).length, deep: words.filter((w) => body.includes(w)).length };
      })
      .filter((x) => x.hits > 0 || x.deep >= Math.ceil(words.length / 2))
      .sort((a, b) => b.hits - a.hits || b.deep - a.deep || Number(isActive(b.t)) - Number(isActive(a.t)));
    return scored[0]?.t;
  }

  search(ref: string, limit = 10): Task[] {
    const words = norm(ref).split(" ").filter((w) => w.length > 2 && !STOP.has(w));
    if (!words.length) return [];
    return this.list()
      .map((t) => {
        const hay = norm(`${t.title} ${t.project ?? ""} ${t.instructions} ${t.summary ?? ""}`);
        return { t, hits: words.filter((w) => hay.includes(w)).length };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, limit)
      .map((x) => x.t);
  }

  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private save() {
    writeJson(this.file, [...this.tasks.values()]);
  }
}
