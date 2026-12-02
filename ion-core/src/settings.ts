import { join } from "node:path";
import { config } from "./config.js";
import { log } from "./log.js";
import { readJson, writeJson } from "./util.js";

export type Autonomy = "careful" | "balanced" | "autonomous";
export const AUTONOMY_LEVELS: Autonomy[] = ["careful", "balanced", "autonomous"];

export const VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"] as const;

interface Settings {
  voice: string;
  autonomy: Autonomy;
}

export const FALLBACK_VOICE = "marin";

export function parseVoice(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const voice = value.trim().toLowerCase();
  return (VOICES as readonly string[]).includes(voice) ? voice : undefined;
}

const file = join(config.home, "settings.json");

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
    const saved = readJson<Partial<Settings>>(file, {});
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
    writeJson(file, this.data);
  }
}

export const settings = new SettingsStore();
