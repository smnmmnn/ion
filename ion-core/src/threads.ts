import { Board, BoardError, type Audience, type Item, type Thread } from "./board.js";

export interface Run {
  thread: Thread;
  prompt: string;
  abort: AbortController;
  ask(question: string, audience?: Audience): Promise<string>;
  useYes(): boolean;
  onSession(sessionId: string): void;
  step(text: string): void;
}

export type Runner = (run: Run) => Promise<string>;

export const THREAD_PROMPT = `You are working for the user through Ion. They are away from the screen and talk with you by voice; another model reads your words to them.
- Your final message is read aloud. Lead with the outcome in plain spoken words, a sentence or two, a few at most. No paths, ids, code, lists or markdown. They ask when they want more.
- Your final message reports; it never asks. Don't end it with a question, a choice or an offer. If something is the user's call, ask it with the ask tool before you finish.
- Work on your own with everything on this Mac: apps, connectors, skills, the browser, other agents.
- Before anything that leaves this Mac or can't be undone (send, post, push, pay, delete), and when the way forward is truly the user's call, use the ask tool. One decision per question, answerable by voice with a word or two: a single "yes" must never settle several things. They answer in their own words. If the answer doesn't settle it, ask again. Never assume an answer.
- Don't ask about local work that can be undone.
- Other threads may be working in the same folders right now. In a git repository, look at its status first. Commit, merge or push only changes you made; if there are changes that aren't yours, work in your own git worktree and branch, and never commit or push theirs without asking.`;

export const ASK_FIRST = "This leaves the Mac or can't be undone, and there is no unspent yes from the user for it. Ask them with the ask tool, in plain words about this one action, then act on what they say. Each spoken yes covers one such action.";
const INTERRUPTED = "This was cut off twice by Ion restarting, so I stopped. Tell me to continue and I'll pick it up where it stopped.";
export const RESUMED = "Ion restarted while you were working, which cut you off. Carry on from where you stopped. If the restart was what you were doing, check that Ion is back and report.";

