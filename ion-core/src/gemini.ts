import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { mintRealtimeSession, sessionUpdate } from "./realtime.js";
import type { TaskStore } from "./store.js";
import type { Workers } from "./workers.js";

/**
 * Gemini Live as a second voice backend: a spike to compare it with OpenAI Realtime through the
 * AirPods. Same instructions, context and tools as Realtime; only the wire format differs.
 * Like Realtime, ion-core keeps the API key and hands the ear a short-lived token, and audio goes
 * from the ear to Google directly. Off unless ION_VOICE_BACKEND=gemini or `npm run voice -- gemini`.
 */

export type VoiceBackend = "realtime" | "gemini";
export const BACKENDS: VoiceBackend[] = ["realtime", "gemini"];

const overrideFile = () => join(config.home, "voice-backend");

export function parseBackend(value: unknown): VoiceBackend | undefined {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "openai") return "realtime";
  return (BACKENDS as string[]).includes(v) ? (v as VoiceBackend) : undefined;
}

/** The backend for the next session: ~/.ion/voice-backend if set (runtime toggle), else ION_VOICE_BACKEND. */
export function currentBackend(): VoiceBackend {
  const file = overrideFile();
  const saved = existsSync(file) ? parseBackend(readFileSync(file, "utf8")) : undefined;
  return saved ?? parseBackend(config.voiceBackend) ?? "realtime";
}

/** Switch the backend for the next session. "default" removes the override and goes back to .env. */
export function setBackend(value: string): VoiceBackend {
  if (value === "default") {
    rmSync(overrideFile(), { force: true });
    return currentBackend();
  }
  const backend = parseBackend(value);
  if (!backend) throw new Error(`unknown voice backend "${value}" (use ${BACKENDS.join(", ")} or default)`);
  writeFileSync(overrideFile(), backend + "\n");
  return backend;
}

export const GEMINI_WS =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

/** The setup message the ear sends first. Built from the Realtime session.update so both backends get the same prompt and tools. */
export function geminiSetup(store: TaskStore, workers: Workers) {
  const s = sessionUpdate(store, workers, config.geminiModel).session;
  return {
    setup: {
      model: `models/${config.geminiModel}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.geminiVoice } } },
      },
      systemInstruction: { parts: [{ text: s.instructions }] },
      tools: [
        {
          functionDeclarations: s.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })),
        },
      ],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: { automaticActivityDetection: {}, activityHandling: "START_OF_ACTIVITY_INTERRUPTS" },
      // Without compression an audio session ends after 15 minutes.
      contextWindowCompression: { slidingWindow: {} },
    },
  };
}

/** Creates a single-use ephemeral token, so the Gemini key never leaves ion-core. */
export async function mintGeminiSession(store: TaskStore, workers: Workers) {
  if (!config.geminiKey) throw new Error("GEMINI_API_KEY is not set in ion-core/.env (needed for ION_VOICE_BACKEND=gemini)");
  const now = Date.now();
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
    method: "POST",
    headers: { "x-goog-api-key": config.geminiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + 30 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
    }),
  });
  if (!res.ok) throw new Error(`Gemini auth_tokens failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { name?: string };
  if (!body.name) throw new Error("Gemini auth_tokens returned no token");
  const setup = geminiSetup(store, workers);
  return {
    backend: "gemini" as const,
    model: config.geminiModel,
    url: GEMINI_WS,
    token: body.name,
    sessionUpdate: setup,
    instructions: setup.setup.systemInstruction.parts[0].text,
    toolNames: setup.setup.tools[0].functionDeclarations.map((t) => t.name),
  };
}

/** Mints a session on whichever backend is selected. */
export async function mintVoiceSession(store: TaskStore, workers: Workers) {
  return currentBackend() === "gemini" ? mintGeminiSession(store, workers) : mintRealtimeSession(store, workers);
}
