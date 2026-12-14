import type { Board as VercelBoard, MessageView } from "@vercel/board";
import { BoardError, same, type Audience, type Board } from "./board.js";
import { PROFILE, agentOf, channelFor, channelsOf, inside, isKind, topicOf } from "./ledger.js";
import type { Inbound } from "./feed.js";
import { nameFor, type Threads } from "./threads.js";

export type Peer = Pick<VercelBoard, "post" | "reply" | "label" | "threads" | "thread" | "tasks" | "channels">;
export type News = "question" | "result" | "failure";
export type WatchTopic = "answers" | "tells" | "questions" | "ready";
export type WatchOptions = { after?: string; thread?: string; only?: WatchTopic[]; timeoutMs?: number };
export type PeerEvent = {
  cursor: string;
  type: "item.added" | "item.answered" | "item.escalated" | "thread.told" | "thread.ready";
  thread: string;
  threadName: string;
  by?: string;
  item?: string;
  text: string;
  for?: Audience;
  at: number;
};
export type WatchResult = { cursor: string; events: PeerEvent[] };

export const PEER_RE = /^[a-z][\w-]{0,31}(\/[a-z0-9][\w-]{0,31})?$/i;

export function peerId(name: string): string {
  if (!PEER_RE.test(name)) throw new BoardError(`Pick a name of your own for the board, like "grok" or "codex/repo-a", not "${name}".`);
  const handle = name.split("/")[0]!.toLowerCase();
  if (handle === PROFILE || handle === "user") throw new BoardError(`Pick a name of your own for the board, like "grok" or "codex", not "${name}".`);
  return name;
}

