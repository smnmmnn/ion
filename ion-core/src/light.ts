import { spawn } from "node:child_process";
import { closeSync, constants, openSync, write } from "node:fs";
import { connect, type Socket } from "node:net";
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

type Wire = { send: (line: string) => void; close: () => void };

const serial = (path: string, lost: () => void): Wire | undefined => {
  try {
    const fd = openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
    spawn("stty", ["115200", "raw", "-echo", "clocal"], { stdio: [fd, "ignore", "ignore"] });
    let open = true;
    const close = () => open && ((open = false), closeSync(fd));
    return { send: (line) => open && write(fd, line, (err) => err && lost()), close };
  } catch {
    return undefined;
  }
};

export const address = (target: string) => {
  const [, host, port] = /^(?:tcp:\/\/)?([^:/]+)(?::(\d+))?\/?$/.exec(target) ?? [];
  return host ? { host, port: Number(port ?? 7700) } : undefined;
};

const network = (host: string, port: number, lost: () => void): Wire => {
  const socket: Socket = connect({ host, port, family: 4, noDelay: true, keepAlive: true });
  socket.setTimeout(10_000, () => socket.destroy());
  socket.on("error", () => undefined);
  socket.on("close", lost);
  return { send: (line) => socket.write(line), close: () => socket.destroy() };
};

export class Light {
  private wire?: Wire;
  private drawing?: { frame: Frame; until: number };
  private last = "";
  private sentAt = 0;
  private triedAt = -Infinity;

  constructor(private readonly target: string, private readonly status: () => Frame, private readonly now: () => number = Date.now) {}

  show(rows: string[], effect: Effect, seconds: number) {
    this.drawing = { frame: picture(rows, effect), until: this.now() + Math.min(Math.max(seconds, 2), 30) * 1000 };
    this.tick();
  }

  frame(): Frame {
    if (this.drawing && this.drawing.until <= this.now()) this.drawing = undefined;
    return this.drawing?.frame ?? this.status();
  }

  tick() {
    const line = encode(this.frame());
    if (line === this.last && this.now() - this.sentAt < 3000) return;
    if (!this.wire && !this.open()) return;
    this.last = line;
    this.sentAt = this.now();
    this.wire!.send(line);
  }

  close() {
    this.wire?.close();
    this.wire = undefined;
    this.last = "";
  }

  private open(): boolean {
    const lost = () => this.wire === wire && this.close();
    let wire: Wire | undefined;
    if (this.target.startsWith("/")) wire = serial(this.target, lost);
    else {
      const at = address(this.target);
      if (!at || this.now() - this.triedAt < 5000) return false;
      this.triedAt = this.now();
      wire = network(at.host, at.port, lost);
    }
    this.wire = wire;
    return !!wire;
  }
}
