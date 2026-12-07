import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Board } from "../src/board.js";
import type { Run, Runner } from "../src/threads.js";

export function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "ion-")), "board.jsonl");
}

export function clock(start = 1_000_000) {
  const c = { at: start, now: () => c.at, pass: (ms: number) => (c.at += ms) };
  return c;
}

export function newBoard(file = tempFile(), now: () => number = Date.now) {
  return new Board(file, now);
}

export function fakeRunner() {
  const runs: Array<Run & { finish(text: string): void; fail(error: string): void }> = [];
  const runner: Runner = (run) =>
    new Promise<string>((resolve, reject) => {
      run.onSession(`session-${run.thread.id}`);
      runs.push({ ...run, finish: resolve, fail: (error) => reject(new Error(error)) });
    });
  return { runs, runner };
}

export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
