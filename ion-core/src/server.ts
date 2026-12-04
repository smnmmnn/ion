import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { Attention } from "./attention.js";
import { config } from "./config.js";
import { parseMode } from "./computer-use.js";
import { heardUser, lastHeard } from "./heard.js";
import { recallIndex } from "./recall.js";
import { currentSessionId, endSession, log, onSessionEnded, phoneTranscriptsWritable, sessionsDir, startSession, syncPhoneTranscripts } from "./log.js";
import { Retro } from "./retro.js";
import type { CoreMessage, EarMessage } from "./protocol.js";
import { echoesHint, mintRealtimeSession, promptVersion } from "./realtime.js";
import { settings } from "./settings.js";
import { startServiceRefresh } from "./services.js";
import { FeedbackLoop, type FeedbackInput } from "./feedback.js";
import { notice } from "./phrasing.js";
import { isActive, TaskStore } from "./store.js";
import { ToolHandler } from "./tools.js";
import { taskOverview } from "./overview.js";
import { Workers } from "./workers.js";
import { Controls } from "./controls.js";
import { isArrival, routeFor, whereIonIs, type Where } from "./where.js";
import { ensurePhoneToken, PhoneLink, pushForDecision, pushForTaskFinished } from "./phone.js";
import { PhonePush } from "./push.js";

// A per-machine secret so only ion-ear (not any local process or web page) can drive Ion.
const tokenFile = join(config.home, "token");
if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
chmodSync(tokenFile, 0o600);
const token = readFileSync(tokenFile, "utf8").trim();

// Where this clone of Ion lives, so installed skills (copied to ~/.claude/skills) can find it.
const repoDir = process.env.ION_REPO ?? fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
writeFileSync(join(config.home, "repo"), repoDir + "\n");

