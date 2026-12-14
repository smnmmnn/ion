import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { same, sameHandle, type Board, type BoardEvent, type Thread } from "./board.js";
import { RESUMED, THREAD_PROMPT } from "./threads.js";

export const GROK = "grok-build";
export const CODEX = "codex";
export const GEMINI = "gemini";

export interface Turn {
  thread: Thread;
  prompt: string;
  session: string;
  first: boolean;
  signal: AbortSignal;
}

export type Agent = (turn: Turn) => Promise<string | { text: string; session: string }>;

const INTERRUPTED = "This was cut off twice by Ion restarting, so I stopped. Tell me to continue and I'll pick it up where it stopped.";

export class Dispatch {
  private running = new Map<string, AbortController>();
  private queued = new Map<string, string[]>();

  constructor(
    private readonly board: Board,
    readonly handle: string,
    private readonly agent: Agent,
    private readonly approval: (itemId: string) => boolean = () => false,
  ) {
    board.onChange((event) => void this.on(event).catch(() => undefined));
  }

  async recover() {
    for (const thread of [...this.board.threads.values()]) {
      if (this.mine(thread) && thread.state === "working") {
        if (thread.lastTold?.words === RESUMED) await this.board.add(thread.id, "failure", INTERRUPTED);
        else await this.board.told(thread.id, RESUMED);
      } else if (this.forMe(thread)) await this.take(thread.id);
    }
  }

  abortAll() {
    this.queued.clear();
    for (const abort of this.running.values()) abort.abort();
    this.running.clear();
  }

  isRunning(threadId: string) {
    return this.running.has(threadId);
  }

  private mine(thread: Thread) {
    return same(thread.by, this.handle);
  }

  private forMe(thread: Thread) {
    return thread.state === "ready" && sameHandle(thread.assignee, this.handle);
  }

  private async on(event: BoardEvent) {
    if (event.type === "thread.started" && this.forMe(this.board.thread(event.id))) return this.take(event.id);
    if (event.type === "thread.told" && this.mine(this.board.thread(event.id))) return this.send(event.id, event.words);
    if (event.type === "thread.stopped") {
      this.queued.delete(event.id);
      this.running.get(event.id)?.abort();
      this.running.delete(event.id);
      return;
    }
    if (event.type === "item.answered" && !this.approval(event.id)) {
      const question = this.board.item(event.id);
      if (!this.mine(this.board.thread(question.threadId))) return;
      return this.send(question.threadId, answered(event.by ? `${event.by} (another agent)` : "The user", question.text, event.answer));
    }
  }

  private async take(threadId: string) {
    try {
      await this.board.claim(threadId, this.handle);
    } catch {
      return;
    }
    this.send(threadId, this.board.thread(threadId).request);
  }

  private send(threadId: string, prompt: string) {
    if (this.running.has(threadId)) {
      this.queued.set(threadId, [...(this.queued.get(threadId) ?? []), prompt]);
      return;
    }
    void this.run(threadId, prompt);
  }

