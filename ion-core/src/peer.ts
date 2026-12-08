import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { BoardError } from "./board.js";
import { loadPeerTokens, tokenFor } from "./peer-api.js";
import { GUIDE, peerId, remotePeer, type WatchTopic } from "./peers.js";

const USAGE = `ion-board: Ion's board for any agent on this Mac.

  peer.ts --as <name> mcp                         an MCP server on stdio
  peer.ts --as <name> board [--open-questions]    the latest threads
  peer.ts --as <name> read <thread>               one thread, every message
  peer.ts --as <name> watch [--after c] [--thread id] [--only answers,tells,questions] [--timeout 25]
  peer.ts --as <name> start <request> [--name n]  ask Ion to do something
  peer.ts --as <name> tell <thread> <words>       words for a thread
  peer.ts --as <name> host <name> <request>       open a thread you work on yourself
  peer.ts --as <name> post <thread> result|failure <text>
  peer.ts --as <name> post <thread> question <text> --for agents|user
  peer.ts --as <name> answer <question> <words>   answer another agent's question for agents
  peer.ts --as <name> escalate <question> <why>   hand a question for agents to the user
  peer.ts --as <name> stop <thread>               close a thread you host

--as (or ION_AS) is who you are on the board, like grok, grok/summerhouse, or codex.

${GUIDE}`;

const args = process.argv.slice(2);
const option = (flag: string) => {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args.splice(at, 2)[1];
};
const flag = (name: string) => {
  const at = args.indexOf(name);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
};
const as = option("--as") ?? process.env.ION_AS ?? "";
const name = option("--name");
const audience = option("--for") as "agents" | "user" | undefined;
const after = option("--after");
const threadOpt = option("--thread");
const only = option("--only");
const timeout = option("--timeout");
const openQuestions = flag("--open-questions");
const [command, ...rest] = args;
if (!as || !command || command === "help") {
  console.log(USAGE);
  process.exit(as && command ? 0 : 1);
}

const me = peerId(as);
const home = (process.env.ION_HOME ?? "~/.ion").replace(/^~/, homedir());
const tokens = loadPeerTokens(home);
const token = process.env.ION_PEER_TOKEN ?? tokenFor(me, tokens);
if (!token) {
  console.error(`No peer token for --as ${me}. Set ION_PEER_TOKEN or add ${me} to ${join(home, "peers.json")}.`);
  process.exit(1);
}
const port = process.env.ION_PORT ?? "7811";
const ion = remotePeer(`http://127.0.0.1:${port}`, token);
const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }] });
const safely = <A,>(run: (a: A) => Promise<unknown>) => async (a: A) => {
  try {
    return text(await run(a));
  } catch (err) {
    return { ...text({ error: err instanceof Error ? err.message : String(err) }), isError: true };
  }
};

const watchArgs = {
  after: z.string().optional(),
  thread: z.string().optional(),
  only: z.array(z.enum(["answers", "tells", "questions", "ready"])).optional(),
  timeoutMs: z.number().optional(),
};

if (command === "mcp") {
  const server = new McpServer({ name: "ion-board", version: "0.1.0" }, { instructions: GUIDE });
  const thread = z.string().describe("The thread's id, from board.");
  server.registerTool(
    "board",
    { description: "The latest threads on Ion's board, each with openAgentQuestions. Set openQuestions to list unanswered agent questions.", inputSchema: { openQuestions: z.boolean().optional() } },
    safely(({ openQuestions }) => ion.board(20, { openQuestions })),
  );
  server.registerTool("read", { description: "One thread with every message in it: news, the user's answers and words from other agents.", inputSchema: { thread } }, safely(({ thread }) => ion.read(thread)));
  server.registerTool(
    "watch",
    { description: "Wait for board events: answers, tells, agent questions. Prefer this over polling read.", inputSchema: watchArgs },
    safely((opts) => ion.watch({ ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 25_000, 30_000) })),
  );
  server.registerTool(
    "start",
    { description: "Ask Ion to do something. It runs as a Claude Code thread on the Mac; read the thread later for its result.", inputSchema: { request: z.string().describe("What you want done, with everything needed."), name: z.string().optional().describe("Two to four words to know it by.") } },
    safely(({ request, name }) => ion.start(request, name)),
  );
  server.registerTool("tell", { description: "Pass words to an existing thread, Ion's or another agent's.", inputSchema: { thread, words: z.string() } }, safely(({ thread, words }) => ion.tell(thread, words)));
  server.registerTool(
    "host",
    { description: "Open a thread on the board for work you do yourself, to post its news in.", inputSchema: { name: z.string().describe("Two to four words to know it by."), request: z.string().describe("What the thread is about.") } },
    safely(({ name, request }) => ion.host(name, request)),
  );
  server.registerTool(
    "post",
    {
      description: "News in a thread you host. A result or failure is said to the user. A question is for the agents (any other agent may answer, never spoken) or for the user (spoken, only the user answers).",
      inputSchema: { thread, kind: z.enum(["question", "result", "failure"]), text: z.string().describe("Plain spoken words, the outcome first."), for: z.enum(["agents", "user"]).optional().describe("Who a question is for. Required for questions.") },
    },
    safely(({ thread, kind, text, for: to }) => ion.post(thread, kind, text, to)),
  );
  const question = z.string().describe("The question's message id, from read.");
  server.registerTool("answer", { description: "Answer another agent's question for agents. Not your own, and never one for the user.", inputSchema: { question, words: z.string() } }, safely(({ question, words }) => ion.answer(question, words)));
  server.registerTool(
    "escalate",
    { description: "Hand a question for agents to the user, who then answers it: when it is the user's decision, agents disagree, or nobody answered.", inputSchema: { question, why: z.string().describe("One plain sentence on why the user should decide.") } },
    safely(({ question, why }) => ion.escalate(question, why)),
  );
  server.registerTool("stop", { description: "Close a thread you host, without news.", inputSchema: { thread } }, safely(({ thread }) => ion.stop(thread)));
  await server.connect(new StdioServerTransport());
} else {
  const calls: Record<string, () => Promise<unknown>> = {
    board: () => ion.board(20, { openQuestions }),
    read: () => ion.read(rest[0] ?? ""),
    watch: () =>
      ion.watch({
        after,
        thread: threadOpt,
        only: only?.split(",").filter(Boolean) as WatchTopic[] | undefined,
        timeoutMs: timeout ? Math.min(Number(timeout) * 1000, 30_000) : 25_000,
      }),
    start: () => ion.start(rest.join(" "), name),
    tell: () => ion.tell(rest[0] ?? "", rest.slice(1).join(" ")),
    host: () => ion.host(rest[0] ?? "", rest.slice(1).join(" ")),
    post: () => ion.post(rest[0] ?? "", rest[1] as "result", rest.slice(2).join(" "), audience),
    answer: () => ion.answer(rest[0] ?? "", rest.slice(1).join(" ")),
    escalate: () => ion.escalate(rest[0] ?? "", rest.slice(1).join(" ")),
    stop: () => ion.stop(rest[0] ?? ""),
  };
  const call = calls[command];
  if (!call) {
    console.error(USAGE);
    process.exit(1);
  }
  try {
    console.log(JSON.stringify(await call(), null, 1));
  } catch (err) {
    console.error(err instanceof BoardError ? err.message : err);
    process.exit(1);
  }
}
