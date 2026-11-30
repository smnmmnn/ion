import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

mkdirSync(config.home, { recursive: true });
const file = join(config.home, "core.log.jsonl");
export const sessionsDir = join(config.home, "sessions");
mkdirSync(sessionsDir, { recursive: true });

let sessionFile: string | undefined;
let sessionId: string | undefined;

/** Everything Ion hears, says and does ends up here, so you can review it on screen later. */
export function log(event: string, data: Record<string, unknown> = {}) {
  const line = { t: new Date().toISOString(), event, ...data };
  const json = JSON.stringify(line) + "\n";
  appendFileSync(file, json);
  if (sessionFile) appendFileSync(sessionFile, json);
  const detail = Object.keys(data).length ? " " + JSON.stringify(data).slice(0, 300) : "";
  console.log(`[${line.t.slice(11, 19)}] ${event}${detail}`);
}

/**
 * One file per conversation (one realtime session) in ~/.ion/sessions/<id>.jsonl,
 * starting with a meta line: model, voice and the exact instructions used.
 * The eval tools in ion-core/eval read these.
 */
export function startSession(meta: Record<string, unknown>): string {
  if (sessionId) endSession("replaced");
  const now = new Date();
  sessionId = now.toISOString().replace(/[:.]/g, "-").slice(0, 19) + "-" + Math.random().toString(36).slice(2, 6);
  sessionFile = join(sessionsDir, `${sessionId}.jsonl`);
  appendFileSync(sessionFile, JSON.stringify({ t: now.toISOString(), event: "session.meta", sessionId, ...meta }) + "\n");
  log("session.started", { sessionId });
  return sessionId;
}

type SessionEndedListener = (sessionId: string, file: string) => void;
const endedListeners: SessionEndedListener[] = [];

/** Called after each conversation's session file is closed (the retro reviews it). */
export function onSessionEnded(fn: SessionEndedListener) {
  endedListeners.push(fn);
}

export function endSession(reason: string) {
  if (!sessionId || !sessionFile) return;
  log("session.ended", { sessionId, reason });
  const ended = { id: sessionId, file: sessionFile };
  sessionId = undefined;
  sessionFile = undefined;
  for (const fn of endedListeners) {
    try {
      fn(ended.id, ended.file);
    } catch (err) {
      log("session.ended_listener_error", { error: String(err) });
    }
  }
}

export function currentSessionId() {
  return sessionId;
}
