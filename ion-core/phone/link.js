export const STREAM_SILENT_MS = 45_000;
export const OUTBOX_MAX = 200;
export const OUTBOX_GIVE_UP_MS = 10 * 60_000;

export function reconnectDelay(attempt) {
  return Math.min(15_000, 1000 * 2 ** Math.max(0, attempt));
}

export class StreamWatch {
  constructor({ onSilent, silentMs = STREAM_SILENT_MS, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
    this.onSilent = onSilent;
    this.silentMs = silentMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.timer = undefined;
  }

  heard() {
    this.stop();
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      this.onSilent();
    }, this.silentMs);
  }

  stop() {
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
  }
}

export class Outbox {
  constructor({ post, now = () => Date.now(), onDropped = () => {} }) {
    this.post = post;
    this.now = now;
    this.onDropped = onDropped;
    this.items = [];
    this.flushing = false;
  }

  get size() {
    return this.items.length;
  }

  add(path, body) {
    this.items.push({ path, body, at: this.now() });
    if (this.items.length > OUTBOX_MAX) this.onDropped(this.items.splice(0, this.items.length - OUTBOX_MAX).length, "full");
    return this.flush();
  }

  async flush() {
    if (this.flushing) return false;
    this.flushing = true;
    try {
      while (this.items.length) {
        const item = this.items[0];
        if (this.now() - item.at > OUTBOX_GIVE_UP_MS) {
          this.items.shift();
          this.onDropped(1, "too old");
          continue;
        }
        try {
          await this.post(item.path, item.body);
        } catch (err) {
          if (err?.retry === false) {
            this.items.shift();
            this.onDropped(1, String(err.message || err));
            continue;
          }
          return false;
        }
        this.items.shift();
      }
      return true;
    } finally {
      this.flushing = false;
    }
  }
}
