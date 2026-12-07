import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { Board, BoardError, type Thread } from "./board.js";
import { Delivery, type CoreMessage, type EarMessage } from "./ear.js";
import { PAGE, boardView, terminalCommand } from "./page.js";
import { Threads, claudeRunner } from "./threads.js";
import { Voice, mintSession, sessionUpdate } from "./voice.js";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
} catch {}

const expand = (path: string) => (path.startsWith("~") ? join(homedir(), path.slice(1)) : path);
const home = expand(process.env.ION_HOME ?? "~/.ion");
const port = Number(process.env.ION_PORT ?? 7811);
const model = process.env.ION_REALTIME_MODEL ?? "gpt-realtime-2.1";
const voiceName = process.env.ION_VOICE ?? "cedar";

mkdirSync(home, { recursive: true });
const tokenFile = join(home, "token");
if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
const token = readFileSync(tokenFile, "utf8").trim();

const record = (event: string, data: Record<string, unknown> = {}) =>
  appendFileSync(join(home, "record.jsonl"), JSON.stringify({ t: new Date().toISOString(), event, ...data }) + "\n", { mode: 0o600 });

const board = new Board(join(home, "board.jsonl"));
const threads = new Threads(board, claudeRunner(process.env.ION_WORKER_MODEL || undefined), expand(process.env.ION_DEFAULT_CWD ?? "~"));
threads.recover();

let ear: WebSocket | undefined;
const toEar = (message: CoreMessage) => {
  record(`core.${message.type}`, { ...message });
  ear?.send(JSON.stringify(message));
};
const delivery = new Delivery(board, toEar);

const open = (target: string) => new Promise<void>((resolve, reject) => execFile("open", [target], (err) => (err ? reject(err) : resolve())));
const showThread = (thread: Thread) => open(`http://127.0.0.1:${port}/board?k=${token}#${thread.id}`);
const openTerminal = (thread: Thread) =>
  new Promise<void>((resolve, reject) => {
    const command = terminalCommand(thread);
    if (!command) return reject(new BoardError("That thread has no session yet."));
    const script = `tell application "Terminal" to do script ${JSON.stringify(command)}`;
    execFile("osascript", ["-e", script, "-e", 'tell application "Terminal" to activate'], (err) => (err ? reject(err) : resolve()));
  });

const voice = new Voice({
  board,
  threads,
  projectsRoot: expand(process.env.ION_PROJECTS_ROOT ?? "~/Dev"),
  hearing: (ids) => delivery.begin(ids),
  show: showThread,
  bye: () => toEar({ type: "end_conversation" }),
});

board.onChange((event) => {
  record(`board.${event.type}`, { ...event });
  delivery.tick();
});
setInterval(() => delivery.tick(), 1000);

const authorized = (req: IncomingMessage) => {
  const given = Buffer.from(req.headers.authorization?.replace(/^Bearer /, "") ?? new URL(req.url ?? "/", "http://x").searchParams.get("k") ?? "");
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
};

const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

const readBody = async (req: IncomingMessage) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw || "{}") as Record<string, unknown>;
};

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/health") return json(res, 200, { ok: true, ear: Boolean(ear) });
  if (!authorized(req)) return json(res, 401, { error: "unauthorized" });
  if (url.pathname === "/status") {
    const counts = board.counts();
    return json(res, 200, { runningTasks: counts.working, pendingDecisions: counts.needsYou, conversation: delivery.conversation });
  }
  if (url.pathname === "/realtime/session") {
    const session = await mintSession(process.env.OPENAI_API_KEY ?? "", model, sessionUpdate(voice.opening(), voiceName));
    const sessionId = new Date().toISOString().replace(/[:.]/g, "-");
    record("session.started", { sessionId, model });
    return json(res, 200, { ...session, sessionId });
  }
  if (url.pathname === "/board") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer" }).end(PAGE);
  if (url.pathname === "/board.json") return json(res, 200, boardView(board, (id) => threads.isRunning(id)));
  const action = req.method === "POST" ? url.pathname.match(/^\/threads\/([\w-]+)\/(tell|stop|terminal)$/) : null;
  if (action) {
    const thread = board.thread(action[1]);
    if (action[2] === "tell") {
      const words = String((await readBody(req)).words ?? "").trim();
      if (!words) return json(res, 400, { error: "no words" });
      const question = board.openQuestion(thread.id);
      if (question) board.heard([question.id]);
      return json(res, 200, { outcome: threads.tell(thread.id, words) });
    }
    if (action[2] === "stop") threads.stop(thread.id);
    if (action[2] === "terminal") {
      if (threads.isRunning(thread.id)) threads.stop(thread.id);
      await openTerminal(thread);
    }
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: "not found" });
}

const server = createServer((req, res) => {
  route(req, res).catch((err) => json(res, err instanceof BoardError ? 409 : 502, { error: err instanceof Error ? err.message : String(err) }));
});

const sockets = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (new URL(req.url ?? "/", "http://x").pathname !== "/ear" || !authorized(req)) return socket.destroy();
  sockets.handleUpgrade(req, socket, head, (ws) => {
    ear = ws;
    delivery.connected = true;
    record("ear.connected");
    ws.on("message", (raw) => {
      let message: EarMessage;
      try {
        message = JSON.parse(String(raw)) as EarMessage;
      } catch {
        return;
      }
      record(`ear.${message.type}`, { ...message });
      if (message.type === "tool_call") {
        const { callId, name } = message;
        void voice.call(name, message.arguments).then((output) => toEar({ type: "tool_result", callId, output }));
      }
      delivery.on(message);
    });
    ws.on("close", () => {
      if (ear !== ws) return;
      ear = undefined;
      delivery.disconnected();
      record("ear.disconnected");
    });
  });
});

server.listen(port, "127.0.0.1", () => console.log(`ion-core on 127.0.0.1:${port}`));
