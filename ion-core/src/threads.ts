import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { Board, BoardError, type Audience, type Item, type Thread } from "./board.js";

export interface Run {
  thread: Thread;
  prompt: string;
  abort: AbortController;
  ask(question: string, audience?: Audience): Promise<string>;
  mayAct(): boolean;
  onSession(sessionId: string): void;
}

export type Runner = (run: Run) => Promise<string>;

export const THREAD_PROMPT = `You are working for the user through Ion. They are away from the screen and talk with you by voice; another model reads your words to them.
- Your final message is read aloud. Lead with the outcome in plain spoken words, a sentence or two, a few at most. No paths, ids, code, lists or markdown. They ask when they want more.
- Your final message reports; it never asks. Don't end it with a question, a choice or an offer. If something is the user's call, ask it with the ask tool before you finish.
- Work on your own with everything on this Mac: apps, connectors, skills, the browser, other agents.
- Before anything that leaves this Mac or can't be undone (send, post, push, pay, delete), and when the way forward is truly the user's call, use the ask tool. One decision per question, answerable by voice with a word or two: a single "yes" must never settle several things. They answer in their own words. If the answer doesn't settle it, ask again. Never assume an answer.
- Don't ask about local work that can be undone.
- Other threads may be working in the same folders right now. In a git repository, look at its status first. Commit, merge or push only changes you made; if there are changes that aren't yours, work in your own git worktree and branch, and never commit or push theirs without asking.`;

const ASK_FIRST = "This leaves the Mac or can't be undone, and the user hasn't been asked in this run. Ask them with the ask tool, in plain words about the outcome, then act on what they say.";
const INTERRUPTED = "This was cut off when Ion restarted. Tell me to continue and I'll pick it up where it stopped.";

const OUTWARD_TOOL = /^mcp__.*(send|reply|forward|post|publish|schedule|delete|trash|remove|pay|purchase|book|invite|respond)/i;
const OUTWARD_SHELL = /\bgit\s+push\b|\bgh\s+(pr|release|issue)\s+(create|merge|close|comment)\b|\b(npm|pnpm|yarn)\s+publish\b|\brm\s+-\w*[rf]|\bsudo\b|osascript.*\b(send|delete)\b/i;

export function leavesTheRoom(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName === "Bash") return OUTWARD_SHELL.test(String(input.command ?? ""));
  return OUTWARD_TOOL.test(toolName);
}

const FILLER = new Set("a an and are can check could did do does for have how i if is it me my of on please the they this to what when where which who will would you your".split(" "));

