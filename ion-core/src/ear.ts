import type { Board, Item } from "./board.js";

export type VoiceState = "idle" | "listening" | "user_speaking" | "agent_speaking";

export type EarMessage =
  | { type: "hello"; version: string }
  | { type: "headset"; connected: boolean }
  | { type: "voice_state"; state: VoiceState }
  | { type: "tool_call"; callId: string; name: string; arguments: string }
  | { type: "transcript"; role: "user" | "assistant"; text: string; status?: string }
  | { type: "mic_taken"; taken: boolean }
  | { type: "event"; name: string; data?: Record<string, unknown> };

export type CoreMessage =
  | { type: "tool_result"; callId: string; output: string }
  | { type: "announce"; id: string; text: string }
  | { type: "end_conversation" };

export const QUIET_MS = 1500;
export const RETRY_MS = 8000;
export const GIVE_UP_MS = 90_000;
export const BATCH = 3;
export const SPOKEN_CHARS = 2000;
export const CHARS_PER_SECOND = 15;

const NOT_HEARD = new Set(["interrupted", "announce_failed", "response_status", "realtime_closed"]);
const quiet = (state: VoiceState) => state === "idle" || state === "listening";

export function spoken(board: Board, item: Item): string {
  const name = board.thread(item.threadId).name;
  const text = item.text.length > SPOKEN_CHARS ? `${item.text.slice(0, SPOKEN_CHARS)} … (there is more; the board tool with this thread's name has all of it)` : item.text;
  if (item.kind === "question") return `Question from "${name}", to ask the user as it is: ${text}`;
  if (item.kind === "failure") return `"${name}" failed: ${text}`;
  return `"${name}" finished: ${text}`;
}

export function briefing(board: Board, items: Item[]): string {
  return `From the board, for the user now. Say all of it, questions first, each thread named before its news:\n${items.map((i) => `- ${spoken(board, i)}`).join("\n")}`;
}

interface Flight {
  ids: string[];
  spoke: boolean;
  said?: string;
  at: number;
}

const firstSentence = (text: string) => text.match(/^.*?[.!?](\s|$)/s)?.[0] ?? text;

export function outBefore(board: Board, ids: string[], said: string, playedMs: number): string[] {
  const played = (playedMs / 1000) * CHARS_PER_SECOND;
  const lower = said.toLowerCase();
  return ids.filter((id) => {
    const item = board.item(id);
    const name = board.thread(item.threadId).name;
    const at = lower.indexOf(name.toLowerCase());
    if (at < 0) return false;
    const news = item.kind === "question" ? item.text : firstSentence(item.text);
    return at + name.length + 15 + news.trim().length <= played;
  });
}

export class Delivery {
  connected = false;
  headset = false;
  micTaken = false;
  state: VoiceState = "idle";
  private flight?: Flight;
  private quietSince = 0;
  private notBefore = 0;

  constructor(private readonly board: Board, private readonly send: (message: CoreMessage) => void, private readonly now: () => number = Date.now) {}

  get conversation(): boolean {
    return this.connected && this.state !== "idle";
  }

  begin(ids: string[]) {
    if (ids.length) this.flight = { ids, spoke: false, at: this.now() };
  }

  on(message: EarMessage) {
    switch (message.type) {
      case "headset":
        this.headset = message.connected;
        if (!message.connected) this.notHeard();
        break;
      case "mic_taken":
        this.micTaken = message.taken;
        break;
      case "voice_state":
        this.state = message.state;
        if (quiet(message.state)) {
          this.quietSince = this.now();
          if (this.flight?.spoke) this.landed();
        } else if (message.state === "user_speaking") {
          this.notHeard();
        }
        break;
      case "transcript":
        if (message.role !== "assistant" || !this.flight) break;
        if (message.status && message.status !== "completed") this.notHeard();
        else {
          this.flight.spoke = true;
          this.flight.said = message.text;
          if (quiet(this.state)) this.landed();
        }
        break;
      case "event":
        if (message.name === "interrupted" && this.flight?.said) {
          const out = outBefore(this.board, this.flight.ids, this.flight.said, Number(message.data?.playedMs ?? 0));
          if (out.length) void this.board.heard(out);
        }
        if (NOT_HEARD.has(message.name)) this.notHeard();
        break;
    }
    this.tick();
  }

  disconnected() {
    this.connected = false;
    this.state = "idle";
    this.notHeard();
  }

  tick() {
    const now = this.now();
    if (this.flight && now - this.flight.at > GIVE_UP_MS) this.notHeard();
    if (!this.connected || this.micTaken || this.flight || now < this.notBefore) return;
    if (!(this.state === "listening" || (this.state === "idle" && this.headset))) return;
    if (now - this.quietSince < QUIET_MS) return;
    const items = this.board.unheard().slice(0, BATCH);
    if (!items.length) return;
    this.flight = { ids: items.map((i) => i.id), spoke: false, at: now };
    this.send({ type: "announce", id: items[0].id, text: briefing(this.board, items) });
  }

  private landed() {
    const flight = this.flight;
    this.flight = undefined;
    if (flight) void this.board.heard(flight.ids);
  }

  private notHeard() {
    if (!this.flight) return;
    this.flight = undefined;
    this.notBefore = this.now() + RETRY_MS;
  }
}