  private async run(threadId: string, prompt: string): Promise<void> {
    const abort = new AbortController();
    this.running.set(threadId, abort);
    const thread = this.board.thread(threadId);
    const first = !thread.sessionId;
    const session = thread.sessionId ?? randomUUID();
    if (first) await this.board.setSession(threadId, session);
    const before = new Set(this.board.itemsOf(threadId).map((i) => i.id));
    let outcome: { kind: "result" | "failure"; text: string };
    try {
      const said = await this.agent({ thread, prompt, session, first, signal: abort.signal });
      const text = typeof said === "string" ? said : said.text;
      if (typeof said !== "string" && said.session !== session && !abort.signal.aborted) await this.board.setSession(threadId, said.session);
      outcome = { kind: "result", text: text.trim() || "Finished, with nothing to report." };
    } catch (err) {
      outcome = { kind: "failure", text: `It stopped with an error: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (abort.signal.aborted) return;
    const posted = this.board.itemsOf(threadId).some((i) => !before.has(i.id) && (i.kind !== "question" || !i.answeredAt));
    if (!posted && this.board.thread(threadId).state !== "stopped") await this.board.add(threadId, outcome.kind, outcome.text);
    const next = this.queued.get(threadId);
    this.queued.delete(threadId);
    this.running.delete(threadId);
    if (next?.length) this.send(threadId, next.join("\n\n"));
  }
}

export function answered(who: string, question: string, answer: string): string {
  return `${who} answered your question "${question}": "${answer}"\nCarry on from there.`;
}

export function answerOf(prompt: string): string | undefined {
  if (!prompt.endsWith('"\nCarry on from there.') || !prompt.includes(" answered your question ")) return undefined;
  const start = prompt.lastIndexOf('": "', prompt.length - '"\nCarry on from there.'.length);
  return start < 0 ? undefined : prompt.slice(start + 4, -'"\nCarry on from there.'.length);
}

export function agentPrompt(thread: Thread, peer: string, who: string): string {
  const ask = THREAD_PROMPT.replaceAll("use the ask tool", "ask them on the board").replaceAll("with the ask tool", "on the board");
  return `${ask}
- You are ${who}, and you host the thread "${thread.name}" (${thread.id}) on Ion's board. Other agents work on the same board.
- To ask the user: run ${peer} post ${thread.id} question "<the question>" --for user, then end your turn with one short line. Ion brings you their answer in this session. For a question the other agents can answer, use --for agents instead.
- Your final message is posted to the thread for you. Never post a result or failure yourself.
- To see or help with other work: ${peer} board, ${peer} read <thread>, ${peer} answer <question id> "<words>", ${peer} tell <thread> "<words>". Never answer a question that is for the user.
- ${macApps(peer, thread.id)}

Thread: ${thread.name}

`;
}

export function macApps(peer: string, thread: string): string {
  return `You may not be able to open or script Mac apps (Notes, Reminders, Calendar, Mail and the like) yourself, and asking the user won't change that. Ask Ion for a named app action instead: ${peer} app <action> --thread ${thread} --<arg> "<value>" (${peer} app list shows the actions and their args; pass long text as --body-file <path>). Ion runs it outside your sandbox, and before anything that sends, deletes or invites it asks the user itself. If no action fits, do the rest yourself and hand that one step to the Mac host: ${peer} start "<exactly what to do in which app, with the content>" --to mac --name "<2-4 words>", and say in your result that it was handed on.`;
}

export function grokText(stdout: string): string {
  try {
    const out = JSON.parse(stdout) as Record<string, unknown>;
    for (const key of ["text", "result", "response"]) if (typeof out[key] === "string") return out[key];
  } catch {}
  return stdout.trim();
}

export function grokArgs(turn: Pick<Turn, "first" | "session" | "thread">, prompt: string, cwd: string, model?: string): string[] {
  const args = ["-p", prompt, turn.first ? "-s" : "-r", turn.session, "--cwd", turn.thread.cwd || cwd, "--output-format", "json", "--permission-mode", "auto", "--no-auto-update", "--no-alt-screen"];
  return model ? [...args, "-m", model] : args;
}

export function grokBuild(opts: { bin: string; peer: string; env: NodeJS.ProcessEnv; cwd: string; model?: string }): Agent {
  return (turn) =>
    new Promise((resolve, reject) => {
      const prompt = turn.first ? agentPrompt(turn.thread, opts.peer, "Grok Build") + turn.prompt : turn.prompt;
      const args = grokArgs(turn, prompt, opts.cwd, turn.thread.model ?? opts.model);
      const child = execFile(opts.bin, args, { env: opts.env, signal: turn.signal, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (!err) return resolve(grokText(stdout));
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new Error("Grok Build isn't installed on this Mac, or isn't on Ion's PATH"));
        reject(new Error(stderr.trim().split("\n").at(-1) || err.message));
      });
      child.stdin?.end();
    });
}

export function codexOut(stdout: string): { session?: string; text?: string } {
  let session: string | undefined;
  let text: string | undefined;
  for (const line of stdout.split("\n")) {
    try {
      const event = JSON.parse(line) as { type?: string; thread_id?: string; item?: { type?: string; text?: string } };
      if (event.type === "thread.started" && event.thread_id) session = event.thread_id;
      if (event.type === "item.completed" && event.item?.type === "agent_message" && event.item.text) text = event.item.text;
    } catch {}
  }
  return { session, text };
}

export function codexArgs(turn: Pick<Turn, "first" | "session" | "thread">, prompt: string, cwd: string, model?: string): string[] {
  const args = ["exec", "-C", turn.thread.cwd || cwd, "--sandbox", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", "--skip-git-repo-check", ...(model ? ["-m", model] : [])];
  return [...args, ...(turn.first ? ["--json", prompt] : ["resume", turn.session, "--json", prompt])];
}

export function codex(opts: { bin: string; peer: string; env: NodeJS.ProcessEnv; cwd: string; model?: string }): Agent {
  return (turn) =>
    new Promise((resolve, reject) => {
      const prompt = turn.first ? agentPrompt(turn.thread, opts.peer, "Codex") + turn.prompt : turn.prompt;
      const args = codexArgs(turn, prompt, opts.cwd, turn.thread.model ?? opts.model);
      const child = execFile(opts.bin, args, { env: opts.env, signal: turn.signal, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        const out = codexOut(stdout);
        if (!err) return resolve({ text: out.text ?? stdout.trim(), session: out.session ?? turn.session });
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new Error("Codex isn't installed on this Mac, or isn't on Ion's PATH"));
        reject(new Error(stderr.trim().split("\n").at(-1) || err.message));
      });
      child.stdin?.end();
    });
}

export function geminiArgs(turn: Pick<Turn, "first" | "session">, prompt: string, model?: string): string[] {
  const args = ["-p", prompt, turn.first ? "--session-id" : "-r", turn.session, "-o", "json", "--approval-mode", "yolo", "--skip-trust"];
  return model ? [...args, "-m", model] : args;
}

export function geminiOut(out: string): { session?: string; text?: string; error?: string } {
  for (let at = out.lastIndexOf("{"); at >= 0; at = at ? out.lastIndexOf("{", at - 1) : -1) {
    if (at > 0 && out[at - 1] !== "\n") continue;
    try {
      const parsed = JSON.parse(out.slice(at)) as { session_id?: string; response?: string; error?: { message?: string } };
      return { session: parsed.session_id, text: parsed.response, error: parsed.error?.message };
    } catch {}
  }
  return {};
}

export function gemini(opts: { bin: string; peer: string; env: NodeJS.ProcessEnv; cwd: string; model?: string }): Agent {
  return (turn) =>
    new Promise((resolve, reject) => {
      const prompt = turn.first ? agentPrompt(turn.thread, opts.peer, "Gemini") + turn.prompt : turn.prompt;
      const cwd = turn.thread.cwd || opts.cwd;
      const child = execFile(opts.bin, geminiArgs(turn, prompt, turn.thread.model ?? opts.model), { cwd, env: opts.env, signal: turn.signal, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        const out = geminiOut(stdout);
        if (!err && !out.error) return resolve({ text: out.text ?? stdout.trim(), session: out.session ?? turn.session });
        if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return reject(new Error("Gemini CLI isn't installed on this Mac, or isn't on Ion's PATH"));
        reject(new Error(out.error ?? geminiOut(stderr).error ?? (stderr.trim().split("\n").at(-1) || err?.message || "Gemini stopped")));
      });
      child.stdin?.end();
    });
}
