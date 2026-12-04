import { Outbox, reconnectDelay, StreamWatch } from "/link.js";
import { Turns } from "/turns.js";
import { whereText } from "/where.js";
import { AwayGuard, MIC_TAKEN, TALK_HINT, wantsTalk, withoutTalk } from "/away.js";

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = "ionPhoneToken";

function readPairing() {
  const m = location.hash.match(/pair=([0-9a-f]{16,})/i);
  if (m) localStorage.setItem(TOKEN_KEY, m[1]);
  return localStorage.getItem(TOKEN_KEY);
}

let token = readPairing();
let live;
let events;

async function api(path, { method = "GET", body, keepalive = false } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      keepalive,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    setLink("Mac unreachable");
    throw Object.assign(new Error("Mac unreachable"), { retry: true });
  }
  if (res.status === 401) {
    showPairing();
    throw Object.assign(new Error("not paired"), { retry: false });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { retry: res.status >= 500 });
  return data;
}

const outbox = new Outbox({
  post: (path, body) => api(path, { method: "POST", body, keepalive: true }),
  onDropped: (count, reason) => console.warn(`ion: ${count} message(s) to the Mac dropped: ${reason}`),
});

function report(name, data = {}) {
  outbox.add("/phone/event", { name, ...data }).catch(() => {});
}

function tellMac(role, text, extra = {}) {
  outbox.add("/phone/said", { role, text, sessionId: live?.sessionId, ...extra }).catch(() => {});
}

function say(kind, text) {
  const li = document.createElement("li");
  li.className = kind;
  li.textContent = text;
  $("feed").append(li);
  while ($("feed").children.length > 40) $("feed").firstChild.remove();
  li.scrollIntoView({ block: "end", behavior: "smooth" });
}

function setLink(text, on) {
  $("link").textContent = text;
  $("link").classList.toggle("on", !!on);
}

function showPairing() {
  $("pair").hidden = false;
  $("app").hidden = true;
  $("controls").hidden = true;
}

function showApp() {
  $("pair").hidden = true;
  $("app").hidden = false;
  $("controls").hidden = false;
}

function renderWhere(overview) {
  const text = whereText(overview);
  $("where").textContent = text;
  $("where").hidden = !text;
}

function renderTasks(overview) {
  renderWhere(overview);
  const list = $("tasks");
  list.replaceChildren();
  const rows = overview.tasks.filter((t) => t.group !== "recent").concat(overview.tasks.filter((t) => t.group === "recent").slice(0, 5));
  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "detail";
    li.textContent = "No tasks yet.";
    list.append(li);
  }
  for (const t of rows) {
    const li = document.createElement("li");
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = t.title;
    const detail = document.createElement("div");
    detail.className = "detail";
    detail.textContent = `${t.status.replace("_", " ")}${t.project ? ` · ${t.project}` : ""}${t.detail ? ` · ${t.detail}` : ""}`;
    li.append(title, detail);
    if (t.decision) {
      const ask = document.createElement("div");
      ask.className = "ask";
      ask.textContent = `Wants to ${t.decision.question}`;
      const buttons = document.createElement("div");
      buttons.className = "buttons";
      for (const choice of ["yes", "no"]) {
        const b = document.createElement("button");
        b.textContent = choice === "yes" ? "Yes" : "No";
        if (choice === "no") b.className = "no";
        b.onclick = async () => {
          b.disabled = true;
          try {
            await api(`/phone/decisions/${t.decision.id}`, { method: "POST", body: { choice } });
            say("notice", `Answered ${choice}: ${t.title}`);
          } catch (err) {
            say("error", String(err.message || err));
          }
          refreshTasks();
        };
        buttons.append(b);
      }
      li.append(ask, buttons);
    }
    list.append(li);
  }
}

async function refreshTasks() {
  try {
    renderTasks(await api("/phone/tasks"));
  } catch (err) {
    if (String(err.message) !== "not paired") setLink("Mac unreachable");
  }
}

let attempts = 0;
let droppedAt;
let retryTimer;

function scheduleEvents(delay) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(followEvents, delay);
}

async function onReconnected() {
  report("events_reconnected", { ms: droppedAt ? Date.now() - droppedAt : 0, attempts });
  droppedAt = undefined;
  attempts = 0;
  outbox.flush().catch(() => {});
  refreshTasks();
  resubscribePush().catch((err) => report("push_error", { reason: String(err.message || err).slice(0, 120) }));
}

