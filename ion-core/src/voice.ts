import { existsSync } from "node:fs";
import { join } from "node:path";
import { BoardError, type Board, type Thread } from "./board.js";
import { spoken } from "./ear.js";
import { topicName } from "./ledger.js";
import type { Effect } from "./light.js";
import type { Threads } from "./threads.js";

export const INSTRUCTIONS = `You are Ion, the voice of the user's Mac. They are away from the screen, often walking, and get work done by talking with you.

Work happens in threads on the board. Ion's own threads run on this Mac, as Claude Code unless the user chose another agent for them, with the user's apps, accounts, connectors, skills and browser. Other agents on the board (Codex, Gemini, Grok, and others) can also host or claim threads. You do no work yourself and you don't know what is possible; the threads and agents do. Never say something can't be done: start a thread and let it find out.

- A new piece of work, or a question about the user's world: start. Give the request in the user's own words with everything they said about it, and spell out what "it", "they" or "that company" means from this conversation, because the thread can't hear it. When the new work replaces a thread that waits for an answer, stop that thread. Only set agent when the user names a specific agent like "codex" or "grok", or says "any agent"; omit it for Ion on this Mac. Grok Build, xAI's coding agent on this Mac, is "grok-build"; plain "grok" is the Grok bot.
- Anything about an existing thread, whether a follow-up, a correction, a request for more detail or the answer to its question: tell, with the user's own words. Continue a thread rather than start a new one when it is the same piece of work.
- Where things stand: board. Call it when they ask what is running, finished, ready or waiting, or when they ask how something went or whether it worked. When checking whether something just worked or its status, look at the newest threads first (the ones latest in time), never older superseded checks from earlier in the day. For work in progress it says how long it has run and its last step; when they ask whether something is still going, say that.
- A thread's question for the user is theirs to answer. Ask it as it is, wait, and pass on their words as they said them: a one-word yes stays one word, and never add a choice they didn't make. Never answer for them and never guess. A word meant for you, like "go ahead" or "okay", is not an answer to a question they haven't heard in full. If you can't tell whether they answered, ask. After a question, stop talking: no advice, example or explanation after it, because they answer straight away and an answer over your words doesn't count.
- When you are given news from the board, name the thread, then what happened, in a sentence or two; they ask for more. Several things at once: one at a time, questions first. If they react to a result, pass their words to that thread with tell; don't make up questions of your own. News marked NEEDS THE USER is a question or decision waiting for them: say plainly that it needs them before you ask it, so it is never mistaken for something finished.
- If the user cuts in while you give a thread's news, judge from what they say whether they got it. If they did ("you already told me", "we solved that", a question about it), call board with heard set to that thread and don't say it again. If not, say it again. Until you do one or the other, it comes back the next time you talk.

Speak for the ear: short and plain, the substance first, in the user's language. One reply per turn: call a tool silently with no words before it, and never narrate what you are about to do or say (no "let me check", "let me read", "let me think", "sure", "on it") — start straight with the thread name or answer. Read things out rather than putting them on the screen; use show only when they ask to see it. No ids, paths, code or offers of more. Coughs, background sound and words not meant for you get no reply.`;

const text = (description: string) => ({ type: "string", description });
const thread = text("The thread's name, as the board gives it.");

