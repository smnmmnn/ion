import { createHmac, randomBytes } from "node:crypto";
import type { Board as VercelBoard, HeldTask } from "@vercel/board";

type Team = Pick<VercelBoard, "tasks" | "label">;

export const LEASE_S = 900;
const MAX_REASON = 990;
const cut = (text: string) => (text.length > MAX_REASON ? `${text.slice(0, MAX_REASON)}…` : text);

export interface TaskMirror {
  own(threadId: string, run?: string): void;
  isOwn(threadId: string): boolean;
  started(threadId: string): Promise<void>;
  working(threadId: string, channel: string, followUp: string): Promise<void>;
  question(threadId: string, text: string): Promise<void>;
  answered(threadId: string): Promise<void>;
  finished(threadId: string, kind: "result" | "failure", text: string): Promise<void>;
  stopped(threadId: string): Promise<void>;
  renew(): Promise<void>;
  close(): void;
}

export function taskMirror(team: Team, secret = randomBytes(32).toString("hex"), onError: (err: unknown) => void = () => {}): TaskMirror {
  const runs = new Map<string, string>();
  const held = new Map<string, HeldTask>();
  const owned = new Set<string>();
  const token = (taskId: string) => createHmac("sha256", secret).update(taskId).digest("base64url");
  const runOf = (threadId: string) => runs.get(threadId) ?? threadId;
  const quiet = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (err) {
      onError(err);
    }
  };
  const hold = async (threadId: string) => {
    const id = runOf(threadId);
    const known = held.get(id);
    if (known) return known;
    const claim = await team.tasks.claim(id, { token: token(id), lease: LEASE_S });
    held.set(id, claim);
    return claim;
  };
  const drop = (threadId: string) => held.delete(runOf(threadId));
  const timer = setInterval(() => void mirror.renew(), (LEASE_S * 1000) / 3);
  timer.unref();

  const mirror: TaskMirror = {
    own(threadId, run) {
      owned.add(threadId);
      if (run) runs.set(threadId, run);
    },
    isOwn: (threadId) => owned.has(threadId),
    started: (threadId) => quiet(() => hold(threadId)),
    async working(threadId, channel, followUp) {
      try {
        await hold(threadId);
        return;
      } catch {}
      await quiet(async () => {
        const { task } = await team.tasks.create(channel, { text: cut(followUp), labels: { follows: threadId } });
        runs.set(threadId, task.id);
        await team.label(threadId, { set: { run: task.id } });
        await hold(threadId);
      });
    },
    question: (threadId, text) =>
      quiet(async () => {
        const claim = await hold(threadId);
        drop(threadId);
        await claim.block(cut(text), { kind: "needs_input" });
      }),
    answered: (threadId) =>
      quiet(async () => {
        await team.tasks.unblock(runOf(threadId));
        await hold(threadId);
      }),
    finished: (threadId, kind, text) =>
      quiet(async () => {
        const claim = await hold(threadId);
        drop(threadId);
        if (kind === "result") await claim.complete(cut(text));
        else await claim.fail(cut(text));
      }),
    stopped: (threadId) =>
      quiet(async () => {
        drop(threadId);
        await team.tasks.cancel(runOf(threadId), "Stopped.");
      }),
    async renew() {
      for (const [id, claim] of [...held]) {
        try {
          await claim.renew(LEASE_S);
        } catch (err) {
          held.delete(id);
          onError(err);
        }
      }
    },
    close: () => clearInterval(timer),
  };
  return mirror;
}
