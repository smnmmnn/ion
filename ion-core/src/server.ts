import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { board as vercelBoard } from "@vercel/board";
import { WebSocketServer } from "ws";
import { Board, BoardError, same, type Thread } from "./board.js";
import { boardTarget } from "./board-url.js";
import { Ears, type CoreMessage, type Delivery, type EarMessage } from "./ear.js";
import { PROFILE, vercelLedger } from "./ledger.js";
import { follow, type Inbound } from "./feed.js";
import { taskMirror } from "./tasks.js";
import { Light, statusFrame } from "./light.js";
import { handleMcpHttp, type PeerTools } from "./mcp.js";
import { CODEX, GEMINI, GROK, Dispatch, codex, gemini, grokBuild, type Agent } from "./agents.js";
import { GROK_BOT, GROK_BOT_APP, grokBot } from "./grokbot.js";
import { loadPeerTokens, peerGateway, principalOf, routePeer, type PeerPrincipal } from "./peer-api.js";
import { loadPeerHooks } from "./peer-wake.js";
import { take } from "./peers.js";
import { appGate } from "./app-gate.js";
import { reloadWhenChanged } from "./reload.js";
import { say, servePage } from "./phone.js";
import { claudeRunner } from "./claude.js";
import { Threads, agentName, openLink, terminalCommand } from "./threads.js";
import { LIGHT_TOOL, TOOLS, Voice, mintSession, sessionUpdate } from "./voice.js";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
} catch {}

const expand = (path: string) => (path.startsWith("~") ? join(homedir(), path.slice(1)) : path);
const home = expand(process.env.ION_HOME ?? "~/.ion");
const port = Number(process.env.ION_PORT ?? 7811);
const model = process.env.ION_REALTIME_MODEL ?? "gpt-realtime-2.1";
const voiceName = process.env.ION_VOICE ?? "cedar";
const target = boardTarget();

mkdirSync(home, { recursive: true });
const tokenFile = join(home, "token");
if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
const token = readFileSync(tokenFile, "utf8").trim();
const claimFile = join(home, "claim-secret");
if (!existsSync(claimFile)) writeFileSync(claimFile, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });

const record = (event: string, data: Record<string, unknown> = {}) =>
  appendFileSync(join(home, "record.jsonl"), JSON.stringify({ t: new Date().toISOString(), event, ...data }) + "\n", { mode: 0o600 });

const boardUrl = target.url;
let stopping = false;
let cleanup: (() => void) | undefined;
const served = target.localServe
  ? spawn(
      process.execPath,
      [
        join(dirname(fileURLToPath(import.meta.resolve("@vercel/board"))), "cli.mjs"),
        "serve",
        "--dir",
        join(home, "board"),
        "--port",
        String(Number(process.env.ION_BOARD_PORT ?? 4100)),
        "--no-open",
        ...(process.env.ION_TAILSCALE_HOST ? ["--tailscale", process.env.ION_TAILSCALE_HOST] : []),
      ],
      { stdio: "inherit" },
    )
  : undefined;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  cleanup?.();
  served?.kill();
  process.exit(0);
};
served?.on("exit", (code) => {
  if (stopping) return;
  console.error(`the board stopped (${code}); ion-core stops with it`);
  process.exit(1);
});
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.on("exit", () => served?.kill());

