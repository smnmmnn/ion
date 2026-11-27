import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

mkdirSync(config.home, { recursive: true });
const file = join(config.home, "core.log.jsonl");

/** Everything Ion hears, says and does ends up here, so you can review it on screen later. */
export function log(event: string, data: Record<string, unknown> = {}) {
  const line = { t: new Date().toISOString(), event, ...data };
  appendFileSync(file, JSON.stringify(line) + "\n");
  const detail = Object.keys(data).length ? " " + JSON.stringify(data).slice(0, 300) : "";
  console.log(`[${line.t.slice(11, 19)}] ${event}${detail}`);
}
