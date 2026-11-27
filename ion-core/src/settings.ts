import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { log } from "./log.js";

/**
 * careful    – ask before anything that isn't a known read or local build/test step
 * balanced   – ask only before risky steps: pushing, publishing, deleting, sending, edits outside the project
 * autonomous – never ask; workers just do it
 */
export type Autonomy = "careful" | "balanced" | "autonomous";
export const AUTONOMY_LEVELS: Autonomy[] = ["careful", "balanced", "autonomous"];

/** Voices the Realtime API accepts. A wrong name would only fail when a session starts. */
export const VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"] as const;

interface Settings {
  voice: string;
  autonomy: Autonomy;
}

export const FALLBACK_VOICE = "marin";

/**
 * Normalise a voice name and check it against VOICES. Returns undefined for an unknown name
 * so the caller can fall back and say so in the log.
 */
export function parseVoice(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const voice = value.trim().toLowerCase();
  return (VOICES as readonly string[]).includes(voice) ? voice : undefined;
}

const file = join(config.home, "settings.json");

/** Things you change by voice. Persisted in ~/.ion/settings.json; .env values are only the starting point. */
class SettingsStore {
  private data: Settings;

  constructor() {
    let envVoice = parseVoice(config.voice);
    if (!envVoice) {
      log("settings.voice_invalid", {
        source: "ION_VOICE",
        value: config.voice,
        fallback: FALLBACK_VOICE,
        message: `ION_VOICE "${config.voice}" is not a known voice (${VOICES.join(", ")}); using ${FALLBACK_VOICE}`,
      });
      envVoice = FALLBACK_VOICE;
    }
    const defaults: Settings = { voice: envVoice, autonomy: "balanced" };
    let saved: Partial<Settings> = {};
    try {
      if (existsSync(file)) saved = JSON.parse(readFileSync(file, "utf8")) as Partial<Settings>;
    } catch {
      // unreadable settings: start from defaults
    }
    this.data = { ...defaults, ...saved };
    const savedVoice = parseVoice(this.data.voice);
    if (!savedVoice) {
      log("settings.voice_invalid", {
        source: file,
        value: this.data.voice,
        fallback: defaults.voice,
        message: `Saved voice "${String(this.data.voice)}" is not a known voice; using ${defaults.voice}`,
      });
    }
    this.data.voice = savedVoice ?? defaults.voice;
    if (!AUTONOMY_LEVELS.includes(this.data.autonomy)) this.data.autonomy = defaults.autonomy;
  }

  get voice() {
    return this.data.voice;
  }

  get autonomy() {
    return this.data.autonomy;
  }

  set(patch: Partial<Settings>) {
    Object.assign(this.data, patch);
    writeFileSync(file, JSON.stringify(this.data, null, 2));
  }
}

export const settings = new SettingsStore();
