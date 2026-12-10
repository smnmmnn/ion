import { BoardError, same, type Board } from "./board.js";
import { catalog, osascript, prepare, type Osascript } from "./apps.js";
import type { PeerPrincipal } from "./peer-api.js";

const YES = /^\W*(yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|send it|delete it|please do|absolutely|confirmed?)\b/i;
const BUT = /\b(no|not|don't|dont|wait|hold|stop|cancel|but)\b/i;

export const NEEDS_YES = "This app action sends, deletes or invites, and there is no unspent yes from the user for it. Ask them with the ask tool, in plain words about this one action, then call it again. Each spoken yes covers one action.";

type Pending = { thread: string; who: string; name: string; what: string; args: Record<string, unknown> };

export function appGate(board: Board, spendYes: (thread: string) => boolean, run: Osascript = osascript) {
  const pending = new Map<string, Pending>();
  const ours = new Set<string>();

  const exec = async (name: string, args: Record<string, unknown>) => {
    const { verb, payload } = prepare(name, args);
    const out = await run(verb.script, payload);
    try {
      return JSON.parse(out) as unknown;
    } catch {
      return out;
    }
  };

  board.onChange((event) => {
    if (event.type !== "item.answered") return;
    const asked = pending.get(event.id);
    if (!asked) return;
    pending.delete(event.id);
    const yes = !event.by && YES.test(event.answer) && !BUT.test(event.answer.replace(YES, ""));
    void (async () => {
      if (!yes) return board.told(asked.thread, `The user answered "${event.answer}" to ${asked.who}'s request to ${asked.what}, so Ion did not do it.`);
      try {
        const out = await exec(asked.name, asked.args);
        await board.told(asked.thread, `The user said yes, and Ion did it: ${asked.what}. ${JSON.stringify(out)}`);
      } catch (err) {
        await board.told(asked.thread, `The user said yes, but Ion couldn't ${asked.what}: ${err instanceof Error ? err.message : String(err)}`);
      }
    })().catch(() => undefined);
  });

  return {
    approval: (itemId: string) => ours.has(itemId),
    call: async (me: PeerPrincipal, threadId: string, name: string, raw: unknown) => {
      if (name === "list" || !name) return catalog();
      const thread = board.thread(threadId);
      const ion = !thread.by;
      if (!(ion ? me.handle === "claude" : same(thread.by, me.id))) throw new BoardError(`Thread ${threadId} isn't one you host, so app actions can't be done for it.`);
      let prepared;
      try {
        prepared = prepare(name, raw);
      } catch (err) {
        throw new BoardError(err instanceof Error ? err.message : String(err));
      }
      const { verb, args } = prepared;
      const what = verb.what(args);
      if (verb.tier === "outward") {
        if (!ion) {
          const item = await board.add(threadId, "question", `${me.id} asks Ion to ${what}. Should Ion do it?`, undefined, "user");
          ours.add(item.id);
          pending.set(item.id, { thread: threadId, who: me.id, name, what, args });
          return { state: "asked", said: "Ion asked the user. End your turn with one short line; Ion tells you in this thread whether it was done." };
        }
        if (!spendYes(threadId)) throw new BoardError(NEEDS_YES);
      }
      let out;
      try {
        out = await exec(name, args);
      } catch (err) {
        throw new BoardError(err instanceof Error ? err.message : String(err));
      }
      if (verb.tier !== "read") await board.step(threadId, `${me.id} had Ion ${what}`).catch(() => undefined);
      return { state: "done", result: out };
    },
  };
}

export type AppGate = ReturnType<typeof appGate>;
