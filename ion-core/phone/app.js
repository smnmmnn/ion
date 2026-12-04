import { playChime, unlockChime } from "/chime.js";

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

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (res.status === 401) {
    showPairing();
    throw new Error("not paired");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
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

function renderTasks(overview) {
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

async function followEvents() {
  if (events) return;
  const controller = new AbortController();
  events = controller;
  try {
    const res = await fetch("/phone/events", { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: "no-store" });
    if (res.status === 401) return showPairing();
    if (!res.ok || !res.body) throw new Error(`events: HTTP ${res.status}`);
    setLink("connected", true);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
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
    events = undefined;
    setLink("reconnecting");
    if (document.visibilityState === "visible") setTimeout(followEvents, 3000);
  }
}

function onCoreMessage(msg) {
  if (msg.type === "announce") {
    playChime();
    const text = msg.text.replace(/\s*\[ref: [^\]]*\]/g, "");
    if (live?.open) live.notify(msg.text);
    else {
      say("notice", text);
      api("/phone/state", { method: "POST", body: { state: "idle" } }).catch(() => {});
    }
    refreshTasks();
  } else if (msg.type === "decision_closed") {
    refreshTasks();
  } else if (msg.type === "end_conversation" || msg.type === "reset_session") {
    live?.stop(msg.type === "end_conversation" ? 2500 : 0);
  }
}

class Live {
  constructor() {
    this.open = false;
    this.queue = [];
  }

  async start(withMic) {
    this.withMic = withMic;
    const s = await api("/phone/session", { method: "POST" });
    const pc = new RTCPeerConnection();
    this.pc = pc;
    pc.ontrack = (e) => ($("voice").srcObject = e.streams[0]);
    if (withMic) {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      pc.addTrack(this.mic.getAudioTracks()[0], this.mic);
    } else {
      pc.addTransceiver("audio", { direction: "recvonly" });
    }
    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    dc.onopen = () => {
      this.open = true;
      dc.send(JSON.stringify(s.sessionUpdate));
      for (const m of this.queue.splice(0)) dc.send(JSON.stringify(m));
      this.state("listening");
    };
    dc.onmessage = (e) => this.onEvent(JSON.parse(e.data));
    dc.onclose = () => this.stop(0);
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) this.stop(0);
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await fetch(`https://api.openai.com/v1/realtime/calls?model=${encodeURIComponent(s.model)}`, {
      method: "POST",
      body: offer.sdp,
      headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/sdp" },
    });
    if (!res.ok) throw new Error(`voice: HTTP ${res.status}`);
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  }

  send(event) {
    if (this.open) this.dc.send(JSON.stringify(event));
    else this.queue.push(event);
  }

  text(words, prefix = "") {
    this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: prefix + words }] } });
    this.send({ type: "response.create" });
  }

  notify(coreText) {
    this.text(coreText, "[ion-core] ");
  }

  state(s) {
    api("/phone/state", { method: "POST", body: { state: s } }).catch(() => {});
  }

  async onEvent(ev) {
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        this.state("user_speaking");
        break;
      case "input_audio_buffer.speech_stopped":
        this.state("listening");
        break;
      case "response.created":
        this.state("agent_speaking");
        break;
      case "output_audio_buffer.stopped":
        this.state("listening");
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (ev.transcript?.trim()) {
          say("user", ev.transcript);
          api("/phone/said", { method: "POST", body: { role: "user", text: ev.transcript } }).catch(() => {});
        }
        break;
      case "response.output_audio_transcript.done":
      case "response.output_text.done": {
        const words = ev.transcript ?? ev.text;
        if (words?.trim()) {
          say("ion", words);
          api("/phone/said", { method: "POST", body: { role: "assistant", text: words } }).catch(() => {});
        }
        break;
      }
      case "response.done": {
        const calls = (ev.response?.output ?? []).filter((i) => i.type === "function_call");
        if (!calls.length) {
          if (!this.withMic) this.state("idle");
          break;
        }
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
        say("error", ev.error?.message || "Voice error");
        break;
    }
  }

  stop(afterMs) {
    if (this.stopping) return;
    this.stopping = true;
    setTimeout(() => {
      this.open = false;
      this.mic?.getTracks().forEach((t) => t.stop());
      this.pc?.close();
      if (live === this) live = undefined;
      $("talk").textContent = "Talk";
      $("talk").classList.remove("live");
      api("/phone/session/end", { method: "POST" }).catch(() => {});
    }, afterMs);
  }
}

async function startLive(withMic) {
  live?.stop(0);
  const next = new Live();
  live = next;
  try {
    await next.start(withMic);
    if (withMic) {
      $("talk").textContent = "Stop";
      $("talk").classList.add("live");
    }
  } catch (err) {
    say("error", String(err.message || err));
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
  await api("/phone/said", { method: "POST", body: { role: "user", text: words, typed: true } }).catch(() => {});
  const session = live ?? (await startLive(false));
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
  const existing = await reg.pushManager.getSubscription();
  if (existing && Notification.permission === "granted") {
    button.textContent = "Notifications on";
    $("notify-test").hidden = false;
    await api("/phone/push/subscribe", { method: "POST", body: { subscription: existing.toJSON() } }).catch(() => {});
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
      say("notice", r.delivered ? "Test notification sent." : "No notification was delivered.");
    } catch (err) {
      say("error", String(err.message || err));
    }
  };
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
}

document.addEventListener("pointerdown", () => unlockChime(), { once: true });

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && token) {
    refreshTasks();
    followEvents();
  }
});

boot();
