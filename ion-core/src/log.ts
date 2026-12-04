import { appendFileSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "./config.js";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const HOME = homedir();

export function redact(text: string): string {
  if (!config.logRedact) return text;
  let out = text.replace(EMAIL, "[email]");
  if (HOME.length > 1) out = out.split(HOME).join("~");
  return out;
}

mkdirSync(config.home, { recursive: true });
const file = join(config.home, "core.log.jsonl");
export const sessionsDir = join(config.home, "sessions");
mkdirSync(sessionsDir, { recursive: true });

let sessionFile: string | undefined;
let sessionId: string | undefined;
let phoneTranscriptFile: string | undefined;

export function phoneTranscriptsDir(): string | undefined {
  if (!config.phone || !config.phoneTranscripts) return undefined;
  mkdirSync(config.phoneTranscripts, { recursive: true });
  return config.phoneTranscripts;
}

function unusedName(dir: string, id: string): string {
  let name = join(dir, `${id}.jsonl`);
  for (let n = 2; existsSync(name); n++) name = join(dir, `${id}-${n}.jsonl`);
  return name;
}

function isPhoneSession(file: string): boolean {
  const firstLine = readFileSync(file, "utf8").split("\n", 1)[0];
  try {
    return (JSON.parse(firstLine) as { from?: string }).from === "phone";
  } catch {
    return false;
  }
}

export function syncPhoneTranscripts(fromDir = sessionsDir): { copied: number; extended: number; kept: number } {
  const result = { copied: 0, extended: 0, kept: 0 };
  const dir = phoneTranscriptsDir();
  if (!dir || !existsSync(fromDir)) return result;
  for (const name of readdirSync(fromDir).filter((f) => f.endsWith(".jsonl")).sort()) {
    const source = join(fromDir, name);
    if (!isPhoneSession(source)) continue;
    const target = join(dir, name);
    if (!existsSync(target)) {
      copyFileSync(source, target, constants.COPYFILE_EXCL);
      result.copied++;
      continue;
    }
    const have = readFileSync(target);
    const want = readFileSync(source);
    if (want.length > have.length && want.subarray(0, have.length).equals(have)) {
      appendFileSync(target, want.subarray(have.length));
      result.extended++;
    } else {
      result.kept++;
    }
  }
  return result;
}

function startPhoneTranscript(id: string, file: string) {
  try {
    const dir = phoneTranscriptsDir();
    if (!dir) return;
    const target = unusedName(dir, id);
    copyFileSync(file, target, constants.COPYFILE_EXCL);
    phoneTranscriptFile = target;
  } catch (err) {
    phoneTranscriptFile = undefined;
    console.error(`phone transcript not saved: ${String(err)}`);
  }
}

export function log(event: string, data: Record<string, unknown> = {}) {
  const line = { t: new Date().toISOString(), event, ...data };
  const json = redact(JSON.stringify(line)) + "\n";
  appendFileSync(file, json);
  if (sessionFile) appendFileSync(sessionFile, json);
  if (phoneTranscriptFile) {
    try {
      appendFileSync(phoneTranscriptFile, json);
    } catch (err) {
      console.error(`phone transcript not saved: ${String(err)}`);
      phoneTranscriptFile = undefined;
    }
  }
  const detail = Object.keys(data).length ? " " + redact(JSON.stringify(data)).slice(0, 300) : "";
  console.log(`[${line.t.slice(11, 19)}] ${event}${detail}`);
}

export function startSession(meta: Record<string, unknown>): string {
  if (sessionId) endSession("replaced");
  const now = new Date();
  sessionId = now.toISOString().replace(/[:.]/g, "-").slice(0, 19) + "-" + Math.random().toString(36).slice(2, 6);
  sessionFile = join(sessionsDir, `${sessionId}.jsonl`);
  appendFileSync(sessionFile, redact(JSON.stringify({ t: now.toISOString(), event: "session.meta", sessionId, ...meta })) + "\n");
  if (meta.from === "phone") startPhoneTranscript(sessionId, sessionFile);
  log("session.started", { sessionId });
  return sessionId;
}

type SessionEndedListener = (sessionId: string, file: string) => void;
const endedListeners: SessionEndedListener[] = [];

export function onSessionEnded(fn: SessionEndedListener) {
  endedListeners.push(fn);
}

export function endSession(reason: string) {
  if (!sessionId || !sessionFile) return;
  log("session.ended", { sessionId, reason });
  const ended = { id: sessionId, file: sessionFile };
  sessionId = undefined;
  sessionFile = undefined;
  phoneTranscriptFile = undefined;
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
