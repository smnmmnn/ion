import { homedir } from "node:os";
import { basename } from "node:path";
import { isActive, type Task, type TaskStatus } from "./store.js";
import { screenCommand } from "./controls.js";
import type { DecisionInfo } from "./workers.js";

/** Where a task sits in the on-screen list: what needs the user, what's working, what's done. */
export type TaskGroup = "needs_you" | "running" | "recent";

/** One row of the task overview window in ion-ear. Shaped for the screen, not for speech. */
export interface TaskRow {
  id: string;
  title: string;
  /** The project name, or the folder's name for tasks started outside a project. */
  project: string;
  folder: string;
  status: TaskStatus;
  group: TaskGroup;
  /** One line under the title: the question waiting, what it's doing, the summary or the error. */
  detail: string;
  createdAt: string;
  updatedAt: string;
  costUsd?: number;
  /** "session": reopens the session itself. "handover": a running task moves to the screen and keeps going there ("my controls"). null: no session yet. */
  opensAs: "session" | "handover" | null;
  decision?: { id: string; question: string; options: string[] };
  /** Full text for the detail pane. */
  instructions: string;
  result?: string;
  followUpsQueued: number;
}

export interface Overview {
  generatedAt: string;
  counts: Record<TaskGroup, number>;
  tasks: TaskRow[];
}

export interface OverviewOptions {
  /** Finished tasks older than this are left out. */
  recentWithinMs?: number;
  /** At most this many finished tasks. */
  recentLimit?: number;
}

const DAY = 24 * 60 * 60 * 1000;

/** A short project label: the project, "Ion" for improvement builds (they run in a worktree), "Home", or the folder name. */
export function projectLabel(t: Pick<Task, "project" | "cwd" | "feedbackId">, home = homedir()): string {
  if (t.project) return t.project;
  if (t.feedbackId) return "Ion";
  if (t.cwd.replace(/\/+$/, "") === home) return "Home";
  return basename(t.cwd);
}
const firstLine = (s: string) => s.trim().split("\n")[0].slice(0, 200);

function detailFor(t: Task, decision?: DecisionInfo): string {
  if (decision) return `Wants to ${decision.question}`;
  switch (t.status) {
    case "running":
      return t.lastActivity ? firstLine(t.lastActivity) : "Starting…";
    case "waiting_decision":
      return "Waiting for your answer";
    case "with_you":
      return "On your screen";
    case "done":
      return t.summary ? firstLine(t.summary) : "Done";
    case "failed":
      return t.error ? firstLine(t.error) : "Failed";
    case "cancelled":
      return "Cancelled";
  }
}

/**
 * The task list for the screen: tasks waiting on a decision first, then running ones, then
 * recently finished ones, each newest-update first.
 */
export function taskOverview(tasks: Task[], decisions: DecisionInfo[], now = Date.now(), opts: OverviewOptions = {}): Overview {
  const { recentWithinMs = 7 * DAY, recentLimit = 30 } = opts;
  const byTask = new Map(decisions.map((d) => [d.taskId, d]));
  const rows: TaskRow[] = [];
  let recent = 0;
  const newestFirst = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const t of newestFirst) {
    const decision = byTask.get(t.id);
    const group: TaskGroup = decision || t.status === "waiting_decision" ? "needs_you" : isActive(t) || t.status === "with_you" ? "running" : "recent";
    if (group === "recent") {
      if (now - Date.parse(t.updatedAt) > recentWithinMs || recent >= recentLimit) continue;
      recent++;
    }
    const cmd = screenCommand(t);
    rows.push({
      id: t.id,
      title: t.title,
      project: projectLabel(t),
      folder: t.cwd,
      status: t.status,
      group,
      detail: detailFor(t, decision),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      ...(t.costUsd !== undefined ? { costUsd: t.costUsd } : {}),
      opensAs: !cmd ? null : isActive(t) ? "handover" : "session",
      ...(decision ? { decision: { id: decision.id, question: decision.question, options: decision.options } } : {}),
      instructions: t.instructions,
      ...(t.result ? { result: t.result } : t.error ? { result: t.error } : {}),
      followUpsQueued: t.followUps.length,
    });
  }
  const order: Record<TaskGroup, number> = { needs_you: 0, running: 1, recent: 2 };
  rows.sort((a, b) => order[a.group] - order[b.group] || b.updatedAt.localeCompare(a.updatedAt));
  const counts = { needs_you: 0, running: 0, recent: 0 };
  for (const r of rows) counts[r.group]++;
  return { generatedAt: new Date(now).toISOString(), counts, tasks: rows };
}
