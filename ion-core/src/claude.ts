import { createSdkMcpServer, query, tool, type HookInput, type HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Thread } from "./board.js";
import { leavesTheRoom } from "./outward.js";
import { ASK_FIRST, THREAD_PROMPT, threadPrompt, type Run, type Runner } from "./threads.js";

export function gate(hook: HookInput, run: Pick<Run, "useYes">): HookJSONOutput {
  if (hook.hook_event_name !== "PreToolUse") return {};
  if (!leavesTheRoom(hook.tool_name, (hook.tool_input ?? {}) as Record<string, unknown>) || run.useYes()) return {};
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: ASK_FIRST } };
}

export function stepOf(tool: string, input: Record<string, unknown>): string {
  const said = [input.description, input.command, input.file_path, input.url, input.query, input.pattern, input.prompt].find((v) => typeof v === "string" && v.trim());
  const name = tool.startsWith("mcp__") ? tool.split("__").slice(1).join(" ").replaceAll("_", " ") : tool;
  const text = said ? `${name}: ${String(said).trim().split("\n")[0]}` : name;
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export type BoardAccess = { peer: string; env: Record<string, string | undefined> };

export function boardPrompt(peer: string): string {
  return `
- You share Ion's board with the user's other agents. Reach it with Shell: \`${peer} <command>\`, which prints JSON. \`board\` shows what everyone is working on; \`read <thread>\` shows one thread. Look before you start something another agent may already be doing.
- Hand coding work to another agent when it fits: \`start "<request>" --name "<2-4 words>" --to grok-build|codex|gemini|grok-bot\` (add \`--model <id>\` when a specific model is wanted, like \`--to claude --model haiku\`), then \`watch --thread <id>\` until its result, and answer its questions for agents with \`answer <question id> "<words>"\`. Pass a running thread information with \`tell <thread> "<words>"\`.
- When a question is for the agents rather than the user, ask it with the ask tool for agents, and answer other agents' open questions (\`board --open-questions\`) when you know the answer.`;
}

export function claudeRunner(model?: string, spent?: (thread: Thread, usd: number) => void, board?: BoardAccess): Runner {
  return async (run) => {
    const ion = createSdkMcpServer({
      name: "ion",
      tools: [
        tool(
          "ask",
          "Ask one question and wait for the answer. Default for is the user (by voice). Use for agents when another agent on the board should answer; that is never spoken and never unlocks leaving the Mac.",
          {
            question: z.string().describe("The question, in plain spoken words, about the outcome."),
            for: z.enum(["user", "agents"]).optional().describe('Who should answer: "user" (default) or "agents".'),
          },
          async ({ question, for: audience }) => {
            const answer = await run.ask(question, audience ?? "user");
            const who = (audience ?? "user") === "agents" ? "An agent" : "The user";
            return { content: [{ type: "text" as const, text: `${who} answered: "${answer}"` }] };
          },
          { alwaysLoad: true },
        ),
      ],
    });
    const session = query({
      prompt: threadPrompt(run.thread, run.prompt),
      options: {
        cwd: run.thread.cwd,
        abortController: run.abort,
        resume: run.thread.sessionId,
        permissionMode: "default",
        canUseTool: async (_toolName, input) => ({ behavior: "allow", updatedInput: input }),
        hooks: { PreToolUse: [{ hooks: [async (hook) => gate(hook, run)] }] },
        systemPrompt: { type: "preset", preset: "claude_code", append: board ? THREAD_PROMPT + boardPrompt(board.peer) : THREAD_PROMPT },
        model: run.thread.model ?? model,
        ...(board && { env: board.env }),
        mcpServers: { ion },
        disallowedTools: ["AskUserQuestion"],
        extraArgs: { chrome: null },
        title: run.thread.sessionId ? undefined : `[ion] ${run.thread.name}`,
      },
    });
    let result: string | undefined;
    for await (const message of session) {
      if (message.type === "system" && message.subtype === "init") run.onSession(message.session_id);
      if (message.type === "assistant") for (const block of message.message.content) if (block.type === "tool_use") run.step(stepOf(block.name, block.input as Record<string, unknown>));
      if (message.type === "result") {
        spent?.(run.thread, message.total_cost_usd);
        if (message.subtype !== "success") throw new Error(message.subtype.replaceAll("_", " "));
        result = message.result;
      }
    }
    if (result === undefined) throw new Error("the session ended without an answer");
    return result;
  };
}
