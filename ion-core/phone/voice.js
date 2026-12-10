const QUIET_MS = 20_000;

export class Ear {
  constructor(token, on) {
    this.token = token;
    this.on = on;
    this.gate = false;
    this.userSpeaking = false;
    this.playing = false;
    this.awaiting = false;
    this.ending = false;
    this.calls = new Set();
    this.done = [];
    this.reported = new Set();
    this.outbox = [];
    this.last = "";
    this.lastAnnounce = undefined;
    this.audio = document.createElement("audio");
    this.audio.autoplay = true;
    this.audio.setAttribute("playsinline", "");
    this.connect();
    setInterval(() => this.tick(), 150);
  }

  connect() {
    const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ear`, ["ion", `token.${this.token}`]);
    this.ws = ws;
    ws.onopen = () => {
      this.send({ type: "hello", version: "0.1", kind: "phone" });
      this.send({ type: "headset", connected: false });
      this.last = "";
      this.report();
      this.on.core(true);
    };
    ws.onmessage = (e) => this.core(JSON.parse(e.data));
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.replaced = e.code === 4000;
      this.on.core(false, this.replaced);
      if (this.gate) this.close("core_lost");
      if (!this.replaced) setTimeout(() => this.connect(), 2000);
    };
  }

  resume() {
    if (!this.replaced) return;
    this.replaced = false;
    this.connect();
  }

  send(message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  event(name, data) {
    this.send({ type: "event", name, ...(data && { data }) });
  }

  press() {
    if (this.replaced) return this.resume();
    this.audio.play().catch(() => undefined);
    if (this.playing) {
      this.rt({ type: "response.cancel" });
      this.rt({ type: "output_audio_buffer.clear" });
      this.playing = false;
      this.event("stopped_by_press");
      this.report();
      this.later();
    } else if (this.gate) this.close("press");
    else this.open("press");
  }

  open(reason) {
    if (!this.gate) {
      this.gate = true;
      this.realtime();
      this.event("window_opened", { reason });
    }
    this.later();
    this.report();
  }

  close(reason) {
    clearTimeout(this.quiet);
    if (!this.gate) return;
    this.gate = false;
    this.userSpeaking = this.awaiting = this.ending = this.playing = false;
    this.hangUp();
    this.event("window_closed", { reason });
    this.report();
  }

  later() {
    clearTimeout(this.quiet);
    if (this.gate) this.quiet = setTimeout(() => (this.userSpeaking || this.playing || this.calls.size ? this.later() : this.close("quiet")), QUIET_MS);
  }

  async realtime() {
    if (this.pc) return;
    const pc = new RTCPeerConnection();
    this.pc = pc;
    try {
      const res = await fetch("/realtime/session", { headers: { Authorization: `Bearer ${this.token}` } });
      if (!res.ok) throw new Error(`session ${res.status}`);
      const session = await res.json();
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (this.pc !== pc) return this.mic.getTracks().forEach((t) => t.stop());
      pc.ontrack = (e) => (this.audio.srcObject = e.streams[0]);
      pc.addTrack(this.mic.getAudioTracks()[0], this.mic);
      const dc = pc.createDataChannel("oai-events");
      this.dc = dc;
      dc.onopen = () => {
        const update = structuredClone(session.sessionUpdate);
        delete update.session.audio?.input?.format;
        delete update.session.audio?.output?.format;
        dc.send(JSON.stringify(update));
        for (const m of this.outbox.splice(0)) dc.send(m);
      };
      dc.onmessage = (e) => this.handle(JSON.parse(e.data));
      dc.onclose = () => this.pc === pc && this.lost();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const answer = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST",
        body: offer.sdp,
        headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/sdp" },
      });
      if (!answer.ok) throw new Error(`realtime ${answer.status}`);
      await pc.setRemoteDescription({ type: "answer", sdp: await answer.text() });
    } catch (err) {
      this.on.error(String(err.message ?? err));
      if (this.pc === pc) this.close("session_error");
    }
  }

  hangUp() {
    const pc = this.pc;
    this.pc = this.dc = undefined;
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = undefined;
    this.outbox = [];
    this.reported.clear();
    pc?.close();
    if (pc) this.lost();
  }

  lost() {
    this.calls.clear();
    this.done = [];
    this.awaiting = false;
    this.event("realtime_closed");
    this.report();
  }

  rt(event) {
    const text = JSON.stringify(event);
    if (this.dc?.readyState === "open") this.dc.send(text);
    else if (this.pc) this.outbox.push(text);
  }

  core(m) {
    if (m.type === "tool_result") {
      if (!this.calls.delete(m.callId)) return;
      this.done.push([m.callId, m.output ?? "{}"]);
      if (this.calls.size) return;
      for (const [call_id, output] of this.done.splice(0)) this.rt({ type: "conversation.item.create", item: { type: "function_call_output", call_id, output } });
      this.rt({ type: "response.create" });
    } else if (m.type === "announce") {
      this.open("announce");
      this.lastAnnounce = { id: m.id, at: Date.now() };
      this.awaiting = true;
      this.report();
      this.rt({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: `[ion-core] ${m.text}` }] } });
      this.rt({ type: "response.create" });
    } else if (m.type === "end_conversation") this.ending = true;
  }

  handle(e) {
    switch (e.type) {
      case "input_audio_buffer.speech_started":
        this.userSpeaking = true;
        this.awaiting = false;
        if (this.playing) {
          this.playing = false;
          this.event("interrupted");
        }
        clearTimeout(this.quiet);
        break;
      case "input_audio_buffer.speech_stopped":
        this.userSpeaking = false;
        this.awaiting = true;
        break;
      case "output_audio_buffer.started":
        this.playing = true;
        this.awaiting = false;
        clearTimeout(this.quiet);
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.playing = false;
        this.later();
        break;
      case "response.output_audio_transcript.done":
        this.reported.add(e.item_id);
        this.say("assistant", e.transcript, "completed");
        break;
      case "conversation.item.input_audio_transcription.completed":
        this.say("user", e.transcript, "completed");
        break;
      case "response.done": {
        const status = e.response?.status ?? "completed";
        if (status !== "completed") this.event("response_status", { status });
        const calls = [];
        for (const item of e.response?.output ?? []) {
          if (item.type === "function_call") calls.push(item);
          if (item.type === "message" && !this.reported.has(item.id)) {
            const text = (item.content ?? []).map((p) => p.transcript ?? p.text ?? "").join(" ").trim();
            if (text) this.say("assistant", text, status);
          }
        }
        for (const call of calls) {
          this.calls.add(call.call_id);
          this.send({ type: "tool_call", callId: call.call_id, name: call.name, arguments: call.arguments ?? "{}" });
        }
        if (!calls.length && !this.playing) {
          this.awaiting = false;
          this.later();
        }
        break;
      }
      case "error": {
        const error = e.error ?? {};
        if (error.code === "conversation_already_has_active_response" && this.lastAnnounce && Date.now() - this.lastAnnounce.at < 10_000) {
          this.event("announce_failed", { id: this.lastAnnounce.id });
          this.lastAnnounce = undefined;
        } else if (error.code !== "response_cancel_not_active") this.on.error(error.message ?? "realtime error");
        break;
      }
    }
    this.report();
  }

  say(role, text, status) {
    if (!text) return;
    this.send({ type: "transcript", role, text, status });
    this.on.line(role, text);
  }

  tick() {
    if (this.ending && !this.playing && !this.calls.size && !this.awaiting) {
      this.ending = false;
      this.close("end_conversation");
    }
  }

  report() {
    const state = this.userSpeaking ? "user_speaking" : this.playing || this.calls.size || this.awaiting ? "agent_speaking" : this.gate ? "listening" : "idle";
    this.on.state(state, this.gate);
    if (state === this.last) return;
    this.last = state;
    this.send({ type: "voice_state", state });
  }
}
