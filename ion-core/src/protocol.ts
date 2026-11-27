/**
 * Messages between ion-ear (Swift, owns audio + the realtime voice session)
 * and ion-core (this process, owns tools, tasks, workers and attention).
 * Transport: JSON text frames on ws://127.0.0.1:<port>/ear, authenticated with
 * the bearer token in ~/.ion/token.
 */

export type VoiceState = "idle" | "listening" | "user_speaking" | "agent_speaking";

export type EarMessage =
  | { type: "hello"; version: string; listenMode: "wake" | "press" }
  | { type: "headset"; connected: boolean; name?: string }
  | { type: "voice_state"; state: VoiceState }
  | { type: "tool_call"; callId: string; name: string; arguments: string }
  | { type: "transcript"; role: "user" | "assistant"; text: string }
  | { type: "gesture"; gesture: "nod" | "shake" };

export type CoreMessage =
  /** Result for a function call the voice model made. `output` is a JSON string. */
  | { type: "tool_result"; callId: string; output: string }
  /** Something ion-core wants spoken. Ear opens the conversation window and injects it. */
  | { type: "announce"; id: string; text: string; decisionId?: string }
  | { type: "earcon"; sound: "done" | "attention" | "error" };
