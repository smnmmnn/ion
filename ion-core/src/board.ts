import { describe as formatDescribe, digest as formatDigest, title } from "./format.js";

export type ThreadState = "working" | "needs_you" | "done" | "failed" | "stopped";
export type ItemKind = "question" | "result" | "failure";
export type Audience = "user" | "agents";

export interface Thread {
  id: string; name: string; request: string; cwd: string; state: ThreadState; sessionId?: string; by?: string;
  lastTold?: { words: string; at: number }; createdAt: number; updatedAt: number;
}

export interface Item {
  id: string; threadId: string; kind: ItemKind; text: string; at: number; for?: Audience; heardAt?: number;
  answer?: string; answeredAt?: number; answeredBy?: string; escalatedAt?: number;
  superseded?: { answer: string; by: string; at: number };
}

export type BoardEvent =
  | { type: "thread.started"; id: string; name: string; request: string; cwd: string; at: number; by?: string }
  | { type: "thread.session"; id: string; sessionId: string; at: number }
  | { type: "thread.told"; id: string; words: string; at: number }
  | { type: "thread.stopped"; id: string; at: number }
  | { type: "item.added"; item: Item; at: number }
  | { type: "item.heard"; id: string; at: number }
  | { type: "item.answered"; id: string; answer: string; at: number; by?: string }
  | { type: "item.escalated"; id: string; at: number };

export type Draft =
  | Omit<Extract<BoardEvent, { type: "thread.started" }>, "id"> & { from?: string }
  | { type: "item.added"; threadId: string; kind: ItemKind; text: string; at: number; from?: string; for?: Audience }
  | Extract<BoardEvent, { type: "thread.told" }> & { from?: string }
  | Extract<BoardEvent, { type: "item.answered" }> & { threadId: string; from?: string; for: Audience }
  | Extract<BoardEvent, { type: "item.escalated" }> & { threadId: string; from?: string }
  | Extract<BoardEvent, { type: "thread.session" | "thread.stopped" | "item.heard" }>;

export interface Ledger { load(): Promise<BoardEvent[]>; write(draft: Draft): Promise<BoardEvent>; }

export class BoardError extends Error {}

export const same = (a?: string, b?: string) => a !== undefined && a.toLowerCase() === b?.toLowerCase();
export { title };
const waiting = (i: Item) => i.for !== "agents" && !i.heardAt && !i.answeredAt;
const AFTER: Record<ItemKind, ThreadState> = { question: "needs_you", result: "done", failure: "failed" };

export class Board {
  readonly threads = new Map<string, Thread>();
  readonly items = new Map<string, Item>();
  private listeners: Array<(event: BoardEvent) => void> = [];
  private writing: Promise<unknown> = Promise.resolve();

  private constructor(private readonly ledger: Ledger, private readonly now: () => number) {}

  static async open(ledger: Ledger, now: () => number = Date.now): Promise<Board> {
    const board = new Board(ledger, now);
    for (const event of await ledger.load()) try { board.apply(event); } catch {}
    return board;
  }

  onChange(listener: (event: BoardEvent) => void) {
    this.listeners.push(listener);
  }

  async startThread(name: string, request: string, cwd: string, from?: string, by?: string): Promise<Thread> {
    const event = await this.record({ type: "thread.started", name: this.freeName(name), request, cwd, at: this.now(), from, ...(by && { by }) });
    return this.thread((event as { id: string }).id);
  }

  async setSession(threadId: string, sessionId: string) {
    if (this.thread(threadId).sessionId !== sessionId) await this.record({ type: "thread.session", id: threadId, sessionId, at: this.now() });
  }

  async told(threadId: string, words: string, from?: string) {
    this.thread(threadId);
    await this.record({ type: "thread.told", id: threadId, words, at: this.now(), from });
  }

  async stop(threadId: string) {
    this.thread(threadId);
    await this.record({ type: "thread.stopped", id: threadId, at: this.now() });
  }

  async add(threadId: string, kind: ItemKind, text: string, from?: string, audience: Audience = "user"): Promise<Item> {
    this.thread(threadId);
    const forAgents = kind === "question" && audience === "agents";
    const event = await this.record({ type: "item.added", threadId, kind, text, at: this.now(), from, ...(forAgents && { for: "agents" as const }) });
    return this.item((event as { item: Item }).item.id);
  }

  async heard(itemIds: string[]) {
    for (const id of itemIds) {
      const item = this.items.get(id);
      if (item && !item.heardAt) await this.record({ type: "item.heard", id, at: this.now() });
    }
  }

  async answer(itemId: string, words: string, from?: string, by?: string): Promise<Item> {
    this.answerable(itemId, words, by);
    const item = this.item(itemId);
    await this.record({ type: "item.answered", id: itemId, threadId: item.threadId, answer: words, at: this.now(), from, for: item.for ?? "user", ...(by && { by }) }, () => this.answerable(itemId, words, by));
    return this.item(itemId);
  }

  answerable(itemId: string, words: string, by?: string) {
    const item = this.item(itemId);
    if (item.kind !== "question") throw new BoardError("That is not a question.");
    if (!words.trim()) throw new BoardError("An answer needs words.");
    if (item.for === "agents") {
      if (!by && item.answeredAt && !item.answeredBy) throw new BoardError("The user already answered that question.");
      if (!by) return;
      if (same(by, this.thread(item.threadId).by)) throw new BoardError("An agent can't answer its own question.");
      if (item.answeredAt) throw new BoardError("That question already has its answer.");
      return;
    }
    if (by) throw new BoardError("That question is for the user, and only the user answers it.");
    if (item.answeredAt) throw new BoardError("That question already has its answer.");
    if (!item.heardAt) throw new BoardError("The user has not heard that question yet.");
  }

