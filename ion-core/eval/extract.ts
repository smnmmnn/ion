/**
 * Turns a recorded conversation into an eval case.
 *
 *   npm run eval:extract -- ~/.ion/sessions/<id>.jsonl
 *   npm run eval:extract -- ~/.ion/core.log.jsonl --from 2026-11-27T13:31 --to 2026-11-27T13:52 --name first-run
 *
 * Writes ~/.ion/eval-cases/<name>.json (or ION_EVAL_CASES). Cases are real conversations,
 * so they stay on this Mac and out of the repo.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { EvalCase, Turn } from "./types.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { from: { type: "string" }, to: { type: "string" }, name: { type: "string" } },
});
const source = positionals[0];
if (!source) {
  console.error("usage: npm run eval:extract -- <session.jsonl | core.log.jsonl> [--from ISO] [--to ISO] [--name NAME]");
  process.exit(1);
}

type Event = { t: string; event: string; [k: string]: unknown };
const events = readFileSync(source, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Event)
  .filter((e) => (!values.from || e.t >= values.from) && (!values.to || e.t <= values.to));

const meta = events.find((e) => e.event === "session.meta");
const queuedText = new Map<string, string>();
const turns: Turn[] = [];
let current: Turn | undefined;

for (const e of events) {
  switch (e.event) {
    case "notice.queued":
      queuedText.set(String(e.id), String(e.text));
      break;
    case "notice.delivered": {
      const text = String(e.text ?? queuedText.get(String(e.id)) ?? "");
      if (!text) break;
      current = { input: { kind: "notice", text }, output: [] };
      turns.push(current);
      break;
    }
    case "said.user": {
      const text = String(e.text ?? "").trim();
      if (!text) break;
      current = { input: { kind: "user", text }, output: [] };
      turns.push(current);
      break;
    }
    case "said.assistant":
      current?.output.push({ type: "say", text: String(e.text), ...(e.status ? { status: String(e.status) } : {}) });
      break;
    case "tool.call":
      current?.output.push({ type: "tool", name: String(e.name), args: String(e.args ?? "{}") });
      break;
    case "tool.result": {
      const pending = current?.output.find((o) => o.type === "tool" && o.name === e.name && o.result === undefined);
      if (pending && pending.type === "tool") pending.result = e.output;
      break;
    }
  }
}

const name = values.name ?? basename(source, ".jsonl");
const evalCase: EvalCase = {
  id: name,
  source,
  recordedAt: events[0]?.t ?? "",
  recordedPromptVersion: String(meta?.promptVersion ?? "legacy"),
  turns,
};
const casesDir = process.env.ION_EVAL_CASES ?? join(process.env.ION_HOME ?? join(homedir(), ".ion"), "eval-cases");
const out = join(casesDir, `${name}.json`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(evalCase, null, 2) + "\n");
console.log(`Wrote ${out}: ${turns.length} turns (${turns.filter((t) => t.input.kind === "user").length} from the user).`);
