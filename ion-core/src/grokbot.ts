import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { answerOf, type Agent, type Turn } from "./agents.js";
import { RESUMED } from "./threads.js";

export const GROK_BOT = "grok-bot";
export const GROK_BOT_APP = "/Applications/Grok Bot.app";
export const DONE = "[done]";
export const ASKS = "[question]";
export const WORKING = "[working]";

export type ChatState = {
  id: string;
  name: string;
  seq: number;
  lastYou: number;
  awaiting: boolean;
  messages: { seq: number; text: string; streaming: boolean }[];
  requests: { id: string; kind: string; text: string; options: string[] }[];
};

export type Outcome = { kind: "wait" | "working" } | { kind: "result" | "question"; text: string };

export function brief(name: string, request: string): string {
  return `Ion, my voice assistant, is handing you this: "${name}"

${request}

Work on it here, and put the outcome in your last message, ending it with ${DONE}. If you need me to decide something first, ask in one message ending with ${ASKS}; my answer comes back in this chat.

If the work goes on after your reply, in another bot or later on, say what you started in one message ending with ${WORKING}. When the outcome is ready, post it in this chat as one message that starts with "${tag(name)}" and ends with ${DONE}, or ${ASKS} if you need me.`;
}

export const tag = (name: string) => `${name}:`;

const taggedFor = (name: string, text: string) => text.trimStart().toLowerCase().startsWith(tag(name).toLowerCase());

export function judge(state: ChatState, quietFor: number, quietMs: number, others: string[] = []): Outcome {
  const last = state.messages.filter((m) => !others.some((name) => taggedFor(name, m.text))).at(-1);
  if (state.requests.length) {
    const asks = state.requests.map((r) => (r.options.length ? `${r.text} (${r.options.join(" / ")})` : r.text));
    return { kind: "question", text: [last?.text.replace(ASKS, "").trim(), ...asks].filter(Boolean).join("\n") };
  }
  if (!last || last.streaming) return { kind: "wait" };
  const text = last.text.trimEnd();
  if (text.endsWith(DONE)) return { kind: "result", text: text.slice(0, -DONE.length).trim() };
  if (text.endsWith(ASKS)) return { kind: "question", text: text.slice(0, -ASKS.length).trim() };
  if (text.endsWith(WORKING)) return { kind: "working" };
  return quietFor >= quietMs ? { kind: "result", text } : { kind: "wait" };
}

export function later(state: ChatState, name: string): Outcome {
  const report = state.messages.filter((m) => !m.streaming && taggedFor(name, m.text)).at(-1);
  const text = report?.text.trim().slice(tag(name).length).trim() ?? "";
  if (text.endsWith(DONE)) return { kind: "result", text: text.slice(0, -DONE.length).trim() };
  if (text.endsWith(ASKS)) return { kind: "question", text: text.slice(0, -ASKS.length).trim() };
  return { kind: "wait" };
}

export function grokBot(opts: { python?: string; drive: string; bot: string; ion: string; env: NodeJS.ProcessEnv; quietMs?: number; pollMs?: number }): Agent {
  const quietMs = opts.quietMs ?? 15 * 60_000;
  const pollMs = opts.pollMs ?? 5_000;
  const call = (file: string, args: string[], signal: AbortSignal) =>
    new Promise<{ ok: boolean; out: string }>((resolve, reject) => {
      const child = execFile(file, args, { env: opts.env, signal, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return reject(new Error(`${file} isn't on this Mac`));
        if (signal.aborted) return reject(new Error("stopped"));
        resolve({ ok: !err, out: stdout.trim() });
      });
      child.stdin?.end();
    });
  const drive = (args: string[], signal: AbortSignal) => call(opts.python ?? "python3", ["-I", opts.drive, ...args], signal);
  const state = async (after: number, signal: AbortSignal) => {
    const { ok, out } = await drive(["state", opts.bot, "--after", String(after)], signal);
    if (!ok) throw new Error(out.split("\n").at(-1) || "Grok Bot's chats can't be read");
    return JSON.parse(out) as ChatState;
  };
  const say = async (args: string[], signal: AbortSignal) => {
    const { ok, out } = await drive(args, signal);
    if (!ok && !out.includes("pressed")) throw new Error(out.split("\n").at(-1) || "Grok Bot didn't take the message");
  };

  const waiting = new Set<string>();

  const once = async (turn: Turn, release: () => void) => {
    const { signal, thread } = turn;
    const now = await state(0, signal);
    let after = now.seq;
    if (turn.prompt === RESUMED) after = now.lastYou;
    else {
      const answer = answerOf(turn.prompt);
      const label = answer && now.requests.flatMap((r) => r.options).find((o) => o.toLowerCase() === answer.trim().toLowerCase());
      if (label) await say(["press", opts.bot, label], signal);
      else {
        await say(["send", opts.bot, turn.first ? brief(thread.name, turn.prompt) : `Re "${thread.name}": ${answer ?? turn.prompt}`], signal);
        after = Math.max(after, (await state(0, signal)).lastYou);
      }
    }
    let seen = after;
    let changed = Date.now();
    let working = false;
    for (;;) {
      await sleep(pollMs, undefined, { signal });
      const chat = await state(after, signal);
      if (chat.seq !== seen) [seen, changed] = [chat.seq, Date.now()];
      const outcome = working ? later(chat, thread.name) : judge(chat, Date.now() - changed, quietMs, [...waiting]);
      if (outcome.kind === "working") {
        [working, after] = [true, chat.seq];
        waiting.add(thread.name);
        release();
      }
      if (outcome.kind === "result") return { text: outcome.text, session: chat.id };
      if (outcome.kind === "question") {
        const { ok, out } = await call(opts.ion, ["peer", "post", thread.id, "question", outcome.text, "--for", "user"], signal);
        if (!ok) throw new Error(`Grok Bot asked something, but it couldn't reach the board: ${out.split("\n").at(-1)}`);
        return { text: "", session: chat.id };
      }
    }
  };

  let queue: Promise<unknown> = Promise.resolve();
  return (turn) => {
    let release = () => {};
    const turnDone = new Promise<void>((resolve) => (release = resolve));
    const run = queue.then(() => once(turn, release)).finally(() => {
      waiting.delete(turn.thread.name);
      release();
    });
    queue = queue.then(() => turnDone);
    return run;
  };
}
