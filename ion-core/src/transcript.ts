import { readFileSync } from "node:fs";
import type { Turn } from "../eval/types.js";

/** One line of core.log.jsonl or a session file. */
export type LogEvent = { t: string; event: string; [k: string]: unknown };

export function readEvents(file: string): LogEvent[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as LogEvent];
      } catch {
        return []; // a line cut off by a crash
      }
    });
}

/**
 * The conversation as turns: each user utterance or delivered notice, followed by what Ion
 * said and which tools it called. Used by eval:extract and the post-conversation retro.
 */
export function turnsFromEvents(events: LogEvent[]): Turn[] {
  const queuedText = new Map<string, string>();
  const turns: Turn[] = [];
  let current: Turn | undefined;

  for (const e of events) {
    switch (e.event) {
      case "notice.queued":
        queuedText.set(String(e.id), String(e.text));
        break;
      case "notice.delivered": {
        const text = String(e.text ?? queuedText.get(String(e.id)) ?? "");
        if (!text) break;
        current = { input: { kind: "notice", text }, output: [] };
        turns.push(current);
        break;
      }
      case "said.user": {
        const text = String(e.text ?? "").trim();
        if (!text) break;
        current = { input: { kind: "user", text }, output: [] };
        turns.push(current);
        break;
      }
      case "said.assistant":
        current?.output.push({ type: "say", text: String(e.text), ...(e.status ? { status: String(e.status) } : {}) });
        break;
      case "tool.call":
        current?.output.push({ type: "tool", name: String(e.name), args: String(e.args ?? "{}") });
        break;
      case "tool.result": {
        const pending = current?.output.find((o) => o.type === "tool" && o.name === e.name && o.result === undefined);
        if (pending && pending.type === "tool") pending.result = e.output;
        break;
      }
    }
  }
  return turns;
}
