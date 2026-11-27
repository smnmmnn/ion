import path from "node:path";

/**
 * Decides which worker tool calls run silently and which become a spoken
 * decision. The rule of thumb: reading and local, reversible work runs;
 * anything outbound, destructive or outside the task's folder asks you first.
 */
export type Verdict = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "ask"; question: string };

const ALWAYS_ALLOW = new Set([
  "Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch", "TodoWrite", "NotebookRead",
  "Task", "Agent", "ToolSearch", "BashOutput", "TaskOutput", "KillShell", "EnterPlanMode", "ExitPlanMode", "Skill",
]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const SAFE_COMMANDS: RegExp[] = [
  /^(ls|cat|head|tail|wc|pwd|echo|which|file|stat|du|df|date|tree|sort|uniq|diff|grep|rg|fd|find|awk|jq|cut|tr|basename|dirname|true|test|\[)(\s|$)/,
  /^sed -n\s/,
  /^git (status|diff|log|show|branch|rev-parse|remote -v|fetch|stash|add|commit|checkout -b|switch -c|restore|blame|ls-files|worktree list)(\s|$)/,
  /^(npm|pnpm|yarn|bun) (test|run|install|i|ci|ls|outdated|exec|add)(\s|$)/,
  /^(npx|bunx|pnpx) (tsc|vitest|jest|eslint|prettier|tsx|playwright test)(\s|$)/,
  /^(node|tsx|deno|python3?|pytest|ruby|make|uv|swift (build|test|run)|go (test|build|vet|run|mod)|cargo (build|test|check|clippy|run|fmt))(\s|$)/,
  /^(cd|mkdir|touch|cp|mv) /,
];

const RISKY_PATTERNS: RegExp[] = [
  /\bgit\s+push\b/, /\bgit\s+reset\s+--hard\b/, /\bgit\s+(clean|rebase|merge|branch\s+-D)\b/,
  /\brm\s+(-\w*\s+)*-\w*[rf]/, /\bsudo\b/, /\b(npm|pnpm|yarn)\s+publish\b/,
  /\bcurl\b[^|]*\|\s*(sh|bash|zsh)/, /\bgh\s+(pr\s+(create|merge|close)|release|repo\s+(create|delete)|issue\s+(create|close))/,
  /\b(deploy|kubectl|terraform\s+apply|docker\s+push|fly\s+deploy|vercel)\b/, /\b(chmod|chown|killall|launchctl|defaults\s+write)\b/,
];

const OUTBOUND_MCP = /(send|create|delete|remove|update|post|reply|forward|trash|archive|write|label|move|publish|invite|cancel|pay|transfer|upload|edit|set_|draft)/i;

function splitCommand(cmd: string): string[] {
  return cmd
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim().replace(/^(\w+=\S*\s+)+/, ""))
    .filter(Boolean);
}

function short(s: string, n = 140) {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

export function classify(tool: string, input: Record<string, unknown>, cwd: string): Verdict {
  if (ALWAYS_ALLOW.has(tool)) return { kind: "allow" };

  if (EDIT_TOOLS.has(tool)) {
    const file = String(input.file_path ?? input.notebook_path ?? "");
    const inside = file && !path.relative(cwd, path.resolve(cwd, file)).startsWith("..");
    return inside ? { kind: "allow" } : { kind: "ask", question: `edit a file outside its project: ${file}` };
  }

  if (tool === "Bash") {
    const cmd = String(input.command ?? "");
    if (RISKY_PATTERNS.some((r) => r.test(cmd))) return { kind: "ask", question: `run a risky command: ${short(cmd)}` };
    const parts = splitCommand(cmd);
    if (parts.length && parts.every((p) => SAFE_COMMANDS.some((r) => r.test(p)))) return { kind: "allow" };
    return { kind: "ask", question: `run the command: ${short(cmd)}` };
  }

  if (tool.startsWith("mcp__")) {
    const action = tool.split("__").pop() ?? tool;
    if (OUTBOUND_MCP.test(action)) return { kind: "ask", question: `use ${action.replace(/_/g, " ")} with ${short(JSON.stringify(input), 200)}` };
    return { kind: "allow" };
  }

  return { kind: "ask", question: `use the tool ${tool}` };
}
