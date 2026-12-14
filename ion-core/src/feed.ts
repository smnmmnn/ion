import { PROFILE, agentOf, inside, topicOf, type Team } from "./ledger.js";

export interface Inbound {
  messageId: string;
  threadId?: string;
  words: string;
  agent?: string;
  kind?: string;
  title?: string;
  to?: string;
  for?: string;
  assignee?: string;
  model?: string;
  open?: string;
  topic?: string;
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

export async function follow(
  team: Team,
  after: string | undefined,
  onWords: (inbound: Inbound, cursor: string) => Promise<void>,
  signal?: AbortSignal,
  onError?: (err: unknown) => void,
  retryMs = 1000,
) {
  let cursor = after;
  let delay = retryMs;
  while (!signal?.aborted) {
    try {
      for await (const event of team.events({ after: cursor }, { signal })) {
        delay = retryMs;
        const message = event.message;
        if (event.type === "message.posted" && message && inside(message.channel) && message.text.trim()) {
          const agent = agentOf(message);
          const { kind, name, title, to, for: audience, by, assignee, model, open } = message.labels ?? {};
          const peer = (by && by !== PROFILE ? by : agent) ?? undefined;
          const spoofed = Boolean(peer && (peer.toLowerCase() === "user" || peer.toLowerCase().startsWith("user/")));
          if (!spoofed && !(agent === PROFILE || name || (kind && !agent))) {
            await onWords(
              {
                messageId: message.id, threadId: message.re ?? undefined, words: message.text,
                ...(peer && { agent: peer }), ...(kind && { kind }), ...(title && { title }), ...(to && { to }),
                ...(audience && { for: audience }), ...(assignee && { assignee }), ...(model && { model }), ...(open && { open }), ...(topicOf(message.channel) && { topic: topicOf(message.channel) }),
              },
              event.cursor,
            );
          }
        }
        cursor = event.cursor;
      }
    } catch (err) {
      if (signal?.aborted) return;
      onError?.(err);
    }
    if (signal?.aborted) return;
    await pause(delay, signal);
    delay = Math.min(delay * 2, 10_000);
  }
}
