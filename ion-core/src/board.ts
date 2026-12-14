import { answerable as checkAnswer, applyEvent, claimable as checkClaim, live, releaseable as checkRelease, waiting } from "./board-apply.js";
import { describe as formatDescribe, digest as formatDigest, sameHandle, title } from "./format.js";

export type ThreadState = "ready" | "working" | "needs_you" | "done" | "failed" | "stopped";
export type ItemKind = "question" | "result" | "failure";
export type Audience = "user" | "agents";

export interface Thread {
  id: string; name: string; request: string; cwd: string; state: ThreadState; sessionId?: string; by?: string;
  assignee?: string; model?: string; open?: string; topic?: string; lastTold?: { words: string; at: number }; step?: { text: string; at: number }; workingSince?: number; createdAt: number; updatedAt: number;
}

export interface Item {
  id: string; threadId: string; kind: ItemKind; text: string; at: number; for?: Audience; heardAt?: number;
  answer?: string; answeredAt?: number; answeredBy?: string; escalatedAt?: number;
  superseded?: { answer: string; by: string; at: number };
}

export type BoardEvent =
  | { type: "thread.started"; id: string; name: string; request: string; cwd: string; at: number; by?: string; assignee?: string; model?: string; open?: string; topic?: string }
  | { type: "thread.session"; id: string; sessionId: string; at: number }
  | { type: "thread.told"; id: string; words: string; at: number }
  | { type: "thread.step"; id: string; text: string; at: number }
  | { type: "thread.stopped"; id: string; at: number }
  | { type: "thread.claimed"; id: string; by: string; at: number }
  | { type: "thread.released"; id: string; at: number }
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
  | Extract<BoardEvent, { type: "thread.session" | "thread.step" | "thread.stopped" | "thread.claimed" | "thread.released" | "item.heard" }>;

export interface Ledger { load(): Promise<BoardEvent[]>; write(draft: Draft): Promise<BoardEvent>; }

export class BoardError extends Error {}

export const STEP_LOG_MS = 60_000;

export const same = (a?: string, b?: string) => a !== undefined && a.toLowerCase() === b?.toLowerCase();
export { sameHandle, title };

export class Board {
  readonly threads = new Map<string, Thread>();
  readonly items = new Map<string, Item>();
  private listeners: Array<(event: BoardEvent) => void> = [];
  private writing: Promise<unknown> = Promise.resolve();
  private stepLogged = new Map<string, number>();

  private constructor(private readonly ledger: Ledger, readonly now: () => number) {}

  static async open(ledger: Ledger, now: () => number = Date.now): Promise<Board> {
    const board = new Board(ledger, now);
    for (const event of await ledger.load()) try { board.apply(event); } catch {}
    return board;
  }

  onChange(listener: (event: BoardEvent) => void) {
    this.listeners.push(listener);
  }

  async startThread(name: string, request: string, cwd: string, from?: string, by?: string, extra?: { assignee?: string; model?: string; open?: string; topic?: string }): Promise<Thread> {
    const assignee = extra?.assignee?.trim() || undefined;
    const event = await this.record({
      type: "thread.started", name: this.freeName(name), request, cwd, at: this.now(), from,
      ...(by && { by }), ...(assignee && { assignee }), ...(extra?.model?.trim() && { model: extra.model.trim() }), ...(extra?.open && { open: extra.open }), ...(extra?.topic && { topic: extra.topic }),
    });
    return this.thread((event as { id: string }).id);
  }

  async setSession(threadId: string, sessionId: string) {
    if (this.thread(threadId).sessionId !== sessionId) await this.record({ type: "thread.session", id: threadId, sessionId, at: this.now() });
  }

  async told(threadId: string, words: string, from?: string) {
    this.thread(threadId);
    await this.record({ type: "thread.told", id: threadId, words, at: this.now(), from });
  }

  async step(threadId: string, text: string) {
    const thread = this.thread(threadId);
    const at = this.now();
    if (thread.state !== "working" || !text.trim()) return;
    if (at - (this.stepLogged.get(threadId) ?? -Infinity) < STEP_LOG_MS) {
      thread.step = { text, at };
      return;
    }
    this.stepLogged.set(threadId, at);
    await this.record({ type: "thread.step", id: threadId, text, at });
  }

  async stop(threadId: string) {
    this.thread(threadId);
    await this.record({ type: "thread.stopped", id: threadId, at: this.now() });
  }

  async claim(threadId: string, by: string): Promise<Thread> {
    this.claimable(threadId, by);
    await this.record({ type: "thread.claimed", id: threadId, by, at: this.now() }, () => this.claimable(threadId, by));
    return this.thread(threadId);
  }

  async release(threadId: string, by: string): Promise<Thread> {
    this.releaseable(threadId, by);
    await this.record({ type: "thread.released", id: threadId, at: this.now() }, () => this.releaseable(threadId, by));
    return this.thread(threadId);
  }

  claimable(threadId: string, by: string) {
    checkClaim(this.thread(threadId), by);
  }

  releaseable(threadId: string, by: string) {
    checkRelease(this.thread(threadId), by);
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
    checkAnswer((id) => this.thread(id), (id) => this.item(id), itemId, words, by);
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

  unclaimed(afterMs: number): Thread[] {
    const cutoff = this.now() - afterMs;
    return [...this.threads.values()].filter((t) => t.state === "ready" && t.updatedAt <= cutoff);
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
    const order: ThreadState[] = ["needs_you", "failed", "ready", "working", "done", "stopped"];
    return [...this.threads.values()]
      .filter((t) => t.updatedAt >= cutoff || t.state === "needs_you" || t.state === "working" || t.state === "ready" || (t.state !== "stopped" && this.itemsOf(t.id).some(waiting)))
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
    const taken = new Set([...this.threads.values()].filter((t) => live(t.state)).map((t) => t.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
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
    applyEvent(this.threads, this.items, event, (id, at) => Object.assign(this.thread(id), { updatedAt: at }), (id, words, by) => this.answerable(id, words, by));
  }
}
