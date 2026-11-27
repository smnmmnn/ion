import { query, type CanUseTool, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { Attention } from "./attention.js";
import { config } from "./config.js";
import { log } from "./log.js";
import { classify } from "./policy.js";
import { TaskStore, type Task } from "./store.js";

const WORKER_PROMPT = `You are a background worker for Ion, a voice-first assistant. The user is away from the screen and hears about your work only through short spoken updates.
- Work on your own. Do not stop to ask clarifying questions unless you are truly blocked; make sensible assumptions and state them at the end.
- Risky or outbound actions (pushing, sending, deleting, publishing) go through a permission check that asks the user by voice. That is expected; just proceed and let the check do its job.
- End your final message with a line that starts with "SPOKEN SUMMARY:" followed by one to three short, plain sentences that can be read aloud: what you did, the outcome, and anything the user must decide. No code, no long paths.`;

export interface Decision {
  id: string; // d1, d2, ...
  taskId: string;
  question: string;
  options: string[];
  createdAt: number;
  resolve: (answer: { choice: string; note?: string }) => void;
}

const YES = /^(y|yes|yeah|yep|sure|ok|okay|allow|approve|approved|go|go ahead|do it|confirm|nod)\b/i;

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

/** Runs each task as its own Claude Code session and turns permission prompts into spoken decisions. */
export class Workers {
  private running = new Map<string, AbortController>();
  private decisions = new Map<string, Decision>();
  private decisionCounter = 0;
  private lastAnnouncedDecision?: string;

  constructor(private store: TaskStore, private attention: Attention) {}

  dispatch(title: string, instructions: string, cwd: string, project?: string): Task {
    const task = this.store.create({ title, instructions, cwd, project });
    log("task.dispatched", { id: task.id, title, cwd });
    void this.run(task, instructions);
    return task;
  }

  /** Add instructions to a task: queued if it's running, otherwise resumes its session. */
  followUp(taskId: string, message: string): Task {
    const task = this.mustGet(taskId);
    if (this.running.has(task.id)) {
      this.store.update(task.id, { followUps: [...task.followUps, message] });
    } else {
      this.store.update(task.id, { status: "running", error: undefined });
      void this.run(task, message);
    }
    return task;
  }

  cancel(taskId: string): Task {
    const task = this.mustGet(taskId);
    this.running.get(task.id)?.abort();
    return task;
  }

  pendingDecisions(): Omit<Decision, "resolve">[] {
    return [...this.decisions.values()].map(({ resolve: _r, ...d }) => d);
  }

  answer(decisionId: string | undefined, choice: string, note?: string): Decision {
    const id = decisionId ?? this.lastAnnouncedDecision ?? [...this.decisions.keys()].pop();
    const decision = id ? this.decisions.get(id) : undefined;
    if (!decision) throw new Error(decisionId ? `no pending decision ${decisionId}` : "no pending decision");
    this.decisions.delete(decision.id);
    this.attention.drop((n) => n.decisionId === decision.id);
    if (this.lastAnnouncedDecision === decision.id) this.lastAnnouncedDecision = undefined;
    log("decision.answered", { id: decision.id, choice, note });
    decision.resolve({ choice, note });
    return decision;
  }

  /** Called when a decision notice is actually spoken, so a nod answers the right one. */
  markAnnounced(decisionId: string) {
    this.lastAnnouncedDecision = decisionId;
  }

  private mustGet(taskId: string): Task {
    const task = this.store.get(taskId);
    if (!task) throw new Error(`unknown task ${taskId}`);
    return task;
  }

  private ask(task: Task, question: string, options: string[], signal: AbortSignal) {
    return new Promise<{ choice: string; note?: string }>((resolve) => {
      const id = `d${++this.decisionCounter}`;
      this.decisions.set(id, { id, taskId: task.id, question, options, createdAt: Date.now(), resolve });
      this.store.update(task.id, { status: "waiting_decision" });
      const choices = options.length > 2 || options[0] !== "yes" ? ` Options: ${options.join(", ")}.` : " Yes or no?";
      this.attention.push(`Decision ${id} for task ${task.id}, "${task.title}": it wants to ${question}.${choices}`, "now", id);
      signal.addEventListener("abort", () => {
        if (this.decisions.delete(id)) resolve({ choice: "no", note: "task was cancelled" });
      });
    }).finally(() => {
      if (this.running.has(task.id)) this.store.update(task.id, { status: "running" });
    });
  }

  private canUseTool(task: Task): CanUseTool {
    return async (toolName, input, { signal }): Promise<PermissionResult> => {
      if (toolName === "AskUserQuestion") {
        const qs = (input.questions as { question: string; options?: { label: string }[] }[] | undefined) ?? [];
        const q = qs[0];
        const answer = await this.ask(task, `ask you: ${q?.question ?? "a question"}`, q?.options?.map((o) => o.label) ?? ["yes", "no"], signal);
        return { behavior: "deny", message: `The user answered by voice: "${answer.choice}"${answer.note ? ` (${answer.note})` : ""}. Continue with that.` };
      }
      const verdict = classify(toolName, input, task.cwd);
      if (verdict.kind === "allow") return { behavior: "allow", updatedInput: input };
      if (verdict.kind === "deny") return { behavior: "deny", message: verdict.reason };
      log("permission.ask", { task: task.id, tool: toolName, question: verdict.question });
      const answer = await this.ask(task, verdict.question, ["yes", "no"], signal);
      if (YES.test(answer.choice.trim())) return { behavior: "allow", updatedInput: input };
      return { behavior: "deny", message: `The user declined by voice${answer.note ? `: ${answer.note}` : ""}. Find another way or stop and report.` };
    };
  }

  private async run(task: Task, prompt: string) {
    const abort = new AbortController();
    this.running.set(task.id, abort);
    this.store.update(task.id, { status: "running" });
    let finalStatus: Task["status"] = "failed";
    try {
      const q = query({
        prompt,
        options: {
          cwd: task.cwd,
          abortController: abort,
          resume: task.sessionId,
          permissionMode: "default",
          canUseTool: this.canUseTool(task),
          systemPrompt: { type: "preset", preset: "claude_code", append: WORKER_PROMPT },
          model: config.workerModel,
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
    if (abort.signal.aborted) finalStatus = "cancelled";

    const done = this.store.update(task.id, { status: finalStatus });
    log("task.finished", { id: done.id, status: finalStatus, cost: done.costUsd });

    if (done.followUps.length) {
      const next = done.followUps.join("\n\n");
      this.store.update(done.id, { followUps: [] });
      void this.run(done, next);
      return;
    }
    if (finalStatus === "done") this.attention.push(`Task ${done.id}, "${done.title}", is done. ${done.summary ?? ""}`, "soon");
    if (finalStatus === "failed") this.attention.push(`Task ${done.id}, "${done.title}", failed: ${done.error ?? "unknown error"}.`, "now");
  }
}
