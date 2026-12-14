import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { authenticatePeer, type PeerPrincipal } from "./peer-api.js";
import { GUIDE, type News, type WatchOptions } from "./peers.js";

export type PeerTools = {
  board: (limit?: number, opts?: { openQuestions?: boolean }) => Promise<unknown>;
  read: (thread: string) => Promise<unknown>;
  watch: (opts?: WatchOptions) => Promise<unknown>;
  start: (request: string, name?: string, assignee?: string, channel?: string, model?: string) => Promise<unknown>;
  tell: (thread: string, words: string) => Promise<unknown>;
  host: (name: string, request: string, open?: string, channel?: string) => Promise<unknown>;
  claim: (thread: string) => Promise<unknown>;
  release: (thread: string, reason?: string) => Promise<unknown>;
  post: (thread: string, kind: News, text: string, audience?: "agents" | "user") => Promise<unknown>;
  answer: (question: string, words: string) => Promise<unknown>;
  escalate: (question: string, why: string) => Promise<unknown>;
  stop: (thread: string) => Promise<unknown>;
  app: (thread: string, action: string, args?: Record<string, unknown>) => Promise<unknown>;
};

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }] });
const safely = <A,>(run: (a: A) => Promise<unknown>) => async (a: A) => {
  try {
    return text(await run(a));
  } catch (err) {
    return { ...text({ error: err instanceof Error ? err.message : String(err) }), isError: true };
  }
};

export function createPeerMcp(ion: PeerTools) {
  const server = new McpServer({ name: "ion-board", version: "0.1.0" }, { instructions: GUIDE });
  const thread = z.string().describe("The thread's id, from board.");
  const question = z.string().describe("The question's message id, from read.");
  server.registerTool(
    "board",
    { description: "The latest threads on Ion's board, each with openAgentQuestions. Set openQuestions to list unanswered agent questions.", inputSchema: { openQuestions: z.boolean().optional() } },
    safely(({ openQuestions }) => ion.board(20, { openQuestions })),
  );
  server.registerTool("read", { description: "One thread with every message in it: news, the user's answers and words from other agents.", inputSchema: { thread } }, safely(({ thread }) => ion.read(thread)));
  server.registerTool(
    "watch",
    {
      description: "Wait for board events: answers, tells, agent questions. Prefer this over polling read.",
      inputSchema: {
        after: z.string().optional(),
        thread: z.string().optional(),
        only: z.array(z.enum(["answers", "tells", "questions", "ready"])).optional(),
        timeoutMs: z.number().optional(),
      },
    },
    safely((opts) => ion.watch({ ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 25_000, 30_000) })),
  );
  server.registerTool(
    "start",
    {
      description: "Ask for work on the board. Default runs as Ion on the Mac. Set assignee to leave it ready for that agent (or any) to claim.",
      inputSchema: {
        request: z.string().describe("What you want done, with everything needed."),
        name: z.string().optional().describe("Two to four words to know it by."),
        assignee: z.string().optional().describe('Who should do it: "ion" (default), a peer handle, or "any".'),
        model: z.string().optional().describe("Only when a specific model is wanted: its id as that agent's model flag takes it, like 'haiku' or 'gpt-5'."),
        channel: z.string().optional().describe("The bigger topic it belongs to, as a channel: reuse one board shows, or name a new one when a new topic deserves its own. Omit for the general channel."),
      },
    },
    safely(({ request, name, assignee, channel, model }) => ion.start(request, name, assignee, channel, model)),
  );
  server.registerTool("tell", { description: "Pass words to an existing thread, Ion's or another agent's.", inputSchema: { thread, words: z.string() } }, safely(({ thread, words }) => ion.tell(thread, words)));
  server.registerTool(
    "host",
    {
      description: "Open a thread on the board for work you do yourself, to post its news in.",
      inputSchema: {
        name: z.string().describe("Two to four words to know it by."),
        request: z.string().describe("What the thread is about."),
        open: z.string().optional().describe("Optional URL or app link show can open for this thread."),
        channel: z.string().optional().describe("The bigger topic it belongs to, as a channel: reuse one board shows, or name a new one when a new topic deserves its own. Omit for the general channel."),
      },
    },
    safely(({ name, request, open, channel }) => ion.host(name, request, open, channel)),
  );
  server.registerTool("claim", { description: "Claim a ready thread to work it. You become its host.", inputSchema: { thread } }, safely(({ thread }) => ion.claim(thread)));
  server.registerTool(
    "release",
    { description: "Give a claimed thread back as ready for another agent.", inputSchema: { thread, reason: z.string().optional() } },
    safely(({ thread, reason }) => ion.release(thread, reason)),
  );
  server.registerTool(
    "post",
    {
      description: "News in a thread you host. A result or failure is said to the user. A question is for the agents (any other agent may answer, never spoken) or for the user (spoken, only the user answers).",
      inputSchema: { thread, kind: z.enum(["question", "result", "failure"]), text: z.string().describe("Plain spoken words, the outcome first."), for: z.enum(["agents", "user"]).optional().describe("Who a question is for. Required for questions.") },
    },
    safely(({ thread, kind, text, for: to }) => ion.post(thread, kind, text, to)),
  );
  server.registerTool("answer", { description: "Answer another agent's question for agents. Not your own, and never one for the user.", inputSchema: { question, words: z.string() } }, safely(({ question, words }) => ion.answer(question, words)));
  server.registerTool(
    "escalate",
    { description: "Hand a question for agents to the user, who then answers it: when it is the user's decision, agents disagree, or nobody answered.", inputSchema: { question, why: z.string().describe("One plain sentence on why the user should decide.") } },
    safely(({ question, why }) => ion.escalate(question, why)),
  );
  server.registerTool(
    "app",
    {
      description: 'A named Mac app action Ion runs outside your sandbox, for a thread you host: notes.search, notes.read, notes.create, notes.append, notes.delete, reminders.add, reminders.list, calendar.list, calendar.add, mail.send, open. Action "list" shows each one\'s args. Ion asks the user itself before one that sends, deletes or invites. If none fits, start the step with assignee "mac".',
      inputSchema: { thread, action: z.string(), args: z.record(z.string(), z.unknown()).optional() },
    },
    safely(({ thread, action, args }) => ion.app(thread, action, args)),
  );
  server.registerTool("stop", { description: "Close a thread you host, without news.", inputSchema: { thread } }, safely(({ thread }) => ion.stop(thread)));
  return server;
}

const body = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (!chunks.length) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
};

const send = (res: ServerResponse, status: number, value: unknown) =>
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));

export async function handleMcpHttp(
  req: IncomingMessage,
  res: ServerResponse,
  tokens: Map<string, PeerPrincipal>,
  forPrincipal: (me: PeerPrincipal) => PeerTools,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname !== "/mcp") return false;
  try {
    const me = authenticatePeer(tokens, req.headers.authorization);
    const server = createPeerMcp(forPrincipal(me));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    const parsed = req.method === "POST" ? await body(req) : undefined;
    await transport.handleRequest(req, res, parsed);
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
  } catch (err) {
    const status = err && typeof err === "object" && "status" in err && typeof err.status === "number" ? err.status : 502;
    if (!res.headersSent) send(res, status, { error: err instanceof Error ? err.message : String(err) });
  }
  return true;
}
