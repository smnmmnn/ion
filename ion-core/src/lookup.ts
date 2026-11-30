import { query } from "@anthropic-ai/claude-agent-sdk";
import { describeNow } from "./clock.js";
import { config } from "./config.js";
import { log } from "./log.js";
import { memoryFile } from "./memory.js";
import { isReadOnlyTool } from "./policy.js";
import { describeServices } from "./services.js";

const LOOKUP_PROMPT = `You answer one quick question for Ion, a voice assistant the user hears through AirPods.
- Use the user's connected services (email, calendar, documents and so on), files and the web to find the answer. Read only: never send, create, change or delete anything.
- Be fast: every tool call costs the user seconds of silence. Connector tools are loaded on demand: find all you need with ONE ToolSearch call that names each service and action, e.g. "gmail search threads" or "calendar list events". Then answer from the first result that's good enough.
- Reply with the answer only, in one to three short spoken sentences. Include the specifics the user needs (who, what, when). No markdown, no lists, no links, no preamble.
- If you can't find it, say so in one sentence and say what you'd need.
- Where things live: Ion's memory about the user is ${memoryFile}. The user's Claude memory is ~/.claude/CLAUDE.md and ~/.claude/projects/*/memory/*.md. Ion's finished tasks are in ~/.ion/tasks.json.`;

export interface LookupResult {
  answer?: string;
  error?: string;
  ms: number;
  costUsd?: number;
  tools: string[];
}

/**
 * The fast path: one read-only Claude call with the user's Claude Code connectors,
 * answered in the same voice turn. Real work still goes to workers.
 */
export async function lookup(question: string): Promise<LookupResult> {
  const started = Date.now();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), config.lookupTimeoutMs);
  const tools: string[] = [];
  try {
    const q = query({
      prompt: question,
      options: {
        cwd: config.defaultCwd,
        abortController: abort,
        model: config.lookupModel,
        systemPrompt: `${LOOKUP_PROMPT}\n${describeNow()} Use this for "today", "this week" and similar.\n${describeServices()}`,
        // Built-in tools limited to reading; connector (MCP) tools stay available.
        tools: ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "ToolSearch"],
        maxTurns: 12,
        persistSession: false,
        canUseTool: async (name, input) => {
          if (isReadOnlyTool(name)) return { behavior: "allow", updatedInput: input };
          return { behavior: "deny", message: "Lookups are read-only. Answer with what you found." };
        },
      },
    });
    for await (const msg of q) {
      if (msg.type === "assistant") {
        for (const block of msg.message.content) if (block.type === "tool_use") tools.push(block.name);
      } else if (msg.type === "result") {
        const ms = Date.now() - started;
        const result: LookupResult =
          msg.subtype === "success"
            ? { answer: msg.result.trim(), ms, costUsd: msg.total_cost_usd, tools }
            : { error: msg.subtype, ms, costUsd: msg.total_cost_usd, tools };
        log("lookup.done", { question, ...result });
        return result;
      }
    }
    return { error: "no result", ms: Date.now() - started, tools };
  } catch (err) {
    const ms = Date.now() - started;
    const error = abort.signal.aborted ? `took longer than ${config.lookupTimeoutMs / 1000}s` : String(err instanceof Error ? err.message : err);
    log("lookup.failed", { question, error, ms, tools });
    return { error, ms, tools };
  } finally {
    clearTimeout(timer);
  }
}