  async escalate(itemId: string, from?: string) {
    const item = this.item(itemId);
    if (item.kind !== "question" || item.for !== "agents") throw new BoardError("Only a question for the agents can be escalated; it is the user's already.");
    if (item.answeredAt && !item.answeredBy) throw new BoardError("The user already answered that question.");
    await this.record({ type: "item.escalated", id: itemId, threadId: item.threadId, at: this.now(), from });
    return this.item(itemId);
  }

  overdue(afterMs: number): Item[] {
    const cutoff = this.now() - afterMs;
    return [...this.items.values()].filter((i) => i.for === "agents" && !i.answeredAt && i.at <= cutoff && this.thread(i.threadId).state !== "stopped");
  }

  agentsQuestion(threadId: string): Item | undefined {
    for (const item of this.itemsOf(threadId).slice().reverse()) {
      if (item.kind === "question" && item.for === "agents" && !(item.answeredAt && !item.answeredBy)) return item;
    }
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
    if (!wanted) return undefined;
    const all = [...this.threads.values()].reverse();
    return all.find((t) => t.name.toLowerCase() === wanted) ?? all.find((t) => t.name.toLowerCase().includes(wanted) || wanted.includes(t.name.toLowerCase()));
  }

  openQuestion(threadId: string): Item | undefined {
    return this.itemsOf(threadId).find((i) => i.kind === "question" && i.for !== "agents" && !i.answeredAt);
  }

  itemsOf(threadId: string): Item[] {
    return [...this.items.values()].filter((i) => i.threadId === threadId);
  }

  unheard(): Item[] {
    const rank = (i: Item) => (i.kind === "question" ? 0 : i.kind === "failure" ? 1 : 2);
    return [...this.items.values()].filter((i) => waiting(i) && this.thread(i.threadId).state !== "stopped").sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  }

  recent(sinceMs = 12 * 60 * 60 * 1000): Thread[] {
    const cutoff = this.now() - sinceMs;
    const order: ThreadState[] = ["needs_you", "failed", "working", "done", "stopped"];
    return [...this.threads.values()]
      .filter((t) => t.updatedAt >= cutoff || t.state === "needs_you" || t.state === "working" || (t.state !== "stopped" && this.itemsOf(t.id).some(waiting)))
      .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
  }

  describe(thread: Thread) {
    return formatDescribe(this, thread);
  }

  digest() {
    return formatDigest(this);
  }

  counts() {
    const threads = [...this.threads.values()];
    return { working: threads.filter((t) => t.state === "working").length, needsYou: threads.filter((t) => t.state === "needs_you").length, unheard: this.unheard().length };
  }

  private freeName(name: string): string {
    const base = name.trim() || "untitled";
    const live = new Set([...this.threads.values()].filter((t) => t.state === "working" || t.state === "needs_you").map((t) => t.name.toLowerCase()));
    if (!live.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) if (!live.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
  }

  private record(draft: Draft, check?: () => void): Promise<BoardEvent> {
    const written = this.writing.then(async () => {
      check?.();
      const event = await this.ledger.write(draft);
      this.apply(event);
      for (const listener of this.listeners) listener(event);
      return event;
    });
    this.writing = written.catch(() => undefined);
    return written;
  }

  private apply(event: BoardEvent) {
    switch (event.type) {
      case "thread.started":
        this.threads.set(event.id, { id: event.id, name: event.name, request: event.request, cwd: event.cwd, state: "working", createdAt: event.at, updatedAt: event.at, ...(event.by && { by: event.by }) });
        return;
      case "thread.session":
        this.touch(event.id, event.at).sessionId = event.sessionId;
        return;
      case "thread.told":
        Object.assign(this.touch(event.id, event.at), { state: "working", lastTold: { words: event.words, at: event.at } });
        return;
      case "thread.stopped":
        this.touch(event.id, event.at).state = "stopped";
        return;
      case "item.added": {
        this.items.set(event.item.id, { ...event.item });
        if (event.item.for !== "agents") this.touch(event.item.threadId, event.at).state = AFTER[event.item.kind];
        else this.touch(event.item.threadId, event.at);
        return;
      }
      case "item.heard":
        this.item(event.id).heardAt = event.at;
        return;
      case "item.answered": {
        const item = this.item(event.id);
        if (event.by) this.answerable(event.id, event.answer, event.by);
        else if (item.answeredBy && item.answer !== undefined && item.answeredAt !== undefined) {
          item.superseded = { answer: item.answer, by: item.answeredBy, at: item.answeredAt };
        }
        Object.assign(item, { answer: event.answer, answeredAt: event.at, answeredBy: event.by });
        this.touch(item.threadId, event.at);
        if (item.for !== "agents") this.thread(item.threadId).state = "working";
        return;
      }
      case "item.escalated": {
        const item = this.item(event.id);
        Object.assign(item, { for: "user", escalatedAt: event.at, heardAt: undefined, answer: undefined, answeredAt: undefined, answeredBy: undefined, superseded: undefined });
        this.touch(item.threadId, event.at).state = "needs_you";
      }
    }
  }

  private touch(threadId: string, at: number): Thread {
    return Object.assign(this.thread(threadId), { updatedAt: at });
  }
}
