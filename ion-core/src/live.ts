/**
 * GPT-Live voice backend (experimental; ION_VOICE_BACKEND=live selects it, Realtime is the default).
 * The session is built from the same instructions, context and tools as the Realtime one.
 *
 * Mapping: GPT-Live does the talking and turn-taking; Ion's tools go to a Responses backend
 * (delegation type "responses"), whose function calls arrive wrapped in response.event and are
 * answered with response.item.create + response.create, the same way ion-core answers Realtime.
 *
 * GPT-Live has no short-lived client tokens, so the OpenAI key cannot go to ion-ear. Instead
 * ion-core hands ion-ear a one-time ticket for ws://127.0.0.1:<port>/live and relays that socket
 * to OpenAI with the key. Audio passes through this process (on this Mac only).
 */
import { randomBytes } from "node:crypto";
import WebSocket, { type RawData } from "ws";
import { config } from "./config.js";
import { log } from "./log.js";
import { sessionUpdate } from "./realtime.js";
import type { TaskStore } from "./store.js";
import type { Workers } from "./workers.js";

/** Extra guidance for the delegation split; Live otherwise tends to answer "got it" without calling remember or end_conversation. */
export const LIVE_ADDENDUM = `Tools on this connection run in a backend you delegate to. Saving a fact, checking the time, task status, ending the conversation and every other tool listed above only happen if you delegate; never say "got it", "saved" or "bye" without delegating first.`;

export function liveSessionStart(store: TaskStore, workers: Workers) {
  const { session } = sessionUpdate(store, workers);
  const backend = `This conversation runs on OpenAI GPT-Live (${config.liveModel}), with tools on ${config.liveDelegateModel}. If asked which voice model or backend you run on, say so.`;
  const instructions = `${session.instructions}\n\n${LIVE_ADDENDUM}\n\n${backend}`;
  return {
    type: "session.start",
    session: {
      model: config.liveModel,
      instructions,
      audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: session.audio.output.voice } },
      delegation: {
        type: "responses",
        responses: { model: config.liveDelegateModel, instructions, tools: session.tools, tool_choice: "auto" },
      },
    },
  };
}

// ---------- One-time tickets for the local relay ----------

const TICKET_TTL_MS = 60_000;
const tickets = new Map<string, number>(); // ticket -> expiry

export function issueTicket(now = Date.now()) {
  for (const [t, exp] of tickets) if (exp <= now) tickets.delete(t);
  const ticket = randomBytes(24).toString("hex");
  tickets.set(ticket, now + TICKET_TTL_MS);
  return ticket;
}

/** True once per unexpired ticket. */
export function redeemTicket(ticket: string | undefined, now = Date.now()) {
  if (!ticket) return false;
  const exp = tickets.get(ticket);
  tickets.delete(ticket);
  return exp !== undefined && exp > now;
}

/** What /realtime/session returns when the backend is GPT-Live. ion-ear sends sessionUpdate first. */
export function mintLiveSession(store: TaskStore, workers: Workers) {
  if (!config.openaiKey) throw new Error("OPENAI_API_KEY is not set in ion-core/.env");
  const start = liveSessionStart(store, workers);
  return {
    backend: "live" as const,
    model: `${config.liveModel}+${config.liveDelegateModel}`,
    url: `ws://127.0.0.1:${config.port}/live`,
    token: issueTicket(),
    sessionUpdate: start,
    instructions: start.session.instructions,
    toolNames: start.session.delegation.responses.tools.map((t) => t.name),
  };
}

// ---------- Relay ----------

/**
 * Pipes ion-ear's socket to GPT-Live. Text frames pass through unchanged in both directions;
 * client frames sent before OpenAI answers are queued. Either side closing closes the other.
 */
export function relayLive(client: WebSocket, upstreamURL = config.liveURL) {
  const upstream = new WebSocket(upstreamURL, { headers: { Authorization: `Bearer ${config.openaiKey}` } });
  const queue: string[] = [];
  const started = Date.now();
  let closed = false;

  const closeBoth = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    log("live.relay.closed", { reason, ms: Date.now() - started });
    const safe = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1011;
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.close(safe, reason.slice(0, 120));
    if (upstream.readyState === WebSocket.OPEN) {
      // Ends billing and cancels queued delegated responses; the socket closes right after.
      upstream.send(JSON.stringify({ type: "session.close" }));
      upstream.close(1000);
    }
    else if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
  };

  client.on("message", (data: RawData) => {
    const text = String(data);
    if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
    else if (upstream.readyState === WebSocket.CONNECTING && queue.length < 2000) queue.push(text);
  });
  client.on("close", () => closeBoth(1000, "ear closed"));
  client.on("error", (err) => closeBoth(1011, `ear error: ${err.message}`));

  upstream.on("open", () => {
    log("live.relay.open", { ms: Date.now() - started });
    for (const t of queue.splice(0)) upstream.send(t);
  });
  upstream.on("message", (data: RawData) => {
    const text = String(data);
    if (client.readyState === WebSocket.OPEN) client.send(text);
    // Audio deltas are most of the traffic; only look inside the rest.
    if (text.length < 4000 || !text.includes("output_audio.delta")) noteUpstreamEvent(text);
  });
  upstream.on("unexpected-response", (_req, res) => {
    let body = "";
    res.on("data", (d) => (body += d));
    res.on("end", () => {
      log("live.relay.error", { status: res.statusCode, body: body.slice(0, 300) });
      closeBoth(4000 + Math.min(res.statusCode ?? 0, 999), `GPT-Live ${res.statusCode}: ${body.slice(0, 80)}`);
    });
  });
  upstream.on("error", (err) => {
    if (closed) return; // e.g. terminated while still connecting, after the ear left
    log("live.relay.error", { error: err.message });
    closeBoth(1011, `GPT-Live error: ${err.message}`);
  });
  upstream.on("close", (code) => closeBoth(code === 1005 ? 1000 : code, `GPT-Live closed (${code})`));
}

function noteUpstreamEvent(text: string) {
  let e: { type?: string; reason?: string; usage?: unknown; error?: unknown; code?: string; message?: string };
  try {
    e = JSON.parse(text);
  } catch {
    return;
  }
  if (e.type === "error") log("live.error", { error: e.error });
  else if (e.type === "info") log("live.info", { code: e.code, message: e.message });
  else if (e.type === "session.closed") log("live.session.closed", { reason: e.reason, usage: e.usage });
}
