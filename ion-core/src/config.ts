import { homedir } from "node:os";
import { join } from "node:path";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
} catch {}

const expand = (p: string) => (p.startsWith("~") ? join(homedir(), p.slice(1)) : p);

export const config = {
  port: Number(process.env.ION_PORT ?? 7811),
  home: expand(process.env.ION_HOME ?? "~/.ion"),
  claudeDir: expand(process.env.CLAUDE_CONFIG_DIR ?? "~/.claude"),
  openaiKey: process.env.OPENAI_API_KEY ?? "",
  openaiAdminKey: process.env.OPENAI_ADMIN_KEY ?? "",
  realtimeModel: process.env.ION_REALTIME_MODEL ?? "gpt-realtime-2.1",
  voice: process.env.ION_VOICE ?? "marin",
  projectsRoot: expand(process.env.ION_PROJECTS_ROOT ?? "~/Dev"),
  defaultCwd: expand(process.env.ION_DEFAULT_CWD ?? "~"),
  workerModel: process.env.ION_WORKER_MODEL || undefined,
  workerChrome: process.env.ION_WORKER_CHROME !== "0",
  computerUse: process.env.ION_COMPUTER_USE ?? "",
  terminal: process.env.ION_TERMINAL || "Terminal",
  baseBranch: process.env.ION_BASE_BRANCH || "main",
  lookupModel: process.env.ION_LOOKUP_MODEL || "claude-haiku-5-5",
  lookupTimeoutMs: Number(process.env.ION_LOOKUP_TIMEOUT_MS ?? 25000),
  lullMs: Number(process.env.ION_LULL_MS ?? 4000),
  gapMs: Number(process.env.ION_GAP_MS ?? 1500),
  soonMaxWaitMs: Number(process.env.ION_SOON_MAX_WAIT_MS ?? 20000),
  retro: process.env.ION_RETRO !== "0",
  logRedact: process.env.ION_LOG_REDACT !== "0",
  phone: process.env.ION_PHONE === "1",
  phonePort: Number(process.env.ION_PHONE_PORT ?? 7812),
  phoneAwake: process.env.ION_PHONE_AWAKE !== "0",
  phonePush: process.env.ION_PHONE_PUSH === "1",
  phonePushDetail: (process.env.ION_PHONE_PUSH_DETAIL === "generic" ? "generic" : "title") as "title" | "generic",
  phonePushContact: process.env.ION_PHONE_PUSH_CONTACT || "mailto:ion@example.com",
  phonePushHosts: (process.env.ION_PHONE_PUSH_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
  phoneTailnetUser: process.env.ION_PHONE_TAILNET_USER || undefined,
  phoneTranscripts: process.env.ION_PHONE_TRANSCRIPTS === "0" ? "" : expand(process.env.ION_PHONE_TRANSCRIPTS || "~/Documents/Ion/PhoneTranscripts"),
  timezone: process.env.ION_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
};