process.env.BOARD_URL = target.api;
if (process.env.ION_BOARD_TOKEN) process.env.BOARD_TOKEN = process.env.ION_BOARD_TOKEN;
const connect = async () => {
  for (let tries = 0; ; tries++) {
    const team = vercelBoard().as(PROFILE);
    try {
      await team.me();
      return team;
    } catch (err) {
      if (tries > 40) throw err;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
};
const team = await connect();

const board = await Board.open(vercelLedger(team, taskMirror(team, readFileSync(claimFile, "utf8").trim(), (err) => record("tasks.error", { error: String(err) }))));
const defaultCwd = expand(process.env.ION_DEFAULT_CWD ?? "~");
const peers = loadPeerTokens(home);
const ionBin = fileURLToPath(new URL("../../ion", import.meta.url));
const peerCli = `${ionBin} peer`;
const claudeToken = randomBytes(24).toString("hex");
peers.set(claudeToken, principalOf("claude"));
const claudeBoard = { peer: peerCli, env: { ...process.env, ION_AS: "claude", ION_PEER_TOKEN: claudeToken, ION_PORT: String(port) } };
const claude = claudeRunner(process.env.ION_WORKER_MODEL || undefined, (thread, usd) => record("thread.cost", { id: thread.id, name: thread.name, usd }), claudeBoard);
const threads = new Threads(board, claude, defaultCwd, { claude });
const harness = agentName(process.env.ION_HARNESS) || "claude";
if (harness !== "claude") threads.harness = harness;
await threads.recover();
const installed = (bin: string) => new Promise<boolean>((resolve) => execFile(bin, ["--version"], { timeout: 10_000 }, (err) => resolve(!err)));
const runners = [
  { handle: GROK, bin: process.env.ION_GROK_BIN || "grok", make: grokBuild, model: process.env.ION_GROK_MODEL, resume: "-r" },
  { handle: CODEX, bin: process.env.ION_CODEX_BIN || "codex", make: codex, model: process.env.ION_CODEX_MODEL, resume: "resume" },
  { handle: GEMINI, bin: process.env.ION_GEMINI_BIN || "gemini", make: gemini, model: process.env.ION_GEMINI_MODEL, resume: "-r" },
];
const apps = appGate(board, (thread) => threads.spendYes(thread));
const dispatches: Dispatch[] = [];
const launch = async (handle: string, make: (env: NodeJS.ProcessEnv) => Agent) => {
  const peerToken = randomBytes(24).toString("hex");
  peers.set(peerToken, principalOf(handle));
  const dispatch = new Dispatch(board, handle, make({ ...process.env, ION_AS: handle, ION_PEER_TOKEN: peerToken, ION_PORT: String(port) }), apps.approval);
  await dispatch.recover();
  dispatches.push(dispatch);
};
for (const runner of runners) {
  if (await installed(runner.bin)) await launch(runner.handle, (env) => runner.make({ bin: runner.bin, peer: peerCli, env, cwd: defaultCwd, model: runner.model || undefined }));
  else record("agent.missing", { handle: runner.handle, bin: runner.bin });
}
if (harness !== "claude" && !dispatches.some((d) => d.handle === harness)) console.error(`ION_HARNESS is ${harness}, but no agent by that name is installed and signed in here, so Ion's own work has nobody to run it`);
if (existsSync(GROK_BOT_APP)) {
  const drive = fileURLToPath(new URL("../../skills/grok-bot/drive.py", import.meta.url));
  await launch(GROK_BOT, (env) => grokBot({ drive, bot: process.env.ION_GROK_BOT_CHAT || "handler", ion: ionBin, env }));
}
const hooks = loadPeerHooks(home);
const gateway = peerGateway(board, threads, hooks, { apps, host: agentName(process.env.ION_MAC_HOST) });
const listening = (p: PeerPrincipal) => dispatches.some((d) => d.handle === p.handle) || hooks.some((h) => h.id === p.id) || gateway.isWatching(p.id);
threads.agents = () => [...new Set([...peers.values()].filter(listening).map((p) => p.handle))].filter((h) => h !== "claude");
const peerOnline = (peerId: string) => gateway.isWatching(peerId);
const toolsFor = (me: PeerPrincipal): PeerTools => ({
  board: (limit, opts) => Promise.resolve(gateway.board(limit, opts)),
  read: (thread) => Promise.resolve(gateway.read(thread)),
  watch: (opts) => gateway.watch(me, opts),
  start: (request, name, assignee, channel, model) => gateway.start(me, request, name, assignee, channel, model),
  host: (name, request, open, channel) => gateway.host(me, name, request, open, channel),
  claim: (thread) => gateway.claim(me, thread),
  release: (thread, reason) => gateway.release(me, thread, reason),
  post: (thread, kind, text, audience) => gateway.post(me, thread, kind, text, audience),
  answer: (question, words) => gateway.answer(me, question, words),
  escalate: (question, why) => gateway.escalate(me, question, why),
  tell: (thread, words) => gateway.tell(me, thread, words),
  stop: (thread) => gateway.stop(me, thread),
  app: (thread, action, args) => gateway.app(me, thread, action, args),
});

const ears = new Ears(board);
const light = process.env.ION_LIGHT ? new Light(expand(process.env.ION_LIGHT), () => statusFrame(board, ears.conversation)) : undefined;

const run = (file: string, args: string[]) => new Promise<void>((resolve, reject) => execFile(file, args, (err) => (err ? reject(err) : resolve())));
const show = (thread: Thread, session: boolean) => {
  if (!session) return run("open", [`${target.open}${thread.topic ? `/${thread.topic}` : ""}?thread=${thread.id}`]);
  if (same(thread.by, GROK_BOT) && thread.sessionId) return run("open", [`grokbot://app/v1/agent?id=${thread.sessionId}`]);
  const link = openLink(thread);
  if (link) return run("open", [link]);
  const runner = runners.find((r) => same(thread.by, r.handle));
  const command = terminalCommand(thread, runner && `${runner.bin} ${runner.resume}`);
  if (!command) {
    throw new BoardError(
      thread.by
        ? `"${thread.name}" is ${thread.by}'s thread and has no open link yet.`
        : `"${thread.name}" has no session or open link yet.`,
    );
  }
  return run("osascript", ["-e", `tell application "Terminal" to do script ${JSON.stringify(command)}`, "-e", 'tell application "Terminal" to activate']);
};

const sharedStart = { last: undefined as { request: string; name: string; at: number } | undefined };

const voiceFor = (ear?: Delivery, send?: (message: CoreMessage) => void) =>
  new Voice({
    board,
    threads,
    projectsRoot: expand(process.env.ION_PROJECTS_ROOT ?? "~/Dev"),
    hearing: (ids) => ear?.begin(ids),
    talkedOver: (id) => ear?.talkedOver(id) ?? false,
    show,
    peerOnline,
    light: light?.show.bind(light),
    sharedStart,
    bye: () => {
      ear?.bye();
      send?.({ type: "end_conversation" });
    },
  });
const opening = voiceFor();

board.onChange((event) => {
  record(`board.${event.type}`, { ...event });
  ears.tick();
  light?.tick();
});
setInterval(() => {
  ears.tick();
  light?.tick();
}, 1000);
const escalateAfter = Number(process.env.ION_ESCALATE_MINUTES ?? 30) * 60_000;
setInterval(() => void Promise.all(board.overdue(escalateAfter).map((i) => board.escalate(i.id).catch(() => undefined))), 60_000);
const unclaimedAfter = Number(process.env.ION_UNCLAIMED_MINUTES ?? 5) * 60_000;
setInterval(() => void threads.nudge(unclaimedAfter).catch(() => undefined), 60_000);

const cursorFile = join(home, "board.cursor");
const typed = async (inbound: Inbound, cursor: string) => {
  record("board.typed", { ...inbound });
  try {
    await take(board, threads, inbound);
  } catch (err) {
    record("board.typed_failed", { error: String(err) });
  }
  writeFileSync(cursorFile, cursor);
};
const followStop = new AbortController();
void follow(
  team,
  existsSync(cursorFile) ? readFileSync(cursorFile, "utf8").trim() : undefined,
  typed,
  followStop.signal,
  (err) => record("board.follow_error", { error: String(err) }),
);

const authorized = (req: IncomingMessage) => {
  const offered = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim()).find((p) => p.startsWith("token."))?.slice(6);
  const given = Buffer.from(req.headers.authorization?.replace(/^Bearer /, "") ?? offered ?? "");
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
};

const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/health") return json(res, 200, { ok: true, ears: ears.kinds });
  if (await handleMcpHttp(req, res, peers, toolsFor)) return;
  if (await routePeer(req, res, gateway, peers)) return;
  if (req.method === "GET" && (await servePage(url.pathname, res))) return;
  if (!authorized(req)) return json(res, 401, { error: "unauthorized" });
  if (url.pathname === "/phone/board") return json(res, 200, gateway.board(80));
  if (url.pathname === "/phone/thread") return json(res, 200, gateway.read(url.searchParams.get("id") ?? ""));
  if (url.pathname === "/phone/say" && req.method === "POST") return json(res, 200, await say(board, threads, req));
  if (url.pathname === "/status") {
    const counts = board.counts();
    return json(res, 200, { runningTasks: counts.working, pendingDecisions: counts.needsYou, conversation: ears.conversation, unheard: counts.unheard, ears: ears.kinds, light: light?.frame() ?? statusFrame(board, ears.conversation) });
  }
  if (url.pathname === "/realtime/session") {
    const session = await mintSession(process.env.OPENAI_API_KEY ?? "", model, sessionUpdate(opening.opening(), voiceName, light ? [...TOOLS, LIGHT_TOOL] : TOOLS));
    const sessionId = new Date().toISOString().replace(/[:.]/g, "-");
    record("session.started", { sessionId, model });
    return json(res, 200, { ...session, sessionId });
  }
  return json(res, 404, { error: "not found" });
}

