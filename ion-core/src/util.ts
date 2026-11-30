import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

/** Run a program (no shell) and get its output. Rejects on a non-zero exit. */
export const sh = promisify(execFile);

/** `git -C <cwd> <args>`, stdout only. */
export async function git(cwd: string, args: string[]): Promise<string> {
  return (await sh("git", ["-C", cwd, ...args], { timeout: 60_000, maxBuffer: 10 << 20 })).stdout;
}

/**
 * Read a JSON file Ion owns. Missing: the fallback. Unreadable: the fallback too, but the bad
 * file is first moved to `<file>.corrupt`, so the next save can't silently replace what was there.
 */
export function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch (err) {
    renameSync(file, `${file}.corrupt`);
    console.error(`${file} was unreadable (${err}); moved to ${file}.corrupt`);
    return fallback;
  }
}

/** Write a JSON file atomically: a crash mid-write leaves the old file, never half a new one. */
export function writeJson(file: string, data: unknown) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, file);
}
