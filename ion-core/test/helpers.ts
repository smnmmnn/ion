import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { board as vercelBoard } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { Board, type Ledger } from "../src/board.js";
import { PROFILE, fileLedger, vercelLedger } from "../src/ledger.js";
import type { Run, Runner } from "../src/threads.js";

export function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "ion-")), "board.jsonl");
}

export function clock(start = 1_000_000) {
  const c = { at: start, now: () => c.at, pass: (ms: number) => (c.at += ms) };
  return c;
}

export const stores: Record<string, () => () => Ledger> = {
  "a file": () => {
    const file = tempFile();
    return () => fileLedger(file);
  },
  "Vercel Board": () => {
    const team = vercelBoard({ backend: local({ memory: true }) }).as(PROFILE);
    return () => vercelLedger(team);
  },
};

export function newBoard(now: () => number = Date.now, ledger: Ledger = fileLedger(tempFile())) {
  return Board.open(ledger, now);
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