export function nameFor(words: string): string {
  const all = words.replace(/[^\p{L}\p{N}'\s-]/gu, " ").trim().split(/\s+/).filter(Boolean);
  const kept = all.filter((w) => !FILLER.has(w.toLowerCase()));
  return (kept.length ? kept.slice(0, 3) : all.slice(0, 4)).join(" ").slice(0, 40) || "untitled";
}

export function terminalCommand(thread: Thread): string | undefined {
  if (!thread.sessionId || !/^[\w-]+$/.test(thread.sessionId)) return undefined;
  return `cd '${thread.cwd.replace(/'/g, `'\\''`)}' && claude --resume ${thread.sessionId}`;
}

export function openLink(thread: Thread): string | undefined {
  if (thread.open && /^(https?:\/\/|[\w.+-]+:)/i.test(thread.open)) return thread.open;
}

export function resumePrompt(question: Item, answer: string): string {
  return `Ion restarted while you were waiting for an answer. You had asked: "${question.text}"\nThe user answered: "${answer}"\nCarry on from there.`;
}

export function threadPrompt(thread: Thread, prompt: string): string {
  return thread.sessionId ? prompt : `Thread: ${thread.name}\n\n${prompt}`;
}

export class Threads {
  private running = new Map<string, AbortController>();
  private waiting = new Map<string, (answer: string) => void>();
  private queued = new Map<string, string[]>();

  constructor(
    private readonly board: Board,
    private readonly runner: Runner,
    private readonly defaultCwd: string,
    private readonly runners: Record<string, Runner> = {},
  ) {
    this.board.onChange((event) => {
      if (event.type !== "item.answered") return;
      const resolve = this.waiting.get(event.id);
      if (!resolve) return;
      this.waiting.delete(event.id);
      resolve(event.answer);
    });
  }

  async recover() {
    for (const thread of [...this.board.threads.values()]) {
      if (thread.state === "working" && !thread.by) await this.board.add(thread.id, "failure", INTERRUPTED);
    }
  }

  private runnerFor(assignee: string): Runner | undefined {
    if (!assignee || assignee === "ion") return this.runners.ion ?? this.runner;
    return this.runners[assignee];
  }

  async start(name: string, request: string, cwd = this.defaultCwd, from?: string, opts?: { assignee?: string; topic?: string }): Promise<Thread> {
    const assignee = opts?.assignee?.trim() || "ion";
    const local = this.runnerFor(assignee);
    const topic = opts?.topic ? { topic: opts.topic } : undefined;
    if (!local) return this.board.startThread(name, request, cwd, from, undefined, { assignee, ...topic });
    const thread = await this.board.startThread(name, request, cwd, from, undefined, topic);
    void this.run(thread.id, request, false, local);
    return thread;
  }

  host(name: string, request: string, by: string, from?: string, opts?: { open?: string; topic?: string }): Promise<Thread> {
    return this.board.startThread(name, request, "", from, by, opts);
  }

  async tell(threadId: string, words: string, from?: string, agent?: string): Promise<"answered" | "queued" | "resumed"> {
    const question = this.board.openQuestion(threadId);
    if (question && agent) throw new BoardError(`That thread is waiting for the user's answer to its question, and only the user answers it.`);
    if (this.board.thread(threadId).by) {
      const asked = question ?? (agent ? undefined : this.board.agentsQuestion(threadId));
      if (asked) await this.board.answer(asked.id, words, from);
      else await this.board.told(threadId, words, from);
      return asked ? "answered" : "resumed";
    }
    if (question) {
      await this.board.answer(question.id, words, from);
      const resolve = this.waiting.get(question.id);
      if (resolve) {
        this.waiting.delete(question.id);
        resolve(words);
      } else if (!this.running.has(threadId)) {
        void this.run(threadId, resumePrompt(question, words), true);
      }
      return "answered";
    }
    const agentsQ = agent ? undefined : this.board.agentsQuestion(threadId);
    if (agentsQ) {
      await this.board.answer(agentsQ.id, words, from);
      return "answered";
    }
    if (this.running.has(threadId)) {
      this.queued.set(threadId, [...(this.queued.get(threadId) ?? []), words]);
      return "queued";
    }
    this.running.set(threadId, new AbortController());
    await this.board.told(threadId, words, from);
    void this.run(threadId, words);
    return "resumed";
  }

  async stop(threadId: string) {
    this.queued.delete(threadId);
    this.running.get(threadId)?.abort();
    this.running.delete(threadId);
    await this.board.stop(threadId);
  }

  abortAll() {
    this.queued.clear();
    this.waiting.clear();
    for (const abort of this.running.values()) abort.abort();
    this.running.clear();
  }

  isRunning(threadId: string): boolean {
    return this.running.has(threadId);
  }

  private async run(threadId: string, prompt: string, cleared = false, runner = this.runner): Promise<void> {
    const abort = new AbortController();
    const startedAt = Date.now();
    this.running.set(threadId, abort);
    let outcome: { kind: "result" | "failure"; text: string };
    try {
      const text = await runner({
        thread: this.board.thread(threadId),
        prompt,
        abort,
        ask: (question, audience) => this.ask(threadId, question, abort, audience),
        mayAct: () => cleared || this.board.itemsOf(threadId).some((i) => (i.answeredAt ?? 0) >= startedAt && !i.answeredBy),
        onSession: (sessionId) => void this.board.setSession(threadId, sessionId),
      });
      outcome = { kind: "result", text: text.trim() || "Finished, with nothing to report." };
    } catch (err) {
      outcome = { kind: "failure", text: `It stopped with an error: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (abort.signal.aborted) return;
    await this.board.add(threadId, outcome.kind, outcome.text);
    if (abort.signal.aborted) return;
    const next = this.queued.get(threadId);
    this.queued.delete(threadId);
    if (!next?.length) {
      this.running.delete(threadId);
      return;
    }
    const words = next.join("\n\n");
    await this.board.told(threadId, words);
    void this.run(threadId, words, false, runner);
  }

  private async ask(threadId: string, question: string, abort: AbortController, audience: Audience = "user"): Promise<string> {
    if (abort.signal.aborted) throw new Error("stopped");
    const item = await this.board.add(threadId, "question", question, undefined, audience);
    return new Promise((resolve) => this.waiting.set(item.id, resolve));
  }
}

export function claudeRunner(model?: string, spent?: (thread: Thread, usd: number) => void): Runner {
  return async (run) => {
    const ion = createSdkMcpServer({
      name: "ion",
      tools: [
        tool(
          "ask",
          "Ask one question and wait for the answer. Default for is the user (by voice). Use for agents when another agent on the board should answer; that is never spoken and never unlocks leaving the Mac.",
          {
            question: z.string().describe("The question, in plain spoken words, about the outcome."),
            for: z.enum(["user", "agents"]).optional().describe('Who should answer: "user" (default) or "agents".'),
          },
          async ({ question, for: audience }) => {
            const answer = await run.ask(question, audience ?? "user");
            const who = (audience ?? "user") === "agents" ? "An agent" : "The user";
            return { content: [{ type: "text" as const, text: `${who} answered: "${answer}"` }] };
          },
          { alwaysLoad: true },
        ),
      ],
    });
    const session = query({
      prompt: threadPrompt(run.thread, run.prompt),
      options: {
        cwd: run.thread.cwd,
        abortController: run.abort,
        resume: run.thread.sessionId,
        permissionMode: "default",
        canUseTool: async (toolName, input) =>
          leavesTheRoom(toolName, input) && !run.mayAct() ? { behavior: "deny", message: ASK_FIRST } : { behavior: "allow", updatedInput: input },
        systemPrompt: { type: "preset", preset: "claude_code", append: THREAD_PROMPT },
        model,
        mcpServers: { ion },
        disallowedTools: ["AskUserQuestion"],
        extraArgs: { chrome: null },
        title: run.thread.sessionId ? undefined : `[ion] ${run.thread.name}`,
      },
    });
    let result: string | undefined;
    for await (const message of session) {
      if (message.type === "system" && message.subtype === "init") run.onSession(message.session_id);
      if (message.type === "result") {
        spent?.(run.thread, message.total_cost_usd);
        if (message.subtype !== "success") throw new Error(message.subtype.replaceAll("_", " "));
        result = message.result;
      }
    }
    if (result === undefined) throw new Error("the session ended without an answer");
    return result;
  };
}
