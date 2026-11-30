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
  realtimeModel: process.env.ION_REALTIME_MODEL ?? "gpt-realtime-2.1",
  /**
   * Experimental GPT-Live test path (branch exp/gpt-live). Only bench/voice.ts uses these;
   * ion-ear and /realtime/session always use Realtime above, whatever is set here.
   */
  liveModel: process.env.ION_LIVE_MODEL || "gpt-live-1.1",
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
  /** How long the user must be quiet before a "soon" notice is spoken. */
  lullMs: Number(process.env.ION_LULL_MS ?? 4000),
};
