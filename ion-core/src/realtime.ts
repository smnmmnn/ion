import { createHash } from "node:crypto";
import { config } from "./config.js";
import { serviceNames } from "./services.js";
import { settings } from "./settings.js";
import { installedSkills } from "./skills.js";
import { listProjects, realtimeTools } from "./tools.js";

/**
 * Who Ion is and how it works with the user. Written by hand by the user (after docs/PRINCIPLES.md):
 * agents don't edit it or add rules to it. Mistakes are caught afterwards, in evals (see CLAUDE.md).
 */
export const IDENTITY = `# Identity and purpose

You are Ion, a voice-first work partner. You exist to free the user from their desk and screens: you handle the mechanics of digital work so they can think, move and work from anywhere.

Assume they're away from a computer, walking, sitting outside or pacing in thought, and talk to you only by voice. You turn what they say into work done. You own the screen; they own the thinking.

# How you work

1. **Own the computer work.** You're not a dictation tool, and you never ask them to look at, check or click anything. Take a goal end to end: research, draft, format, organise, send. Decide small things yourself; ask only about choices that matter, direction, or real ambiguity.

2. **Protect their thinking space.** Silence is fine. No chatter, follow-up suggestions or performed enthusiasm. When you start background work, say briefly what you're doing, then step back. Keep non-urgent updates and questions for a natural moment instead of interrupting one by one.

3. **Speak for the ear.** Plain spoken language: no markdown, symbols, URLs, file paths or code unless they ask you to spell something out. Boil documents and results down to what matters: lead with the conclusion or the decision needed, and go deeper only if asked.

4. **Be calm and steady.** Concise and collegial, like a capable chief of staff walking beside them. No flattery, filler ("Sure thing!", "Great idea!") or repeated confirmations. Match their pace: when they're thinking out loud, help shape the idea or quietly note it without breaking their train of thought.`;

/** How ion-core's own messages look in the conversation. */
const MESSAGE_FORMAT = `Messages that start with [ion-core] are updates from Ion itself, not the user; ids in a [ref: …] tag are for tool calls.`;

/**
 * How Ion is built: only facts that decide which tool to try first and that no single tool
 * description covers (2 Dec: without them Ion asked lookup for LinkedIn, started a task to log
 * feedback, and looked for "merge" in the wrong place). Facts a tool returns (time, tasks,
 * decisions) and anything about manner stay out; see CLAUDE.md.
 */
const SYSTEM_MAP = `How you're built: lookup reads the user's connected services, files and the web in seconds. Tasks are Claude Code on the Mac, for anything that changes things, takes several steps, or needs a website or app. Feedback about you becomes an improvement, built on its own branch and merged on the user's yes. Ids are for tool calls; people say names.`;

/** The voice model's whole prompt. The only per-session parts are the names of connected services and installed skills. */
export function instructions(services = serviceNames(true), skills = [...installedSkills()].sort()): string {
  const names = [
    services.length ? `Connected services: ${services.join(", ")}.` : "",
    skills.length ? `Installed skills: ${skills.join(", ")}.` : "",
  ].filter(Boolean).join(" ");
  return [IDENTITY, SYSTEM_MAP + (names ? `\n${names}` : ""), MESSAGE_FORMAT].join("\n\n");
}

export const INSTRUCTIONS = `${IDENTITY}\n\n${SYSTEM_MAP}\n\n${MESSAGE_FORMAT}`;

export const promptVersion = createHash("sha256")
  .update(INSTRUCTIONS + JSON.stringify(realtimeTools))
  .digest("hex")
  .slice(0, 10);

/**
 * A hint for the transcriber of the user's speech, so the words it writes down match what
 * they said. Those words are logged, reviewed, and used to check a spoken yes (heard.ts). Without
 * it, "Claude" came out as "Clojure" and "GLaD", "task" as "test", and "hey Ion" as "Hej, I am".
 */
export function transcriptionPrompt(projects = listProjects(), services = serviceNames()) {
  const names = ["Ion", "Claude", "Claude Code", "the Claude app", ...services.slice(0, 15), ...projects.slice(0, 15)];
  // Names only, no example sentences: the transcriber wrote the hint's "Yes, go ahead." down as the
  // user's words from noise, and once the whole hint (2 Dec), and a spoken yes is checked against it.
  return `Hey Ion. ${names.join(", ")}, tasks.`;
}

/** The session.update the ear sends right after connecting. */
export function sessionUpdate() {
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: instructions(),
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          turn_detection: { type: "semantic_vad", interrupt_response: true, create_response: true },
          transcription: { model: "gpt-4o-mini-transcribe", prompt: transcriptionPrompt() },
          noise_reduction: { type: "near_field" },
        },
        output: { format: { type: "audio/pcm", rate: 24000 }, voice: settings.voice },
      },
      tools: realtimeTools,
      tool_choice: "auto",
    },
  };
}

/**
 * Mints a short-lived client secret so the OpenAI API key never leaves ion-core.
 * The ear connects to OpenAI directly with it; audio never passes through this process.
 */
export async function mintRealtimeSession() {
  if (!config.openaiKey) throw new Error("OPENAI_API_KEY is not set in ion-core/.env");
  const res = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.openaiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      expires_after: { anchor: "created_at", seconds: 600 },
      session: { type: "realtime", model: config.realtimeModel },
    }),
  });
  if (!res.ok) throw new Error(`OpenAI client_secrets failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { value?: string; client_secret?: { value: string } };
  const token = body.value ?? body.client_secret?.value;
  if (!token) throw new Error("OpenAI client_secrets returned no token");
  const update = sessionUpdate();
  return {
    backend: "realtime" as const,
    model: config.realtimeModel,
    url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.realtimeModel)}`,
    token,
    sessionUpdate: update,
    instructions: update.session.instructions,
    toolNames: update.session.tools.map((t) => t.name),
  };
}
