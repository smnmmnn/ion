import { config } from "./config.js";
import { log } from "./log.js";
import type { CoreMessage, VoiceState } from "./protocol.js";

export type Priority = "now" | "soon" | "digest";

export interface Notice {
  id: string;
  text: string;
  priority: Priority;
  createdAt: number;
  decisionId?: string;
  repeat?: boolean;
  about: string[];
}

function refsIn(text: string): string[] {
  const tag = /\[ref: ([^\]]+)\]/.exec(text);
  return tag ? tag[1].split(/,\s*/).map((r) => r.trim().split(/\s+/).pop()!) : [];
}

const RANK: Record<Priority, number> = { now: 0, soon: 1, digest: 2 };
const MIN_GAP_MS = 3000;
const INTERRUPT_WINDOW_MS = 30_000;

export class Attention {
  private queue: Notice[] = [];
  private counter = 0;
  private send?: (msg: CoreMessage) => boolean;
  private voiceState: VoiceState = "idle";
  private lastBusyAt = Date.now();
  private lastDelivery = 0;
  private lastSpoken?: Notice & { at: number };
  private userOpenedWindow = false;
  headsetOn = false;

  constructor() {
    setInterval(() => this.tick(), 500).unref();
  }

  attach(send: ((msg: CoreMessage) => boolean) | undefined) {
    this.send = send;
  }

  headset(connected: boolean): boolean {
    const fresh = connected && !this.headsetOn;
    this.headsetOn = connected;
    return fresh;
  }

  setVoiceState(state: VoiceState) {
    const busy = (s: VoiceState) => s === "user_speaking" || s === "agent_speaking";
    if (busy(state) || busy(this.voiceState)) this.lastBusyAt = Date.now();
    if (this.voiceState === "idle" && state === "listening") this.userOpenedWindow = true;
    if (busy(state) || state === "idle") this.userOpenedWindow = false;
    this.voiceState = state;
  }

  push(text: string, priority: Priority, decisionId?: string): Notice {
    const notice: Notice = { id: `n${++this.counter}`, text, priority, createdAt: Date.now(), decisionId, about: refsIn(text) };
    this.queue.push(notice);
    this.queue.sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.createdAt - b.createdAt);
    log("notice.queued", { id: notice.id, priority, text });
    return notice;
  }

  interrupted(lastUserWordsAt: number | undefined, now = Date.now()) {
    const n = this.lastSpoken;
    if (!n || n.repeat || n.decisionId || now - n.at > INTERRUPT_WINDOW_MS) return;
    if (lastUserWordsAt !== undefined && lastUserWordsAt >= n.at) return;
    this.lastSpoken = undefined;
    const again = this.push(`You were cut off while saying this; say it again briefly: ${n.text}`, n.priority === "now" ? "now" : "soon");
    again.repeat = true;
    log("notice.repeated", { id: n.id, as: again.id });
  }

  notSpoken(id: string) {
    const n = this.lastSpoken;
    if (!n || n.id !== id) return;
    this.lastSpoken = undefined;
    const { at: _at, ...notice } = n;
    this.queue.unshift(notice);
    log("notice.requeued", { id, text: n.text });
  }

  drop(predicate: (n: Notice) => boolean) {
    this.queue = this.queue.filter((n) => !predicate(n));
  }

  forget(id: string): string[] {
    const stale = this.queue.filter((n) => !n.decisionId && n.about.includes(id));
    if (stale.length) {
      this.queue = this.queue.filter((n) => !stale.includes(n));
      log("notice.dropped", { about: id, ids: stale.map((n) => n.id) });
    }
    if (this.lastSpoken && !this.lastSpoken.decisionId && this.lastSpoken.about.includes(id)) this.lastSpoken = undefined;
    return stale.map((n) => n.text);
  }

  has(predicate: (n: Notice) => boolean) {
    return this.queue.some(predicate);
  }

  takeAll(): Notice[] {
    const all = this.queue;
    this.queue = [];
    return all;
  }

  get inConversation() {
    return this.voiceState !== "idle";
  }

  pendingCount(predicate: (n: Notice) => boolean = () => true) {
    return this.queue.filter(predicate).length;
  }

  private tick() {
    const calm = this.voiceState === "idle" || (this.voiceState === "listening" && !this.userOpenedWindow);
    if (!this.send || !this.headsetOn || !calm) return;
    const now = Date.now();
    if (now - this.lastDelivery < MIN_GAP_MS) return;
    const quietFor = now - this.lastBusyAt;
    const gap = this.voiceState === "idle" || quietFor >= config.gapMs;
    const overdue = (n: Notice) => now - n.createdAt >= config.soonMaxWaitMs;
    const next = this.queue.find(
      (n) => (n.priority === "now" && gap) || (n.priority === "soon" && (quietFor >= config.lullMs || (overdue(n) && gap))),
    );
    if (!next) return;
    if (!this.send({ type: "announce", id: next.id, text: next.text, decisionId: next.decisionId })) return;
    this.queue = this.queue.filter((n) => n !== next);
    this.lastDelivery = now;
    this.voiceState = "agent_speaking";
    this.lastBusyAt = now;
    this.lastSpoken = { ...next, at: now };
    log("notice.delivered", { id: next.id, priority: next.priority, text: next.text, waitedMs: now - next.createdAt });
  }
}
