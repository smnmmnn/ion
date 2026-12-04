export type VoiceState = "idle" | "listening" | "user_speaking" | "agent_speaking";

export type EarMessage =
  | { type: "hello"; version: string; listenMode: "wake" | "press" }
  | { type: "headset"; connected: boolean; name?: string }
  | { type: "voice_state"; state: VoiceState }
  | { type: "tool_call"; callId: string; name: string; arguments: string }
  | { type: "transcript"; role: "user" | "assistant"; text: string; status?: string }
  | { type: "gesture"; gesture: "nod" | "shake" }
  | { type: "mic_taken"; taken: boolean; by?: string[] }
  | { type: "event"; name: string; data?: Record<string, unknown> };

export type CoreMessage =
  | { type: "tool_result"; callId: string; output: string }
  | { type: "announce"; id: string; text: string; decisionId?: string }
  | { type: "earcon"; sound: "done" | "attention" | "error" }
  | { type: "decision_closed"; decisionId: string }
  | { type: "end_conversation" }
  | { type: "reset_session" }
  | { type: "standby"; on: boolean };