const server = createServer((req, res) => {
  route(req, res).catch((err) => json(res, err instanceof BoardError ? 409 : 502, { error: err instanceof Error ? err.message : String(err) }));
});

const sockets = new WebSocketServer({ noServer: true, handleProtocols: (offered) => (offered.has("ion") ? "ion" : false) });
server.on("upgrade", (req, socket, head) => {
  if (new URL(req.url ?? "/", "http://x").pathname !== "/ear" || !authorized(req)) return socket.destroy();
  sockets.handleUpgrade(req, socket, head, (ws) => {
    const send = (message: CoreMessage) => {
      record(`core.${message.type}`, { ...message });
      ws.send(JSON.stringify(message));
    };
    const ear = ears.add(send, () => {
      ears.remove(ear);
      ws.close(4000, "replaced");
    });
    const voice = voiceFor(ear, send);
    record("ear.connected");
    ws.on("message", (raw) => {
      let message: EarMessage;
      try {
        message = JSON.parse(String(raw)) as EarMessage;
      } catch {
        return;
      }
      record(`ear.${message.type}`, { ...message, ear: ear.kind });
      if (message.type === "hello") ears.hello(ear, message.kind);
      if (message.type === "tool_call") {
        const { callId, name } = message;
        void voice.call(name, message.arguments).then((output) => send({ type: "tool_result", callId, output }));
      }
      ear.on(message);
    });
    ws.on("close", () => {
      ears.remove(ear);
      record("ear.disconnected", { ear: ear.kind });
    });
  });
});

cleanup = () => {
  followStop.abort();
  light?.close();
  threads.abortAll();
  for (const dispatch of dispatches) dispatch.abortAll();
  sockets.close();
  server.close();
};

if (process.env.XPC_SERVICE_NAME === "dev.ion.core") {
  const core = fileURLToPath(new URL("..", import.meta.url));
  void reloadWhenChanged({
    root: dirname(core),
    core,
    idle: () => board.counts().working === 0 && !ears.conversation,
    restart: (from, to) => {
      record("core.reload", { from, to });
      shutdown();
    },
  });
}

server.listen(port, target.bind, () => console.log(`ion-core on ${target.bind}:${port}, board at ${boardUrl}${target.localServe ? "" : " (remote)"}`));