async function followEvents() {
  if (events || !token) return;
  clearTimeout(retryTimer);
  const controller = new AbortController();
  events = controller;
  const watch = new StreamWatch({ onSilent: () => controller.abort() });
  let unauthorized = false;
  try {
    watch.heard();
    const res = await fetch("/phone/events", { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: "no-store" });
    if (res.status === 401) {
      unauthorized = true;
      return showPairing();
    }
    if (!res.ok || !res.body) throw new Error(`events: HTTP ${res.status}`);
    setLink("connected", true);
    if (droppedAt) onReconnected();
    else attempts = 0;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      watch.heard();
      buffer += value;
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const data = chunk.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
        if (data) onCoreMessage(JSON.parse(data));
      }
    }
  } catch {
  } finally {
    watch.stop();
    events = undefined;
    if (!unauthorized) {
      droppedAt ??= Date.now();
      setLink("reconnecting");
      if (document.visibilityState === "visible") scheduleEvents(reconnectDelay(attempts++));
    }
  }
}

function reconnectNow() {
  if (document.visibilityState !== "visible" || !token) return;
  refreshTasks();
  if (events) return;
  attempts = 0;
  followEvents();
}

function onCoreMessage(msg) {
  if (msg.type === "announce") {
    const text = msg.text.replace(/\s*\[ref: [^\]]*\]/g, "");
    if (live?.open) live.notify(msg.id, msg.text);
    else {
      say("notice", text);
      report("announce_shown", { id: msg.id });
      api("/phone/state", { method: "POST", body: { state: "idle" } }).catch(() => {});
    }
    refreshTasks();
  } else if (msg.type === "decision_closed") {
    refreshTasks();
  } else if (msg.type === "end_conversation" || msg.type === "reset_session") {
    live?.stop(msg.type === "end_conversation" ? 2500 : 0);
  }
}

const CONNECT_MS = 10_000;

class Live {
  constructor() {
    this.open = false;
    this.queue = [];
  }

