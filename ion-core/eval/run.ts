/**
 * Replays recorded conversations against the current instructions and tools, then checks
 * both the recording and the replay against the rules in rules.ts plus an LLM judge.
 *
 *   npm run eval                      # every case in ~/.ion/eval-cases (ION_EVAL_CASES)
 *   npm run eval -- first-run         # one case
 *   npm run eval -- --no-judge        # rules only, no Claude call
 *   npm run eval -- --turns 20        # only the first 20 turns of each case
 *
 * The replay is text-only: user utterances are sent as text and tools return what they
 * returned in the recording (or a stand-in when the replay calls something new). It costs
 * OpenAI Realtime text tokens; the judge runs on your Claude Code login.
 * Results go to ~/.ion/evals/<time>-<promptVersion>.json.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import WebSocket from "ws";
import { checkTurns, RULES } from "./rules.js";
import type { EvalCase, Issue, OutputItem, Turn } from "./types.js";

// Load the real .env (for OPENAI_API_KEY), but keep the replay's task store away from ~/.ion.
const realHome = process.env.ION_HOME ?? join(homedir(), ".ion");
process.env.ION_HOME = mkdtempSync(join(tmpdir(), "ion-eval-"));
const { config } = await import("../src/config.js");
const { sessionUpdate, promptVersion, INSTRUCTIONS } = await import("../src/realtime.js");
const { TaskStore } = await import("../src/store.js");
const { Attention } = await import("../src/attention.js");
const { Workers } = await import("../src/workers.js");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "no-judge": { type: "boolean" }, turns: { type: "string" } },
});

// Cases are transcripts of real conversations, so they live on this Mac only, never in the repo.
const casesDir = process.env.ION_EVAL_CASES ?? join(realHome, "eval-cases");
const caseFiles = readdirSync(casesDir).filter((f) => f.endsWith(".json") && (!positionals.length || positionals.includes(f.replace(/\.json$/, ""))));
if (!caseFiles.length) {
  console.error(`No cases found in ${casesDir}. Create one with npm run eval:extract.`);
  process.exit(1);
}
if (!config.openaiKey) {
  console.error("OPENAI_API_KEY is not set in ion-core/.env");
  process.exit(1);
}

// ---------- Replay ----------

/** Stand-ins for tools the recording never called. */
function standIn(name: string, args: Record<string, unknown>): unknown {
  switch (name) {
    case "lookup":
      return { answer: "(replay: no live data) Your most important email is an invoice from Mia Berg, due November 30." };
    case "dispatch_task":
      return { task_id: "t90", title: args.title, project: args.project ?? null };
    case "list_tasks":
    case "whats_new":
      return { tasks: [], pending_decisions: [], updates: [] };
    case "get_task":
      return { id: args.task_id, status: "running", activity: "working" };
    case "answer_decision":
      return { answered: args.decision_id ?? "d1", choice: args.choice };
    case "set_autonomy":
      return { level: args.level, scope: args.task_id ?? "all tasks" };
    case "open_on_mac":
      return { opened: args.target };
    case "list_shortcuts":
      return { shortcuts: ["Call Mom", "Send ETA", "Lights off"] };
    case "run_shortcut":
      return args.user_confirmed ? { ran: args.name, output: "" } : { error: "Tell the user what this shortcut will do and get a clear yes first." };
    case "set_voice":
      return { voice: args.voice, note: "Say one short line; the new voice starts right after it." };
    case "current_time":
      return { date: "Monday, 30 November 2026", time: "10:05", timezone: "Europe/Copenhagen" };
    case "end_conversation":
      return { ok: true };
    case "remember":
      return { remembered: args.fact };
    default:
      return { note: "no recorded result" };
  }
}

class RealtimeText {
  private ws: WebSocket;
  private waiters: ((e: Record<string, unknown>) => void)[] = [];
  ready: Promise<void>;

  constructor(update: unknown) {
    this.ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.realtimeModel)}`, {
      headers: { Authorization: `Bearer ${config.openaiKey}` },
    });
    this.ready = new Promise((resolve, reject) => {
      this.ws.once("open", () => {
        this.send(update);
        resolve();
      });
      this.ws.once("error", reject);
    });
    this.ws.on("message", (data) => {
      const e = JSON.parse(String(data)) as Record<string, unknown>;
      if (e.type === "error") console.error("  realtime error:", JSON.stringify(e.error));
      if (e.type === "response.done") this.waiters.shift()?.(e);
    });
  }

  send(event: unknown) {
    this.ws.send(JSON.stringify(event));
  }

  respond(): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.send({ type: "response.create" });
    });
  }

  close() {
    this.ws.close();
  }
}

async function replay(evalCase: EvalCase, maxTurns: number): Promise<Turn[]> {
  const update = sessionUpdate(new TaskStore(), new Workers(new TaskStore(), new Attention())) as {
    session: Record<string, unknown>;
  };
  update.session.output_modalities = ["text"];
  delete update.session.audio;
  const rt = new RealtimeText(update);
  await rt.ready;

  const replayed: Turn[] = [];
  for (const recorded of evalCase.turns.slice(0, maxTurns)) {
    const text = recorded.input.kind === "notice" ? `[ion-core] ${recorded.input.text}` : recorded.input.text;
    rt.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
    const recordedResults = recorded.output.filter((o): o is Extract<OutputItem, { type: "tool" }> => o.type === "tool");
    const output: OutputItem[] = [];

    for (let round = 0; round < 4; round++) {
      const done = await rt.respond();
      const items = ((done.response as Record<string, unknown>)?.output as Record<string, unknown>[]) ?? [];
      const calls: { callId: string; result: unknown }[] = [];
      for (const item of items) {
        if (item.type === "message") {
          const parts = (item.content as Record<string, unknown>[]) ?? [];
          const said = parts.map((p) => String(p.text ?? p.transcript ?? "")).join(" ").trim();
          if (said) output.push({ type: "say", text: said });
        } else if (item.type === "function_call") {
          const name = String(item.name);
          const args = String(item.arguments ?? "{}");
          const match = recordedResults.findIndex((r) => r.name === name && r.result !== undefined);
          const result = match >= 0 ? recordedResults.splice(match, 1)[0].result : standIn(name, JSON.parse(args || "{}"));
          output.push({ type: "tool", name, args, result });
          calls.push({ callId: String(item.call_id), result });
        }
      }
      if (!calls.length) break;
      for (const c of calls) {
        rt.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: c.callId, output: JSON.stringify(c.result) } });
      }
    }
    replayed.push({ input: recorded.input, output });
    process.stdout.write(".");
  }
  rt.close();
  process.stdout.write("\n");
  return replayed;
}

// ---------- Judge ----------

const capabilities = INSTRUCTIONS.slice(INSTRUCTIONS.indexOf("What you can do"), INSTRUCTIONS.indexOf("Ending:")).trim();

function transcriptText(turns: Turn[]) {
  return turns
    .map((t, i) => {
      const lines = [`[${i}] ${t.input.kind === "user" ? "USER" : "NOTICE"}: ${t.input.text}`];
      for (const o of t.output) lines.push(o.type === "say" ? `    ION: ${o.text}` : `    ION calls ${o.name}(${o.args.slice(0, 160)})`);
      return lines.join("\n");
    })
    .join("\n");
}

async function judge(turns: Turn[]): Promise<Issue[]> {
  const prompt = `You are grading a voice assistant called Ion. The user talks to it through AirPods while away from the screen.

