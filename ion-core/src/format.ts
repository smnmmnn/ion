import type { Board, Thread } from "./board.js";

export const headline = (text: string) => {
  const first = text.split(/(?<=[.!?])\s/)[0] ?? text;
  return first.length > 200 ? `${first.slice(0, 200)}…` : first;
};

export const handleOf = (id: string) => id.split("/")[0] ?? id;

export const sameHandle = (a?: string, b?: string) =>
  a !== undefined && b !== undefined && handleOf(a).toLowerCase() === handleOf(b).toLowerCase();

export const title = (thread: Thread) => (thread.by ? `${handleOf(thread.by)}'s "${thread.name}"` : `"${thread.name}"`);

export const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60);
  return `${h} hour${h === 1 ? "" : "s"}${m % 60 ? ` ${m % 60} minute${m % 60 === 1 ? "" : "s"}` : ""}`;
};

export function progress(now: number, thread: Thread): string {
  const parts = [
    thread.workingSince !== undefined && `working for ${ago(now - thread.workingSince)}`,
    thread.step && `last step ${ago(now - thread.step.at)} ago: ${thread.step.text}`,
  ].filter(Boolean);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

export function describe(board: Board, thread: Thread): string {
  const question = board.openQuestion(thread.id);
  const last = board.itemsOf(thread.id).filter((i) => i.for !== "agents").at(-1);
  const name = title(thread);
  if (question) return `${name} is waiting for the user's answer: ${question.text}${question.heardAt ? "" : " (not heard yet)"}`;
  if (thread.state === "ready") {
    const who = !thread.assignee || thread.assignee === "any" ? "any agent" : thread.assignee;
    return `${name} is ready for ${who}: ${thread.request}`;
  }
  if (thread.state === "working") return `${name} is working on: ${thread.request}${progress(board.now(), thread)}`;
  if (last && thread.state !== "stopped") return `${name} ${thread.state}${last.heardAt ? "" : " (not heard yet)"}: ${headline(last.text)}`;
  return `${name} is ${thread.state}.`;
}

export function digest(board: Board): string {
  const threads = board.recent();
  const channels = [...new Set([...board.threads.values()].flatMap((t) => (t.topic ? [t.topic] : [])))];
  const list = channels.length ? `\nChannels: ${channels.join(", ")}.` : "";
  return threads.length ? threads.map((t) => describe(board, t)).join("\n") + list : `The board is empty: nothing is running and nothing is waiting.${list}`;
}
