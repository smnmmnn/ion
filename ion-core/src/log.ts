import { appendFileSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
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
let phoneTranscript: { file: string; behind: boolean } | undefined;

export function phoneTranscriptsDir(): string | undefined {
  if (!config.phone || !config.phoneTranscripts) return undefined;
  mkdirSync(config.phoneTranscripts, { recursive: true });
  return config.phoneTranscripts;
}

export function phoneTranscriptsWritable(): true | string {
  const dir = phoneTranscriptsDir();
  if (!dir) return "off";
  const probe = join(dir, `.ion-write-check-${process.pid}`);
  try {
    writeFileSync(probe, "");
    unlinkSync(probe);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code ?? String(err);
  }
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

export function catchUpTranscript(source: string, target: string): "copied" | "extended" | "same" | "kept" {
  if (!existsSync(target)) {
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    return "copied";
  }
  const have = readFileSync(target);
  const want = readFileSync(source);
  if (want.length >= have.length && want.subarray(0, have.length).equals(have)) {
    if (want.length === have.length) return "same";
    appendFileSync(target, want.subarray(have.length));
    return "extended";
  }
  return "kept";
}

export function syncPhoneTranscripts(fromDir = sessionsDir): { copied: number; extended: number; kept: number } {
  const result = { copied: 0, extended: 0, kept: 0 };
  const dir = phoneTranscriptsDir();
  if (!dir || !existsSync(fromDir)) return result;
  for (const name of readdirSync(fromDir).filter((f) => f.endsWith(".jsonl")).sort()) {
    const source = join(fromDir, name);
    if (!isPhoneSession(source)) continue;
    const outcome = catchUpTranscript(source, join(dir, name));
    if (outcome !== "same") result[outcome]++;
  }
  return result;
}

function transcriptError(err: unknown) {
  const line = { t: new Date().toISOString(), event: "phone.transcript_error", error: redact(String(err)).slice(0, 300) };
  appendFileSync(file, JSON.stringify(line) + "\n");
  if (sessionFile) appendFileSync(sessionFile, JSON.stringify(line) + "\n");
  console.error(`phone transcript not saved yet, will catch up: ${line.error}`);
}

function startPhoneTranscript(id: string, source: string) {
  try {
    const dir = phoneTranscriptsDir();
    if (!dir) return;
    const target = unusedName(dir, id);
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    phoneTranscript = { file: target, behind: false };
  } catch (err) {
    transcriptError(err);
  }
}

function mirrorToTranscript(json: string) {
  const t = phoneTranscript;
  if (!t || !sessionFile) return;
  try {
    if (t.behind) {
      if (catchUpTranscript(sessionFile, t.file) === "kept") throw new Error(`${t.file} no longer matches the session`);
      t.behind = false;
    } else {
      appendFileSync(t.file, json);
    }
  } catch (err) {
    if (!t.behind) transcriptError(err);
    t.behind = true;
  }
}

export function log(event: string, data: Record<string, unknown> = {}) {
  const line = { t: new Date().toISOString(), event, ...data };
  const json = redact(JSON.stringify(line)) + "\n";
  appendFileSync(file, json);
  if (sessionFile) appendFileSync(sessionFile, json);
  mirrorToTranscript(json);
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
  if (phoneTranscript?.behind) mirrorToTranscript("");
  sessionId = undefined;
  sessionFile = undefined;
  phoneTranscript = undefined;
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
