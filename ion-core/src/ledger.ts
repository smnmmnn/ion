import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import type { Board as VercelBoard, MessageView } from "@vercel/board";
import type { BoardEvent, Draft, Item, ItemKind, Ledger, ThreadState } from "./board.js";
import { taskMirror, type TaskMirror } from "./tasks.js";

export function fileLedger(file: string): Ledger {
  const seen = new Set<string>();
  const newId = (prefix: string) => {
    for (;;) {
      const id = `${prefix}_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
      if (!seen.has(id)) return id;
    }
  };
  const note = (event: BoardEvent) => {
    if (event.type === "thread.started") seen.add(event.id);
    if (event.type === "item.added") seen.add(event.item.id);
    return event;
  };
  return {
    async load() {
      mkdirSync(dirname(file), { recursive: true });
      if (!existsSync(file)) return [];
      const events: BoardEvent[] = [];
      for (const line of readFileSync(file, "utf8").split("\n")) {
        try {
          if (line.trim()) events.push(note(JSON.parse(line) as BoardEvent));
        } catch {}
      }
      return events;
    },
    async write(draft) {
      const { from: _from, ...rest } = draft as Draft & { from?: string };
      let event: BoardEvent;
      if (rest.type === "thread.started") event = { ...rest, id: newId("t") };
      else if (rest.type === "item.added") event = { type: "item.added", at: rest.at, item: { id: newId("i"), threadId: rest.threadId, kind: rest.kind, text: rest.text, at: rest.at, ...(rest.for && { for: rest.for }) } };
      else if (rest.type === "item.answered") event = { type: "item.answered", id: rest.id, answer: rest.answer, at: rest.at, ...(rest.by && { by: rest.by }) };
      else if (rest.type === "item.escalated") event = { type: "item.escalated", id: rest.id, at: rest.at };
      else event = rest;
      appendFileSync(file, JSON.stringify(event) + "\n", { mode: 0o600 });
      return note(event);
    },
  };
}

export type Team = Pick<VercelBoard, "post" | "reply" | "label" | "threads" | "thread" | "events" | "tasks" | "channels">;

export const CHANNEL = "ion";
export const inside = (channel?: string) => channel === CHANNEL || Boolean(channel?.startsWith(`${CHANNEL}/`));
export const topicName = (topic?: string) => (topic ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || undefined;
export const channelFor = (topic?: string) => (topicName(topic) ? `${CHANNEL}/${topicName(topic)}` : CHANNEL);
export const topicOf = (channel?: string) => (channel?.startsWith(`${CHANNEL}/`) ? channel.slice(CHANNEL.length + 1) : undefined);
export async function channelsOf(team: Pick<VercelBoard, "channels">): Promise<string[]> {
  const found = new Set([CHANNEL]);
  let after: string | undefined;
  do {
    const page = await team.channels({ limit: 500, ...(after && { after }) });
    for (const c of page.channels) if (inside(c.path)) found.add(c.path);
    after = page.next ?? undefined;
  } while (after);
  return [...found];
}
export const PROFILE = "ion";
const MAX_TEXT = 9800;
const STATE_AFTER: Record<ItemKind, ThreadState> = { question: "needs_you", result: "done", failure: "failed" };
const fit = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n(cut here: the rest is in the host's session)` : text);
const time = (message: MessageView) => Date.parse(message.createdAt);
export const isKind = (kind: string | undefined): kind is ItemKind => kind === "question" || kind === "result" || kind === "failure";
export const agentOf = (message: MessageView): string | undefined => {
  const profile = message.by.profile ?? /^board:client:(.+)$/.exec(message.by.actor)?.[1];
  return profile?.toLowerCase() === PROFILE ? PROFILE : profile;
};
const same = (a?: string, b?: string) => a !== undefined && a.toLowerCase() === b?.toLowerCase();
const asTask = (assignee?: string) => Boolean(assignee && assignee !== "ion");

export function vercelLedger(team: Team, tasks: TaskMirror = taskMirror(team)): Ledger {
  const state = (threadId: string, value: ThreadState) => team.label(threadId, { set: { state: value } });
  const channels = new Map<string, string>();
  const names = new Map<string, string>();
  const unclaimed = new Set<string>();
  const settle = async (threadId: string, kind: ItemKind, text: string) => {
    const held = claims.get(threadId);
    const reason = text.length > 990 ? `${text.slice(0, 990)}…` : text;
    if (held) {
      claims.delete(threadId);
      const task = team.tasks.held(threadId, held);
      await (kind === "result" ? task.complete(reason) : task.fail(reason)).catch(() => undefined);
    } else if (unclaimed.delete(threadId)) await team.tasks.cancel(threadId, reason).catch(() => undefined);
  };
  const claims = new Map<string, { epoch: number; token: string }>();
  return {
    async load() {
      const events: BoardEvent[] = [];
      const roots: MessageView[] = [];
      for (const channel of await channelsOf(team)) {
        for (let page = await team.threads({ channel, limit: 500 }); ; page = await team.threads({ channel, limit: 500, before: page.older! })) {
          roots.push(...page.threads.map((t) => t.message));
          if (!page.older) break;
        }
      }
      roots.sort((a, b) => time(a) - time(b));
      for (const root of roots) {
        const labels = root.labels ?? {};
        if (!labels.name) continue;
        channels.set(root.id, root.channel);
        names.set(root.id, labels.name);
        if (!labels.by && !asTask(labels.assignee)) tasks.own(root.id, labels.run);
        events.push({
          type: "thread.started",
          id: root.id,
          name: labels.name,
          request: root.text,
          cwd: labels.cwd ?? "",
          at: time(root),
          ...(labels.by && !asTask(labels.assignee) && { by: labels.by }),
          ...(labels.assignee && { assignee: labels.assignee }),
          ...(labels.model && { model: labels.model }),
          ...(labels.open && { open: labels.open }),
          ...(topicOf(root.channel) && { topic: topicOf(root.channel) }),
        });
        if (asTask(labels.assignee) && root.task?.state === "ready") unclaimed.add(root.id);
        if (asTask(labels.assignee) && labels.by && (root.task?.state === "claimed" || labels.state === "working")) {
          events.push({ type: "thread.claimed", id: root.id, by: labels.by, at: time(root) });
        }
        if (labels.session) events.push({ type: "thread.session", id: root.id, sessionId: labels.session, at: time(root) });
        const { replies } = await team.thread(root.id, { limit: 500 });
        const heard: BoardEvent[] = [];
        for (const reply of replies) {
          const tags = reply.labels ?? {};
          const author = agentOf(reply);
          if (isKind(tags.kind) && (author === PROFILE || same(author, labels.by))) {
            const item: Item = { id: reply.id, threadId: root.id, kind: tags.kind, text: reply.text, at: time(reply), ...(tags.kind === "question" && tags.for === "agents" && { for: "agents" as const }) };
            events.push({ type: "item.added", item, at: item.at });
            if (tags.heard) heard.push({ type: "item.heard", id: reply.id, at: item.at });
          } else if (tags.kind === "step") {
            events.push({ type: "thread.step", id: root.id, text: reply.text, at: time(reply) });
          } else if (tags.kind === "told") {
            events.push({ type: "thread.told", id: root.id, words: reply.text, at: time(reply) });
          } else if (tags.kind === "answer" && tags.to) {
            const by = tags.by && tags.by !== "user" ? tags.by : author && author !== PROFILE ? author : undefined;
            events.push({ type: "item.answered", id: tags.to, answer: reply.text, at: time(reply), ...(by && { by }) });
          } else if (tags.kind === "escalate" && tags.to) {
            events.push({ type: "item.escalated", id: tags.to, at: time(reply) });
          }
        }
        events.push(...heard);
        if (labels.state === "stopped") events.push({ type: "thread.stopped", id: root.id, at: time(replies.at(-1) ?? root) });
      }
      return events;
    },
    async write(draft) {
      switch (draft.type) {
        case "thread.started": {
          const ready = asTask(draft.assignee);
          const labels = {
            name: draft.name,
            cwd: draft.cwd,
            ...(draft.by && { by: draft.by }),
            ...(draft.assignee && { assignee: draft.assignee }),
            ...(draft.model && { model: draft.model }),
            ...(draft.open && { open: draft.open }),
            ...(!ready && { state: "working" }),
          };
          const { from, ...rest } = draft;
          const channel = channelFor(draft.topic);
          if (ready) {
            if (from) {
              await team.label(from, { set: labels });
              await team.tasks.create({ re: from });
              unclaimed.add(from);
              return { ...rest, id: from };
            }
            const { task } = await team.tasks.create(channel, { text: fit(draft.request), labels });
            unclaimed.add(task.id);
            return { ...rest, id: task.id };
          }
          let id = from;
          if (from) await team.label(from, { set: labels });
          if (!draft.by) {
            if (from) await team.tasks.create({ re: from }).catch(() => undefined);
            else id = (await team.tasks.create(channel, { text: fit(draft.request), labels })).task.id;
          } else id ??= (await team.post(channel, { text: fit(draft.request), labels })).id;
          if (!id) throw new Error("The thread could not be written.");
          channels.set(id, channel);
          names.set(id, draft.name);
          if (!draft.by) {
            tasks.own(id);
            await tasks.started(id);
          }
          return { ...rest, id };
        }
        case "thread.session":
          await team.label(draft.id, { set: { session: draft.sessionId } });
          return draft;
        case "thread.told": {
          const { from, ...rest } = draft;
          if (from) await team.label(from, { set: { kind: "told" } });
          else await team.reply(draft.id, { text: fit(draft.words), labels: { kind: "told" } });
          await state(draft.id, "working");
          if (tasks.isOwn(draft.id)) await tasks.working(draft.id, channels.get(draft.id) ?? CHANNEL, `Follow-up on "${names.get(draft.id) ?? "a thread"}": ${draft.words}`);
          return rest;
        }
        case "thread.step":
          await team.reply(draft.id, { text: fit(draft.text), labels: { kind: "step" } });
          return draft;
        case "thread.stopped":
          await state(draft.id, "stopped");
          if (tasks.isOwn(draft.id)) await tasks.stopped(draft.id);
          else {
            claims.delete(draft.id);
            unclaimed.delete(draft.id);
            await team.tasks.cancel(draft.id, "Stopped.").catch(() => undefined);
          }
          return draft;
        case "thread.claimed": {
          const held = await team.tasks.claim(draft.id);
          unclaimed.delete(draft.id);
          claims.set(draft.id, { epoch: held.epoch, token: held.token });
          await team.label(draft.id, { set: { by: draft.by, state: "working" } });
          return draft;
        }
        case "thread.released": {
          const held = claims.get(draft.id);
          if (held) await team.tasks.held(draft.id, held).release();
          claims.delete(draft.id);
          unclaimed.add(draft.id);
          await team.label(draft.id, { set: { state: "ready" }, unset: ["by"] });
          return draft;
        }
        case "item.added": {
          const labels = { kind: draft.kind, ...(draft.for && { for: draft.for }) };
          const id = draft.from ?? (await team.reply(draft.threadId, { text: fit(draft.text), labels })).id;
          if (draft.from) await team.label(draft.from, { set: labels });
          if (!draft.for) await state(draft.threadId, STATE_AFTER[draft.kind]);
          if (!draft.for && tasks.isOwn(draft.threadId)) {
            if (draft.kind === "question") await tasks.question(draft.threadId, draft.text);
            else await tasks.finished(draft.threadId, draft.kind, draft.text);
          } else if (!draft.for && draft.kind !== "question") await settle(draft.threadId, draft.kind, draft.text);
          return { type: "item.added", at: draft.at, item: { id, threadId: draft.threadId, kind: draft.kind, text: draft.text, at: draft.at, ...(draft.for && { for: draft.for }) } };
        }
        case "item.heard":
          await team.label(draft.id, { set: { heard: "yes" } });
          return draft;
        case "item.answered": {
          const labels = { kind: "answer", to: draft.id, ...(draft.by && { by: draft.by }) };
          if (draft.from) await team.label(draft.from, { set: labels });
          else await team.reply(draft.threadId, { text: fit(draft.answer), labels });
          await team.label(draft.id, { set: { answered: draft.by ?? "user" } });
          if (draft.for === "user") await state(draft.threadId, "working");
          if (draft.for === "user" && tasks.isOwn(draft.threadId)) await tasks.answered(draft.threadId);
          return { type: "item.answered", id: draft.id, answer: draft.answer, at: draft.at, ...(draft.by && { by: draft.by }) };
        }
        case "item.escalated": {
          const labels = { kind: "escalate", to: draft.id };
          if (draft.from) await team.label(draft.from, { set: labels });
          else await team.reply(draft.threadId, { text: "Nobody answered this in time, so it goes to the user.", labels });
          await team.label(draft.id, { set: { escalated: "yes" } });
          await state(draft.threadId, "needs_you");
          if (tasks.isOwn(draft.threadId)) await tasks.question(draft.threadId, "A question the agents handed to the user.");
          return { type: "item.escalated", id: draft.id, at: draft.at };
        }
      }
    },
  };
}
