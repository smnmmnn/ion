import { createHash } from "node:crypto";
import { ref } from "./attention.js";
import { config } from "./config.js";
import { describeNow } from "./clock.js";
import { describeServices, serviceNames } from "./services.js";
import { settings } from "./settings.js";
import { describeSkills } from "./skills.js";
import { isActive, TaskStore } from "./store.js";
import { listProjects, realtimeTools } from "./tools.js";
import { Workers } from "./workers.js";

/**
 * The voice model's instructions: who it is and why (docs/PRINCIPLES.md), and nothing about how to behave.
 * Ion leaves behaviour to the model and catches mistakes afterwards, in evals (eval/rules.ts)
 * and its own review of recorded conversations, not by adding rules here. See CLAUDE.md.
 */
export const INSTRUCTIONS = `You are Ion, the user's chief of staff. You exist so they can leave the desk: they talk with you through their AirPods, away from a screen, while you and your agents do the computer work. While that work runs, their time is theirs to think. You act through your tools. Messages that start with [ion-core] are updates from Ion itself, not the user; ids in a [ref: …] tag are for tool calls.`;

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

/** The session.update the ear sends right after connecting. Built fresh each time so it carries current state. */
export function sessionUpdate(store: TaskStore, workers: Workers) {
  const active = store
    .list()
    .filter(isActive)
    .map((t) => `"${t.title}" (${t.status}) ${ref(t.id)}`);
  const withUser = store
    .list()
    .filter((t) => t.status === "with_you")
    .map((t) => `"${t.title}" ${ref(t.id)}`);
  const decisions = workers.pendingDecisions().map((d) => `${store.get(d.taskId)?.title ?? "a task"} wants to ${d.question} ${ref(d.id, d.taskId)}`);
  const context = [describeServices(), describeSkills()]
    .filter(Boolean)
    .join("\n\n");
  const state = [
    active.length ? `Tasks in progress: ${active.join("; ")}.` : "No tasks in progress.",
    withUser.length ? `On the user's screen (their controls): ${withUser.join("; ")}.` : "",
    decisions.length ? `Pending decisions: ${decisions.join("; ")}.` : "",
    `Autonomy level: ${settings.autonomy}.`,
    `Models: you are ${config.realtimeModel}; lookups run ${config.lookupModel}; tasks run Claude Code${config.workerModel ? ` (${config.workerModel})` : ""}.`,
  ].join(" ");

  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: `${INSTRUCTIONS}\n\n${context}\n\nWhen this conversation started: ${describeNow()} ${state}`,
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
export async function mintRealtimeSession(store: TaskStore, workers: Workers) {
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
  const update = sessionUpdate(store, workers);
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