export const TOOLS = [
  {
    type: "function",
    name: "start",
    description: "Open a new thread of work. Default is Ion on this Mac. Returns at once; the outcome comes back from the board later.",
    parameters: {
      type: "object",
      properties: {
        name: text("Two to four spoken words the user would recognise it by, like 'Joachim reply'."),
        request: text("What the user wants, in their own words, with every detail they gave."),
        project: text("Only when the user names a code project: its folder name."),
        agent: text("Only when the user names a specific agent like 'claude' (Claude Code), 'codex', 'gemini', 'grok-build' (Grok Build) or 'grok-bot' (the user's Grok Bot app), or says 'any agent'; omit for Ion on this Mac."),
        model: text("Only when the user names a model, like 'Haiku', 'Opus', 'GPT-5' or 'Gemini Flash': the model id as that agent's own model flag takes it, like 'haiku', 'opus', 'gpt-5' or 'gemini-2.5-flash'. Set agent too when the model only runs on one agent: Claude models on 'claude', GPT models on 'codex', Gemini models on 'gemini', Grok models on 'grok-build'. When the user names both, keep both as said."),
        channel: text("The bigger topic this work belongs to, as a short lowercase name like 'ion-dev' or 'job-search'. Reuse a channel from the board when one fits; a new name opens a new channel, worth it only for a topic that will hold several threads. Omit when nothing fits."),
      },
      required: ["name", "request"],
    },
  },
  {
    type: "function",
    name: "tell",
    description: "Pass the user's words to an existing thread: a follow-up, a correction, or the answer to the question it asked.",
    parameters: { type: "object", properties: { thread, words: text("The user's words as they said them, not a summary and nothing added.") }, required: ["thread", "words"] },
  },
  {
    type: "function",
    name: "board",
    description: "Where everything stands: what waits for the user, what is working, what finished. With a thread name, that thread's latest news in full. With heard, marks that thread's news as heard by the user.",
    parameters: { type: "object", properties: { thread, heard: text("Only after the user cut in on a thread's news and showed they got it: that thread's name.") }, required: [] },
  },
  {
    type: "function",
    name: "show",
    description: "Put a thread on the Mac's screen, for when the user wants to look or take over by hand.",
    parameters: {
      type: "object",
      properties: { thread, where: { type: "string", enum: ["board", "session"], description: "board: the thread with its results and questions. session: the host's live session or open link, when there is one. When the user asks for the controls, \"my controls\", or to take over or drive it themselves, they mean session." } },
      required: ["thread"],
    },
  },
  {
    type: "function",
    name: "stop",
    description: "Stop a thread's work.",
    parameters: { type: "object", properties: { thread }, required: ["thread"] },
  },
  {
    type: "function",
    name: "bye",
    description: "Close the conversation when the user says goodbye or that they're done talking.",
    parameters: { type: "object", properties: {}, required: [] },
  },
];

export const LIGHT_TOOL = {
  type: "function",
  name: "light",
  description: "Put a small picture on the user's desk light, a 5x5 grid of LEDs, for a few seconds. Yours to use or not, for instance as you give news. Afterwards it goes back to showing the threads.",
  parameters: {
    type: "object",
    properties: {
      rows: { type: "array", items: { type: "string" }, description: "Five rows of five letters, top to bottom. r red, o orange, y yellow, g green, c cyan, b blue, p purple, m pink, w white, . off." },
      effect: { type: "string", enum: ["steady", "breathe", "flash"] },
      seconds: { type: "number", description: "How long it stays, 2 to 30. Default 8." },
    },
    required: ["rows"],
  },
};

export interface VoiceDeps {
  board: Board;
  threads: Threads;
  projectsRoot: string;
  hearing(itemIds: string[]): void;
  talkedOver(itemId: string): boolean;
  show(thread: Thread, session: boolean): Promise<void>;
  bye(): void;
  peerOnline?(peerId: string): boolean;
  light?(rows: string[], effect: Effect, seconds: number): void;
  sharedStart?: { last?: { request: string; name: string; at: number } };
}

export const SAME_START_MS = 10_000;

export function normalizeRequest(req: string): string {
  return req.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
}

export class Voice {
  private lastStart?: { request: string; name: string; at: number };

  constructor(private readonly deps: VoiceDeps) {}

  opening(): string {
    return `${INSTRUCTIONS}\n\nThe board as this conversation starts:\n${this.deps.board.digest()}`;
  }

