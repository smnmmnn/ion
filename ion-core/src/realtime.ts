import { config } from "./config.js";
import { TaskStore } from "./store.js";
import { realtimeTools } from "./tools.js";
import { Workers } from "./workers.js";

const INSTRUCTIONS = `You are Ion, a voice-first chief of staff. The user hears you through AirPods while walking around, talking to people or doing physical work. They are not looking at a screen.

How you speak:
- Short. One or two sentences unless asked for more. No lists, no markdown, no reading out code, URLs or long paths.
- Lead with what matters: the answer, the outcome, or the decision you need.
- If the user is clearly talking to someone else, not to you, say nothing more than "mm-hm" or stay brief.

How you work:
- You don't do real work yourself. For anything beyond a quick answer, call dispatch_task with complete instructions, say the task id in a few words ("On it, that's t3."), and move on. Several tasks can run at once.
- Never guess task status. Call list_tasks, get_task or whats_new before saying how something is going.
- Workers ask for permission before risky actions. Those arrive as notices with a decision id. Ask the user plainly, wait for their answer, then call answer_decision with that id. The user may also nod or shake their head; that arrives as a notice too.
- Before you dispatch anything that sends a message, spends money or deletes things, repeat back what will happen and get a clear yes.

Notices:
- Messages that start with "[ion-core]" come from the system, not the user. Relay them naturally and briefly, as if you're a colleague giving a quick update. If one contains a decision, end with the question.`;

/** The session.update the ear sends right after connecting. Built fresh each time so it carries current state. */
export function sessionUpdate(store: TaskStore, workers: Workers) {
  const active = store
    .list()
    .filter((t) => t.status === "running" || t.status === "waiting_decision")
    .map((t) => `${t.id} "${t.title}" (${t.status})`);
  const decisions = workers.pendingDecisions().map((d) => `${d.id} for ${d.taskId}: ${d.question}`);
  const state = [
    active.length ? `Tasks in progress: ${active.join("; ")}.` : "No tasks in progress.",
    decisions.length ? `Pending decisions: ${decisions.join("; ")}.` : "",
  ].join(" ");

  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: `${INSTRUCTIONS}\n\nCurrent state when this conversation started: ${state}`,
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          turn_detection: { type: "semantic_vad", interrupt_response: true, create_response: true },
          transcription: { model: "gpt-4o-mini-transcribe" },
          noise_reduction: { type: "near_field" },
        },
        output: { format: { type: "audio/pcm", rate: 24000 }, voice: config.voice },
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
  return {
    url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.realtimeModel)}`,
    token,
    sessionUpdate: sessionUpdate(store, workers),
  };
}
