import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import type { Autonomy } from "./settings.js";

export type TaskStatus = "running" | "waiting_decision" | "done" | "failed" | "cancelled";

export interface Task {
  id: string; // short and speakable: t1, t2, ...
  title: string;
  instructions: string;
  project?: string;
  cwd: string;
  status: TaskStatus;
  sessionId?: string; // Claude Code session, used to resume for follow-ups
  createdAt: string;
  updatedAt: string;
  lastActivity?: string;
  summary?: string; // short spoken summary
  result?: string; // full final message
  error?: string;
  costUsd?: number;
  followUps: string[];
  /** Overrides the global autonomy level for this task. */
  autonomy?: Autonomy;
}

/** Tiny JSON-file task registry. Good enough for one user on one machine. */
export class TaskStore {
  private file = join(config.home, "tasks.json");
  private tasks = new Map<string, Task>();
  private counter = 0;

  constructor() {
    if (existsSync(this.file)) {
      const list = JSON.parse(readFileSync(this.file, "utf8")) as Task[];
      for (const t of list) {
        if (t.status === "running" || t.status === "waiting_decision") {
          t.status = "failed";
          t.error = "ion-core restarted while this task was running; ask to continue it.";
        }
        this.tasks.set(t.id, t);
        this.counter = Math.max(this.counter, Number(t.id.slice(1)) || 0);
      }
      this.save();
    }
  }

  create(fields: Pick<Task, "title" | "instructions" | "cwd" | "project">): Task {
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

  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private save() {
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify([...this.tasks.values()], null, 2));
    renameSync(tmp, this.file);
  }
}
