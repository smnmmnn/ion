import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

export const sh = promisify(execFile);

export async function git(cwd: string, args: string[]): Promise<string> {
  return (await sh("git", ["-C", cwd, ...args], { timeout: 60_000, maxBuffer: 10 << 20 })).stdout;
}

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

export function writeJson(file: string, data: unknown) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, file);
}
