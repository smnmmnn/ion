import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import WebSocket, { WebSocketServer } from "ws";

process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-test-"));
process.env.ION_VOICE_BACKEND = ""; // set, not deleted, so a local .env can't fill it back in
process.env.OPENAI_API_KEY ||= "sk-test";
const { config, parseVoiceBackend } = await import("../src/config.js");
const { liveSessionStart, mintLiveSession, issueTicket, redeemTicket, relayLive } = await import("../src/live.js");
const { sessionUpdate } = await import("../src/realtime.js");
const { TaskStore } = await import("../src/store.js");
const { Attention } = await import("../src/attention.js");
const { Workers } = await import("../src/workers.js");

const store = new TaskStore();
const workers = new Workers(store, new Attention());

test("Realtime is the default voice backend; ION_VOICE_BACKEND=live selects GPT-Live", () => {
  assert.equal(config.voiceBackend, "realtime");
  assert.equal(parseVoiceBackend(undefined), "realtime");
  assert.equal(parseVoiceBackend(""), "realtime");
  assert.equal(parseVoiceBackend("realtime"), "realtime");
  assert.equal(parseVoiceBackend(" Live "), "live");
  assert.equal(parseVoiceBackend("nonsense"), "realtime");
});

test("the Live session carries Ion's instructions, voice and every tool on the Responses backend", () => {
  const rt = sessionUpdate(store, workers).session;
  const start = liveSessionStart(store, workers);
  assert.equal(start.type, "session.start");
  assert.equal(start.session.model, config.liveModel);
  assert.ok(start.session.instructions.startsWith(rt.instructions.slice(0, 200)));
  assert.match(start.session.instructions, /delegate/);
  assert.equal(start.session.audio.output.voice, rt.audio.output.voice);
  assert.deepEqual(start.session.audio.format, { type: "audio/pcm", rate: 24000 });
  assert.equal(start.session.delegation.type, "responses");
  assert.equal(start.session.delegation.responses.model, config.liveDelegateModel);
  assert.deepEqual(
    start.session.delegation.responses.tools.map((t) => t.name),
    rt.tools.map((t) => t.name),
  );
  for (const name of ["lookup", "dispatch_task", "remember", "end_conversation"]) {
    assert.ok(start.session.delegation.responses.tools.some((t) => t.name === name), `${name} is delegated`);
  }
});

test("a minted Live session points ion-ear at the local relay, never at OpenAI with the key", () => {
  const s = mintLiveSession(store, workers);
  assert.equal(s.backend, "live");
  assert.equal(s.url, `ws://127.0.0.1:${config.port}/live`);
  assert.notEqual(s.token, config.openaiKey);
  assert.ok(!JSON.stringify(s).includes(config.openaiKey));
  assert.equal(s.sessionUpdate.type, "session.start");
  assert.ok(s.toolNames.includes("lookup"));
});

test("relay tickets work once and expire", () => {
  const t = issueTicket();
  assert.equal(redeemTicket(t), true);
  assert.equal(redeemTicket(t), false, "single use");
  assert.equal(redeemTicket(undefined), false);
  assert.equal(redeemTicket("made-up"), false);
  const old = issueTicket(Date.now() - 120_000);
  assert.equal(redeemTicket(old), false, "expired after a minute");
});

test("the relay passes events both ways with the API key upstream, and closes upstream with session.close", async () => {
  // Fake GPT-Live
  const upstreamHttp = createServer();
  const upstream = new WebSocketServer({ server: upstreamHttp });
  const seen: string[] = [];
  let auth = "";
  const upstreamClosed = new Promise<void>((resolve) => {
    upstream.on("connection", (ws, req) => {
      auth = req.headers.authorization ?? "";
      ws.on("message", (d) => {
        const e = JSON.parse(String(d));
        seen.push(e.type);
        if (e.type === "session.start") ws.send(JSON.stringify({ type: "session.started", session: { id: "s1" } }));
        if (e.type === "session.input_audio.append") ws.send(JSON.stringify({ type: "session.output_audio.delta", delta: e.audio }));
      });
      ws.on("close", () => resolve());
    });
  });
  await new Promise<void>((r) => upstreamHttp.listen(0, "127.0.0.1", r));
  const upstreamURL = `ws://127.0.0.1:${(upstreamHttp.address() as AddressInfo).port}`;

  // Local relay endpoint
  const relayHttp = createServer();
  const relayWss = new WebSocketServer({ server: relayHttp });
  relayWss.on("connection", (ws) => relayLive(ws, upstreamURL));
  await new Promise<void>((r) => relayHttp.listen(0, "127.0.0.1", r));

  const ear = new WebSocket(`ws://127.0.0.1:${(relayHttp.address() as AddressInfo).port}`);
  const received: { type: string; delta?: string }[] = [];
  const gotAudio = new Promise<void>((resolve) => {
    ear.on("message", (d) => {
      const e = JSON.parse(String(d));
      received.push(e);
      if (e.type === "session.output_audio.delta") resolve();
    });
  });
  await new Promise((r) => ear.on("open", r));
  // Sent straight away, before the relay has reached upstream: must be queued, in order.
  ear.send(JSON.stringify({ type: "session.start", session: {} }));
  ear.send(JSON.stringify({ type: "session.input_audio.append", audio: "AAAA" }));
  await gotAudio;
  assert.equal(auth, `Bearer ${config.openaiKey}`);
  assert.deepEqual(seen.slice(0, 2), ["session.start", "session.input_audio.append"]);
  assert.deepEqual(received.map((e) => e.type), ["session.started", "session.output_audio.delta"]);
  assert.equal(received[1].delta, "AAAA");

  ear.close();
  await upstreamClosed;
  assert.equal(seen.at(-1), "session.close");
  relayWss.close();
  upstream.close();
  relayHttp.close();
  upstreamHttp.close();
});

test("the relay closes ion-ear's socket with a reason when GPT-Live refuses the connection", async () => {
  const refuse = createServer((_req, res) => res.writeHead(401).end("bad key"));
  await new Promise<void>((r) => refuse.listen(0, "127.0.0.1", r));
  const relayHttp = createServer();
  const relayWss = new WebSocketServer({ server: relayHttp });
  relayWss.on("connection", (ws) => relayLive(ws, `ws://127.0.0.1:${(refuse.address() as AddressInfo).port}`));
  await new Promise<void>((r) => relayHttp.listen(0, "127.0.0.1", r));
  const ear = new WebSocket(`ws://127.0.0.1:${(relayHttp.address() as AddressInfo).port}`);
  const [code, reason] = await new Promise<[number, string]>((r) => ear.on("close", (c, why) => r([c, String(why)])));
  assert.equal(code, 4401);
  assert.match(reason, /GPT-Live 401/);
  relayWss.close();
  relayHttp.close();
  refuse.close();
});
