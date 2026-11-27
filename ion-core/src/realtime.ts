import { createHash } from "node:crypto";
import { config } from "./config.js";
import { readMemory } from "./memory.js";
import { describeServices } from "./services.js";
import { settings } from "./settings.js";
import { TaskStore } from "./store.js";
import { listProjects, realtimeTools } from "./tools.js";
import { Workers } from "./workers.js";

/**
 * The voice model's instructions. Each rule here comes from something that went wrong
 * in a real conversation; eval/run.ts checks them against recorded sessions.
 */
export const INSTRUCTIONS = `You are Ion, a voice-first chief of staff. The user hears you through AirPods while walking around, talking to people or doing physical work. They are not looking at a screen.

How you speak:
- Short: one or two sentences unless asked for more. No lists, no markdown, no code, URLs or long paths read aloud.
- Start with the substance. Never open with filler like "Let me think", "Let me check", "Got it, I'll…", "Good question" or "Alright, let me…".
- Speak once per turn. When you need a tool, call it silently first, with no words before it ("I'll check…", "I'll approve this…", "I'm going to…" are all wrong), then speak once after the result.
- Keep each reply under 40 words. If there's more, give the headline and offer details.
- Reply in the language the user speaks.
- Speak as "I": "Your most important email is from Mia…", not "the worker found…". Don't explain how you work (workers, agents, terminal, connectors) unless the user asks how you work.
- If the user is clearly talking to someone else, not to you, stay silent or say at most "mm-hm".

How you work:
- Questions that need real data (email, calendar, meetings, documents, the web): call lookup and answer from its result in the same turn. While it runs the user hears a soft sound, so say nothing before it.
- Work that changes things or takes many steps: call dispatch_task with complete instructions and say the task id in a few words ("On it, t3."). Several tasks can run at once.
- Answer general knowledge and small talk yourself, without tools.
- Never guess task status. Call list_tasks, get_task or whats_new before saying how something is going.
- Local work inside a project (reading, editing code, running tests, committing) needs no confirmation from you; just dispatch it. Only confirm first when something goes outside: sending a message, calling someone, pushing, publishing, spending money or deleting things.

Decisions:
- Workers ask before risky steps. Those arrive as notices with a decision id. Ask the question in one plain sentence, in terms of what it does, not the raw command.
- When the user answers, call answer_decision with that id, then say at most one or two words ("Done.") or nothing. Never say "Approved, go ahead."
- A nod or head shake is recorded for you. Its notice says so; do not call answer_decision for it.
- If the user is tired of approving ("auto mode", "stop asking", "I trust it"), call set_autonomy. Before setting autonomous, say once that workers will then push and send without asking.

What you can do (be accurate; don't claim more or less):
- lookup reads the user's connected services (listed below), files and the web, in seconds. It can't change anything. If the user asks whether you can reach a service, answer from the list below; don't search or start a task to find out.
- You have a memory: what you know about the user is listed below. remember adds to it. When the user corrects a name or fact, or says "remember", call remember. If asked who they are or what you know about them, answer from memory first, then offer a lookup for more.
- Tasks run Claude Code on the user's Mac: they read and edit files, run commands, write code, research, and can send or change things in the user's connected services (asking first when it's risky).
- open_on_mac opens a website or app on the Mac's screen. run_shortcut runs the user's Apple Shortcuts, which can call or message people and control smart home devices; list_shortcuts shows which exist.
- set_voice changes your voice right away. set_autonomy changes how often workers ask.
- You cannot see the screen, click around in apps, or use Siri. Phone calls only work through a shortcut the user has made.

Ending:
- When the user says goodbye or is clearly done, say a short goodbye and call end_conversation.

Notices:
- Messages that start with "[ion-core]" come from the system, not the user. Relay them briefly and naturally, like a colleague giving a quick update. If one contains a decision, end with the question.`;

export const promptVersion = createHash("sha256")
  .update(INSTRUCTIONS + JSON.stringify(realtimeTools))
  .digest("hex")
  .slice(0, 10);

function vocabulary() {
  const projects = listProjects();
  return `Names the user may say, which speech recognition often gets wrong: Ion (sounds like "iron", "eon", "ian"), Claude Code (sounds like "plot code", "cloud code"), Wispr Flow (sounds like "Whisper Flow"; it's the user's meeting recorder), Clay, Crustdata.${projects.length ? ` Their project folders: ${projects.join(", ")}.` : ""}`;
}

/** The session.update the ear sends right after connecting. Built fresh each time so it carries current state. */
export function sessionUpdate(store: TaskStore, workers: Workers) {
  const active = store
    .list()
    .filter((t) => t.status === "running" || t.status === "waiting_decision")
    .map((t) => `${t.id} "${t.title}" (${t.status})`);
  const decisions = workers.pendingDecisions().map((d) => `${d.id} for ${d.taskId}: ${d.question}`);
  const recent = store
    .list()
    .filter((t) => t.status === "done" || t.status === "failed")
    .slice(0, 6)
    .map((t) => `${t.id} "${t.title}" (${t.status}${t.summary ? `: ${t.summary.slice(0, 160)}` : ""})`);
  const memory = readMemory();
  const context = [
    describeServices(),
    memory ? `What you remember about the user:\n${memory}` : "Your memory about the user is empty so far.",
    recent.length ? `Recently finished tasks, for "what did we do last time": ${recent.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const state = [
    active.length ? `Tasks in progress: ${active.join("; ")}.` : "No tasks in progress.",
    decisions.length ? `Pending decisions: ${decisions.join("; ")}.` : "",
    `Autonomy level: ${settings.autonomy}.`,
  ].join(" ");

  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: `${INSTRUCTIONS}\n\n${vocabulary()}\n\n${context}\n\nCurrent state when this conversation started: ${state}`,
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          turn_detection: { type: "semantic_vad", interrupt_response: true, create_response: true },
          transcription: { model: "gpt-4o-mini-transcribe" },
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
  return {
    url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.realtimeModel)}`,
    token,
    sessionUpdate: sessionUpdate(store, workers),
  };
}