function authorized(req: IncomingMessage) {
  const given = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

const store = new TaskStore();
const attention = new Attention(join(config.home, "updates.json"));
recallIndex.refresh(true);
const workers = new Workers(store, attention);
const feedback = new FeedbackLoop(workers, {
  notify: (text, urgency) => attention.push(text, urgency),
  forget: (id) => attention.forget(id),
});
workers.onFinished = (task) => {
  notifyPhone(() => pushForTaskFinished(task, config.phonePushDetail));
  return feedback.onTaskFinished(task);
};
workers.onDecisionOpened = (decision, task) => notifyPhone(() => pushForDecision(decision, task, config.phonePushDetail));
feedback.reconcile().catch((err) => log("feedback.reconcile_error", { error: String(err) }));
onSessionEnded(() => attention.conversationEnded());
const retro = new Retro(feedback, { notify: (text, urgency) => attention.push(text, urgency) });
if (config.retro) {
  onSessionEnded((sessionId, file) => {
    retro.review(file).catch((err) => log("retro.error", { sessionId, error: String(err) }));
  });
  setTimeout(() => {
    retro.catchUp(sessionsDir, { skip: currentSessionId() }).catch((err) => log("retro.error", { error: String(err) }));
  }, 10_000).unref();
}
const controls = new Controls(store, workers, attention);
controls.watch();
const tools = new ToolHandler(store, workers, attention, (msg) => deliver(msg), feedback, controls);
workers.onDecisionClosed = (decisionId) => {
  sendToEar({ type: "decision_closed", decisionId });
  phone?.send({ type: "decision_closed", decisionId });
};

let ear: WebSocket | undefined;
let macHeadset = false;
let macMicTakenBy: string[] = [];
let where: Where = "nowhere";
let earSettlesAt = 0;
const HEADSET_SETTLE_MS = 10_000;

const push = config.phone && config.phonePush ? new PhonePush(join(config.home, "phone-push.json"), { contact: config.phonePushContact, extraHosts: config.phonePushHosts }) : undefined;
const phone = config.phone
  ? new PhoneLink({
      home: config.home,
      store,
      workers,
      attention,
      push,
      runTool: (name, args) => tools.handle(name, args),
      mintSession: () => mintRealtimeSession(store, workers),
      tailnetUser: config.phoneTailnetUser,
      whereIon: () => ({ where, waiting: attention.pendingCount(), airpodsOnMac: macHeadset }),
    })
  : undefined;
if (phone) {
  ensurePhoneToken(config.home);
  try {
    const writable = phoneTranscriptsWritable();
    log(writable === true ? "phone.transcripts" : "phone.transcripts_error", {
      dir: config.phoneTranscripts || "off",
      ...(writable === true ? syncPhoneTranscripts() : { error: writable }),
    });
  } catch (err) {
    log("phone.transcripts_error", { error: String(err) });
  }
  phone.onCallChange = (inCall) => {
    log("phone.call", { inCall });
    sendToEar({ type: "standby", on: inCall });
    relocate();
  };
}

function notifyPhone(message: () => ReturnType<typeof pushForDecision> | undefined) {
  if (!push) return;
  const m = message();
  if (!m) return;
  if (phone?.connected || macHeadset) return log("phone.push.skipped", { tag: m.tag, reason: phone?.connected ? "phone page open" : "AirPods on the Mac" });
  void push
    .send(m)
    .then((delivered) => {
      if (!delivered) log("phone.push.undelivered", { tag: m.tag, reason: push.lastFailure() ?? "no device subscribed" });
    })
    .catch((err) => log("phone.push.error", { tag: m.tag, error: String(err) }));
}

function earCanSpeak(now = Date.now()): boolean {
  return macMicTakenBy.length === 0 && now >= earSettlesAt;
}

function sendToEar(msg: CoreMessage): boolean {
  if (!ear || ear.readyState !== ear.OPEN) return false;
  ear.send(JSON.stringify(msg));
  if (msg.type === "announce" && msg.decisionId) workers.markAnnounced(msg.decisionId);
  return true;
}

function earConnected() {
  return ear !== undefined && ear.readyState === ear.OPEN;
}

function relocate() {
  const next = whereIonIs({ phoneInCall: phone?.inCall ?? false, macHeadset, earConnected: earConnected() });
  if (next === where) return;
  const from = where;
  where = next;
  attention.headsetOn = next !== "nowhere";
  log("ion.where", { from, to: next });
  if (isArrival(from, next) && process.uptime() > 15) attention.welcomeBack(lastHeard());
}

function deliver(msg: CoreMessage): boolean {
  const route = routeFor(msg.type, where);
  if (route === "queue") return false;
  if (route === "mac") return msg.type === "announce" && !earCanSpeak() ? false : sendToEar(msg);
  const sent = phone?.send(msg) ?? false;
  if (sent && msg.type === "announce" && msg.decisionId) workers.markAnnounced(msg.decisionId);
  return sent;
}

attention.attach(deliver);

async function onEarMessage(msg: EarMessage) {
  switch (msg.type) {
    case "hello":
      log("ear.hello", { version: msg.version, listenMode: msg.listenMode });
      break;
    case "headset": {
      const fresh = msg.connected && !macHeadset;
      macHeadset = msg.connected;
      log(msg.connected ? "headset.connected" : "headset.disconnected", {
        name: msg.name,
        ...(msg.connected && !fresh ? { repeat: true } : {}),
        ...(phone?.inCall ? { phoneInCall: true } : {}),
      });
      if (!msg.connected && where === "mac") endSession("headset disconnected");
      if (fresh) earSettlesAt = Date.now() + HEADSET_SETTLE_MS;
      relocate();
      break;
    }
    case "mic_taken":
      macMicTakenBy = msg.taken ? (msg.by ?? ["another app"]).map(String).slice(0, 8) : [];
      log("mac.mic_taken", { taken: msg.taken, by: macMicTakenBy });
      break;
    case "voice_state":
      if (where !== "phone") attention.setVoiceState(msg.state);
      break;
    case "transcript":
      if (msg.role === "user" && echoesHint(msg.text)) {
        log("said.noise", { text: msg.text });
        break;
      }
      if (msg.text.trim()) log(`said.${msg.role}`, { text: msg.text, ...(msg.status && msg.status !== "completed" ? { status: msg.status } : {}) });
      if (msg.role === "user") heardUser(msg.text);
      else if (msg.text.trim()) attention.spoke();
      break;
    case "event":
      log(`ear.${msg.name}`, msg.data ?? {});
      if (msg.name === "realtime_closed" && where !== "phone") endSession("realtime closed");
      if (msg.name === "interrupted") attention.interrupted(lastHeard()?.at);
      if (msg.name === "announce_failed" && typeof msg.data?.id === "string") attention.notSpoken(msg.data.id);
      break;
    case "tool_call": {
      const started = Date.now();
      log("tool.call", { name: msg.name, args: msg.arguments, callId: msg.callId });
      let output: unknown;
      try {
        output = await tools.handle(msg.name, msg.arguments);
      } catch (err) {
        output = { error: err instanceof Error ? err.message : String(err) };
      }
      log("tool.result", { name: msg.name, output, callId: msg.callId, ms: Date.now() - started });
      sendToEar({ type: "tool_result", callId: msg.callId, output: JSON.stringify(output) });
      break;
    }
    case "gesture": {
      log("gesture", { gesture: msg.gesture });
      try {
        const r = workers.answer(undefined, msg.gesture === "nod" ? "yes" : "no", `answered with a head ${msg.gesture}`);
        // A repeated gesture for an already-answered decision is ignored, and so is its confirmation.
        if (!r.alreadyAnswered) {
          attention.push(notice("gestureAnswered", { gesture: msg.gesture === "nod" ? "nodded: approved" : "shook their head: declined" }, r.decision.id), "now");
        }
      } catch {
        // a gesture with no pending decision means nothing
      }
      break;
    }
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`body over ${limit} bytes`));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, ear: !!ear }));
    return;
  }
  if (!authorized(req)) {
    res.writeHead(401).end();
    return;
  }
  if (req.method === "GET" && req.url === "/realtime/session") {
    try {
      const { instructions, toolNames, ...session } = await mintRealtimeSession(store, workers);
      const sessionId = startSession({
        backend: session.backend,
        model: session.model,
        voice: settings.voice,
        autonomy: settings.autonomy,
        promptVersion,
        instructions,
        tools: toolNames,
      });
      log("realtime.session.minted", { backend: session.backend, model: session.model, sessionId, promptVersion });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...session, sessionId }));
    } catch (err) {
      log("realtime.session.error", { error: String(err) });
      res.writeHead(502, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(err) }));
    }
    return;
  }
  if (req.method === "GET" && req.url === "/tasks") {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ tasks: store.list(), decisions: workers.pendingDecisions() }, null, 2));
    return;
  }
  if (req.method === "GET" && req.url === "/tasks/overview") {
    // The task overview window in ion-ear polls this while it's open.
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(taskOverview(store.list(), workers.pendingDecisions())));
    return;
  }
  const show = req.method === "POST" ? req.url?.match(/^\/tasks\/(t\d+)\/show$/) : null;
  if (show) {
    // "Open Session" in the overview window: the same handover as the user saying "my controls".
    try {
      const r = await controls.give(show[1]);
      const note = r.alreadyOnScreen ? "It's already open on your screen." : r.keepsGoing ? "The work carries on in your terminal; say \"your controls\" to hand it back." : "Open in your terminal.";
      log("task.shown", { id: show[1], from: "overview" });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ opened: r.task.title, note }));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log("task.shown", { id: show[1], from: "overview", error });
      res.writeHead(store.get(show[1]) ? 502 : 404, { "Content-Type": "application/json" }).end(JSON.stringify({ error }));
    }
    return;
  }
  if (req.method === "GET" && req.url === "/status") {
    // Used by `npm run dev` to hold a restart until nothing is in flight. "conversation" is the
    // window being open, not the voice session, which stays connected while the AirPods are in.
    const active = store.list().filter(isActive).length;
    // An improvement whose tests are still running counts too: on 2 Dec a reload in the
    // seconds between a build finishing and its check ending left f31 marked failed.
    const checking = feedback.list().filter((f) => f.status === "verifying").length;
    const status = {
      runningTasks: active + checking,
      pendingDecisions: workers.pendingDecisions().length,
      conversation: attention.inConversation,
      queuedUpdates: attention.pendingCount((n) => n.priority !== "digest"),
    };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(status));
    return;
  }
  if (req.method === "GET" && req.url === "/feedback") {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ mode: feedback.improveMode, items: feedback.list() }, null, 2));
    return;
  }
  if (req.method === "POST" && req.url === "/feedback") {
    // The ion-review skill files the findings the user picked, here, so feedback.json has one writer.
    try {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as { items?: FeedbackInput[] };
      const added = [];
      for (const input of body.items ?? []) {
        if (!input?.what) continue;
        const { item } = await feedback.add({ ...input, source: input.source === "user" ? "user" : "self" });
        added.push({ id: item.id, summary: item.summary, priority: item.priority });
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ added }, null, 2));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(err) }));
    }
    return;
  }
  if (req.method === "POST" && req.url === "/retro") {
    // `npm run retro -- --apply`: review past conversations here, so feedback.json has one writer.
    try {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}") as { sessions?: string[]; all?: boolean };
      const results = body.all
        ? await retro.catchUp(sessionsDir, { withinMs: Infinity, skip: currentSessionId() })
        : (await Promise.all((body.sessions ?? []).map((s) => retro.review(s.includes("/") ? s : join(sessionsDir, `${s.replace(/\.jsonl$/, "")}.jsonl`), { force: true })))).filter(Boolean);
      const brief = (f: { id: string; summary: string; priority: number }) => ({ id: f.id, summary: f.summary, priority: f.priority });
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify(
          results.map((r) => ({ session: r!.sessionId, created: r!.created.map(brief), updated: r!.updated.map(brief), skipped: r!.skipped.map((s) => `${s.finding.summary}: ${s.reason}`) })),
          null,
          2,
        ),
      );
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(err) }));
    }
    return;
  }
  res.writeHead(404).end();
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (req.url !== "/ear" || !authorized(req)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ear?.close(4000, "replaced by a newer ear connection");
    ear = ws;
    log("ear.connected");
    if (phone) sendToEar({ type: "standby", on: phone.inCall });
    ws.on("message", (data) => {
      try {
        void onEarMessage(JSON.parse(String(data)) as EarMessage);
      } catch (err) {
        log("ear.bad_message", { error: String(err) });
      }
    });
    ws.on("close", () => {
      if (ear !== ws) return;
      ear = undefined;
      macHeadset = false;
      macMicTakenBy = [];
      const wasMac = where === "mac";
      relocate();
      if (wasMac) endSession("ear disconnected");
      log("ear.disconnected", phone?.inCall ? { phoneInCall: true } : {});
    });
  });
});

startServiceRefresh();

if (phone) {
  phone.listen(config.phonePort);
  if (config.phoneAwake) phone.keepAwake();
}

server.listen(config.port, "127.0.0.1", () => {
  log("core.listening", { url: `http://127.0.0.1:${config.port}`, home: config.home, projectsRoot: config.projectsRoot, voice: settings.voice });
  const computerUse = parseMode(config.computerUse);
  if (computerUse.warning) log("computer_use.config_invalid", { value: config.computerUse, message: computerUse.warning });
  if (!config.openaiKey) log("core.warning", { message: "OPENAI_API_KEY missing: copy .env.example to .env and set it" });
});
