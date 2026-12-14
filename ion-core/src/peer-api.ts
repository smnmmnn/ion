import { existsSync, readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { BoardError, same, type Audience, type Board } from "./board.js";
import { isKind, topicName } from "./ledger.js";
import { openAgentQuestions, peerWatch } from "./peer-watch.js";
import { wakePeers, type PeerHook } from "./peer-wake.js";
import { peerId, type News, type WatchOptions, type WatchTopic } from "./peers.js";
import type { Threads } from "./threads.js";
import type { AppGate } from "./app-gate.js";

export interface PeerPrincipal {
  handle: string;
  instance?: string;
  id: string;
}

type PeerEntry = { handle: string; instance?: string };

const expand = (path: string) => (path.startsWith("~") ? join(homedir(), path.slice(1)) : path);

export function principalOf(id: string): PeerPrincipal {
  const name = peerId(id);
  const [handle, instance] = name.split("/");
  return { handle: handle!, ...(instance && { instance }), id: name };
}

export function loadPeerTokens(home = expand(process.env.ION_HOME ?? "~/.ion")): Map<string, PeerPrincipal> {
  const tokens = new Map<string, PeerPrincipal>();
  const add = (token: string, entry: PeerEntry) => {
    try {
      const id = entry.instance ? `${entry.handle}/${entry.instance}` : entry.handle;
      tokens.set(token, principalOf(id));
    } catch {
      return;
    }
  };
  const file = expand(process.env.ION_PEER_CONFIG ?? join(home, "peers.json"));
  if (existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, PeerEntry>;
    for (const [token, entry] of Object.entries(raw)) if (entry?.handle) add(token, entry);
  }
  for (const part of (process.env.ION_PEER_TOKENS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const at = part.indexOf("=");
    if (at > 0) add(part.slice(0, at), { handle: part.slice(at + 1) });
  }
  return tokens;
}

export function tokenFor(me: string, tokens: Map<string, PeerPrincipal>): string | undefined {
  const id = peerId(me).toLowerCase();
  for (const [token, principal] of tokens) if (principal.id.toLowerCase() === id) return token;
}

export function authenticatePeer(tokens: Map<string, PeerPrincipal>, header?: string): PeerPrincipal {
  const given = header?.replace(/^Bearer\s+/i, "") ?? "";
  if (!given) throw Object.assign(new BoardError("unauthorized"), { status: 401 });
  for (const [token, principal] of tokens) {
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    if (a.length === b.length && timingSafeEqual(a, b)) return principal;
  }
  throw Object.assign(new BoardError("unauthorized"), { status: 401 });
}

export function peerGateway(board: Board, threads: Threads, hooks: PeerHook[] = [], mac: { apps?: AppGate; host?: string } = {}) {
  const bus = peerWatch(board, (event) => wakePeers(hooks, event));
  const own = (me: PeerPrincipal, thread: string) => {
    if (!same(board.thread(thread).by, me.id)) throw new BoardError(`Thread ${thread} isn't one you host. Open one with host first.`);
  };
  return {
    isWatching: bus.isWatching,
    watch: bus.watch,
    board: ((limit = 20, opts?: { openQuestions?: boolean }) => {
      const list = board.recent().slice(0, limit).map((t) => ({
        thread: t.id,
        name: t.name,
        state: t.state,
        host: t.by ?? "ion",
        channel: t.topic ?? "general",
        request: t.request.length > 300 ? `${t.request.slice(0, 300)}…` : t.request,
        at: t.updatedAt,
        openAgentQuestions: openAgentQuestions(board, t.id),
      }));
      if (!opts?.openQuestions) return list;
      const openQuestions = [...board.items.values()]
        .filter((i) => i.kind === "question" && i.for === "agents" && !i.answeredAt && board.thread(i.threadId).state !== "stopped")
        .map((i) => {
          const t = board.thread(i.threadId);
          return { id: i.id, thread: t.id, threadName: t.name, by: t.by ?? "ion", text: i.text, at: i.at };
        });
      return { threads: list, openQuestions };
    }) as {
      (limit?: number): Array<{ thread: string; name: string; state: string; host: string; channel: string; request: string; at: number; openAgentQuestions: number }>;
      (limit: number, opts: { openQuestions: true }): {
        threads: Array<{ thread: string; name: string; state: string; host: string; channel: string; request: string; at: number; openAgentQuestions: number }>;
        openQuestions: Array<{ id: string; thread: string; threadName: string; by: string; text: string; at: number }>;
      };
      (limit?: number, opts?: { openQuestions?: boolean }):
        | Array<{ thread: string; name: string; state: string; host: string; channel: string; request: string; at: number; openAgentQuestions: number }>
        | {
            threads: Array<{ thread: string; name: string; state: string; host: string; channel: string; request: string; at: number; openAgentQuestions: number }>;
            openQuestions: Array<{ id: string; thread: string; threadName: string; by: string; text: string; at: number }>;
          };
    },
    read: (thread: string) => {
      const t = board.thread(thread);
      const messages = board.itemsOf(thread).flatMap((i) => {
        const base = { id: i.id, by: t.by ?? "ion", kind: i.kind, text: i.text, at: new Date(i.at).toISOString(), ...(i.for && { for: i.for }) };
        const rows: Array<Record<string, unknown>> = [base];
        if (i.answer !== undefined) {
          rows.push({ id: `${i.id}:answer`, by: i.answeredBy ?? "user", kind: "answer", text: i.answer, at: new Date(i.answeredAt ?? i.at).toISOString(), to: i.id });
        }
        return rows;
      });
      return { thread: t.id, name: t.name, state: t.state, host: t.by ?? "ion", request: t.request, messages };
    },
    start: (_me: PeerPrincipal, request: string, name?: string, assignee?: string, channel?: string, model?: string) => {
      if (!request.trim()) throw new BoardError("A request needs words.");
      const to = assignee?.trim().toLowerCase() === "mac" ? mac.host || "ion" : assignee?.trim();
      const topic = topicName(channel);
      return threads.start(name?.trim() || request.slice(0, 40), request, undefined, undefined, { ...(to && { assignee: to }), ...(model?.trim() && { model: model.trim() }), ...(topic && { topic }) }).then((t) => ({
        thread: t.id,
        state: t.state,
        said: t.state === "ready" ? `Ready for ${t.assignee}. Claim it to work it.` : "Ion starts a thread for it. Read the thread for its result.",
      }));
    },
    host: (me: PeerPrincipal, name: string, request: string, open?: string, channel?: string) => {
      if (!request.trim()) throw new BoardError("Say what the thread is about.");
      const topic = topicName(channel);
      return threads.host(name.trim() || request.slice(0, 40), request, me.id, undefined, { ...(open && { open }), ...(topic && { topic }) }).then((t) => ({ thread: t.id }));
    },
    claim: async (me: PeerPrincipal, thread: string) => {
      const t = await board.claim(thread, me.id);
      return { thread: t.id, host: me.id };
    },
    release: async (me: PeerPrincipal, thread: string, _reason?: string) => {
      const t = await board.release(thread, me.id);
      return { thread: t.id, state: t.state };
    },
    post: async (me: PeerPrincipal, thread: string, kind: News, text: string, audience?: Audience) => {
      if (!isKind(kind)) throw new BoardError("News is a question, a result or a failure.");
      if (!text.trim()) throw new BoardError("News needs words.");
      if (kind === "question" && audience !== "agents" && audience !== "user") throw new BoardError('Say who a question is for: "agents" or "user".');
      own(me, thread);
      const forAgents = kind === "question" && audience === "agents";
      const item = await board.add(thread, kind, text, undefined, forAgents ? "agents" : "user");
      const said = forAgents
        ? "The other agents can answer it; it isn't spoken. Read the thread for answers, and escalate it if it turns out to be the user's call."
        : kind === "question"
          ? "Ion asks the user. Read the thread for the answer."
          : "Ion tells the user.";
      return { id: item.id, said };
    },
    answer: async (me: PeerPrincipal, question: string, words: string) => {
      if (!words.trim()) throw new BoardError("An answer needs words.");
      const item = await board.answer(question, words, undefined, me.id);
      return { id: item.id };
    },
    escalate: async (_me: PeerPrincipal, question: string, _why: string) => {
      const item = await board.escalate(question);
      return { id: item.id, said: "Ion asks the user. Their answer wins." };
    },
    tell: async (me: PeerPrincipal, thread: string, words: string) => {
      if (!words.trim()) throw new BoardError("There were no words to pass on.");
      await threads.tell(thread, words, undefined, me.id);
      return { id: thread };
    },
    stop: async (me: PeerPrincipal, thread: string) => {
      own(me, thread);
      await threads.stop(thread);
      return { id: thread };
    },
    app: (me: PeerPrincipal, thread: string, action: string, args: unknown) => {
      if (!mac.apps) throw new BoardError("App actions aren't available on this Mac.");
      return mac.apps.call(me, thread, action, args);
    },
  };
}

export type PeerGateway = ReturnType<typeof peerGateway>;

const body = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
};

const send = (res: ServerResponse, status: number, value: unknown) =>
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));

