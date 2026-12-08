import { title, type Board, type Item } from "./board.js";

export type VoiceState = "idle" | "listening" | "user_speaking" | "agent_speaking";

export type EarMessage =
  | { type: "hello"; version: string; kind?: string }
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
export const RESULT_CHARS = 800;

const NOT_HEARD = new Set(["announce_failed", "response_status", "realtime_closed"]);
const quiet = (state: VoiceState) => state === "idle" || state === "listening";

export function spoken(board: Board, item: Item): string {
  const name = title(board.thread(item.threadId));
  const most = item.kind === "question" ? SPOKEN_CHARS : RESULT_CHARS;
  const text = item.text.length > most ? `${item.text.slice(0, most)} … (there is more; the board tool with this thread's name has all of it)` : item.text;
  if (item.kind === "question") return `NEEDS THE USER: ${name} ${item.escalatedAt ? "has a decision the agents handed to the user" : "has a question for the user"}. Say first that it needs them, then ask it as it is: ${text}`;
  if (item.kind === "failure") return `${name} failed: ${text}`;
  return `${name} finished: ${text}`;
}

export function briefing(board: Board, items: Item[]): string {
  return `From the board, for the user now. Name each thread, then its news in a sentence or two; a question is asked in full:\n${items.map((i) => `- ${spoken(board, i)}`).join("\n")}`;
}

interface Flight {
  ids: string[];
  spoke: boolean;
  at: number;
}

export class Delivery {
  kind = "mac";
  usedAt = 0;
  connected = false;
  headset = false;
  micTaken = false;
  state: VoiceState = "idle";
  private flight?: Flight;
  private held = new Set<string>();
  private quietSince = 0;
  private notBefore = 0;

  constructor(
    private readonly board: Board,
    private readonly send: (message: CoreMessage) => void,
    private readonly now: () => number = Date.now,
    private readonly mayAnnounce: (ear: Delivery) => boolean = () => true,
  ) {}

  get conversation(): boolean {
    return this.connected && this.state !== "idle";
  }

  get busy(): boolean {
    return Boolean(this.flight);
  }

  get reachable(): boolean {
    return this.connected && !this.micTaken && (this.state === "listening" || (this.state === "idle" && this.headset));
  }

  talkedOver(id: string): boolean {
    return this.held.has(id);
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
        if (message.state === "listening" || message.state === "user_speaking") this.usedAt = this.now();
        if (quiet(message.state)) {
          this.quietSince = this.now();
          if (this.flight?.spoke) this.landed();
        } else if (message.state === "user_speaking") {
          this.cut();
        }
        break;
      case "transcript":
        if (message.role !== "assistant" || !this.flight) break;
        if (message.status && message.status !== "completed") this.cut();
        else {
          this.flight.spoke = true;
          if (quiet(this.state)) this.landed();
        }
        break;
      case "event":
        if (message.name === "interrupted") this.cut();
        else if (message.name === "window_opened" && message.data?.reason !== "announce") this.held.clear();
        else if (NOT_HEARD.has(message.name)) this.notHeard();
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
    if (!this.reachable || this.flight || now < this.notBefore || !this.mayAnnounce(this)) return;
    if (now - this.quietSince < QUIET_MS) return;
    const waiting = this.board.unheard().filter((i) => !this.held.has(i.id));
    const items = waiting[0]?.kind === "question" ? waiting.slice(0, 1) : waiting.slice(0, BATCH);
    if (!items.length) return;
    this.flight = { ids: items.map((i) => i.id), spoke: false, at: now };
    this.send({ type: "announce", id: items[0].id, text: briefing(this.board, items) });
  }

  private landed() {
    const flight = this.flight;
    this.flight = undefined;
    if (flight) void this.board.heard(flight.ids);
  }

  private cut() {
    for (const id of this.flight?.ids ?? []) if (this.board.item(id).kind !== "question") this.held.add(id);
    this.notHeard();
  }

  private notHeard() {
    if (!this.flight) return;
    this.flight = undefined;
    this.notBefore = this.now() + RETRY_MS;
  }
}

export class Ears {
  private readonly all = new Map<Delivery, () => void>();

  constructor(private readonly board: Board, private readonly now: () => number = Date.now) {}

  get conversation(): boolean {
    return [...this.all.keys()].some((ear) => ear.conversation);
  }

  get kinds(): string[] {
    return [...this.all.keys()].map((ear) => ear.kind);
  }

  add(send: (message: CoreMessage) => void, drop: () => void = () => undefined): Delivery {
    const ear = new Delivery(this.board, send, this.now, (asking) => asking === this.inUse());
    ear.connected = true;
    this.all.set(ear, drop);
    return ear;
  }

  hello(ear: Delivery, kind = "mac") {
    ear.kind = kind;
    for (const [other, drop] of this.all) if (other !== ear && other.kind === kind) drop();
  }

  remove(ear: Delivery) {
    this.all.delete(ear);
    ear.disconnected();
    this.tick();
  }

  inUse(): Delivery | undefined {
    const recent = [...this.all.keys()].sort((a, b) => b.usedAt - a.usedAt);
    return recent.find((ear) => ear.busy) ?? recent.find((ear) => ear.conversation) ?? recent.find((ear) => ear.reachable);
  }

  tick() {
    for (const ear of this.all.keys()) ear.tick();
  }
}
