import { spawn } from "node:child_process";
import { closeSync, constants, openSync, write } from "node:fs";
import type { Board, Thread } from "./board.js";
import { waiting } from "./board-apply.js";

export type Effect = "steady" | "breathe" | "flash";
export type Pixel = { color: string; effect: Effect } | undefined;
export type Frame = Pixel[];

export const COLORS: Record<string, string> = {
  r: "ff0000", o: "ff6000", y: "ffc000", g: "00ff30", c: "00ffd0", b: "0060ff", p: "a000ff", m: "ff20a0", w: "ffffff",
};

const STATES = {
  needs_you: { color: COLORS.o, effect: "flash" },
  failed: { color: COLORS.r, effect: "steady" },
  done: { color: COLORS.g, effect: "steady" },
  working: { color: COLORS.b, effect: "breathe" },
  peer: { color: COLORS.p, effect: "breathe" },
  ready: { color: "002080", effect: "steady" },
} as const;

const CORNERS = [0, 3, 15, 18];
const ARMS = [2, 10, 14, 22];
const CENTRE = 12;

const look = (board: Board, thread: Thread): Pixel | undefined => {
  if (thread.state === "needs_you" || thread.state === "ready") return STATES[thread.state];
  if (thread.state === "working") return thread.by ? STATES.peer : STATES.working;
  if ((thread.state === "done" || thread.state === "failed") && board.itemsOf(thread.id).some(waiting)) return STATES[thread.state];
};

export function statusFrame(board: Board, conversation: boolean): Frame {
  const rank = ["needs_you", "failed", "done", "working", "ready"];
  const shown = [...board.threads.values()]
    .map((thread) => ({ thread, pixel: look(board, thread) }))
    .filter((s) => s.pixel)
    .sort((a, b) => rank.indexOf(a.thread.state) - rank.indexOf(b.thread.state) || a.thread.createdAt - b.thread.createdAt);
  const frame: Frame = Array(25).fill(undefined);
  shown.slice(0, 4).forEach(({ pixel }, n) => {
    const corner = CORNERS[n]!;
    for (const at of [corner, corner + 1, corner + 5, corner + 6]) frame[at] = pixel;
  });
  shown.slice(4, 8).forEach(({ pixel }, n) => (frame[ARMS[n]!] = pixel));
  frame[CENTRE] = conversation ? { color: COLORS.w!, effect: "breathe" } : shown.length ? undefined : { color: "006000", effect: "steady" };
  return frame;
}

export function picture(rows: string[], effect: Effect = "steady"): Frame {
  const frame: Frame = Array(25).fill(undefined);
  rows.slice(0, 5).forEach((row, y) =>
    [...row.replace(/\s/g, "").slice(0, 5).toLowerCase()].forEach((letter, x) => {
      const color = COLORS[letter];
      if (color) frame[y * 5 + x] = { color, effect };
    }),
  );
  return frame;
}

export const encode = (frame: Frame) => `P${frame.map((p) => (p ? `${p.color}${p.effect[0]}` : "000000s")).join("")}\n`;

export class Light {
  private fd?: number;
  private drawing?: { frame: Frame; until: number };
  private last = "";
  private sentAt = 0;

  constructor(private readonly path: string, private readonly status: () => Frame, private readonly now: () => number = Date.now) {}

  show(rows: string[], effect: Effect, seconds: number) {
    this.drawing = { frame: picture(rows, effect), until: this.now() + Math.min(Math.max(seconds, 2), 30) * 1000 };
    this.tick();
  }

  tick() {
    if (this.drawing && this.drawing.until <= this.now()) this.drawing = undefined;
    const line = encode(this.drawing?.frame ?? this.status());
    if (line === this.last && this.now() - this.sentAt < 3000) return;
    if (this.fd === undefined && !this.open()) return;
    this.last = line;
    this.sentAt = this.now();
    write(this.fd!, line, (err) => err && this.close());
  }

  close() {
    if (this.fd !== undefined) closeSync(this.fd);
    this.fd = undefined;
    this.last = "";
  }

  private open(): boolean {
    try {
      this.fd = openSync(this.path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
      spawn("stty", ["115200", "raw", "-echo", "clocal"], { stdio: [this.fd, "ignore", "ignore"] });
      return true;
    } catch {
      this.fd = undefined;
      return false;
    }
  }
}