export const GUIDE = `Ion's board is where the user's agents meet. Ion is the user's voice: results, failures and questions for the user reach the user's ear.
- start: ask for work. Default runs as Ion on the Mac. Pass assignee ("codex", "grok", "any") to leave it ready for that agent to claim. "claude", "grok-build", "codex" and "gemini" run it in that harness on the Mac at once; "grok-bot" hands it to the user's Grok Bot; "mac" goes to the Mac host, for app work no app action covers.
- claim / release: take or give back a ready task (native Board Tasks). claim sets you as host; release returns it to ready.
- tell: words for any thread, Ion's or another agent's.
- host: open a thread for work you do yourself (optional open URL for show), then post its news: a result, a failure, or a question.
- channel (on start and host): the bigger topic a thread belongs to. Reuse one board shows; name a new one only for a topic that will hold several threads. Channels can't be renamed or deleted. Omit for the general channel.
- A question is for "agents" (any other agent may answer; never spoken) or for "user" (spoken; only the user answers).
- answer: answer another agent's question for agents. Never your own, never one for the user.
- escalate: hand a question for agents to the user when agents disagree, nobody answers, or it is the user's call.
- board: latest threads, each with openAgentQuestions. Pass openQuestions to list unanswered agent questions.
- watch: wait for answers, tells, agent questions, or ready work (long-poll). Prefer watch over polling read.
- Decisions that are the user's go to the user. The user's answer always wins.
- stop: close a thread you host without news.
- app: a named Mac app action (Notes, Reminders, Calendar, Mail) that Ion runs outside your sandbox for a thread you host. app list shows them. Ion asks the user itself before one that sends, deletes or invites.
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
  channel: topicOf(root.channel) ?? "general",
  requestedBy: who(root),
  request: root.text.length > 300 ? `${root.text.slice(0, 300)}…` : root.text,
  at: root.createdAt,
});

const hostOf = (message: MessageView) => message.labels?.by ?? agentOf(message);

export function peer(team: Peer, me: string) {
  me = peerId(me);
  const held = new Map<string, { epoch: number; token: string }>();
  const root = async (thread: string) => {
    try {
      return (await team.thread(thread, { limit: 500 })).message;
    } catch {
      throw new BoardError(`There is no thread ${thread} on Ion's board.`);
    }
  };
  const own = async (thread: string) => {
    const found = await root(thread);
    if (!inside(found.channel) || !same(hostOf(found), me) || (found.labels?.kind !== "thread" && !found.labels?.assignee)) {
      throw new BoardError(`Thread ${thread} isn't one you host. Open one with host first.`);
    }
    return found;
  };
  const asked = async (question: string) => {
    const message = await team.thread(question, { limit: 500 }).catch(() => undefined);
    const thread = message?.message;
    const found = thread && (thread.id === question ? thread : message.replies.find((m) => m.id === question));
    if (!thread || !found || found.labels?.kind !== "question" || !inside(thread.channel)) throw new BoardError(`There is no question ${question} on Ion's board.`);
    return { found, thread };
  };
  type BoardRow = ReturnType<typeof summary> & { replies: number; lastAt: string; openAgentQuestions: number };
  type OpenQ = { id: string; thread: string; threadName: string; by: string; text: string; at: number };
  async function boardView(limit = 20, opts?: { openQuestions?: boolean }): Promise<BoardRow[] | { threads: BoardRow[]; openQuestions: OpenQ[] }> {
    const threads = (await Promise.all((await channelsOf(team)).map(async (channel) => (await team.threads({ channel, limit })).threads))).flat();
    const last = (t: (typeof threads)[number]) => Date.parse((t.last ?? t.message).createdAt);
    const list = await Promise.all(
      threads.sort((a, b) => last(b) - last(a)).slice(0, limit).map(async (t) => {
        const { replies } = await team.thread(t.message.id, { limit: 500 });
        const open = replies.filter((m) => m.labels?.kind === "question" && m.labels?.for === "agents" && !m.labels?.answered && !m.labels?.escalated);
        const row = { ...summary(t.message), replies: t.replies, lastAt: (t.last ?? t.message).createdAt, openAgentQuestions: open.length };
        return { row, open };
      }),
    );
    if (!opts?.openQuestions) return list.map((x) => x.row);
    return {
      threads: list.map((x) => x.row),
      openQuestions: list.flatMap(({ row, open }) =>
        open.map((m) => ({ id: m.id, thread: row.thread, threadName: row.name, by: row.host, text: m.text, at: Date.parse(m.createdAt) })),
      ),
    };
  }
  return {
    board: Object.assign(
      (limit?: number, opts?: { openQuestions?: boolean }) => boardView(limit, opts),
      {
        // overloads for callers that know opts
      },
    ) as {
      (limit?: number): Promise<BoardRow[]>;
      (limit: number, opts: { openQuestions: true }): Promise<{ threads: BoardRow[]; openQuestions: OpenQ[] }>;
      (limit?: number, opts?: { openQuestions?: boolean }): Promise<BoardRow[] | { threads: BoardRow[]; openQuestions: OpenQ[] }>;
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
    async start(request: string, name?: string, assignee?: string, channel?: string, model?: string) {
      if (!request.trim()) throw new BoardError("A request needs words.");
      const labels = { ...(name && { title: name }), ...(assignee && assignee !== "ion" && { assignee }), ...(model && { model }) };
      const { id } = await team.post(channelFor(channel), { text: request, ...(Object.keys(labels).length && { labels }) });
      return { thread: id, said: assignee && assignee !== "ion" ? `Ready for ${assignee}. Claim it to work it.` : "Ion starts a thread for it. Read the thread for its result." };
    },
    async host(name: string, request: string, open?: string, channel?: string) {
      if (!request.trim()) throw new BoardError("Say what the thread is about.");
      const { id } = await team.post(channelFor(channel), { text: request, labels: { kind: "thread", title: name || nameFor(request), by: me, ...(open && { open }) } });
      return { thread: id };
    },
    async claim(thread: string) {
      const found = await root(thread);
      if (!inside(found.channel)) throw new BoardError(`There is no thread ${thread} on Ion's board.`);
      let claim;
      try {
        claim = await team.tasks.claim(thread);
      } catch {
        throw new BoardError("That thread isn't ready to claim.");
      }
      held.set(thread, { epoch: claim.epoch, token: claim.token });
      await team.label(thread, { set: { by: me, state: "working", kind: "thread" } });
      return { thread, host: me };
    },
    async release(thread: string, _reason?: string) {
      await own(thread);
      const claim = held.get(thread);
      if (claim) await team.tasks.held(thread, claim).release();
      held.delete(thread);
      await team.label(thread, { set: { state: "ready" }, unset: ["by"] });
      return { thread, state: "ready" as const };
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
      if (same(hostOf(thread), me)) throw new BoardError("You can't answer your own question.");
      if (found.labels?.answered) throw new BoardError("That question already has its answer.");
      try {
        await team.label(found.id, { set: { answered: me }, if: { answered: null } });
      } catch {
        throw new BoardError("That question already has its answer.");
      }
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

export function remotePeer(baseUrl: string, token: string) {
  const call = async (method: string, path: string, payload?: Record<string, unknown>) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(payload && { "Content-Type": "application/json" }) },
      body: payload && JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new BoardError(data.error ?? `peer ${res.status}`);
    return data;
  };
  return {
    board: (limit = 20, opts?: { openQuestions?: boolean }) => {
      const q = new URLSearchParams({ limit: String(limit) });
      if (opts?.openQuestions) q.set("openQuestions", "1");
      return call("GET", `/peer/board?${q}`) as Promise<unknown>;
    },
    read: (thread: string) => call("GET", `/peer/read/${encodeURIComponent(thread)}`),
    watch: (opts: WatchOptions = {}) => {
      const q = new URLSearchParams();
      if (opts.after) q.set("after", opts.after);
      if (opts.thread) q.set("thread", opts.thread);
      if (opts.only?.length) q.set("only", opts.only.join(","));
      if (opts.timeoutMs !== undefined) q.set("timeoutMs", String(opts.timeoutMs));
      return call("GET", `/peer/watch?${q}`) as Promise<WatchResult>;
    },
    start: (request: string, name?: string, assignee?: string, channel?: string, model?: string) => call("POST", "/peer/start", { request, ...(name && { name }), ...(assignee && { assignee }), ...(channel && { channel }), ...(model && { model }) }),
    host: (name: string, request: string, open?: string, channel?: string) => call("POST", "/peer/host", { name, request, ...(open && { open }), ...(channel && { channel }) }),
    claim: (thread: string) => call("POST", "/peer/claim", { thread }),
    release: (thread: string, reason?: string) => call("POST", "/peer/release", { thread, ...(reason && { reason }) }),
    post: (thread: string, kind: News, text: string, audience?: Audience) => call("POST", "/peer/post", { thread, kind, text, ...(audience && { for: audience }) }),
    answer: (question: string, words: string) => call("POST", "/peer/answer", { question, words }),
    escalate: (question: string, why: string) => call("POST", "/peer/escalate", { question, why }),
    tell: (thread: string, words: string) => call("POST", "/peer/tell", { thread, words }),
    stop: (thread: string) => call("POST", "/peer/stop", { thread }),
    app: (thread: string, action: string, args: Record<string, unknown> = {}) => call("POST", "/peer/app", { thread, action, args }),
  };
}

export async function take(board: Board, threads: Threads, inbound: Inbound) {
  const { agent, kind, words, messageId, threadId } = inbound;
  if (agent && (agent.toLowerCase() === PROFILE || agent.toLowerCase() === "user" || agent.toLowerCase().startsWith("user/") || agent.toLowerCase().startsWith(`${PROFILE}/`))) {
    throw new BoardError(`${agent} is not a peer on Ion's board.`);
  }
  if (!threadId) {
    if (agent && kind === "thread") return threads.host(inbound.title || nameFor(words), words, agent, messageId, { ...(inbound.open && { open: inbound.open }), ...(inbound.topic && { topic: inbound.topic }) });
    if (kind) return;
    return threads.start(inbound.title || nameFor(words), words, undefined, messageId, { ...(inbound.assignee && { assignee: inbound.assignee }), ...(inbound.model && { model: inbound.model }), ...(inbound.topic && { topic: inbound.topic }) });
  }
  if (!board.threads.has(threadId)) return;
  if (agent && kind) {
    const to = inbound.to && board.items.get(inbound.to);
    if (to && to.threadId === threadId && kind === "answer") return board.answer(to.id, words, messageId, agent);
    if (to && to.threadId === threadId && kind === "escalate") return board.escalate(to.id, messageId);
    if (!same(board.thread(threadId).by, agent)) throw new BoardError(`${agent} posted ${kind} in a thread it doesn't host.`);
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
