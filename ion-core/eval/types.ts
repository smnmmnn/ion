/** What Ion did in reply to one input, in order. */
export type OutputItem =
  | { type: "say"; text: string; status?: string }
  | { type: "tool"; name: string; args: string; result?: unknown };

export interface Turn {
  /** A user utterance, or a notice ion-core injected ("[ion-core] ..."). */
  input: { kind: "user" | "notice"; text: string };
  output: OutputItem[];
}

/** A past conversation, extracted from the logs, that can be replayed against new instructions. */
export interface EvalCase {
  id: string;
  source: string;
  recordedAt: string;
  recordedPromptVersion: string;
  turns: Turn[];
}

export interface Issue {
  rule: string;
  turn: number;
  detail: string;
}