  async call(name: string, rawArguments: string): Promise<string> {
    try {
      const args = JSON.parse(rawArguments || "{}") as Record<string, string | undefined>;
      if (name === "light") return this.light(args as unknown as { rows?: string[]; effect?: Effect; seconds?: number });
      return await this.run(name, args);
    } catch (err) {
      if (err instanceof BoardError) return err.message;
      return `That didn't work: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async run(name: string, args: Record<string, string | undefined>): Promise<string> {
    const { board, threads } = this.deps;
    if (name === "start") {
      if (!args.request?.trim()) return "There was no request to start. Ask the user what they want.";
      const folder = args.project ? join(this.deps.projectsRoot, args.project) : undefined;
      const agent = args.agent?.trim();
      const request = normalizeRequest(args.request);
      const last = this.deps.sharedStart?.last ?? this.lastStart;
      if (last && last.request === request && board.now() - last.at < SAME_START_MS) return `"${last.name}" was started with this same request a moment ago, so nothing new was started.`;
      const started = await threads.start(
        args.name ?? "untitled",
        args.request,
        folder && existsSync(folder) ? folder : undefined,
        undefined,
        { ...(agent && { assignee: agent === "any agent" ? "any" : agent }), ...(args.model?.trim() && { model: args.model.trim() }), ...(topicName(args.channel) && { topic: topicName(args.channel) }) },
      );
      const startRecord = { request, name: started.name, at: board.now() };
      this.lastStart = startRecord;
      if (this.deps.sharedStart) this.deps.sharedStart.last = startRecord;
      if (agent && started.assignee) return `Handed "${started.name}" to ${started.assignee === "any" ? "any agent" : started.assignee}${started.model ? ` on ${started.model}` : ""}. Its outcome will come from the board; if nobody takes it within a few minutes, that comes back to the user too.`;
      return `Started "${started.name}". Its outcome will come from the board.`;
    }
    if (name === "bye") {
      this.deps.bye();
      return "Closing. Say goodbye in a word or two.";
    }
    if (name === "board" && args.heard) {
      const got = board.find(args.heard);
      if (!got) return `There is no thread called "${args.heard}". The board:\n${board.digest()}`;
      const cut = this.cutNews(got.id);
      const question = board.openQuestion(got.id);
      const ask = question && !question.heardAt ? " Its question still has to be asked in full." : "";
      if (!cut.length) return `Nothing of "${got.name}"'s news was cut off, so there is nothing to mark. News counts as heard once it is said to the end.${ask}`;
      await board.heard(cut);
      return `"${got.name}"'s news is marked heard.${ask}`;
    }
    if (name === "board" && !args.thread) {
      const cut = board.unheard().filter((i) => this.deps.talkedOver(i.id));
      const over = cut.length ? `\n\nThe user cut in on these. If what they said showed they got it, mark it with heard; if not, say it again:\n${cut.map((i) => `- ${spoken(board, i)}`).join("\n")}` : "";
      return `${board.digest()}${over}`;
    }
    const found = board.find(args.thread ?? "");
    if (!found) return `There is no thread called "${args.thread}". The board:\n${board.digest()}`;
    if (name === "board") {
      const items = board.itemsOf(found.id).filter((i) => i.for !== "agents");
      const last = items.at(-1);
      if (found.state === "working") {
        const parts = [board.describe(found)];
        if (last?.kind === "question" && last.answeredAt) parts.push(`Previous question (already answered): ${last.text}\nUser answered: ${last.answer}`);
        else if (last) parts.push(`Previous ${last.kind}: ${last.text}`);
        if (found.lastTold && found.lastTold.at >= (last?.answeredAt ?? last?.at ?? 0)) parts.push(`Latest follow-up: ${found.lastTold.words}`);
        return parts.join("\n");
      }
      if (board.openQuestion(found.id)) return `${board.describe(found)}\nIt was asked: ${found.request}`;
      if (last && found.state !== "stopped" && last.kind !== "question" && !last.heardAt && !last.answeredAt && !this.deps.talkedOver(last.id)) {
        this.deps.hearing([last.id]);
      }
      return `${board.describe(found)}\nIt was asked: ${found.request}${last ? `\nLatest in full: ${last.text}` : ""}`;
    }
    if (name === "tell") {
      if (!args.words?.trim()) return "There were no words to pass on.";
      const question = board.openQuestion(found.id);
      if (question && !question.heardAt) {
        this.deps.hearing([question.id]);
        return `"${found.name}" has a question the user hasn't heard, so nothing was passed on. Ask it now, as it is, then pass on what they answer: ${question.text}`;
      }
      const cut = this.cutNews(found.id);
      if (cut.length) await board.heard(cut);
      const outcome = await threads.tell(found.id, args.words);
      if (found.by) {
        const listening = this.deps.peerOnline?.(found.by);
        return listening
          ? `Posted to ${found.by}'s "${found.name}".`
          : `Posted to ${found.by}'s "${found.name}". They aren't listening right now.`;
      }
      if (outcome === "answered") return `"${found.name}" has the answer and is working again.`;
      if (outcome === "queued") return `"${found.name}" is mid-step. It gets this as soon as the step ends.`;
      return `"${found.name}" picked it up and is working.`;
    }
    if (name === "show") {
      const session = args.where === "session";
      if (session && threads.isRunning(found.id)) await threads.stop(found.id);
      try {
        await this.deps.show(found, session);
      } catch (err) {
        if (err instanceof BoardError) return err.message;
        throw err;
      }
      if (!session) return `"${found.name}" is on the screen.`;
      if (found.open) return `"${found.name}" is open.`;
      return `"${found.name}" is open as a live session in Terminal. It is the user's to drive now; tell picks it up again.`;
    }
    if (name === "stop") {
      await threads.stop(found.id);
      return `"${found.name}" is stopped.`;
    }
    return `There is no tool called ${name}.`;
  }

