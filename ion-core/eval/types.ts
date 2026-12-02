export type OutputItem =
  | { type: "say"; text: string; status?: string }
  | { type: "tool"; name: string; args: string; result?: unknown };

export interface Turn {
  input: { kind: "user" | "notice"; text: string };
  output: OutputItem[];
}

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
