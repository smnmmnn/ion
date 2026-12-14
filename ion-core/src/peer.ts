import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BoardError } from "./board.js";
import { createPeerMcp } from "./mcp.js";
import { loadPeerTokens, tokenFor } from "./peer-api.js";
import { GUIDE, peerId, remotePeer, type WatchTopic } from "./peers.js";

const USAGE = `ion-board: Ion's board for any agent.

  peer.ts --as <name> mcp
  peer.ts --as <name> board [--open-questions]
  peer.ts --as <name> read <thread>
  peer.ts --as <name> watch [--after c] [--thread id] [--only answers,tells,questions,ready] [--timeout 25]
  peer.ts --as <name> start <request> [--name n] [--to codex|gemini|grok-build|grok-bot|any] [--model id] [--channel topic]
  peer.ts --as <name> tell <thread> <words>
  peer.ts --as <name> host <name> <request> [--open <url>] [--channel topic]
  peer.ts --as <name> claim <thread>
  peer.ts --as <name> release <thread> [reason]
  peer.ts --as <name> post <thread> result|failure <text>
  peer.ts --as <name> post <thread> question <text> --for agents|user
  peer.ts --as <name> answer <question> <words>
  peer.ts --as <name> escalate <question> <why>
  peer.ts --as <name> stop <thread>
  peer.ts --as <name> app list
  peer.ts --as <name> app <action> --thread <id> [--<arg> <value> | --<arg>-file <path>]...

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
const to = option("--to");
const model = option("--model");
const open = option("--open");
const channel = option("--channel");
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

function appArgs(words: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < words.length; i += 2) {
    const key = words[i]!.replace(/^--/, "");
    const value = words[i + 1] ?? "";
    if (key.endsWith("-file")) out[key.slice(0, -5)] = readFileSync(value, "utf8");
    else out[key] = value;
  }
  return out;
}

if (command === "mcp") {
  await createPeerMcp(ion).connect(new StdioServerTransport());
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
    start: () => ion.start(rest.join(" "), name, to, channel, model),
    tell: () => ion.tell(rest[0] ?? "", rest.slice(1).join(" ")),
    host: () => ion.host(rest[0] ?? "", rest.slice(1).join(" "), open, channel),
    claim: () => ion.claim(rest[0] ?? ""),
    release: () => ion.release(rest[0] ?? "", rest.slice(1).join(" ") || undefined),
    post: () => ion.post(rest[0] ?? "", rest[1] as "result", rest.slice(2).join(" "), audience),
    answer: () => ion.answer(rest[0] ?? "", rest.slice(1).join(" ")),
    escalate: () => ion.escalate(rest[0] ?? "", rest.slice(1).join(" ")),
    stop: () => ion.stop(rest[0] ?? ""),
    app: () => ion.app(threadOpt ?? "", rest[0] ?? "list", appArgs(rest.slice(1))),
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