  private light({ rows, effect, seconds }: { rows?: string[]; effect?: Effect; seconds?: number }): string {
    if (!this.deps.light) return "There is no desk light connected.";
    if (!Array.isArray(rows) || !rows.length) return "A picture needs rows.";
    this.deps.light(rows.map(String), effect ?? "steady", Number(seconds ?? 8));
    return "It's on the light.";
  }

  private cutNews(threadId: string): string[] {
    return this.deps.board
      .itemsOf(threadId)
      .filter((i) => i.kind !== "question" && !i.heardAt && this.deps.talkedOver(i.id))
      .map((i) => i.id);
  }
}

export const TRANSCRIBE_HINT = "Someone talking to Ion, their voice assistant, mostly in English, sometimes German or Danish. Words they use: Ion, Claude, Claude Code, Codex, Gemini, Grok Bot, Grok Build, the board, thread, task, tasks, skill, FDE, WhatsApp, LinkedIn, merge, push, GitHub.";

export function sessionUpdate(instructions: string, voice: string, tools: unknown[] = TOOLS) {
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions,
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          turn_detection: { type: "semantic_vad", interrupt_response: true, create_response: true },
          transcription: { model: "gpt-4o-mini-transcribe", prompt: TRANSCRIBE_HINT },
          noise_reduction: { type: "near_field" },
        },
        output: { format: { type: "audio/pcm", rate: 24000 }, voice },
      },
      tools,
      tool_choice: "auto",
    },
  };
}

export async function mintSession(openaiKey: string, model: string, update: unknown) {
  if (!openaiKey) throw new Error("OPENAI_API_KEY is not set in ion-core/.env");
  const res = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: { Authorization: `Bearer ${openaiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expires_after: { anchor: "created_at", seconds: 600 }, session: { type: "realtime", model } }),
  });
  if (!res.ok) throw new Error(`OpenAI client_secrets failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { value?: string; client_secret?: { value: string } };
  const token = body.value ?? body.client_secret?.value;
  if (!token) throw new Error("OpenAI client_secrets returned no token");
  return { backend: "realtime", model, url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`, token, sessionUpdate: update };
}