  async start(withMic) {
    this.withMic = withMic;
    this.turns = new Turns({
      withMic,
      setState: (s) => this.state(s),
      failed: (id, reason) => report("announce_failed", { id, reason }),
      spoken: (id, ms) => report("announce_spoken", { id, ms }),
    });
    this.startedAt = Date.now();
    const s = await api("/phone/session", { method: "POST", body: { mic: withMic } });
    this.sessionId = s.sessionId;
    if (this.stopping) {
      outbox.add("/phone/session/end", { sessionId: s.sessionId }).catch(() => {});
      return;
    }
    const pc = new RTCPeerConnection();
    this.pc = pc;
    pc.ontrack = (e) => playVoice(e.streams[0]);
    if (withMic) {
      try {
        this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (err) {
        report("mic_error", { reason: err.name || "unknown" });
        throw new Error(err.name === "NotAllowedError" ? "Microphone blocked. Allow it in Settings, then tap Talk again." : `Microphone: ${err.message || err.name}`);
      }
      if (this.stopping) {
        this.mic.getTracks().forEach((t) => t.stop());
        return;
      }
      const track = this.mic.getAudioTracks()[0];
      track.addEventListener("ended", () => {
        if (this.stopping) return;
        report("mic_error", { reason: "microphone ended during the call" });
        say("notice", MIC_TAKEN);
        this.stop(0);
      });
      pc.addTrack(track, this.mic);
    } else {
      pc.addTransceiver("audio", { direction: "recvonly" });
    }
    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    dc.onopen = () => {
      this.open = true;
      report("voice_connected", { ms: Date.now() - this.startedAt });
      dc.send(JSON.stringify(s.sessionUpdate));
      for (const m of this.queue.splice(0)) dc.send(JSON.stringify(m));
      this.state("listening");
    };
    dc.onmessage = (e) => this.onEvent(JSON.parse(e.data));
    dc.onclose = () => {
      if (!this.stopping) report("voice_dropped", { reason: "data channel closed" });
      this.stop(0);
    };
    pc.onconnectionstatechange = () => {
      clearTimeout(this.dropTimer);
      if (pc.connectionState === "disconnected") {
        this.dropTimer = setTimeout(() => {
          if (pc.connectionState !== "connected") {
            report("voice_dropped", { reason: `connection ${pc.connectionState}` });
            this.stop(0);
          }
        }, 5000);
      } else if (pc.connectionState === "failed") {
        if (!this.stopping) report("voice_dropped", { reason: "connection failed" });
        this.stop(0);
      }
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await fetch(`https://api.openai.com/v1/realtime/calls?model=${encodeURIComponent(s.model)}`, {
      method: "POST",
      body: offer.sdp,
      headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/sdp" },
    });
    if (!res.ok) {
      report("voice_error", { reason: `OpenAI answered HTTP ${res.status}` });
      throw new Error(`voice: HTTP ${res.status}`);
    }
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    this.connectTimer = setTimeout(() => this.checkConnected(), CONNECT_MS);
  }

  checkConnected() {
    const { pc, dc } = this;
    if (this.stopping || (this.open && pc.connectionState === "connected")) return;
    report("voice_error", { reason: `not connected after ${CONNECT_MS / 1000}s: ice ${pc.iceConnectionState}, connection ${pc.connectionState}, channel ${dc.readyState}` });
    say("error", "Couldn't reach the voice service. Check the phone's internet connection, then tap Talk again.");
    this.stop(0);
  }

  send(event) {
    if (this.open) this.dc.send(JSON.stringify(event));
    else this.queue.push(event);
  }

  text(words, prefix = "") {
    this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: prefix + words }] } });
    this.send({ type: "response.create" });
  }

  notify(id, coreText) {
    const metadata = this.turns.announce(id);
    this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: `[ion-core] ${coreText}` }] } });
    this.send({ type: "response.create", response: { metadata } });
    clearTimeout(this.overdueTimer);
    this.overdueTimer = setTimeout(() => this.turns.checkOverdue(), 10_500);
  }

  state(s) {
    api("/phone/state", { method: "POST", body: { state: s } }).catch(() => {});
  }

  async onEvent(ev) {
    const { handled } = this.turns.onEvent(ev);
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        if (!this.heardSpeech) report("speech_heard", { ms: Date.now() - this.startedAt });
        this.heardSpeech = true;
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (ev.transcript?.trim()) {
          say("user", ev.transcript);
          tellMac("user", ev.transcript);
        }
        break;
      case "response.output_audio_transcript.done":
      case "response.output_text.done": {
        const words = ev.transcript ?? ev.text;
        if (words?.trim()) {
          say("ion", words);
          tellMac("assistant", words);
        }
        break;
      }
      case "response.done": {
        const calls = (ev.response?.output ?? []).filter((i) => i.type === "function_call");
        if (!calls.length) break;
        for (const call of calls) {
          let output;
          try {
            output = (await api("/phone/tool", { method: "POST", body: { name: call.name, arguments: call.arguments } })).output;
          } catch (err) {
            output = JSON.stringify({ error: String(err.message || err) });
          }
          this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.call_id, output } });
        }
        this.send({ type: "response.create" });
        refreshTasks();
        break;
      }
      case "error":
        if (handled) break;
        say("error", ev.error?.message || "Voice error");
        report("voice_error", { reason: String(ev.error?.code || ev.error?.message || "unknown").slice(0, 120) });
        break;
    }
  }

  stop(afterMs) {
    if (this.stopping) return;
    this.stopping = true;
    clearTimeout(this.overdueTimer);
    clearTimeout(this.dropTimer);
    clearTimeout(this.connectTimer);
    const finish = () => {
      this.turns?.closed();
      this.open = false;
      this.mic?.getTracks().forEach((t) => t.stop());
      this.pc?.close();
      if (live === this) live = undefined;
      $("talk").textContent = "Talk";
      $("talk").classList.remove("live");
      $("talk-hint").hidden = true;
      if (this.sessionId) outbox.add("/phone/session/end", { sessionId: this.sessionId }).catch(() => {});
    };
    if (afterMs > 0) setTimeout(finish, afterMs);
    else finish();
  }
}

function playVoice(stream) {
  const el = $("voice");
  el.srcObject = stream;
  el.play().catch((err) => {
    report("audio_blocked", { reason: err.name || "unknown" });
    say("error", "Tap anywhere to hear Ion.");
    const retry = () => el.play().then(() => report("audio_unblocked")).catch((e) => report("audio_blocked", { reason: e.name || "unknown", again: true }));
    document.addEventListener("click", retry, { once: true });
  });
}

