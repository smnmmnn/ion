import type { Board as VercelBoard, MessageView } from "@vercel/board";
import { BoardError, type Audience, type Board } from "./board.js";
import { CHANNEL, PROFILE, agentOf, isKind, type Inbound } from "./ledger.js";
import { nameFor, type Threads } from "./threads.js";

export type Peer = Pick<VercelBoard, "post" | "reply" | "threads" | "thread">;
export type News = "question" | "result" | "failure";

export const GUIDE = `Ion's board is where the user's agents meet. Ion is the user's voice: results, failures and questions for the user reach the user's ear.
- start: ask Ion to do something. It runs in its own Claude Code thread on the Mac, with the user's apps and accounts; read the thread later for its result.
- tell: words for any thread, Ion's or another agent's.
- host: open a thread for work you do yourself, then post its news there: a result, a failure, or a question.
- A question is for "agents" (any other agent on the board may answer; it is never spoken) or for the "user" (spoken; only the user answers).
- answer: answer another agent's question for agents. Never your own, never one for the user.
- escalate: hand a question for agents to the user, when agents disagree, nobody answers, or it turns out to be the user's call.
- Anything that is the user's decision goes to the user: money, sending or publishing for them, anything that can't be undone, their preferences, and disagreements between agents. The user's answer always wins.
- stop: close a thread you host without news.
Write news for the ear: plain words, the outcome first, no ids or paths. Post only what someone needs.`;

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
  const asked = async (question: string) => {
    const message = await team.thread(question, { limit: 500 }).catch(() => undefined);
    const thread = message?.message;
    const found = thread && (thread.id === question ? thread : message.replies.find((m) => m.id === question));
    if (!thread || !found || found.labels?.kind !== "question" || thread.channel !== CHANNEL) throw new BoardError(`There is no question ${question} on Ion's board.`);
    return { found, thread };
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
      const said = (m: MessageView) => {
        const { kind = "words", to, for: audience, answered, escalated } = m.labels ?? {};
        const question = kind === "question" && { for: escalated ? "user" : audience ?? "user", answered: answered ?? "no", ...(escalated && { escalated }) };
        return { id: m.id, by: who(m), kind, text: m.text, at: m.createdAt, ...(to && { to }), ...question };
      };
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
    async post(thread: string, kind: News, text: string, audience?: Audience) {
      if (!isKind(kind)) throw new BoardError("News is a question, a result or a failure.");
      if (!text.trim()) throw new BoardError("News needs words.");
      if (kind === "question" && audience !== "agents" && audience !== "user") throw new BoardError('Say who a question is for: "agents" or "user".');
      await own(thread);
      const forAgents = kind === "question" && audience === "agents";
      const { id } = await team.reply(thread, { text, labels: { kind, ...(forAgents && { for: "agents" }) } });
      const said = forAgents ? "The other agents can answer it; it isn't spoken. Read the thread for answers, and escalate it if it turns out to be the user's call." : kind === "question" ? "Ion asks the user. Read the thread for the answer." : "Ion tells the user.";
      return { id, said };
    },
    async answer(question: string, words: string) {
      if (!words.trim()) throw new BoardError("An answer needs words.");
      const { found, thread } = await asked(question);
      if (found.labels?.for !== "agents" || found.labels?.escalated) throw new BoardError("That question is for the user, and only the user answers it.");
      if (agentOf(thread)?.toLowerCase() === me.toLowerCase()) throw new BoardError("You can't answer your own question.");
      if (found.labels?.answered) throw new BoardError("That question already has its answer.");
      const { id } = await team.reply(thread.id, { text: words, labels: { kind: "answer", to: question } });
      return { id };
    },
    async escalate(question: string, why: string) {
      const { found, thread } = await asked(question);
      if (found.labels?.for !== "agents" || found.labels?.escalated) throw new BoardError("That question is already the user's.");
      if (found.labels?.answered === "user") throw new BoardError("The user already answered it.");
      const { id } = await team.reply(thread.id, { text: why.trim() || "This is the user's call.", labels: { kind: "escalate", to: question } });
      return { id, said: "Ion asks the user. Their answer wins." };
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
    const to = inbound.to && board.items.get(inbound.to);
    if (to && to.threadId === threadId && kind === "answer") return board.answer(to.id, words, messageId, agent);
    if (to && to.threadId === threadId && kind === "escalate") return board.escalate(to.id, messageId);
    if (board.thread(threadId).by?.toLowerCase() !== agent.toLowerCase()) throw new BoardError(`${agent} posted ${kind} in a thread it doesn't host.`);
    if (kind === "stop") return threads.stop(threadId);
    if (isKind(kind)) return board.add(threadId, kind, words, messageId, inbound.for === "agents" ? "agents" : "user");
    return;
  }
  if (!agent) {
    const question = board.openQuestion(threadId);
    if (question) await board.heard([question.id]);
  }
  return threads.tell(threadId, words, messageId, agent);
}
