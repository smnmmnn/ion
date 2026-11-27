import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { log } from "./log.js";

/**
 * Ion's own memory about the user: a plain Markdown list in ~/.ion/memory.md that you
 * can read and edit yourself. The voice model adds to it with the remember tool, and
 * every new conversation starts with it in the instructions.
 */
export const memoryFile = join(config.home, "memory.md");
const HEADER = "# What Ion knows about you\n\nOne fact per line. Edit freely; Ion reads this at the start of every conversation.\n\n";
const MAX_CHARS = 6000;

export function readMemory(): string {
  if (!existsSync(memoryFile)) return "";
  return readFileSync(memoryFile, "utf8").replace(HEADER, "").trim().slice(-MAX_CHARS);
}

export function remember(fact: string): string {
  const clean = fact.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("Nothing to remember.");
  if (!existsSync(memoryFile)) writeFileSync(memoryFile, HEADER);
  const line = `- ${clean} (${new Date().toISOString().slice(0, 10)})\n`;
  appendFileSync(memoryFile, line);
  log("memory.added", { fact: clean });
  return clean;
}
