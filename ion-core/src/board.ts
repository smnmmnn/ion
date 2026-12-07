import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

export type ThreadState = "working" | "needs_you" | "done" | "failed" | "stopped";
export type ItemKind = "question" | "result" | "failure";

export interface Thread {
  id: string;
  name: string;
  request: string;
  cwd: string;
  state: ThreadState;
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface Item {
  id: string;
  threadId: string;
  kind: ItemKind;
  text: string;
  at: number;
  heardAt?: number;
  answer?: string;
  answeredAt?: number;
}

export type BoardEvent =
  | { type: "thread.started"; id: string; name: string; request: string; cwd: string; at: number }
  | { type: "thread.session"; id: string; sessionId: string; at: number }
  | { type: "thread.told"; id: string; words: string; at: number }
  | { type: "thread.stopped"; id: string; at: number }
  | { type: "item.added"; item: Item; at: number }
  | { type: "item.heard"; id: string; at: number }
  | { type: "item.answered"; id: string; answer: string; at: number };

export class BoardError extends Error {}

const AFTER_ITEM: Record<ItemKind, ThreadState> = { question: "needs_you", result: "done", failure: "failed" };
const STATE_WORDS: Record<ThreadState, string> = {
  needs_you: "waiting for the user's answer",
  working: "working",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

export class Board {
  readonly threads = new Map<string, Thread>();
  readonly items = new Map<string, Item>();
  private listeners: Array<(event: BoardEvent) => void> = [];

  constructor(private readonly file: string, private readonly now: () => number = Date.now) {
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        this.apply(JSON.parse(line) as BoardEvent);
      } catch {}
    }
  }

  onChange(listener: (event: BoardEvent) => void) {
    this.listeners.push(listener);
  }

  startThread(name: string, request: string, cwd: string): Thread {
    const id = this.newId("t");
    this.record({ type: "thread.started", id, name: this.freeName(name), request, cwd, at: this.now() });
    return this.thread(id);
  }

  setSession(threadId: string, sessionId: string) {
    if (this.thread(threadId).sessionId === sessionId) return;
    this.record({ type: "thread.session", id: threadId, sessionId, at: this.now() });
  }

  told(threadId: string, words: string) {
    this.thread(threadId);
    this.record({ type: "thread.told", id: threadId, words, at: this.now() });
  }

  stop(threadId: string) {
    this.thread(threadId);
    this.record({ type: "thread.stopped", id: threadId, at: this.now() });
  }

  add(threadId: string, kind: ItemKind, text: string): Item {
    this.thread(threadId);
    const item: Item = { id: this.newId("i"), threadId, kind, text, at: this.now() };
    this.record({ type: "item.added", item, at: item.at });
    return this.item(item.id);
  }

  heard(itemIds: string[]) {
    for (const id of itemIds) {
      const item = this.items.get(id);
      if (item && !item.heardAt) this.record({ type: "item.heard", id, at: this.now() });
    }
  }

  answer(itemId: string, words: string): Item {
    const item = this.item(itemId);
    if (item.kind !== "question") throw new BoardError("That is not a question.");
    if (item.answeredAt) throw new BoardError("That question already has its answer.");
    if (!item.heardAt) throw new BoardError("The user has not heard that question yet.");
    if (!words.trim()) throw new BoardError("An answer needs the user's own words.");
    this.record({ type: "item.answered", id: itemId, answer: words, at: this.now() });
    return this.item(itemId);
  }

  thread(id: string): Thread {
    const thread = this.threads.get(id);
    if (!thread) throw new BoardError(`There is no thread ${id}.`);
    return thread;
  }

  item(id: string): Item {
    const item = this.items.get(id);
    if (!item) throw new BoardError(`There is no item ${id}.`);
    return item;
  }

  find(nameOrId: string): Thread | undefined {
    if (this.threads.has(nameOrId)) return this.threads.get(nameOrId);
    const wanted = nameOrId.trim().toLowerCase();
    const all = [...this.threads.values()].reverse();
    return all.find((t) => t.name.toLowerCase() === wanted) ?? all.find((t) => t.name.toLowerCase().includes(wanted) || wanted.includes(t.name.toLowerCase()));
  }

