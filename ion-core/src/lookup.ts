import { query } from "@anthropic-ai/claude-agent-sdk";
import { describeNow } from "./clock.js";
import { config } from "./config.js";
import { log } from "./log.js";
import { fileURLToPath } from "node:url";
import { notesServer } from "./notes.js";
import { recordMap } from "./record.js";
import { recordServer } from "./recall.js";
import { isReadOnlyTool } from "./policy.js";
import { describeServices } from "./services.js";

const ION_REPO = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

export const LOOKUP_PROMPT = `You answer one quick question for Ion, a voice assistant the user hears through AirPods.
- Use the user's connected services (email, calendar, documents and so on), files and the web to find the answer. Read only: never send, create, change or delete anything.
- Be fast: every tool call costs the user seconds of silence. Connector tools are loaded on demand: find all you need with ONE ToolSearch call that names each service and action, e.g. "gmail search threads" or "calendar list events". Then answer from the first result that's good enough.
- Reply with the answer only, in one to three short spoken sentences. Include the specifics the user needs (who, what, when). No markdown, no lists, no links, no preamble.
- If you can't find it, say so in one sentence and say what you'd need. When it's something on the Mac you can't reach (Messages, another app, the screen), say a task can do it; never suggest a connector that isn't in your tools.
- Questions about the past or about the user ("what did I say about…", "what did we decide…", "what was that name…", "what did I work on with Claude last week", "what do you know about my sister"): answer from the record below before anything else, in as few searches as you can: call search_record first, which searches all of it except the full Claude Code sessions in one go. For a date or a period ("on 2 December", "last week"), pass since and until to search_record: it then also lists the Ion tasks from that time. If you didn't find it, or only read part of what's there, say so plainly in your last sentence; never guess.
${recordMap()}
- Apple Notes: use notes_find and notes_read. Never open the Notes database files; they're locked.
- Questions about Ion itself (how a feature works, where something is stored, what it can or can't do, what a sound means): answer from Ion's docs, never from general knowledge. Start with ${ION_REPO}/docs/README.md, which lists one page per topic, and read the page that fits; check the code in ${ION_REPO}/ion-core/src or ${ION_REPO}/ion-ear/Sources only if the docs don't say. Skills are in ${ION_REPO}/skills and installed in ~/.claude/skills. Ion's data is in ~/.ion: the improvement list is feedback.json, tasks are tasks.json, conversations are sessions/.`;

export interface LookupResult {
  answer?: string;
  error?: string;
  ms: number;
  costUsd?: number;
  tools: string[];
}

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
        tools: ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "ToolSearch"],
        mcpServers: { "apple-notes": notesServer, record: recordServer },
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
