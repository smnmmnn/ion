import { homedir } from "node:os";
import path from "node:path";
import { COMPUTER_USE_PREFIX, computerStep, currentMode, loadAllowlist } from "./computer-use.js";

export type Verdict = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "ask"; question: string; risky: boolean; always?: boolean };

const prefix = (cmds: string[]) => cmds.map((c) => `Bash(${c}:*)`);

export const WORKER_PERMISSIONS = {
  allow: prefix([
    ...["ls", "cat", "head", "tail", "wc", "pwd", "echo", "printf", "which", "type", "file", "stat", "du", "df", "date", "tree"],
    ...["sort", "uniq", "diff", "cmp", "comm", "grep", "egrep", "fgrep", "rg", "find", "jq", "cut", "tr", "nl", "column"],
    ...["basename", "dirname", "realpath", "readlink", "shasum", "md5", "xxd", "od", "strings", "uname", "whoami", "id"],
    ...["hostname", "sw_vers", "ps", "true", "false", "test", "command -v", "sed -n", "cd", "mkdir", "touch", "cp", "mv"],
    ...["status", "diff", "log", "show", "branch", "rev-parse", "rev-list", "fetch", "stash", "add", "commit", "init"]
      .concat(["checkout -b", "switch -c", "blame", "ls-files", "ls-tree", "cat-file", "describe", "shortlog", "reflog", "grep"])
      .concat(["check-ignore", "count-objects", "config --get", "config --list", "worktree list", "remote -v", "remote show"])
      .concat(["remote get-url", "tag -l", "tag --list"])
      .map((sub) => `git ${sub}`),
    ...["npm", "pnpm", "yarn", "bun"].flatMap((pm) => ["test", "install", "i", "ci", "ls", "outdated", "add"].map((sub) => `${pm} ${sub}`)),
    ...["npx tsc", "npx vitest", "npx jest", "npx eslint", "npx prettier", "npx playwright test", "pytest"],
    ...["swift build", "swift test", "go test", "go build", "go vet", "cargo build", "cargo test", "cargo check", "cargo clippy", "cargo fmt"],
  ]),
  ask: prefix(["git branch -D", "git branch -d", "git branch --delete", "git stash drop", "git stash clear", "git commit --amend"]),
};

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch", "ToolSearch", "NotebookRead", "TodoWrite"]);
const ALWAYS_ALLOW = new Set([...READ_TOOLS, "Task", "Agent", "BashOutput", "TaskOutput", "KillShell", "EnterPlanMode", "ExitPlanMode", "Skill"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const RISKY_PATTERNS: RegExp[] = [
  /\bgit\b.*\s(push|clean|rebase|merge)(?![\w-])/, /\bgit\b.*\sreset\s+--hard\b/, /\bgit\b.*\sbranch\s+(-\w*\s+)*-\w*[dD]/,
  /\bgit\b.*\sstash\s+(drop|clear)\b/, /\bgit\b.*\scheckout\b.*\s--(\s|$)/, /\bgit\b.*\srestore\b/, /\bgit\b.*\sremote\s+(add|remove|rm|set-url)\b/,
  /\brm\s+(-\w*\s+)*-\w*[rf]/, /\bsudo\b/, /\b(npm|pnpm|yarn)\s+publish\b/,
  /\bgh\s+(pr\s+(create|merge|close)|release|repo\s+(create|delete)|issue\s+(create|close))/,
  /\b(deploy|kubectl|terraform\s+apply|docker\s+push|fly\s+deploy|vercel)\b/, /\b(chmod|chown|killall|launchctl|defaults\s+write)\b/,
  /\b(bash|sh|zsh)\s+-c\b/, /\bxargs\b.*\brm\b/,
  /(?<![^\s/])find\b.*\s-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)\b/, /(?<![^\s/])fd\b.*\s(-x|-X|--exec|--exec-batch)\b/,
];

const IN_PLACE_EDITS: RegExp[] = [/(?<![^\s/])sed\b.*\s-i/, /(?<![^\s/])sort\b.*\s-o\b/];

const parts = (cmd: string) =>
  cmd
    .split(/\$\(|`|&&|\|\||[;|&\n()]/)
    .map((p) => p.trim().replace(/^(do|then|else|if|elif|while|until|!)\s+/, "").replace(/^(\w+=\S*\s+)+/, ""))
    .filter(Boolean);

const PIPE_TO_SHELL = /\b(curl|wget)\b.*\|.*(?<![^\s/])(sh|bash|zsh)\b/;

function unquotedWords(text: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else word += c === "\\" && i + 1 < text.length ? text[++i] : c;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      inWord = true;
      if (c === "'" || c === '"') quote = c;
      else if (c === "$" && text[i + 1] === "'") quote = text[++i] as "'";
      else word += c === "\\" && i + 1 < text.length ? text[++i] : c;
    }
  }
  if (inWord) words.push(word);
  return words;
}

const reachesOut = (words: string[], cwd: string) =>
  words.some((w) => (w.startsWith("/") || w.startsWith("~") || w.split("/").includes("..")) && !inside(cwd, w));

function partIsRisky(part: string, cwd?: string): boolean {
  const words = unquotedWords(part);
  const readings = [part, words.join(" ")];
  if (readings.some((r) => RISKY_PATTERNS.some((p) => p.test(r)))) return true;
  return readings.some((r) => IN_PLACE_EDITS.some((p) => p.test(r))) && (!cwd || reachesOut(words, cwd));
}

const HEREDOC = /(?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\1(?!<)/;

function withoutHeredocText(cmd: string): string {
  const lines = cmd.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = HEREDOC.exec(lines[i]);
    if (!m || /\b(bash|sh|zsh)\b/.test(lines[i])) continue;
    const end = lines.findIndex((l, j) => j > i && l.trim() === m[2]);
    if (end !== -1) i = end;
  }
  return out.join("\n");
}

export function isRiskyCommand(cmd: string, cwd?: string): boolean {
  cmd = withoutHeredocText(cmd);
  return PIPE_TO_SHELL.test(cmd) || PIPE_TO_SHELL.test(unquotedWords(cmd).join(" ")) || parts(cmd).some((p) => partIsRisky(p, cwd));
}

function plainWords(input: Record<string, unknown>): string | undefined {
  const d = typeof input.description === "string" ? input.description.trim().replace(/[.\s]+$/, "") : "";
  return d ? d[0].toLowerCase() + d.slice(1) : undefined;
}

function expandHome(p: string) {
  return p === "~" || p.startsWith("~/") ? path.join(homedir(), p.slice(1)) : p;
}

function inside(cwd: string, file: string) {
  return !path.relative(cwd, path.resolve(cwd, expandHome(file))).startsWith("..");
}

function short(s: string, n = 140) {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

const OUTBOUND_MCP = /(send|create|delete|remove|update|post|reply|forward|trash|archive|write|label|move|publish|invite|cancel|pay|transfer|upload|edit|set_|draft|schedule)/i;

const CHROME = "mcp__claude-in-chrome__";
const BROWSER_READ = new Set([
  "tabs_context_mcp", "tabs_create_mcp", "tabs_close_mcp", "navigate", "read_page", "get_page_text", "find",
  "read_console_messages", "read_network_requests", "list_connected_browsers", "select_browser", "switch_browser",
  "resize_window", "gif_creator",
]);
const BROWSER_CREDENTIALS = new Set(["request_credentials", "autofill_credential", "enter_verification_code", "list_granted_credentials", "release_credentials"]);
const BROWSER_LOOK = new Set(["screenshot", "scroll", "scroll_to", "zoom", "hover", "wait"]);
const ACTS_AS_USER = /\b(send|sends|sent|submit|post|posts|publish|share|connect|connection request|follow|unfollow|like|react|comment|reply|replies|accept|decline|invite|message|endorse|recommend|apply|buy|purchase|pay|checkout|order|book|delete|remove|withdraw|unsubscribe|sign ?out|log ?out|save changes|update profile|confirm)\b/i;

function browserStep(action: string, input: Record<string, unknown>): Verdict {
  const describe = [input.action, input.action_summary, input.text, input.value, input.ref].filter((x) => typeof x === "string").join(" ");
  const acts = () => ({ kind: "ask", question: `act as you in the browser: ${short(String(input.action_summary ?? describe), 160)}`, risky: true, always: true }) as const;
  if (BROWSER_CREDENTIALS.has(action)) return { kind: "deny", reason: "Workers don't sign in. Stop and say which site needs the user to sign in." };
  if (BROWSER_READ.has(action)) return { kind: "allow" };
  if (action === "computer") {
    if (BROWSER_LOOK.has(String(input.action))) return { kind: "allow" };
    return ACTS_AS_USER.test(describe) ? acts() : { kind: "allow" };
  }
  if (action === "form_input") return ACTS_AS_USER.test(describe) ? acts() : { kind: "allow" };
  if (action === "browser_batch") {
    const steps = (input.actions as { name?: string; input?: Record<string, unknown> }[] | undefined) ?? [];
    for (const step of steps) {
      const v = browserStep(String(step.name ?? "").replace(CHROME, ""), step.input ?? {});
      if (v.kind !== "allow") return v;
    }
    return { kind: "allow" };
  }
  return { kind: "ask", question: `use ${action.replace(/_/g, " ")} in your browser`, risky: true, always: true };
}

export function classify(tool: string, input: Record<string, unknown>, cwd: string, blockedPath?: string): Verdict {
  if (tool.startsWith(CHROME)) return browserStep(tool.slice(CHROME.length), input);
  if (tool.startsWith(COMPUTER_USE_PREFIX))
    return computerStep(tool.slice(COMPUTER_USE_PREFIX.length), input, { mode: currentMode(), session: "background", allowlist: loadAllowlist() });
  if (ALWAYS_ALLOW.has(tool)) return { kind: "allow" };

  if (EDIT_TOOLS.has(tool)) {
    const file = String(input.file_path ?? input.notebook_path ?? "");
    return file && inside(cwd, file) ? { kind: "allow" } : { kind: "ask", question: `edit a file outside its project: ${file}`, risky: true };
  }

  if (tool === "Bash") {
    const cmd = String(input.command ?? "");
    const what = plainWords(input);
    if (isRiskyCommand(cmd, cwd)) return { kind: "ask", question: what ? `${what} (a risky command)` : `run a risky command: ${short(cmd)}`, risky: true };
    if (blockedPath && !inside(cwd, blockedPath)) return { kind: "ask", question: what ? `${what}, writing outside its project` : `write to a file outside its project with: ${short(cmd)}`, risky: true };
    return { kind: "ask", question: what ?? `run the command: ${short(cmd)}`, risky: false };
  }

  if (tool.startsWith("mcp__")) {
    const action = tool.split("__").pop() ?? tool;
    if (OUTBOUND_MCP.test(action)) return { kind: "ask", question: `use ${action.replace(/_/g, " ")} with ${short(JSON.stringify(input), 200)}`, risky: true };
    return { kind: "allow" };
  }

  return { kind: "ask", question: `use the tool ${tool}`, risky: false };
}

export function isReadOnlyTool(tool: string): boolean {
  if (READ_TOOLS.has(tool)) return true;
  if (tool.startsWith(COMPUTER_USE_PREFIX)) return false;
  if (tool.startsWith("mcp__")) return !OUTBOUND_MCP.test(tool.split("__").pop() ?? tool);
  return false;
}
