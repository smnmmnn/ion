import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Attention } from "./attention.js";
import { heardUser } from "./heard.js";
import { currentSessionId, endSession, log, startSession } from "./log.js";
import { echoesHint } from "./realtime.js";
import type { CoreMessage, VoiceState } from "./protocol.js";
import type { PhonePush } from "./push.js";
import type { Task, TaskStore } from "./store.js";
import { taskOverview } from "./overview.js";
import type { DecisionInfo, Workers } from "./workers.js";

export const PHONE_HIDDEN_TOOLS = new Set(["give_controls", "open_on_mac"]);

export const PHONE_NOTE = `The user is talking to you from their iPhone, away from the Mac. They can't see the Mac's screen, so don't offer to open anything on it or hand them a task's controls. If they ask to see or take over a task, say it opens on the Mac with "my controls" once they're at it. Everything else works as usual: tasks keep running on the Mac.`;

const STATIC_DIR = fileURLToPath(new URL("../phone/", import.meta.url));
const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/link.js": { file: "link.js", type: "text/javascript; charset=utf-8" },
  "/turns.js": { file: "turns.js", type: "text/javascript; charset=utf-8" },
  "/where.js": { file: "where.js", type: "text/javascript; charset=utf-8" },
  "/away.js": { file: "away.js", type: "text/javascript; charset=utf-8" },
  "/sw.js": { file: "sw.js", type: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" },
};
const CSP = "default-src 'self'; connect-src 'self' https://api.openai.com; media-src 'self' blob: mediastream:; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const VOICE_STATES: VoiceState[] = ["idle", "listening", "user_speaking", "agent_speaking"];
const BODY_LIMIT = 32 * 1024;
const HEARTBEAT_MS = 15_000;
export const AIRPODS_ON_MAC = "Your AirPods are on your Mac. Say \"Hey Ion\" there, or switch them to this iPhone in Control Center, then tap Talk.";

export const PAGE_EVENTS = new Set([
  "announce_failed",
  "announce_spoken",
  "announce_shown",
  "audio_blocked",
  "audio_unblocked",
  "mic_error",
  "voice_connected",
  "speech_heard",
  "voice_error",
  "voice_dropped",
  "call_backgrounded",
  "events_reconnected",
  "push_error",
]);