const watchOpts = (url: URL): WatchOptions => ({
  after: url.searchParams.get("after") ?? undefined,
  thread: url.searchParams.get("thread") ?? undefined,
  only: url.searchParams.get("only")?.split(",").filter(Boolean) as WatchTopic[] | undefined,
  timeoutMs: url.searchParams.has("timeoutMs") ? Number(url.searchParams.get("timeoutMs")) : undefined,
});

export async function routePeer(
  req: IncomingMessage,
  res: ServerResponse,
  gateway: PeerGateway,
  tokens: Map<string, PeerPrincipal>,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/peer")) return false;
  try {
    const me = authenticatePeer(tokens, req.headers.authorization);
    if (req.method === "GET" && url.pathname === "/peer/board") {
      send(res, 200, await gateway.board(Number(url.searchParams.get("limit") ?? 20), { openQuestions: url.searchParams.get("openQuestions") === "1" }));
    } else if (req.method === "GET" && url.pathname.startsWith("/peer/read/")) {
      send(res, 200, await gateway.read(decodeURIComponent(url.pathname.slice("/peer/read/".length))));
    } else if (req.method === "GET" && url.pathname === "/peer/watch") {
      const opts = watchOpts(url);
      if (req.headers.accept?.includes("text/event-stream")) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        const result = await gateway.watch(me, opts);
        for (const event of result.events) res.write(`data: ${JSON.stringify(event)}\n\n`);
        res.write(`data: ${JSON.stringify({ cursor: result.cursor, events: [] })}\n\n`);
        res.end();
      } else {
        send(res, 200, await gateway.watch(me, opts));
      }
    } else if (req.method !== "POST") {
      send(res, 404, { error: "not found" });
    } else {
      const data = await body(req);
      const str = (key: string) => String(data[key] ?? "");
      if (url.pathname === "/peer/start") send(res, 200, await gateway.start(me, str("request"), data.name ? str("name") : undefined, data.assignee ? str("assignee") : undefined, data.channel ? str("channel") : undefined, data.model ? str("model") : undefined));
      else if (url.pathname === "/peer/host") send(res, 200, await gateway.host(me, str("name"), str("request"), data.open ? str("open") : undefined, data.channel ? str("channel") : undefined));
      else if (url.pathname === "/peer/claim") send(res, 200, await gateway.claim(me, str("thread")));
      else if (url.pathname === "/peer/release") send(res, 200, await gateway.release(me, str("thread"), data.reason ? str("reason") : undefined));
      else if (url.pathname === "/peer/post") send(res, 200, await gateway.post(me, str("thread"), str("kind") as News, str("text"), data.for as Audience | undefined));
      else if (url.pathname === "/peer/answer") send(res, 200, await gateway.answer(me, str("question"), str("words")));
      else if (url.pathname === "/peer/escalate") send(res, 200, await gateway.escalate(me, str("question"), str("why")));
      else if (url.pathname === "/peer/tell") send(res, 200, await gateway.tell(me, str("thread"), str("words")));
      else if (url.pathname === "/peer/app") send(res, 200, await gateway.app(me, str("thread"), str("action"), data.args));
      else if (url.pathname === "/peer/stop") send(res, 200, await gateway.stop(me, str("thread")));
      else send(res, 404, { error: "not found" });
    }
  } catch (err) {
    const status = err && typeof err === "object" && "status" in err && typeof err.status === "number" ? err.status : err instanceof BoardError ? 409 : 502;
    send(res, status, { error: err instanceof Error ? err.message : String(err) });
  }
  return true;
}