let starting;
async function startLive(withMic) {
  if (starting) return starting;
  starting = openLive(withMic);
  try {
    return await starting;
  } finally {
    starting = undefined;
  }
}

async function openLive(withMic) {
  live?.stop(0);
  const next = new Live();
  live = next;
  try {
    await next.start(withMic);
    if (withMic && !next.stopping) {
      $("talk").textContent = "Stop";
      $("talk").classList.add("live");
      $("talk-hint").textContent = TALK_HINT;
      $("talk-hint").hidden = false;
    }
  } catch (err) {
    if (!next.stopping) say("error", String(err.message || err));
    next.stop(0);
  }
  return next;
}

$("talk").onclick = () => {
  if (live?.withMic) live.stop(0);
  else startLive(true);
};

$("say-form").onsubmit = async (e) => {
  e.preventDefault();
  const words = $("say").value.trim();
  if (!words) return;
  $("say").value = "";
  say("user", words);
  const session = live ?? (await startLive(false));
  tellMac("user", words, { typed: true });
  session.text(words);
};

$("pair-form").onsubmit = (e) => {
  e.preventDefault();
  const code = $("pair-code").value.trim().replace(/.*pair=/, "");
  if (!code) return;
  localStorage.setItem(TOKEN_KEY, code);
  token = code;
  boot();
};

let pushKey;
async function resubscribePush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || Notification.permission !== "granted") return false;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub && pushKey) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey });
  if (!sub) return false;
  await api("/phone/push/subscribe", { method: "POST", body: { subscription: sub.toJSON() } });
  return true;
}

async function setupNotifications() {
  if (!("serviceWorker" in navigator)) return;
  const reg = await navigator.serviceWorker.register("/sw.js");
  const info = await api("/phone/push").catch(() => ({ enabled: false }));
  const button = $("notify");
  if (!info.enabled || !("PushManager" in window)) {
    button.textContent = "Notifications: add Ion to the Home Screen first";
    button.disabled = true;
    return;
  }
  pushKey = info.publicKey;
  if (await resubscribePush()) {
    button.textContent = "Notifications on";
    $("notify-test").hidden = false;
  }
  button.onclick = async () => {
    try {
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications weren't allowed");
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: info.publicKey }));
      await api("/phone/push/subscribe", { method: "POST", body: { subscription: sub.toJSON() } });
      button.textContent = "Notifications on";
      $("notify-test").hidden = false;
    } catch (err) {
      say("error", String(err.message || err));
    }
  };
  $("notify-test").onclick = async () => {
    try {
      const r = await api("/phone/push/test", { method: "POST" });
      say(r.delivered ? "notice" : "error", r.delivered ? "Test notification sent." : `No notification was delivered${r.reason ? `: ${r.reason}` : "."}`);
    } catch (err) {
      say("error", String(err.message || err));
    }
  };
}

function talkIfAsked() {
  if (!wantsTalk(location.hash)) return;
  history.replaceState(null, "", location.pathname + location.search + withoutTalk(location.hash));
  if (token && !live?.withMic) startLive(true);
}

const away = new AwayGuard();

function leftIon() {
  const call = live;
  if (away.left(call)) {
    call.stop(0);
    report("call_backgrounded", { reason: call.withMic ? "talking" : "typing", ms: Date.now() - call.startedAt });
  }
  events?.abort();
}

function backInIon() {
  const ended = away.back();
  if (ended) say("notice", ended);
}

let poll;
function boot() {
  if (!token) return showPairing();
  showApp();
  refreshTasks();
  followEvents();
  setupNotifications().catch(() => {});
  clearInterval(poll);
  poll = setInterval(() => document.visibilityState === "visible" && refreshTasks(), 5000);
  talkIfAsked();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") return leftIon();
  backInIon();
  reconnectNow();
});
window.addEventListener("pagehide", leftIon);
window.addEventListener("hashchange", () => {
  token = readPairing();
  if (token) boot();
});
window.addEventListener("pageshow", () => {
  backInIon();
  reconnectNow();
});
window.addEventListener("online", reconnectNow);
window.addEventListener("focus", reconnectNow);

boot();
