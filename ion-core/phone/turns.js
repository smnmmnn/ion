export const ANNOUNCE_REPLY_MS = 10_000;
const BUSY_CODE = "conversation_already_has_active_response";
const ENDED_WITHOUT_AUDIO = new Set(["cancelled", "failed", "incomplete"]);

export class Turns {
  constructor({ withMic, setState, chime, failed, spoken, now = () => Date.now() }) {
    this.withMic = withMic;
    this.setState = setState;
    this.chime = chime;
    this.failed = failed;
    this.spoken = spoken;
    this.now = now;
    this.pending = undefined;
  }

  get quietState() {
    return this.withMic ? "listening" : "idle";
  }

  announce(id) {
    if (this.pending) this.giveBack("replaced by a newer update");
    this.pending = { id, at: this.now() };
    return { ion_notice: id };
  }

  giveBack(reason) {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    this.failed(p.id, reason);
  }

  checkOverdue() {
    if (this.pending && this.now() - this.pending.at >= ANNOUNCE_REPLY_MS) {
      this.giveBack("no reply started");
      this.setState(this.quietState);
    }
  }

  closed() {
    this.giveBack("voice connection closed");
  }

  onEvent(ev) {
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        this.setState("user_speaking");
        break;
      case "input_audio_buffer.speech_stopped":
        this.setState("agent_speaking");
        break;
      case "response.created": {
        this.setState("agent_speaking");
        const forNotice = ev.response?.metadata?.ion_notice;
        if (this.pending && (!forNotice || forNotice === this.pending.id)) {
          const p = this.pending;
          this.pending = undefined;
          this.chime(p.id);
          this.spoken(p.id, this.now() - p.at);
        }
        break;
      }
      case "error":
        if (ev.error?.code === BUSY_CODE && this.pending) {
          this.giveBack("Ion was already replying");
          return { handled: true };
        }
        break;
      case "response.done": {
        const calls = (ev.response?.output ?? []).filter((i) => i.type === "function_call");
        if (calls.length) break;
        if (!this.withMic || ENDED_WITHOUT_AUDIO.has(ev.response?.status)) this.setState(this.quietState);
        break;
      }
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.setState(this.quietState);
        break;
    }
    return { handled: false };
  }
}
