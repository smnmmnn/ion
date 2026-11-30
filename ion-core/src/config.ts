import { homedir } from "node:os";
import { join } from "node:path";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
} catch {
  // no .env file: fall back to the process environment
}

export type VoiceBackend = "live" | "realtime";

/** "live" (any case) selects GPT-Live; empty or anything else is Realtime, the default. */
export function parseVoiceBackend(value: string | undefined): VoiceBackend {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "live") return "live";
  if (v && v !== "realtime") console.error(`ION_VOICE_BACKEND="${value}" is not "live" or "realtime"; using realtime`);
  return "realtime";
}

const expand = (p: string) => (p.startsWith("~") ? join(homedir(), p.slice(1)) : p);

export const config = {
  port: Number(process.env.ION_PORT ?? 7811),
  home: expand(process.env.ION_HOME ?? "~/.ion"),
  openaiKey: process.env.OPENAI_API_KEY ?? "",
  realtimeModel: process.env.ION_REALTIME_MODEL ?? "gpt-realtime-2.1",
  /**
   * Voice backend ion-ear talks to: "realtime" (OpenAI Realtime, the default) or "live" (GPT-Live,
   * experimental). Set ION_VOICE_BACKEND=live to try GPT-Live. Also the default for npm run bench:voice.
   */
  voiceBackend: parseVoiceBackend(process.env.ION_VOICE_BACKEND),
  liveModel: process.env.ION_LIVE_MODEL || "gpt-live-1.1",
  /** GPT-Live WebSocket; ion-core relays ion-ear to it (Live has no short-lived client tokens). */
  liveURL: process.env.ION_LIVE_URL || "wss://api.openai.com/v1/live/sessions",
  /** Backend model GPT-Live delegates Ion's tools to (Responses delegation). */
  liveDelegateModel: process.env.ION_LIVE_DELEGATE_MODEL || "gpt-6-luna",
  voice: process.env.ION_VOICE ?? "marin",
  projectsRoot: expand(process.env.ION_PROJECTS_ROOT ?? "~/Dev"),
  defaultCwd: expand(process.env.ION_DEFAULT_CWD ?? "~"),
  /** Empty means: use whatever model your Claude Code setup defaults to. */
  workerModel: process.env.ION_WORKER_MODEL || undefined,
  /** Give tasks the user's Chrome (Claude in Chrome) for sites without an API. ION_WORKER_CHROME=0 turns it off. */
  workerChrome: process.env.ION_WORKER_CHROME !== "0",
  /** Model for the quick read-only `lookup` path. Picked for speed; any Claude Code model name works. */
  lookupModel: process.env.ION_LOOKUP_MODEL || "claude-haiku-5-5",
  lookupTimeoutMs: Number(process.env.ION_LOOKUP_TIMEOUT_MS ?? 25000),
  /** Speech-to-text model for dictation. gpt-4o-transcribe was faster in testing but dropped whole sentences. */
  transcribeModel: process.env.ION_TRANSCRIBE_MODEL || "gpt-transcribe",
  /** Small OpenAI model that tidies dictated text (fillers, self-corrections, punctuation). "off" uses simple rules only. */
  dictateModel: process.env.ION_DICTATE_MODEL || "gpt-4.1-mini",
  /** How long the cleanup model may take before the rule-based text is pasted instead. */
  dictateTimeoutMs: Number(process.env.ION_DICTATE_TIMEOUT_MS ?? 6000),
  /** How long the user must be quiet before a "soon" notice is spoken. */
  lullMs: Number(process.env.ION_LULL_MS ?? 4000),
  /** Review each finished conversation and propose fixes (src/retro.ts). ION_RETRO=0 turns it off. */
  retro: process.env.ION_RETRO !== "0",
};
