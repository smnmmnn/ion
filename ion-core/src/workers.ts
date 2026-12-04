import { query, type CanUseTool, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { Attention } from "./attention.js";
import { config } from "./config.js";
import { log } from "./log.js";
import { notice } from "./phrasing.js";
import { classify, isReadOnlyTool, WORKER_PERMISSIONS } from "./policy.js";
import { settings, type Autonomy } from "./settings.js";
import path from "node:path";
import { recordServer } from "./recall.js";
import { isActive, TaskStore, type Task, type TaskExtras } from "./store.js";

const WORKER_PROMPT = `You are a background worker for Ion, a voice-first assistant. The user is away from the screen and hears about your work only through short spoken updates.
- Work on your own. Do not stop to ask clarifying questions unless you are truly blocked; make sensible assumptions and state them at the end.
- Risky or outbound actions (pushing, sending, deleting, publishing) go through a permission check that asks the user by voice. That is expected; just proceed and let the check do its job.
- Websites without an API (social networks, booking sites and the like): use Claude in Chrome. It is the user's own Chrome, signed in as them. Open your own tab and leave their other tabs alone. Act like a careful person: few pages, normal pace, never bulk-visit profiles or scrape. Reading is fine; anything that acts as the user (sending, posting, connecting, liking, commenting, accepting, buying) is asked by voice first. Never enter passwords or codes: if a site needs a sign-in, stop and say so.
- End your final message with a line that starts with "SPOKEN SUMMARY:" followed by one short, plain sentence that can be read aloud: the outcome. Add a second only for something the user must decide. They hear it while doing something else, often mid-conversation, and ask for more when they want it (your full final message stays available). No code, no long paths.`;

export interface Decision {
  id: string; // d1, d2, ...
  taskId: string;
  question: string;
  options: string[];
  createdAt: number;
  /** When it was last spoken; cleared when a reminder is queued. */
  announcedAt?: number;
  reminders: number;
  resolve: (answer: { choice: string; note?: string }) => void;
}

export type DecisionInfo = Omit<Decision, "resolve">;

export interface AnswerResult {
  decision: DecisionInfo;
  /** The choice that actually took effect (the first answer, for a repeat). */
  choice: string;
  /** True when this decision was already answered and this call changed nothing. */
  alreadyAnswered: boolean;
}

interface Answered {
  decision: DecisionInfo;
  choice: string;
  note?: string;
  at: number;
}

const YES = /^(y|yes|yeah|yep|sure|ok|okay|allow|approve|approved|go|go ahead|do it|confirm|nod)\b/i;
/** An answer without a decision id this soon after another answer is taken as a repeat of it. */
const DUPLICATE_WINDOW_MS = 5000;
/** A spoken decision nobody answered (e.g. drowned out by the user talking) is repeated after this long. */
const REMINDER_AFTER_MS = 60_000;
const MAX_REMINDERS = 3;
const ANSWERED_HISTORY = 50;
const READ_ONLY_BLOCKED = ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"];

function spokenSummary(result: string): string {
  const marker = result.lastIndexOf("SPOKEN SUMMARY:");
  const text = marker >= 0 ? result.slice(marker + "SPOKEN SUMMARY:".length) : result.split(/\n\s*\n/).pop() ?? result;
  return text.trim().slice(0, 600);
}

function describeTool(name: string, input: Record<string, unknown>): string {
  if (name === "Bash") return `running ${String(input.command ?? "").slice(0, 80)}`;
  if (input.file_path) return `${name.toLowerCase()} ${String(input.file_path).split("/").slice(-2).join("/")}`;
  if (input.pattern) return `searching for ${String(input.pattern).slice(0, 60)}`;
  return `using ${name}`;
}

/**
 * What a worker is told when the user hands a task back ("your controls") after having it open on
 * their screen: read what they did first, then carry on or do what they asked.
 */
export function handBackPrompt(unfinished: boolean, steps: string[]): string {
  return [
    `The user had the controls: this session was open on their screen, and they've handed it back to you ("your controls"). Messages after your last turn are from them working on screen. Read those, and check what changed (for code: git status and git diff), before doing anything.`,
    unfinished
      ? "The task wasn't finished when they took over, and it may have kept going on screen. If it isn't finished yet, carry on from where things stand now. If it finished on screen, don't redo it. Either way, your final message is the only thing Ion sees, so give the full result there again: never \"see my previous message\"."
      : "",
    steps.length ? `What they want next:\n${steps.join("\n\n")}` : "",
    "End with a SPOKEN SUMMARY line as usual, about the task's outcome. Don't talk about the handover itself (who had the screen, that nothing changed); mention something the user did on screen only if it changes the outcome.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export interface TakeResult {
  task: Task;
  /** Ion resumed the worker. */
  carryingOn: boolean;
  /** False when Ion already had the controls, so nothing changed. */
  changed: boolean;
}

/** The protected path a file-editing tool call would change, if any. Bash is checked after the build instead. */
export function touchesProtected(task: Pick<Task, "cwd" | "protectedPaths">, tool: string, input: Record<string, unknown>): string | undefined {
  if (!task.protectedPaths?.length || !["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(tool)) return undefined;
  const raw = String(input.file_path ?? input.notebook_path ?? "");
  if (!raw) return undefined;
  const file = path.resolve(task.cwd, raw);
  return task.protectedPaths.find((p) => {
    const abs = path.resolve(task.cwd, p);
    return file === abs || file.startsWith(abs + path.sep);
  })
    ? file
    : undefined;
}

/** Runs each task as its own Claude Code session and turns permission prompts into spoken decisions. */
export class Workers {
  private running = new Map<string, AbortController>();
  /** Each running task's worker; resolves true when it finished its work (a result came back). */
  private runs = new Map<string, Promise<boolean>>();
  /** Tasks whose worker is being stopped because the user is taking the controls. */
  private handingOver = new Set<string>();
  private decisions = new Map<string, Decision>();
  private decisionCounter = 0;
  private lastAnnouncedDecision?: string;
  /** Recently answered decisions, so repeats (a nod plus the voice model echoing it) are no-ops. */
  private answered = new Map<string, Answered>();
  private lastAnswered?: Answered;
  /** Called whenever a decision stops being pending, so the ear can stop watching for nods. */
  onDecisionClosed?: (decisionId: string) => void;
  /** Called when a task finishes. Return true to say the finish was reported, so no default notice is spoken. */
  onFinished?: (task: Task) => boolean;
  onDecisionOpened?: (decision: DecisionInfo, task: Task) => void;

  constructor(
    private store: TaskStore,
    private attention: Attention,
    private now: () => number = Date.now,
    private startQuery: typeof query = query,
  ) {
    setInterval(() => this.remind(), 5000).unref();
  }

  private remind() {
    const now = this.now();
    for (const d of this.decisions.values()) {
      if (d.announcedAt === undefined || now - d.announcedAt < REMINDER_AFTER_MS || d.reminders >= MAX_REMINDERS) continue;
      if (this.attention.has((n) => n.decisionId === d.id)) continue;
      d.reminders++;
      d.announcedAt = undefined;
      const task = this.store.get(d.taskId);
      log("decision.reminder", { id: d.id, reminders: d.reminders });
      this.attention.push(notice("decisionReminder", { title: task?.title ?? "a task", question: d.question }, d.id, d.taskId), "now", d.id);
    }
  }

  dispatch(title: string, instructions: string, cwd: string, project?: string, extras: TaskExtras = {}): Task {
    const task = this.store.create({ title, instructions, cwd, project, ...extras });
    log("task.dispatched", { id: task.id, title, cwd });
    this.start(task, instructions);
    return task;
  }

  /** Add instructions to a task: queued if it's running, otherwise resumes its session. */
  followUp(taskId: string, message: string): Task {
    const task = this.mustGet(taskId);
    if (task.status === "with_you") {
      throw new Error(
        `"${task.title}" is on the user's screen: they have the controls. Ask whether to take the controls back; if yes, call take_controls with this as its message.`,
      );
    }
    if (this.running.has(task.id)) {
      this.store.update(task.id, { followUps: [...task.followUps, message] });
    } else {
      this.store.update(task.id, { status: "running", error: undefined });
      this.start(task, message);
    }
    return task;
  }

  /**
   * "My controls": the user takes a task over on screen. A running worker is stopped (a question
   * it was waiting on is dropped; the user sees it on screen), so only one process ever writes to
   * the session. Returns once the worker has stopped.
   */
  async giveControls(taskId: string): Promise<Task> {
    const task = this.mustGet(taskId);
    if (task.status === "with_you") return task;
    const statusBefore = task.status;
    let unfinished = false;
    const run = this.runs.get(task.id);
    if (run) {
      this.handingOver.add(task.id);
      // A question it was waiting on is the user's to settle on screen now.
      for (const d of [...this.decisions.values()].filter((d) => d.taskId === task.id)) {
        this.decisions.delete(d.id);
        this.attention.drop((n) => n.decisionId === d.id);
        this.onDecisionClosed?.(d.id);
        if (this.lastAnnouncedDecision === d.id) this.lastAnnouncedDecision = undefined;
        d.resolve({ choice: "no", note: "the user took the controls on screen" });
      }
      this.running.get(task.id)?.abort();
      unfinished = !(await run);
    }
    unfinished ||= task.followUps.length > 0;
    log("controls.given", { id: task.id, unfinished });
    return this.store.update(task.id, {
      status: "with_you",
      withYouSince: new Date(this.now()).toISOString(),
      unfinished,
      statusBefore: unfinished ? "running" : statusBefore,
    });
  }

  /**
   * "Your controls": Ion has the task again. It carries on when it was stopped mid-work or the
   * user said what to do next; otherwise the task goes back to how it was. The caller makes sure
   * the session is no longer open on screen.
   */
  takeControls(taskId: string, message?: string): TakeResult {
    const task = this.mustGet(taskId);
    if (task.status !== "with_you") return { task, carryingOn: isActive(task), changed: false };
    // Read before the update below, which changes this same object.
    const unfinished = !!task.unfinished;
    const steps = [...task.followUps, ...(message?.trim() ? [message.trim()] : [])];
    const carryingOn = unfinished || steps.length > 0;
    const back = this.store.update(task.id, {
      status: carryingOn ? "running" : task.statusBefore && task.statusBefore !== "running" ? task.statusBefore : "done",
      followUps: [],
      withYouSince: undefined,
      unfinished: undefined,
      statusBefore: undefined,
      ...(carryingOn ? { error: undefined } : {}),
    });
    log("controls.taken", { id: task.id, carryingOn });
    if (carryingOn) this.start(back, handBackPrompt(unfinished, steps));
    return { task: back, carryingOn, changed: true };
  }

  /** Find a task by id or title words, or throw. */
  find(ref: string): Task {
    return this.mustGet(ref);
  }

  cancel(taskId: string): Task {
    const task = this.mustGet(taskId);
    this.running.get(task.id)?.abort();
    return task;
  }

  pendingDecisions(): DecisionInfo[] {
    return [...this.decisions.values()].map(({ resolve: _r, announcedAt: _a, reminders: _n, ...d }) => ({ ...d, reminders: _n }));
  }

  /**
   * Answer a decision exactly once. Answering one that was already answered (e.g. the voice
   * model echoing a head nod) returns the original answer with `alreadyAnswered: true` and
   * does nothing else.
   */
  answer(decisionId: string | undefined, choice: string, note?: string): AnswerResult {
    const wanted = decisionId?.toLowerCase().replace(/\s+/g, "");
    if (wanted) {
      const pending = this.decisions.get(wanted);
      if (pending) return this.resolveDecision(pending, choice, note);
      return this.repeatOf(this.answered.get(wanted), choice) ?? this.fail(`no pending decision ${decisionId}`);
    }

    // No id: the decision just spoken wins. Otherwise a second answer right after the first
    // (a double nod, or the model repeating it) is a repeat, not an answer to the next one.
    const announced = this.lastAnnouncedDecision ? this.decisions.get(this.lastAnnouncedDecision) : undefined;
    if (announced) return this.resolveDecision(announced, choice, note);
    const recent = this.lastAnswered && this.now() - this.lastAnswered.at < DUPLICATE_WINDOW_MS ? this.lastAnswered : undefined;
    if (recent) return this.repeatOf(recent, choice)!;
    const latest = [...this.decisions.values()].pop();
    if (latest) return this.resolveDecision(latest, choice, note);
    return this.fail("no pending decision");
  }

  private resolveDecision(decision: Decision, choice: string, note?: string): AnswerResult {
    const { resolve, announcedAt: _a, ...info } = decision;
    this.decisions.delete(decision.id);
    this.onDecisionClosed?.(decision.id);
    this.attention.drop((n) => n.decisionId === decision.id);
    if (this.lastAnnouncedDecision === decision.id) this.lastAnnouncedDecision = undefined;
    const record: Answered = { decision: info, choice, note, at: this.now() };
    this.answered.set(decision.id, record);
    this.lastAnswered = record;
    while (this.answered.size > ANSWERED_HISTORY) this.answered.delete(this.answered.keys().next().value!);
    log("decision.answered", { id: decision.id, choice, note });
    resolve({ choice, note });
    return { decision: info, choice, alreadyAnswered: false };
  }

  private repeatOf(prev: Answered | undefined, attempted: string): AnswerResult | undefined {
    if (!prev) return undefined;
    log("decision.duplicate_ignored", { id: prev.decision.id, choice: prev.choice, attempted });
    return { decision: prev.decision, choice: prev.choice, alreadyAnswered: true };
  }

  private fail(message: string): never {
    throw new Error(message);
  }

  /** Called when a decision notice is actually spoken, so a nod answers the right one. */
  markAnnounced(decisionId: string) {
    this.lastAnnouncedDecision = decisionId;
    const d = this.decisions.get(decisionId);
    if (d) d.announcedAt = this.now();
  }

  /** Change how much workers may do without asking, globally or for one task. */
  setAutonomy(level: Autonomy, taskId?: string): { level: Autonomy; scope: string } {
    if (taskId) {
      const task = this.mustGet(taskId);
      this.store.update(task.id, { autonomy: level });
      return { level, scope: task.id };
    }
    settings.set({ autonomy: level });
    return { level, scope: "all tasks" };
  }

  private mustGet(taskId: string): Task {
    const task = this.store.find(taskId);
    if (!task) throw new Error(`No task matching "${taskId}". Call list_tasks to see them.`);
    return task;
  }

  private ask(task: Task, question: string, options: string[], signal: AbortSignal) {
    return new Promise<{ choice: string; note?: string }>((resolve) => {
      const id = `d${++this.decisionCounter}`;
      this.decisions.set(id, { id, taskId: task.id, question, options, createdAt: this.now(), reminders: 0, resolve });
      this.store.update(task.id, { status: "waiting_decision" });
      const choices = options.length > 2 || options[0] !== "yes" ? ` Options: ${options.join(", ")}.` : " Yes or no?";
      this.attention.push(notice("decision", { title: task.title, question, choices }, id, task.id), "now", id);
      this.onDecisionOpened?.({ id, taskId: task.id, question, options, createdAt: this.now(), reminders: 0 }, task);
      signal.addEventListener("abort", () => {
        if (this.decisions.delete(id)) {
          this.attention.drop((n) => n.decisionId === id);
          this.onDecisionClosed?.(id);
          resolve({ choice: "no", note: "task was cancelled" });
        }
      });
    }).finally(() => {
      if (this.running.has(task.id)) this.store.update(task.id, { status: "running" });
    });
  }

  private canUseTool(task: Task): CanUseTool {
    return async (toolName, input, { signal, blockedPath }): Promise<PermissionResult> => {
      if (toolName === "AskUserQuestion") {
        const qs = (input.questions as { question: string; options?: { label: string }[] }[] | undefined) ?? [];
        const q = qs[0];
        const answer = await this.ask(task, `ask you: ${q?.question ?? "a question"}`, q?.options?.map((o) => o.label) ?? ["yes", "no"], signal);
        return { behavior: "deny", message: `The user answered by voice: "${answer.choice}"${answer.note ? ` (${answer.note})` : ""}. Continue with that.` };
      }
      if (task.readOnly && !isReadOnlyTool(toolName)) {
        log("permission.read_only", { task: task.id, tool: toolName });
        return { behavior: "deny", message: "This task only reads. Answer with what you found." };
      }
      const guarded = touchesProtected(task, toolName, input);
      if (guarded) {
        log("permission.protected", { task: task.id, tool: toolName, file: guarded });
        const answer = await this.ask(task, `change a protected Ion file, ${guarded.split("/").slice(-2).join("/")}`, ["yes", "no"], signal);
        if (YES.test(answer.choice.trim())) return { behavior: "allow", updatedInput: input };
        return { behavior: "deny", message: `That file is protected and the user said no${answer.note ? `: ${answer.note}` : ""}. Leave it unchanged and say in your summary what would need to change there.` };
      }
      const verdict = classify(toolName, input, task.cwd, blockedPath);
      if (verdict.kind === "allow") return { behavior: "allow", updatedInput: input };
      if (verdict.kind === "deny") return { behavior: "deny", message: verdict.reason };
      // How much may run without asking: per task if set by voice, otherwise the global level.
      const level = this.store.get(task.id)?.autonomy ?? settings.autonomy;
      // Acting as the user in public (sending, posting, connecting in their browser) always asks.
      if (!verdict.always && (level === "autonomous" || (level === "balanced" && !verdict.risky))) {
        log("permission.auto", { task: task.id, tool: toolName, level, risky: verdict.risky, question: verdict.question });
        return { behavior: "allow", updatedInput: input };
      }
      log("permission.ask", { task: task.id, tool: toolName, level, risky: verdict.risky, question: verdict.question, ...(toolName === "Bash" ? { command: input.command } : {}) });
      const answer = await this.ask(task, verdict.question, ["yes", "no"], signal);
      if (YES.test(answer.choice.trim())) return { behavior: "allow", updatedInput: input };
      return { behavior: "deny", message: `The user declined by voice${answer.note ? `: ${answer.note}` : ""}. Find another way or stop and report.` };
    };
  }

  private start(task: Task, prompt: string) {
    const run = this.run(task, prompt);
    this.runs.set(task.id, run);
    void run.finally(() => {
      if (this.runs.get(task.id) === run) this.runs.delete(task.id);
    });
  }

  /** Runs one worker turn. Resolves true when the worker finished its work. */
  private async run(task: Task, prompt: string): Promise<boolean> {
    const abort = new AbortController();
    this.running.set(task.id, abort);
    this.store.update(task.id, { status: "running" });
    let finalStatus: Task["status"] = "failed";
    try {
      const q = this.startQuery({
        prompt,
        options: {
          cwd: task.cwd,
          abortController: abort,
          resume: task.sessionId,
          // Claude Code runs what these rules allow; everything else comes to canUseTool.
          permissionMode: "default",
          settings: { permissions: WORKER_PERMISSIONS },
          canUseTool: this.canUseTool(task),
          systemPrompt: { type: "preset", preset: "claude_code", append: WORKER_PROMPT },
          model: config.workerModel,
          maxBudgetUsd: task.budgetUsd,
          disallowedTools: task.readOnly ? READ_ONLY_BLOCKED : undefined,
          mcpServers: task.readOnly ? { record: recordServer } : undefined,
          // The user's own Chrome via Claude in Chrome, for sites without an API.
          extraArgs: config.workerChrome && !task.readOnly ? { chrome: null } : undefined,
          title: task.sessionId ? undefined : `[ion ${task.id}] ${task.title}`,
        },
      });
      for await (const msg of q) {
        if (msg.type === "system" && msg.subtype === "init") {
          this.store.update(task.id, { sessionId: msg.session_id });
        } else if (msg.type === "assistant") {
          for (const block of msg.message.content) {
            if (block.type === "tool_use") this.store.update(task.id, { lastActivity: describeTool(block.name, block.input as Record<string, unknown>) });
          }
        } else if (msg.type === "result") {
          if (msg.subtype === "success") {
            finalStatus = "done";
            this.store.update(task.id, { result: msg.result, summary: spokenSummary(msg.result), costUsd: msg.total_cost_usd });
          } else {
            this.store.update(task.id, { error: msg.subtype, costUsd: msg.total_cost_usd });
          }
        }
      }
    } catch (err) {
      finalStatus = abort.signal.aborted ? "cancelled" : "failed";
      if (!abort.signal.aborted) this.store.update(task.id, { error: String(err instanceof Error ? err.message : err) });
    } finally {
      this.running.delete(task.id);
    }
    const finished = finalStatus === "done";
    // The user took the controls: giveControls sets the status, and nothing is announced.
    if (this.handingOver.delete(task.id)) {
      log("task.handed_over", { id: task.id, finished, cost: this.store.get(task.id)?.costUsd });
      return finished;
    }
    if (abort.signal.aborted) finalStatus = "cancelled";

    const done = this.store.update(task.id, { status: finalStatus });
    log("task.finished", { id: done.id, status: finalStatus, cost: done.costUsd });

    if (done.followUps.length) {
      const next = done.followUps.join("\n\n");
      this.store.update(done.id, { followUps: [] });
      this.start(done, next);
      return finished;
    }
    if (this.onFinished?.(done)) return finished;
    if (finalStatus === "done") this.attention.push(notice("taskDone", { title: done.title, result: done.summary }, done.id), "soon");
    if (finalStatus === "failed") this.attention.push(notice("taskFailed", { title: done.title, error: done.error ?? "unknown error" }, done.id), "now");
    return finished;
  }
}