function pageEventData(body: Record<string, unknown>) {
  const data: Record<string, string | number | boolean> = {};
  if (typeof body.id === "string" && /^n\d{1,9}$/.test(body.id)) data.id = body.id;
  for (const key of ["ms", "attempts"]) {
    const n = Number(body[key]);
    if (Number.isFinite(n) && n >= 0) data[key] = Math.round(Math.min(n, 86_400_000));
  }
  if (typeof body.reason === "string") data.reason = body.reason.replace(/[^\w .,:'()-]/g, "").slice(0, 120);
  if (body.again === true) data.again = true;
  return data;
}

export interface MintedSession {
  backend: string;
  model: string;
  token: string;
  sessionUpdate: { type: string; session: Record<string, unknown> & { instructions: string; tools: { name: string }[]; audio?: unknown } };
}

export interface PhoneDeps {
  home: string;
  store: TaskStore;
  workers: Workers;
  attention: Attention;
  push?: PhonePush;
  runTool: (name: string, args: string) => Promise<unknown>;
  mintSession: () => Promise<MintedSession>;
  tailnetUser?: string;
  whereIon?: () => { where: string; waiting: number; airpodsOnMac: boolean };
  graceMs?: number;
}

export function phoneSessionUpdate(minted: MintedSession) {
  const { audio: _audio, ...session } = minted.sessionUpdate.session;
  return {
    type: "session.update",
    session: {
      ...session,
      instructions: `${minted.sessionUpdate.session.instructions}\n\n${PHONE_NOTE}`,
      tools: minted.sessionUpdate.session.tools.filter((t) => !PHONE_HIDDEN_TOOLS.has(t.name)),
      audio: {
        input: {
          turn_detection: { type: "semantic_vad", interrupt_response: true, create_response: true },
          transcription: (minted.sessionUpdate.session.audio as { input?: { transcription?: unknown } } | undefined)?.input?.transcription,
          noise_reduction: { type: "near_field" },
        },
        output: { voice: (minted.sessionUpdate.session.audio as { output?: { voice?: string } } | undefined)?.output?.voice },
      },
    },
  };
}

export function phoneTokenFile(home: string) {
  return join(home, "phone-token");
}

export function ensurePhoneToken(home: string): string {
  const file = phoneTokenFile(home);
  if (!existsSync(file)) writeFileSync(file, randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  return readFileSync(file, "utf8").trim();
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const parsed: unknown = text ? JSON.parse(text) : {};
        resolve(parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function pushForTaskFinished(task: Task, detail: "title" | "generic") {
  const what = { done: "is done", failed: "failed", cancelled: "was cancelled" }[task.status as "done" | "failed" | "cancelled"];
  if (!what) return undefined;
  return {
    title: "Ion",
    body: detail === "title" ? `${task.title} ${what}.` : `A task ${what}.`,
    tag: `task-${task.id}`,
    urgent: task.status === "failed",
  };
}

export function pushForDecision(decision: DecisionInfo, task: Task | undefined, detail: "title" | "generic") {
  return {
    title: "Ion needs a yes or no",
    body: detail === "title" && task ? `${task.title} is waiting for you.` : "A task is waiting for your answer.",
    tag: `decision-${decision.id}`,
    urgent: true,
  };
}

export class PhoneLink {
  private clients = new Set<ServerResponse>();
  private sessionId?: string;
  private heartbeat?: NodeJS.Timeout;
  onActiveChange?: (active: boolean) => void;
  onCallChange?: (inCall: boolean) => void;
  private server?: Server;
  private awake?: ChildProcess;
  private droppedAt?: number;
  private grace?: NodeJS.Timeout;

  constructor(private deps: PhoneDeps) {}

  get connected() {
    return this.clients.size > 0;
  }

  get active() {
    return this.connected || this.grace !== undefined;
  }

  get inCall() {
    return this.sessionId !== undefined;
  }

  private setSession(id: string | undefined) {
    const was = this.inCall;
    this.sessionId = id;
    if (this.inCall !== was) this.onCallChange?.(this.inCall);
  }

  send(msg: CoreMessage): boolean {
    if (!this.connected) return false;
    const line = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of this.clients) c.write(line);
    return true;
  }

  private authorized(req: IncomingMessage): boolean {
    if (this.deps.tailnetUser && req.headers["tailscale-user-login"] !== this.deps.tailnetUser) return false;
    const given = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
    const file = phoneTokenFile(this.deps.home);
    if (!existsSync(file)) return false;
    const want = Buffer.from(readFileSync(file, "utf8").trim());
    return want.length > 0 && given.length === want.length && timingSafeEqual(given, want);
  }

  private endPhoneSession(reason: string) {
    if (this.sessionId && currentSessionId() === this.sessionId) endSession(reason);
    this.setSession(undefined);
  }

  private openEvents(req: IncomingMessage, res: ServerResponse) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write(": connected\n\n");
    const wasActive = this.active;
    this.clients.add(res);
    if (!this.heartbeat) this.heartbeat = setInterval(() => this.clients.forEach((c) => c.write(": ping\n\n")), HEARTBEAT_MS);
    if (this.grace) {
      clearTimeout(this.grace);
      this.grace = undefined;
      log("phone.reconnected", { afterMs: Date.now() - (this.droppedAt ?? Date.now()) });
    } else if (!wasActive) {
      log("phone.connected");
      this.onActiveChange?.(true);
    }
    req.on("close", () => {
      this.clients.delete(res);
      if (this.connected) return;
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
      this.droppedAt = Date.now();
      const graceMs = this.deps.graceMs ?? 20_000;
      log("phone.dropped", { graceMs });
      this.grace = setTimeout(() => this.gone(), graceMs);
      this.grace.unref();
    });
  }

  private gone() {
    this.grace = undefined;
    if (this.connected) return;
    log("phone.disconnected", { afterMs: Date.now() - (this.droppedAt ?? Date.now()) });
    this.deps.attention.setVoiceState("idle");
    this.endPhoneSession("phone disconnected");
    this.onActiveChange?.(false);
  }

  private continueSession(previous: unknown) {
    if (typeof previous !== "string" || !/^[\w-]{1,40}$/.test(previous) || currentSessionId()) return;
    this.setSession(startSession({ from: "phone", continues: previous }));
    log("phone.session.continued", { sessionId: this.sessionId, continues: previous });
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? "/").split("?")[0];
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method === "GET" && STATIC_FILES[path]) {
      const { file, type } = STATIC_FILES[path];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache", "Content-Security-Policy": CSP }).end(readFileSync(join(STATIC_DIR, file)));
      return;
    }
    if (!path.startsWith("/phone/")) return json(res, 404, { error: "not found" });
    if (!this.authorized(req)) {
      log("phone.unauthorized", { path: path.replace(/[^a-z/_-]/gi, "").slice(0, 40) });
      return json(res, 401, { error: "not paired" });
    }
    try {
      await this.route(req, res, path);
    } catch (err) {
      json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse, path: string) {
    const { workers, store, attention, push } = this.deps;
    if (req.method === "GET" && path === "/phone/events") return this.openEvents(req, res);
    if (req.method === "GET" && path === "/phone/tasks") {
      const overview = taskOverview(store.list(), workers.pendingDecisions(), Date.now(), { recentLimit: 8 });
      return json(res, 200, { ...overview, tasks: overview.tasks.map(({ instructions: _i, ...t }) => t), ...this.deps.whereIon?.() });
    }
    if (req.method === "POST" && path === "/phone/session") {
      const body = await readJson(req);
      if (body.mic === true && this.deps.whereIon?.().airpodsOnMac) {
        log("phone.talk_refused", { reason: "AirPods on the Mac" });
        return json(res, 409, { error: AIRPODS_ON_MAC, airpodsOnMac: true });
      }
      const minted = await this.deps.mintSession();
      const update = phoneSessionUpdate(minted);
      this.setSession(startSession({ from: "phone", backend: minted.backend, model: minted.model, instructions: update.session.instructions, tools: update.session.tools.map((t) => t.name) }));
      log("phone.session.minted", { model: minted.model, sessionId: this.sessionId });
      return json(res, 200, { model: minted.model, token: minted.token, sessionId: this.sessionId, sessionUpdate: update });
    }
    if (req.method === "POST" && path === "/phone/session/end") {
      const body = await readJson(req);
      if (typeof body.sessionId === "string" && body.sessionId !== this.sessionId) {
        log("phone.session.end_ignored", { sessionId: body.sessionId.slice(0, 40), current: this.sessionId });
        return json(res, 200, { ok: true, ignored: true });
      }
      this.endPhoneSession("phone ended the conversation");
      attention.setVoiceState("idle");
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/phone/tool") {
      const body = await readJson(req);
      const name = String(body.name ?? "");
      if (PHONE_HIDDEN_TOOLS.has(name)) return json(res, 200, { output: JSON.stringify({ error: `${name} isn't available from the phone.` }) });
      const started = Date.now();
      log("tool.call", { name, args: String(body.arguments ?? "{}"), from: "phone" });
      let output: unknown;
      try {
        output = await this.deps.runTool(name, String(body.arguments ?? "{}"));
      } catch (err) {
        output = { error: err instanceof Error ? err.message : String(err) };
      }
      log("tool.result", { name, output, from: "phone", ms: Date.now() - started });
      return json(res, 200, { output: JSON.stringify(output) });
    }
    if (req.method === "POST" && path === "/phone/said") {
      const body = await readJson(req);
      const role = body.role === "assistant" ? "assistant" : "user";
      const text = String(body.text ?? "").slice(0, 4000);
      this.continueSession(body.sessionId);
      if (role === "user" && !body.typed && echoesHint(text)) {
        log("said.noise", { text, from: "phone" });
        return json(res, 200, { ok: true, noise: true });
      }
      if (text.trim()) log(`said.${role}`, { text, from: "phone", ...(body.typed ? { typed: true } : {}) });
      if (role === "user") heardUser(text);
      else if (text.trim()) this.deps.attention.spoke();
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/phone/event") {
      const body = await readJson(req);
      const name = String(body.name ?? "");
      if (!PAGE_EVENTS.has(name)) return json(res, 400, { error: "unknown event" });
      const data = pageEventData(body);
      log(`phone.${name}`, data);
      if (name === "announce_failed" && typeof data.id === "string") attention.notSpoken(data.id);
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/phone/state") {
      const body = await readJson(req);
      const state = String(body.state) as VoiceState;
      if (VOICE_STATES.includes(state)) attention.setVoiceState(state);
      return json(res, 200, { ok: true });
    }
    const decision = req.method === "POST" ? path.match(/^\/phone\/decisions\/(d\d+)$/) : null;
    if (decision) {
      const body = await readJson(req);
      const choice = body.choice === "yes" ? "yes" : body.choice === "no" ? "no" : undefined;
      if (!choice) return json(res, 400, { error: "choice must be yes or no" });
      const r = workers.answer(decision[1], choice, "tapped on the phone");
      return json(res, 200, { decision: r.decision.id, choice: r.choice, alreadyAnswered: r.alreadyAnswered });
    }
    if (req.method === "GET" && path === "/phone/push") {
      return json(res, 200, { enabled: !!push, publicKey: push?.publicKey(), subscribers: push?.subscriberCount() ?? 0 });
    }
    if (req.method === "POST" && path === "/phone/push/subscribe") {
      if (!push) return json(res, 409, { error: "push is off (set ION_PHONE_PUSH=1 to turn it on)" });
      const body = await readJson(req);
      if (!push.subscribe(body.subscription)) return json(res, 400, { error: "not a subscription from a known push service" });
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/phone/push/unsubscribe") {
      push?.unsubscribeAll();
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/phone/push/test") {
      if (!push) return json(res, 409, { error: "push is off" });
      const delivered = await push.send({ title: "Ion", body: "Notifications from Ion work.", tag: "test" });
      return json(res, 200, { delivered, ...(delivered ? {} : { reason: push.lastFailure() ?? "no device subscribed" }) });
    }
    json(res, 404, { error: "not found" });
  }

  listen(port: number) {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.listen(port, "127.0.0.1", () => log("phone.listening", { url: `http://127.0.0.1:${port}` }));
    return this.server;
  }

  keepAwake() {
    this.awake = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
    this.awake.on("error", (err) => log("phone.awake_error", { error: String(err) }));
    this.awake.unref();
    log("phone.awake", { how: "caffeinate -i" });
  }

  close() {
    this.server?.close();
    this.awake?.kill();
    clearInterval(this.heartbeat);
    clearTimeout(this.grace);
  }
}
