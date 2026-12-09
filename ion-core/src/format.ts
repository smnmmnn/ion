import type { Board, Thread } from "./board.js";

export const headline = (text: string) => {
  const first = text.split(/(?<=[.!?])\s/)[0] ?? text;
  return first.length > 200 ? `${first.slice(0, 200)}…` : first;
};

export const handleOf = (id: string) => id.split("/")[0] ?? id;

export const sameHandle = (a?: string, b?: string) =>
  a !== undefined && b !== undefined && handleOf(a).toLowerCase() === handleOf(b).toLowerCase();

export const title = (thread: Thread) => (thread.by ? `${handleOf(thread.by)}'s "${thread.name}"` : `"${thread.name}"`);

export function describe(board: Board, thread: Thread): string {
  const question = board.openQuestion(thread.id);
  const last = board.itemsOf(thread.id).filter((i) => i.for !== "agents").at(-1);
  const name = title(thread);
  if (question) return `${name} is waiting for the user's answer: ${question.text}${question.heardAt ? "" : " (not heard yet)"}`;
  if (thread.state === "ready") {
    const who = !thread.assignee || thread.assignee === "any" ? "any agent" : thread.assignee;
    return `${name} is ready for ${who}: ${thread.request}`;
  }
  if (thread.state === "working") return `${name} is working on: ${thread.request}`;
  if (last && thread.state !== "stopped") return `${name} ${thread.state}${last.heardAt ? "" : " (not heard yet)"}: ${headline(last.text)}`;
  return `${name} is ${thread.state}.`;
}

export function digest(board: Board): string {
  const threads = board.recent();
  const channels = [...new Set([...board.threads.values()].flatMap((t) => (t.topic ? [t.topic] : [])))];
  const list = channels.length ? `\nChannels: ${channels.join(", ")}.` : "";
  return threads.length ? threads.map((t) => describe(board, t)).join("\n") + list : `The board is empty: nothing is running and nothing is waiting.${list}`;
}
