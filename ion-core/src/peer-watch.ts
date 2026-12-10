import { sameHandle, type Audience, type Board, type BoardEvent } from "./board.js";
import type { PeerEvent, WatchOptions, WatchTopic } from "./peers.js";

type PresenceId = { id: string };

const RING = 500;

const topicOf = (e: PeerEvent): WatchTopic | undefined =>
  e.type === "item.answered" || e.type === "item.escalated"
    ? "answers"
    : e.type === "thread.told"
      ? "tells"
      : e.type === "thread.ready"
        ? "ready"
        : e.type === "item.added" && e.for === "agents"
          ? "questions"
          : undefined;

export const matchesWatch = (e: PeerEvent, opts: WatchOptions, me?: string) => {
  if (opts.thread && e.thread !== opts.thread) return false;
  if (opts.only?.length) {
    const topic = topicOf(e);
    if (topic === undefined || !opts.only.includes(topic)) return false;
  }
  if (e.type === "thread.ready" && e.by && e.by !== "any" && me && !sameHandle(e.by, me)) return false;
  return true;
};

function toPeer(board: Board, event: BoardEvent, cursor: string): PeerEvent | undefined {
  if (event.type === "item.added") {
    const item = event.item;
    const t = board.thread(item.threadId);
    return { cursor, type: "item.added", thread: item.threadId, threadName: t.name, by: t.by, item: item.id, text: item.text, for: item.for, at: event.at };
  }
  if (event.type === "item.answered") {
    const item = board.item(event.id);
    const t = board.thread(item.threadId);
    return { cursor, type: "item.answered", thread: item.threadId, threadName: t.name, by: event.by, item: event.id, text: event.answer, for: item.for as Audience | undefined, at: event.at };
  }
  if (event.type === "item.escalated") {
    const item = board.item(event.id);
    const t = board.thread(item.threadId);
    return { cursor, type: "item.escalated", thread: item.threadId, threadName: t.name, item: event.id, text: item.text, for: "user", at: event.at };
  }
  if (event.type === "thread.told") {
    const t = board.thread(event.id);
    return { cursor, type: "thread.told", thread: event.id, threadName: t.name, by: t.by, text: event.words, at: event.at };
  }
  if (event.type === "thread.started" && event.assignee && event.assignee !== "ion") {
    return { cursor, type: "thread.ready", thread: event.id, threadName: event.name, by: event.assignee, text: event.request, at: event.at };
  }
  if (event.type === "thread.released") {
    const t = board.thread(event.id);
    return { cursor, type: "thread.ready", thread: event.id, threadName: t.name, by: t.assignee, text: t.request, at: event.at };
  }
}

export function openAgentQuestions(board: Board, threadId: string) {
  return board.thread(threadId).state === "stopped"
    ? 0
    : board.itemsOf(threadId).filter((i) => i.kind === "question" && i.for === "agents" && !i.answeredAt).length;
}

export const SEEN_MS = 120_000;

export function peerWatch(board: Board, onEvent?: (e: PeerEvent) => void) {
  let seq = 0;
  const ring: PeerEvent[] = [];
  const waiters = new Set<(e: PeerEvent) => void>();
  const presence = new Map<string, { lastSeen: number; watching: number }>();
  board.onChange((event) => {
    const peer = toPeer(board, event, String(++seq));
    if (!peer) return;
    ring.push(peer);
    if (ring.length > RING) ring.shift();
    for (const wait of waiters) wait(peer);
    onEvent?.(peer);
  });
  const touch = (me: PresenceId, delta: number) => {
    const key = me.id.toLowerCase();
    const cur = presence.get(key) ?? { lastSeen: 0, watching: 0 };
    presence.set(key, { lastSeen: Date.now(), watching: Math.max(0, cur.watching + delta) });
  };
  const after = (cursor: string) => ring.filter((e) => Number(e.cursor) > Number(cursor || "0"));
  return {
    isWatching(peerId: string) {
      const want = peerId.toLowerCase();
      const handle = want.split("/")[0]!;
      for (const [id, p] of presence) {
        if (p.watching <= 0 && Date.now() - p.lastSeen > SEEN_MS) continue;
        if (id === want || id === handle || id.startsWith(`${handle}/`) || want.startsWith(`${id}/`)) return true;
      }
      return false;
    },
    watch(me: PresenceId, opts: WatchOptions = {}): Promise<{ cursor: string; events: PeerEvent[] }> {
      const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 25_000, 0), 30_000);
      const since = opts.after ?? "0";
      touch(me, 1);
      const ready = () => after(since).filter((e) => matchesWatch(e, opts, me.id));
      const hit = ready();
      if (hit.length) {
        touch(me, -1);
        return Promise.resolve({ cursor: hit.at(-1)!.cursor, events: hit });
      }
      return new Promise((resolve) => {
        const done = (events: PeerEvent[]) => {
          clearTimeout(timer);
          waiters.delete(onEvent);
          touch(me, -1);
          resolve({ cursor: events.at(-1)?.cursor ?? since, events });
        };
        const timer = setTimeout(() => done([]), timeoutMs);
        const onEvent = (e: PeerEvent) => {
          if (!matchesWatch(e, opts, me.id)) return;
          done(ready());
        };
        waiters.add(onEvent);
      });
    },
  };
}

export type PeerWatch = ReturnType<typeof peerWatch>;
