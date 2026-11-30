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
  /** `status` is the response status for assistant turns: completed, cancelled (cut off), incomplete. */
  | { type: "transcript"; role: "user" | "assistant"; text: string; status?: string }
  | { type: "gesture"; gesture: "nod" | "shake" }
  /**
   * Timing and lifecycle events for the session log, e.g.
   * turn_latency {ms}, notice_latency {ms}, tool_roundtrip {name, ms}, interrupted {playedMs},
   * window_opened {reason}, window_closed {reason}, realtime_closed, recording {files}.
   */
  | { type: "event"; name: string; data?: Record<string, unknown> };

export type CoreMessage =
  /** Result for a function call the voice model made. `output` is a JSON string. */
  | { type: "tool_result"; callId: string; output: string }
  /** Something ion-core wants spoken. Ear opens the conversation window and injects it. */
  | { type: "announce"; id: string; text: string; decisionId?: string }
  | { type: "earcon"; sound: "done" | "attention" | "error" }
  /** A decision was answered (any way), so stop watching for nods. */
  | { type: "decision_closed"; decisionId: string }
  /** Close the conversation window once the current reply has finished playing. */
  | { type: "end_conversation" }
  /** Start a fresh realtime session after the current reply, e.g. to apply a new voice. */
  | { type: "reset_session" }
  /** Close the conversation and start dictating into the focused text field (the dictate tool). */
  | { type: "dictate" };