const REFUSAL = /^\W*(no|nope|nah|don't|do not|dont|not|stop|cancel|wait|hold|never)\b/i;

const FILLER = new Set("a an and are can check could did do does for have how i if is it me my of on please the they this to what when where which who will would you your".split(" "));

export function nameFor(words: string): string {
  const all = words.replace(/[^\p{L}\p{N}'\s-]/gu, " ").trim().split(/\s+/).filter(Boolean);
  const kept = all.filter((w) => !FILLER.has(w.toLowerCase()));
  return (kept.length ? kept.slice(0, 3) : all.slice(0, 4)).join(" ").slice(0, 40) || "untitled";
}

export function terminalCommand(thread: Thread, resume = "claude --resume"): string | undefined {
  if (!thread.sessionId || !/^[\w-]+$/.test(thread.sessionId)) return undefined;
  return `cd '${thread.cwd.replace(/'/g, `'\\''`)}' && ${resume} ${thread.sessionId}`;
}

export function openLink(thread: Thread): string | undefined {
  if (thread.open && /^(https?:\/\/|[\w.+-]+:)/i.test(thread.open)) return thread.open;
}

export function resumePrompt(question: Item, answer: string): string {
  return `Ion restarted while you were waiting for an answer. You had asked: "${question.text}"\nThe user answered: "${answer}"\nCarry on from there.`;
}

export function threadPrompt(thread: Thread, prompt: string): string {
  if (thread.sessionId) return prompt;
  return `Thread: ${thread.name}\n\n${prompt === thread.request ? prompt : `${thread.request}\n\n${prompt}`}`;
}

export const ALIASES: Record<string, string> = { "claude code": "claude", "claude-code": "claude", cursor: "grok-build", "cursor-agent": "grok-build", "grok build": "grok-build", grokbuild: "grok-build", "grok bot": "grok-bot", grokbot: "grok-bot" };
export const agentName = (name?: string) => {
  const plain = name?.trim().toLowerCase();
  return plain ? (ALIASES[plain] ?? plain) : undefined;
};

export class Threads {
  private running = new Map<string, AbortController>();
  private waiting = new Map<string, (answer: string) => void>();
  private queued = new Map<string, string[]>();
  private yeses = new Map<string, number>();
  agents?: () => string[];
  harness = "ion";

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
      if (thread.state !== "working" || thread.by) continue;
      if (thread.lastTold?.words === RESUMED) {
        await this.board.add(thread.id, "failure", INTERRUPTED);
        continue;
      }
      this.running.set(thread.id, new AbortController());
      await this.board.told(thread.id, RESUMED);
      void this.run(thread.id, thread.sessionId ? RESUMED : thread.request);
    }
  }

  private runnerFor(assignee: string): Runner | undefined {
    if (!assignee || assignee === "ion") return this.runners.ion ?? this.runner;
    return this.runners[assignee];
  }

  async start(name: string, request: string, cwd = this.defaultCwd, from?: string, opts?: { assignee?: string; model?: string; topic?: string }): Promise<Thread> {
    const named = agentName(opts?.assignee);
    const assignee = !named || named === "ion" ? this.harness : named;
    const local = this.runnerFor(assignee);
    const known = this.agents?.();
    if (!local && known && assignee !== "any" && !known.some((a) => a.toLowerCase() === assignee)) {
      const can = [...Object.keys(this.runners), ...known].filter((a) => a !== "ion");
      throw new BoardError(`No agent called "${assignee}" can take work here, so nobody would ever start it. The ones that can: ${can.join(", ") || "none besides Ion"}.${assignee === this.harness ? "" : " Ion on this Mac can do it instead."}`);
    }
    const extra = { ...(opts?.topic && { topic: opts.topic }), ...(opts?.model && { model: opts.model }) };
    if (!local) return this.board.startThread(name, request, cwd, from, undefined, { assignee, ...extra });
    const thread = await this.board.startThread(name, request, cwd, from, undefined, extra);
    void this.run(thread.id, request, false, local);
    return thread;
  }

  async nudge(afterMs: number) {
    for (const thread of this.board.unclaimed(afterMs)) {
      const minutes = Math.round(afterMs / 60_000);
      await this.board.add(thread.id, "failure", `No agent took this for ${thread.assignee === "any" || !thread.assignee ? "any agent" : thread.assignee} within ${minutes} minute${minutes === 1 ? "" : "s"}, so nothing is happening on it. Tell me to go ahead and Ion will do it on this Mac, or stop it.`);
    }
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
      if (!from && !REFUSAL.test(words)) this.yeses.set(threadId, (this.yeses.get(threadId) ?? 0) + 1);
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

  spendYes(threadId: string): boolean {
    const left = this.yeses.get(threadId) ?? 0;
    if (left < 1) return false;
    this.yeses.set(threadId, left - 1);
    return true;
  }

  isRunning(threadId: string): boolean {
    return this.running.has(threadId);
  }

  private async run(threadId: string, prompt: string, cleared = false, runner = this.runner): Promise<void> {
    const abort = new AbortController();
    this.running.set(threadId, abort);
    if (!cleared) this.yeses.delete(threadId);
    let outcome: { kind: "result" | "failure"; text: string };
    try {
      const text = await runner({
        thread: this.board.thread(threadId),
        prompt,
        abort,
        ask: (question, audience) => this.ask(threadId, question, abort, audience),
        useYes: () => {
          const left = this.yeses.get(threadId) ?? 0;
          if (left < 1 || this.running.get(threadId) !== abort) return false;
          this.yeses.set(threadId, left - 1);
          return true;
        },
        onSession: (sessionId) => void this.board.setSession(threadId, sessionId),
        step: (text) => void this.board.step(threadId, text).catch(() => undefined),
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
