import { config } from "./config.js";
import { log } from "./log.js";
import type { CoreMessage, VoiceState } from "./protocol.js";

/**
 * now    – speak at the next short gap in the conversation (decisions, failures)
 * soon   – speak during a lull, when you've been quiet for a few seconds (task done)
 * digest – never interrupt; held until you ask "what's new?"
 */
export type Priority = "now" | "soon" | "digest";

export interface Notice {
  id: string;
  text: string;
  priority: Priority;
  createdAt: number;
  decisionId?: string;
  /** Not repeated if talked over: already said once, or a greeting. */
  repeat?: boolean;
  /** Task and feedback ids from the notice's [ref: …] tag. */
  about: string[];
}

/** The ids an update is about, as a trailing tag the voice model uses for tool calls: `[ref: task t3, decision d1]`. */
export function ref(...ids: (string | undefined)[]): string {
  const named = ids.filter(Boolean).map((id) => `${id!.startsWith("d") ? "decision" : id!.startsWith("f") ? "feedback" : "task"} ${id}`);
  return named.length ? `[ref: ${named.join(", ")}]` : "";
}

/** An update's text with its ref tag. */
export function tagged(text: string, ...ids: (string | undefined)[]): string {
  const tag = ref(...ids);
  return tag ? `${text} ${tag}` : text;
}

/** "… [ref: task t93, decision d4]" → ["t93", "d4"] */
function refsIn(text: string): string[] {
  const tag = /\[ref: ([^\]]+)\]/.exec(text);
  return tag ? tag[1].split(/,\s*/).map((r) => r.trim().split(/\s+/).pop()!) : [];
}

const RANK: Record<Priority, number> = { now: 0, soon: 1, digest: 2 };
const MIN_GAP_MS = 3000;
/** An interruption this soon after an update was spoken means the update was cut off. */
const INTERRUPT_WINDOW_MS = 30_000;

/** Sits between everything that happens and your ear, and decides when to interrupt. */
export class Attention {
  private queue: Notice[] = [];
  private counter = 0;
  private send?: (msg: CoreMessage) => boolean;
  private voiceState: VoiceState = "idle";
  /** Last moment anyone was speaking. Quiet time counts from here, whether or not the window is open. */
  private lastBusyAt = Date.now();
  private lastDelivery = 0;
  /** The notice just spoken, in case the user talks over it. */
  private lastSpoken?: Notice & { at: number };
  headsetOn = false;

  constructor() {
    setInterval(() => this.tick(), 500).unref();
  }

  attach(send: ((msg: CoreMessage) => boolean) | undefined) {
    this.send = send;
  }

  /** The ear reported the headset. True only when it just went on: macOS often reports one connection twice, and two greetings at once start two replies that the realtime backend fails. */
  headset(connected: boolean): boolean {
    const fresh = connected && !this.headsetOn;
    this.headsetOn = connected;
    return fresh;
  }

  setVoiceState(state: VoiceState) {
    const busy = (s: VoiceState) => s === "user_speaking" || s === "agent_speaking";
    if (busy(state) || busy(this.voiceState)) this.lastBusyAt = Date.now();
    this.voiceState = state;
  }

  push(text: string, priority: Priority, decisionId?: string): Notice {
    const notice: Notice = { id: `n${++this.counter}`, text, priority, createdAt: Date.now(), decisionId, about: refsIn(text) };
    this.queue.push(notice);
    this.queue.sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.createdAt - b.createdAt);
    log("notice.queued", { id: notice.id, priority, text });
    return notice;
  }

  /**
   * The user talked over Ion. If it was saying an update and they hadn't spoken since it began,
   * they likely didn't hear it: say it again once, at the next lull (on 1 Dec a task result was
   * cut off this way and the user said "You didn't inform me"). Decisions have their own reminders.
   * `lastUserWordsAt` is when the user last said something before this interruption.
   */
  interrupted(lastUserWordsAt: number | undefined, now = Date.now()) {
    const n = this.lastSpoken;
    if (!n || n.repeat || n.decisionId || now - n.at > INTERRUPT_WINDOW_MS) return;
    if (lastUserWordsAt !== undefined && lastUserWordsAt >= n.at) return; // they'd already replied to it
    this.lastSpoken = undefined;
    const again = this.push(`The user talked over this update, so they may not have heard it: ${n.text}`, n.priority === "now" ? "now" : "soon");
    again.repeat = true;
    log("notice.repeated", { id: n.id, as: again.id });
  }

  /** Drop notices that no longer matter, e.g. a decision answered before it was spoken. */
  drop(predicate: (n: Notice) => boolean) {
    this.queue = this.queue.filter((n) => !predicate(n));
  }

  /**
   * The user already has this task's or improvement's news some other way (Ion read them the result,
   * or the improvement got merged): drop its queued updates so they aren't told twice. On 2 Dec a
   * "built, shall I merge it?" update was spoken minutes after the merge, and a task result twice
   * after Ion had already read it out. Decisions stay: they still need an answer.
   */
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

  /** Everything not yet spoken, for "what's new?". Removes them from the queue. */
  takeAll(): Notice[] {
    const all = this.queue;
    this.queue = [];
    return all;
  }

  /** True while the conversation window is open or someone is talking. */
  get inConversation() {
    return this.voiceState !== "idle";
  }

  pendingCount(predicate: (n: Notice) => boolean = () => true) {
    return this.queue.filter(predicate).length;
  }

  private tick() {
    // "now" speaks at the next short gap, even mid-conversation; "soon" waits for a real lull.
    const calm = this.voiceState === "idle" || this.voiceState === "listening";
    if (!this.send || !this.headsetOn || !calm) return;
    const now = Date.now();
    if (now - this.lastDelivery < MIN_GAP_MS) return;
    // Before: quiet time only counted once the window had closed, so "soon" notices
    // waited out whole conversations (one took 7 minutes, two were never spoken).
    const quietFor = now - this.lastBusyAt;
    // Mid-conversation, "now" still waits for a short gap: a pause between your sentences, or the
    // moment before Ion answers you, isn't a gap (f27: updates cut in while the user was explaining).
    const gap = this.voiceState === "idle" || quietFor >= config.gapMs;
    // A "soon" that has waited long for a lull takes a short gap instead: in a lively conversation four
    // quiet seconds may never come (2 Dec: three task results waited five minutes, then "why didn't you tell me?").
    const overdue = (n: Notice) => now - n.createdAt >= config.soonMaxWaitMs;
    const next = this.queue.find(
      (n) => (n.priority === "now" && gap) || (n.priority === "soon" && (quietFor >= config.lullMs || (overdue(n) && gap))),
    );
    if (!next) return;
    if (!this.send({ type: "announce", id: next.id, text: next.text, decisionId: next.decisionId })) return;
    this.queue = this.queue.filter((n) => n !== next);
    this.lastDelivery = now;
    // Assume the ear is about to speak; it will report its real state shortly.
    this.voiceState = "agent_speaking";
    this.lastBusyAt = now;
    this.lastSpoken = { ...next, at: now };
    log("notice.delivered", { id: next.id, priority: next.priority, text: next.text, waitedMs: now - next.createdAt });
  }
}
