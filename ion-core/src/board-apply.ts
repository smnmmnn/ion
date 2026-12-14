import { BoardError, same, sameHandle, type BoardEvent, type Item, type ItemKind, type Thread, type ThreadState } from "./board.js";

export const waiting = (i: Item) => i.for !== "agents" && !i.heardAt && !i.answeredAt;
export const AFTER: Record<ItemKind, ThreadState> = { question: "needs_you", result: "done", failure: "failed" };
export const live = (s: ThreadState) => s === "working" || s === "needs_you" || s === "ready";

const work = (thread: Thread, at: number) => {
  if (thread.state !== "working") Object.assign(thread, { state: "working", workingSince: at, step: undefined });
};

export function claimable(thread: Thread, by: string) {
  if (thread.state !== "ready") throw new BoardError("That thread isn't ready to claim.");
  if (thread.assignee && thread.assignee !== "any" && !sameHandle(thread.assignee, by)) {
    throw new BoardError(`That thread is for ${thread.assignee}, not ${by}.`);
  }
}

export function releaseable(thread: Thread, by: string) {
  if (thread.state !== "working" || !thread.assignee) throw new BoardError("That thread isn't a claimed task.");
  if (!same(thread.by, by)) throw new BoardError("Only the agent that claimed it can release it.");
}

export function answerable(getThread: (id: string) => Thread, getItem: (id: string) => Item, itemId: string, words: string, by?: string) {
  const item = getItem(itemId);
  if (item.kind !== "question") throw new BoardError("That is not a question.");
  if (!words.trim()) throw new BoardError("An answer needs words.");
  if (item.for === "agents") {
    if (!by && item.answeredAt && !item.answeredBy) throw new BoardError("The user already answered that question.");
    if (!by) return;
    if (same(by, getThread(item.threadId).by)) throw new BoardError("An agent can't answer its own question.");
    if (item.answeredAt) throw new BoardError("That question already has its answer.");
    return;
  }
  if (by) throw new BoardError("That question is for the user, and only the user answers it.");
  if (item.answeredAt) throw new BoardError("That question already has its answer.");
  if (!item.heardAt) throw new BoardError("The user has not heard that question yet.");
}

export function applyEvent(
  threads: Map<string, Thread>,
  items: Map<string, Item>,
  event: BoardEvent,
  touch: (threadId: string, at: number) => Thread,
  checkAnswer: (itemId: string, words: string, by?: string) => void,
) {
  switch (event.type) {
    case "thread.started": {
      const ready = Boolean(event.assignee && event.assignee !== "ion");
      threads.set(event.id, {
        id: event.id, name: event.name, request: event.request, cwd: event.cwd,
        state: ready ? "ready" : "working", createdAt: event.at, updatedAt: event.at, ...(!ready && { workingSince: event.at }),
        ...(event.by && { by: event.by }), ...(event.assignee && { assignee: event.assignee }), ...(event.model && { model: event.model }), ...(event.open && { open: event.open }), ...(event.topic && { topic: event.topic }),
      });
      return;
    }
    case "thread.session":
      touch(event.id, event.at).sessionId = event.sessionId;
      return;
    case "thread.told": {
      const thread = touch(event.id, event.at);
      work(thread, event.at);
      thread.lastTold = { words: event.words, at: event.at };
      return;
    }
    case "thread.step":
      threads.get(event.id)!.step = { text: event.text, at: event.at };
      return;
    case "thread.stopped":
      touch(event.id, event.at).state = "stopped";
      return;
    case "thread.claimed": {
      const thread = touch(event.id, event.at);
      work(thread, event.at);
      thread.by = event.by;
      return;
    }
    case "thread.released": {
      const thread = touch(event.id, event.at);
      thread.state = "ready";
      delete thread.by;
      return;
    }
    case "item.added": {
      items.set(event.item.id, { ...event.item });
      if (event.item.for !== "agents") touch(event.item.threadId, event.at).state = AFTER[event.item.kind];
      else touch(event.item.threadId, event.at);
      return;
    }
    case "item.heard":
      items.get(event.id)!.heardAt = event.at;
      return;
    case "item.answered": {
      const item = items.get(event.id)!;
      if (event.by) checkAnswer(event.id, event.answer, event.by);
      else if (item.answeredBy && item.answer !== undefined && item.answeredAt !== undefined) {
        item.superseded = { answer: item.answer, by: item.answeredBy, at: item.answeredAt };
      }
      Object.assign(item, { answer: event.answer, answeredAt: event.at, answeredBy: event.by });
      touch(item.threadId, event.at);
      if (item.for !== "agents") work(threads.get(item.threadId)!, event.at);
      return;
    }
    case "item.escalated": {
      const item = items.get(event.id)!;
      Object.assign(item, { for: "user", escalatedAt: event.at, heardAt: undefined, answer: undefined, answeredAt: undefined, answeredBy: undefined, superseded: undefined });
      touch(item.threadId, event.at).state = "needs_you";
    }
  }
}
