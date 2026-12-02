import { homedir } from "node:os";
import { join } from "node:path";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
} catch {
  // no .env file: fall back to the process environment
}

const expand = (p: string) => (p.startsWith("~") ? join(homedir(), p.slice(1)) : p);

export const config = {
  port: Number(process.env.ION_PORT ?? 7811),
  home: expand(process.env.ION_HOME ?? "~/.ion"),
  openaiKey: process.env.OPENAI_API_KEY ?? "",
  /** Optional OpenAI admin key, only used to read what Ion spends (the `spending` tool). */
  openaiAdminKey: process.env.OPENAI_ADMIN_KEY ?? "",
  realtimeModel: process.env.ION_REALTIME_MODEL ?? "gpt-realtime-2.1",
  /**
   * Voice backend for new sessions: "realtime" (OpenAI, the default) or "gemini" (Gemini Live, a spike).
   * `npm run voice -- gemini|realtime` switches it at runtime (~/.ion/voice-backend); see src/gemini.ts.
   */
  voiceBackend: process.env.ION_VOICE_BACKEND ?? "realtime",
  /** Gemini API key (paid tier: free-tier data may be used to train Google's models). Only for the gemini backend. */
  geminiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.ION_GEMINI_MODEL ?? "gemini-3.8-live",
  geminiVoice: process.env.ION_GEMINI_VOICE ?? "Kore",
  voice: process.env.ION_VOICE ?? "marin",
  projectsRoot: expand(process.env.ION_PROJECTS_ROOT ?? "~/Dev"),
  defaultCwd: expand(process.env.ION_DEFAULT_CWD ?? "~"),
  /** Empty means: use whatever model your Claude Code setup defaults to. */
  workerModel: process.env.ION_WORKER_MODEL || undefined,
  /** Give tasks the user's Chrome (Claude in Chrome) for sites without an API. ION_WORKER_CHROME=0 turns it off. */
  workerChrome: process.env.ION_WORKER_CHROME !== "0",
  /**
   * Where "my controls" opens a task's session: "Terminal" (default), "iTerm", or a shell command with
   * {command} where the session's command goes, e.g. "open -na Ghostty --args -e /bin/zsh -lc {command}".
   */
  terminal: process.env.ION_TERMINAL || "Terminal",
  /** The Ion repo's main branch: improvements are built from it and merged into it. */
  baseBranch: process.env.ION_BASE_BRANCH || "main",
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
  /** During a conversation, how long nobody must talk before a "now" notice (decision, failure) is spoken. */
  gapMs: Number(process.env.ION_GAP_MS ?? 1500),
  /** A "soon" notice that has waited this long for a lull is spoken at the next short gap instead. */
  soonMaxWaitMs: Number(process.env.ION_SOON_MAX_WAIT_MS ?? 20000),
  /** Review each finished conversation and propose fixes (src/retro.ts). ION_RETRO=0 turns it off. */
  retro: process.env.ION_RETRO !== "0",
  /** Mask email addresses and the home folder path in logs and session files. ION_LOG_REDACT=0 turns it off. */
  logRedact: process.env.ION_LOG_REDACT !== "0",
  /** Time zone for current_time and the date in instructions. Empty: the Mac's. */
  timezone: process.env.ION_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
};