What Ion can and cannot actually do:
${capabilities}

Find these problems in the transcript below:
- wrong_capability: Ion claims it can do something it can't, or says it can't do something it can.
- needless_confirmation: Ion asks the user to confirm before purely local work (reading, editing code, running tests, committing) that it should just dispatch.
- wrong_language: Ion answers in a different language than the user just used.
- unclear_decision: Ion asks the user to approve something without saying in plain words what it will do.

Return only JSON, no prose: {"issues": [{"rule": "<one of the four>", "turn": <turn number>, "detail": "<under 20 words>"}]}. Return {"issues": []} if there are none.

Transcript:
${transcriptText(turns)}`;

  let text = "";
  for await (const msg of query({ prompt, options: { maxTurns: 1, allowedTools: [], settingSources: [], systemPrompt: "You grade transcripts and answer with JSON only." } })) {
    if (msg.type === "result" && msg.subtype === "success") text = msg.result;
  }
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    return (JSON.parse(json) as { issues: Issue[] }).issues ?? [];
  } catch {
    console.error("  judge returned something that isn't JSON:", text.slice(0, 200));
    return [];
  }
}

// ---------- Report ----------

const JUDGE_RULES: Record<string, string> = {
  wrong_capability: "Claims a capability it lacks, or denies one it has",
  needless_confirmation: "Asks to confirm local work it should just do",
  wrong_language: "Answers in a different language",
  unclear_decision: "Asks for approval without saying what it does",
};

function count(issues: Issue[]) {
  const c: Record<string, number> = {};
  for (const i of issues) c[i.rule] = (c[i.rule] ?? 0) + 1;
  return c;
}

const maxTurns = values.turns ? Number(values.turns) : Infinity;
const results = [];
for (const file of caseFiles) {
  const evalCase = JSON.parse(readFileSync(join(casesDir, file), "utf8")) as EvalCase;
  const recordedTurns = evalCase.turns.slice(0, maxTurns);
  console.log(`\n${evalCase.id}: ${recordedTurns.length} turns, recorded with instructions ${evalCase.recordedPromptVersion}, replaying with ${promptVersion}`);
  const replayedTurns = await replay(evalCase, maxTurns);

  const recordedIssues = checkTurns(recordedTurns);
  const replayedIssues = checkTurns(replayedTurns);
  if (!values["no-judge"]) {
    console.log("  judging…");
    const [a, b] = await Promise.all([judge(recordedTurns), judge(replayedTurns)]);
    recordedIssues.push(...a);
    replayedIssues.push(...b);
  }

  const before = count(recordedIssues);
  const after = count(replayedIssues);
  const allRules = { ...RULES, ...(values["no-judge"] ? {} : JUDGE_RULES) };
  console.log(`\n  ${"problem".padEnd(52)} recorded  replay`);
  for (const [rule, label] of Object.entries(allRules)) {
    const b = before[rule] ?? 0;
    const a = after[rule] ?? 0;
    const mark = a < b ? "  better" : a > b ? "  WORSE" : "";
    console.log(`  ${label.padEnd(52)} ${String(b).padStart(8)}  ${String(a).padStart(6)}${mark}`);
  }
  const total = (c: Record<string, number>) => Object.values(c).reduce((x, y) => x + y, 0);
  console.log(`  ${"total".padEnd(52)} ${String(total(before)).padStart(8)}  ${String(total(after)).padStart(6)}`);
  if (replayedIssues.length) {
    console.log("\n  Remaining in the replay:");
    for (const i of replayedIssues) console.log(`   [${i.turn}] ${i.rule}: ${i.detail}`);
  }
  results.push({ case: evalCase.id, promptVersion, recordedIssues, replayedIssues, replayedTurns });
}

const outDir = join(realHome, "evals");
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${promptVersion}.json`);
writeFileSync(outFile, JSON.stringify(results, null, 2));
console.log(`\nFull results: ${outFile}`);
process.exit(0);
