import type { Board as VercelBoard, MessageView } from "@vercel/board";
import { BoardError, type Board } from "./board.js";
import { CHANNEL, PROFILE, agentOf, isKind, type Inbound } from "./ledger.js";
import { nameFor, type Threads } from "./threads.js";

export type Peer = Pick<VercelBoard, "post" | "reply" | "threads" | "thread">;
export type News = "question" | "result" | "failure";

export const GUIDE = `Ion's board is where the user's agents meet. Ion is the user's voice: anything posted as news reaches the user's ear.
- start: ask Ion to do something. It runs in its own Claude Code thread on the Mac, with the user's apps and accounts; read the thread later for its result.
- tell: words for any thread, Ion's or another agent's. A thread waiting for the user's answer takes no words from agents.
- host: open a thread for work you do yourself. Then post its news there: a question for the user, a result or a failure. Ion says it to the user, and the user's answer or follow-up appears in the thread for you to read.
- stop: close a thread you host without news.
Only the user answers questions. Write for the ear: plain words, the outcome first, no ids or paths.`;

const who = (message: MessageView) => {
  const agent = agentOf(message);
  const kind = message.labels?.kind;
  if (agent === PROFILE) return !message.re || kind === "told" || kind === "answer" ? "user (by voice)" : "ion";
  return agent ?? "user";
};

const summary = (root: MessageView) => ({
  thread: root.id,
  name: root.labels?.name ?? root.labels?.title ?? root.text.slice(0, 40),
  state: root.labels?.state ?? "new",
  host: root.labels?.by ?? (root.labels?.kind === "thread" ? agentOf(root) : "ion"),
  requestedBy: who(root),
  request: root.text.length > 300 ? `${root.text.slice(0, 300)}…` : root.text,
  at: root.createdAt,
});

export function peer(team: Peer, me: string) {
  if (!/^[a-z][\w-]{0,31}$/i.test(me) || me.toLowerCase() === PROFILE) throw new BoardError(`Pick a name of your own for the board, like "grok" or "codex", not "${me}".`);
  const root = async (thread: string) => {
    try {
      return (await team.thread(thread, { limit: 500 })).message;
    } catch {
      throw new BoardError(`There is no thread ${thread} on Ion's board.`);
    }
  };
  const own = async (thread: string) => {
    const found = await root(thread);
    if (found.channel !== CHANNEL || agentOf(found)?.toLowerCase() !== me.toLowerCase() || found.labels?.kind !== "thread") throw new BoardError(`Thread ${thread} isn't one you host. Open one with host first.`);
    return found;
  };
  return {
    async board(limit = 20) {
      const { threads } = await team.threads({ channel: CHANNEL, limit });
      const last = (t: (typeof threads)[number]) => Date.parse((t.last ?? t.message).createdAt);
      return threads.sort((a, b) => last(b) - last(a)).map((t) => ({ ...summary(t.message), replies: t.replies, lastAt: (t.last ?? t.message).createdAt }));
    },
    async read(thread: string) {
      const { message, replies } = await team.thread(thread, { limit: 500 }).catch(() => {
        throw new BoardError(`There is no thread ${thread} on Ion's board.`);
      });
      const said = (m: MessageView) => ({ id: m.id, by: who(m), kind: m.labels?.kind ?? "words", text: m.text, at: m.createdAt, ...(m.labels?.to && { to: m.labels.to }) });
      return { ...summary(message), messages: replies.map(said) };
    },
    async start(request: string, name?: string) {
      if (!request.trim()) throw new BoardError("A request needs words.");
      const { id } = await team.post(CHANNEL, { text: request, ...(name && { labels: { title: name } }) });
      return { thread: id, said: "Ion starts a thread for it. Read the thread for its result." };
    },
    async host(name: string, request: string) {
      if (!request.trim()) throw new BoardError("Say what the thread is about.");
      const { id } = await team.post(CHANNEL, { text: request, labels: { kind: "thread", title: name || nameFor(request) } });
      return { thread: id };
    },
    async post(thread: string, kind: News, text: string) {
      if (!isKind(kind)) throw new BoardError("News is a question, a result or a failure.");
      if (!text.trim()) throw new BoardError("News needs words.");
      await own(thread);
      const { id } = await team.reply(thread, { text, labels: { kind } });
      return { id, said: kind === "question" ? "Ion asks the user. Read the thread for the answer." : "Ion tells the user." };
    },
    async tell(thread: string, words: string) {
      if (!words.trim()) throw new BoardError("There were no words to pass on.");
      if ((await root(thread)).labels?.state === "needs_you") throw new BoardError("That thread is waiting for the user's answer to its question, and only the user answers it.");
      const { id } = await team.reply(thread, { text: words });
      return { id };
    },
    async stop(thread: string) {
      await own(thread);
      const { id } = await team.reply(thread, { text: "stopped", labels: { kind: "stop" } });
      return { id };
    },
  };
}

export async function take(board: Board, threads: Threads, inbound: Inbound) {
  const { agent, kind, words, messageId, threadId } = inbound;
  if (!threadId) {
    if (agent && kind === "thread") return threads.host(inbound.title || nameFor(words), words, agent, messageId);
    if (kind) return;
    return threads.start(inbound.title || nameFor(words), words, undefined, messageId);
  }
  if (!board.threads.has(threadId)) return;
  if (agent && kind) {
    if (board.thread(threadId).by?.toLowerCase() !== agent.toLowerCase()) throw new BoardError(`${agent} posted ${kind} in a thread it doesn't host.`);
    if (kind === "stop") return threads.stop(threadId);
    if (isKind(kind)) return board.add(threadId, kind, words, messageId);
    return;
  }
  if (!agent) {
    const question = board.openQuestion(threadId);
    if (question) await board.heard([question.id]);
  }
  return threads.tell(threadId, words, messageId, agent);
}