  openQuestion(threadId: string): Item | undefined {
    return this.itemsOf(threadId).find((i) => i.kind === "question" && !i.answeredAt);
  }

  itemsOf(threadId: string): Item[] {
    return [...this.items.values()].filter((i) => i.threadId === threadId);
  }

  unheard(): Item[] {
    const waiting = [...this.items.values()].filter((i) => !i.heardAt && !i.answeredAt && this.thread(i.threadId).state !== "stopped");
    const rank = (i: Item) => (i.kind === "question" ? 0 : i.kind === "failure" ? 1 : 2);
    return waiting.sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  }

  latest(threadId: string): Item | undefined {
    return this.itemsOf(threadId).at(-1);
  }

  recent(sinceMs = 12 * 60 * 60 * 1000): Thread[] {
    const cutoff = this.now() - sinceMs;
    const order: ThreadState[] = ["needs_you", "failed", "working", "done", "stopped"];
    return [...this.threads.values()]
      .filter((t) => t.updatedAt >= cutoff || t.state === "needs_you" || t.state === "working" || this.itemsOf(t.id).some((i) => !i.heardAt && !i.answeredAt && t.state !== "stopped"))
      .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
  }

  describe(thread: Thread): string {
    const question = this.openQuestion(thread.id);
    const last = this.latest(thread.id);
    if (question) return `"${thread.name}" is ${STATE_WORDS.needs_you}: ${question.text}${question.heardAt ? "" : " (not heard yet)"}`;
    if (thread.state === "working") return `"${thread.name}" is working on: ${thread.request}`;
    if (last && thread.state !== "stopped") return `"${thread.name}" ${thread.state}${last.heardAt ? "" : " (not heard yet)"}: ${last.text}`;
    return `"${thread.name}" is ${STATE_WORDS[thread.state]}.`;
  }

  digest(): string {
    const threads = this.recent();
    if (!threads.length) return "The board is empty: nothing is running and nothing is waiting.";
    return threads.map((t) => this.describe(t)).join("\n");
  }

  counts() {
    const threads = [...this.threads.values()];
    return {
      working: threads.filter((t) => t.state === "working").length,
      needsYou: threads.filter((t) => t.state === "needs_you").length,
      unheard: this.unheard().length,
    };
  }

  private freeName(name: string): string {
    const base = name.trim() || "untitled";
    const live = new Set([...this.threads.values()].filter((t) => t.state === "working" || t.state === "needs_you").map((t) => t.name.toLowerCase()));
    if (!live.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) if (!live.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
  }

  private newId(prefix: string): string {
    for (;;) {
      const id = `${prefix}_${this.now().toString(36)}${randomBytes(4).toString("hex")}`;
      if (!this.threads.has(id) && !this.items.has(id)) return id;
    }
  }

  private record(event: BoardEvent) {
    appendFileSync(this.file, JSON.stringify(event) + "\n", { mode: 0o600 });
    this.apply(event);
    for (const listener of this.listeners) listener(event);
  }

  private apply(event: BoardEvent) {
    switch (event.type) {
      case "thread.started":
        this.threads.set(event.id, { id: event.id, name: event.name, request: event.request, cwd: event.cwd, state: "working", createdAt: event.at, updatedAt: event.at });
        return;
      case "thread.session":
        this.touch(event.id, event.at).sessionId = event.sessionId;
        return;
      case "thread.told":
        this.touch(event.id, event.at).state = "working";
        return;
      case "thread.stopped":
        this.touch(event.id, event.at).state = "stopped";
        return;
      case "item.added":
        this.items.set(event.item.id, { ...event.item });
        this.touch(event.item.threadId, event.at).state = AFTER_ITEM[event.item.kind];
        return;
      case "item.heard":
        this.item(event.id).heardAt = event.at;
        return;
      case "item.answered": {
        const item = this.item(event.id);
        item.answer = event.answer;
        item.answeredAt = event.at;
        this.touch(item.threadId, event.at).state = "working";
        return;
      }
    }
  }

  private touch(threadId: string, at: number): Thread {
    const thread = this.thread(threadId);
    thread.updatedAt = at;
    return thread;
  }
}
