import { join } from "node:path";
import { config } from "./config.js";
import type { Autonomy } from "./settings.js";
import { readJson, writeJson } from "./util.js";

/** with_you: the user has the controls, with the session open on their screen; Ion's worker is stopped. */
export type TaskStatus = "running" | "waiting_decision" | "with_you" | "done" | "failed" | "cancelled";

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
  /** Set for tasks that build a feedback item (f1, f2, ...): the feedback loop reports on them. */
  feedbackId?: string;
  /** Files or folders the worker may only edit after a spoken yes, whatever the autonomy level. */
  protectedPaths?: string[];
  /** Spending cap for the worker session, in USD. */
  budgetUsd?: number;
  /** When the user took the controls (status with_you). */
  withYouSince?: string;
  /** True when Ion was still working on it when the user took the controls, so Ion carries on when it gets them back. */
  unfinished?: boolean;
  /** The status it had when the user took the controls, put back if Ion gets them back with nothing left to do. */
  statusBefore?: TaskStatus;
}

/** Running or waiting on a decision: not finished yet. */
export const isActive = (t: Pick<Task, "status">) => t.status === "running" || t.status === "waiting_decision";

export type TaskExtras = Pick<Task, "feedbackId" | "protectedPaths" | "budgetUsd" | "autonomy">;

/** Tiny JSON-file task registry. Good enough for one user on one machine. */
export class TaskStore {
  private file = join(config.home, "tasks.json");
  private tasks = new Map<string, Task>();
  private counter = 0;

  constructor() {
    const list = readJson<Task[]>(this.file, []);
    if (list.length) {
      for (const t of list) {
        if (isActive(t)) {
          t.status = "failed";
          t.error = "ion-core restarted while this task was running; ask to continue it.";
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

  /**
   * Find a task by id or by what the user calls it ("the login fix"), since ids are never spoken.
   * Exact id first, then the most recent task whose title contains the words, active tasks first.
   */
  find(ref: string): Task | undefined {
    const byId = this.get(ref);
    if (byId) return byId;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    const STOP = new Set(["the", "a", "an", "task", "one", "about", "that", "this", "for", "on", "of", "to"]);
    const words = norm(ref).split(" ").filter((w) => w && !STOP.has(w));
    if (!words.length) return undefined;
    const scored = this.list()
      .map((t) => {
        const hay = norm(`${t.title} ${t.project ?? ""}`);
        return { t, hits: words.filter((w) => hay.includes(w)).length };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits || Number(isActive(b.t)) - Number(isActive(a.t)));
    return scored[0]?.t;
  }

  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private save() {
    writeJson(this.file, [...this.tasks.values()]);
  }
}
