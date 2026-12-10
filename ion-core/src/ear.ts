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
export const BYE_MS = 30_000;
export const GIVE_UP_MS = 90_000;
export const SPOKEN_CHARS = 2000;
export const RESULT_CHARS = 800;
export const AWAY_MS = 60_000;

const NOT_HEARD = new Set(["announce_failed", "response_status", "realtime_closed"]);
const quiet = (state: VoiceState) => state === "idle" || state === "listening";

export function spoken(board: Board, item: Item): string {
  const name = title(board.thread(item.threadId));
  const most = item.kind === "question" ? SPOKEN_CHARS : RESULT_CHARS;
  const text = item.text.length > most ? `${item.text.slice(0, most)} … (there is more; the board tool with this thread's name has all of it)` : item.text;
  if (item.kind === "question") return `NEEDS THE USER: ${name} ${item.escalatedAt ? "has a decision the agents handed to the user" : "has a question for the user"}. Say first that it needs them, then ask it as it is and stop there: ${text}`;
  if (item.kind === "failure") return `${name} failed: ${text}`;
  return `${name} finished: ${text}`;
}

export function briefing(board: Board, item: Item, waiting = 0): string {
  const back = waiting ? `The user is just back after being away${waiting > 1 ? `; ${waiting} pieces of news came in meanwhile, this is the first` : ""}. Ease in with a short lead-in like "Here's what happened while you were away", then name` : "Name";
  return `From the board, for the user now. ${back} the thread, then its news in a sentence or two; a question is asked in full:\n- ${spoken(board, item)}`;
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
  private awaySince?: number;

  constructor(
    private readonly board: Board,
    private readonly send: (message: CoreMessage) => void,
    private readonly now: () => number = Date.now,
    private readonly mayAnnounce: (ear: Delivery) => boolean = () => true,
    private readonly onActive?: (ear: Delivery) => void,
  ) {}

  end() {
    this.send({ type: "end_conversation" });
  }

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
    if (ids.length && !this.flight) this.flight = { ids, spoke: false, at: this.now() };
  }

  bye() {
    this.notBefore = Math.max(this.notBefore, this.now() + BYE_MS);
  }

  on(message: EarMessage) {
    switch (message.type) {
      case "headset":
        this.headset = message.connected;
        if (!message.connected) this.away();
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
          this.onActive?.(this);
          if (this.flight?.spoke) this.cut();
          else this.notHeard();
        }
        break;
      case "transcript":
        if (message.role !== "assistant" || !this.flight) break;
        if (message.status && message.status !== "completed") this.notHeard();
        else {
          this.flight.spoke = true;
          if (quiet(this.state)) this.landed();
        }
        break;
      case "event":
        if (message.name === "interrupted" || message.name === "stopped_by_press") this.cut();
        else if (message.name === "window_opened" && message.data?.reason !== "announce") {
          this.held.clear();
          this.notBefore = 0;
          this.onActive?.(this);
        } else if (NOT_HEARD.has(message.name)) this.dropped();
        break;
    }
    this.tick();
  }

  disconnected() {
    this.connected = false;
    this.state = "idle";
    this.away();
  }

  tick() {
    const now = this.now();
    if (this.flight && now - this.flight.at > GIVE_UP_MS) this.notHeard();
    if (!this.reachable || this.flight || now < this.notBefore || !this.mayAnnounce(this)) return;
    if (now - this.quietSince < QUIET_MS) return;
    const item = this.board.unheard().find((i) => !this.held.has(i.id));
    if (!item) return;
    if (this.awaySince !== undefined && now - this.awaySince < AWAY_MS) this.awaySince = undefined;
    const waiting = this.awaySince === undefined ? 0 : this.board.unheard().filter((i) => !this.held.has(i.id)).length;
    this.flight = { ids: [item.id], spoke: false, at: now };
    this.send({ type: "announce", id: item.id, text: briefing(this.board, item, waiting) });
  }

  private landed() {
    const flight = this.flight;
    this.flight = undefined;
    this.awaySince = undefined;
    if (flight) void this.board.heard(flight.ids);
  }

  private cut() {
    for (const id of this.flight?.ids ?? []) if (this.board.item(id).kind !== "question") this.held.add(id);
    if (this.flight) this.awaySince = undefined;
    this.notHeard();
  }

  private away() {
    this.dropped();
    this.awaySince ??= this.now();
  }

  private dropped() {
    if (this.flight?.spoke && this.flight.ids.every((id) => this.board.item(id).kind !== "question")) this.landed();
    else this.notHeard();
  }

  private notHeard() {
    if (!this.flight) return;
    this.flight = undefined;
    this.notBefore = Math.max(this.notBefore, this.now() + RETRY_MS);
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
    const ear = new Delivery(
      this.board,
      send,
      this.now,
      (asking) => asking === this.inUse(),
      (active) => this.silenceOthers(active),
    );
    ear.connected = true;
    this.all.set(ear, drop);
    return ear;
  }

  silenceOthers(active: Delivery) {
    for (const other of this.all.keys()) {
      if (other !== active && other.conversation) other.end();
    }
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
