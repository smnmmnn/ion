import { config } from "./config.js";
import type { Heard } from "./heard.js";
import { log } from "./log.js";
import type { CoreMessage, VoiceState } from "./protocol.js";
import { readJson, writeJson } from "./util.js";

export type Priority = "now" | "soon" | "digest";

export interface Notice {
  id: string;
  text: string;
  priority: Priority;
  createdAt: number;
  decisionId?: string;
  repeat?: boolean;
  first?: boolean;
  about: string[];
}

function refsIn(text: string): string[] {
  const tag = /\[ref: ([^\]]+)\]/.exec(text);
  return tag ? tag[1].split(/,\s*/).map((r) => r.trim().split(/\s+/).pop()!) : [];
}

interface SavedQueue {
  notices: Notice[];
  awaySince?: number;
}

function awayFor(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour" : `${hours} hours`;
  const days = Math.round(hours / 24);
  return days === 1 ? "a day" : `${days} days`;
}

export function welcomeBackText(w: { awayMs?: number; updates: string[]; questions: number; later: number; lastWords?: string }): string {
  const away = w.awayMs !== undefined && w.awayMs >= 2 * 60_000 ? ` after ${awayFor(w.awayMs)} away` : "";
  const lines = [
    `The user put their AirPods back in${away}, so they're starting work again. Catch them up: in one or two sentences name what happened while they were away, without details, then ask where they want to start. Give details only for what they pick.`,
  ];
  if (w.updates.length) lines.push("While they were away:", ...w.updates.map((u) => `- ${u}`));
  if (w.questions) {
    lines.push(`${w.questions === 1 ? "One task is" : `${w.questions} tasks are`} paused, waiting for their yes or no. Just mention it: the question${w.questions === 1 ? " comes" : "s come"} right after this.`);
  }
  if (w.later) lines.push(`${w.later} smaller update${w.later === 1 ? " waits" : "s wait"} until they ask what's new. Don't list ${w.later === 1 ? "it" : "them"}.`);
  if (w.lastWords) lines.push(`The last thing they said before they left: "${w.lastWords}". If it helps them pick up, say in a few words where you left off.`);
  return lines.join("\n");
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
  private lastSpoken?: Notice & { at: number; heard?: boolean };
  private userOpenedWindow = false;
  private wearing = false;
  private awaySince?: number;

  constructor(private file?: string) {
    if (file) this.restore(file);
    setInterval(() => this.tick(), 500).unref();
  }

  private restore(file: string) {
    const saved = readJson<SavedQueue>(file, { notices: [] });
    const notices = Array.isArray(saved.notices) ? saved.notices : [];
    this.queue = notices.filter((n) => !n.decisionId);
    this.awaySince = saved.awaySince;
    this.counter = Math.max(0, ...notices.map((n) => Number(n.id.slice(1)) || 0));
    if (notices.length) log("notice.restored", { kept: this.queue.length, droppedDecisions: notices.length - this.queue.length });
    this.save();
  }

  private save() {
    if (this.file) writeJson(this.file, { notices: this.queue, awaySince: this.awaySince } satisfies SavedQueue);
  }

  get headsetOn() {
    return this.wearing;
  }

  set headsetOn(on: boolean) {
    if (this.wearing && !on) {
      this.awaySince = Date.now();
      this.save();
    }
    this.wearing = on;
  }

  attach(send: ((msg: CoreMessage) => boolean) | undefined) {
    this.send = send;
  }

  headset(connected: boolean): boolean {
    const fresh = connected && !this.wearing;
    this.headsetOn = connected;
    return fresh;
  }

  welcomeBack(lastWords?: Heard, now = Date.now()): Notice | undefined {
    const awayMs = this.awaySince === undefined ? undefined : now - this.awaySince;
    const leftAt = this.awaySince ?? now;
    this.awaySince = undefined;
    const updates = this.queue.filter((n) => n.priority !== "digest" && !n.decisionId);
    const questions = new Set(this.queue.filter((n) => n.decisionId).map((n) => n.decisionId)).size;
    if (!updates.length && !questions) {
      this.save();
      return undefined;
    }
    const later = this.pendingCount((n) => n.priority === "digest");
    this.queue = this.queue.filter((n) => !updates.includes(n));
    const text = welcomeBackText({
      awayMs,
      updates: updates.map((n) => n.text),
      questions,
      later,
      lastWords: lastWords && lastWords.at <= leftAt ? lastWords.text : undefined,
    });
    const briefing = this.push(text, "now");
    briefing.about = [];
    briefing.repeat = updates.length === 0;
    briefing.first = true;
    this.queue = [briefing, ...this.queue.filter((n) => n !== briefing)];
    this.save();
    log("notice.welcome_back", { id: briefing.id, awayMs, bundled: updates.map((n) => n.id), questions, later });
    return briefing;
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
    this.queue.sort((a, b) => Number(!!b.first) - Number(!!a.first) || RANK[a.priority] - RANK[b.priority] || a.createdAt - b.createdAt);
    this.save();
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
    const { at: _at, heard: _heard, ...notice } = n;
    this.queue.unshift(notice);
    this.save();
    log("notice.requeued", { id, text: n.text });
  }

  spoke() {
    if (this.lastSpoken) this.lastSpoken.heard = true;
  }

  conversationEnded() {
    if (this.lastSpoken && !this.lastSpoken.heard) this.notSpoken(this.lastSpoken.id);
  }

  drop(predicate: (n: Notice) => boolean) {
    this.queue = this.queue.filter((n) => !predicate(n));
    this.save();
  }

  forget(id: string): string[] {
    const stale = this.queue.filter((n) => !n.decisionId && n.about.includes(id));
    if (stale.length) {
      this.queue = this.queue.filter((n) => !stale.includes(n));
      this.save();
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
    this.save();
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
    if (!this.send || !this.wearing || !calm) return;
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
    this.save();
    this.lastDelivery = now;
    this.voiceState = "agent_speaking";
    this.lastBusyAt = now;
    this.lastSpoken = { ...next, at: now };
    log("notice.delivered", { id: next.id, priority: next.priority, text: next.text, waitedMs: now - next.createdAt });
  }
}
