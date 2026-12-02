import { homedir } from "node:os";
import path from "node:path";
import { COMPUTER_USE_PREFIX, computerStep, currentMode, loadAllowlist } from "./computer-use.js";

/**
 * What a worker may do without asking. Two layers:
 *
 * 1. Claude Code's own permission engine, given WORKER_PERMISSIONS below. It parses shell
 *    commands (quotes, pipes, `&&`, subshells, `$(…)`, redirects, writing flags like
 *    `find -delete`) and runs what the allow rules cover without asking anyone.
 * 2. Everything else reaches `classify`, through the SDK's canUseTool. It only has to say how
 *    risky the step is; workers.ts then asks you, or not, depending on the autonomy level.
 *
 * Rule of thumb: reading and local, reversible work runs; anything outbound, destructive or
 * outside the task's folder asks you first.
 */
/** `risky` asks: outbound, destructive or outside the project. Other asks are just unfamiliar local steps. */
/** `always`: ask even in autonomous mode, because the step acts as the user in public (sending, posting, connecting). */
export type Verdict = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "ask"; question: string; risky: boolean; always?: boolean };

const prefix = (cmds: string[]) => cmds.map((c) => `Bash(${c}:*)`);

/**
 * Claude Code permission rules for workers (settings.permissions). Allow: reading and local
 * build or test steps. Ask rules win over allow rules, so they carve the risky cases out of
 * broad allows like `git branch`. Commands that run arbitrary code (`npm run`, `node`, `make`)
 * are left out on purpose: they reach `classify`, which asks in careful mode.
 */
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

/** Checked against each part of a command (split at `;`, `&&`, `|`, `$(` and the like). */
const RISKY_PATTERNS: RegExp[] = [
  /\bgit\b.*\s(push|clean|rebase|merge)(?![\w-])/, /\bgit\b.*\sreset\s+--hard\b/, /\bgit\b.*\sbranch\s+(-\w*\s+)*-\w*[dD]/,
  /\bgit\b.*\sstash\s+(drop|clear)\b/, /\bgit\b.*\scheckout\b.*\s--(\s|$)/, /\bgit\b.*\srestore\b/, /\bgit\b.*\sremote\s+(add|remove|rm|set-url)\b/,
  /\brm\s+(-\w*\s+)*-\w*[rf]/, /\bsudo\b/, /\b(npm|pnpm|yarn)\s+publish\b/,
  /\bgh\s+(pr\s+(create|merge|close)|release|repo\s+(create|delete)|issue\s+(create|close))/,
  /\b(deploy|kubectl|terraform\s+apply|docker\s+push|fly\s+deploy|vercel)\b/, /\b(chmod|chown|killall|launchctl|defaults\s+write)\b/,
  /\b(bash|sh|zsh)\s+-c\b/, /\bxargs\b.*\brm\b/,
  // Flags that turn read-only tools into ones that write, delete or run other commands.
  /^find\b.*\s-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)\b/, /^fd\b.*\s(-x|-X|--exec|--exec-batch)\b/,
];

/**
 * Edits a file in place, like the Edit tool does. Risky only when it names a path outside the
 * task's folder: inside it, it's the same as an edit the worker may make anyway.
 */
const IN_PLACE_EDITS: RegExp[] = [/^sed\b.*\s-i/, /^sort\b.*\s-o\b/];

/** A rough split, for risk only: Claude Code has already done the careful parsing. */
const parts = (cmd: string) =>
  cmd
    .split(/\$\(|`|&&|\|\||[;|&\n()]/)
    .map((p) => p.trim().replace(/^(do|then|else|if|elif|while|until|!)\s+/, "").replace(/^(\w+=\S*\s+)+/, ""))
    .filter(Boolean);

/** Piping a download into a shell spans parts, so it's checked on the whole command. */
const PIPE_TO_SHELL = /\bcurl\b.*\|\s*(sh|bash|zsh)\b/;

/** Words in a command part that look like paths reaching out of the folder: absolute, home or `..`. */
const reachesOut = (part: string, cwd: string) =>
  part
    .split(/\s+/)
    .map((w) => w.replace(/^['"]|['"]$/g, ""))
    .some((w) => (w.startsWith("/") || w.startsWith("~") || w.split("/").includes("..")) && !inside(cwd, w));

const HEREDOC = /(?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\1(?!<)/;

/**
 * The command without the text of heredocs that feed a program other than a shell: that text is
 * data (file content, a Python script's strings), not commands. On 2 Dec a worker editing its own
 * script with `python3 - <<EOF` was asked about twice as risky, because the text it inserted
 * mentioned launchctl and rm -f. A heredoc fed to bash, sh or zsh is still checked line by line.
 */
function withoutHeredocText(cmd: string): string {
  const lines = cmd.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = HEREDOC.exec(lines[i]);
    if (!m || /\b(bash|sh|zsh)\b/.test(lines[i])) continue;
    const end = lines.findIndex((l, j) => j > i && l.trim() === m[2]);
    if (end !== -1) i = end; // no closing line: keep it all, to be safe
  }
  return out.join("\n");
}

/** Without `cwd`, every in-place edit counts as risky. */
export function isRiskyCommand(cmd: string, cwd?: string): boolean {
  cmd = withoutHeredocText(cmd);
  return (
    PIPE_TO_SHELL.test(cmd) ||
    parts(cmd).some((p) => RISKY_PATTERNS.some((r) => r.test(p)) || (IN_PLACE_EDITS.some((r) => r.test(p)) && (!cwd || reachesOut(p, cwd))))
  );
}

/** What a step does, in the worker's own plain words when it gave some (Claude Code's Bash `description`). */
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

// ---- Browser (Claude in Chrome): the user's own, signed-in Chrome ----

const CHROME = "mcp__claude-in-chrome__";
/** Looking around: no effect on any site or account. */
const BROWSER_READ = new Set([
  "tabs_context_mcp", "tabs_create_mcp", "tabs_close_mcp", "navigate", "read_page", "get_page_text", "find",
  "read_console_messages", "read_network_requests", "list_connected_browsers", "select_browser", "switch_browser",
  "resize_window", "gif_creator",
]);
/** Workers never sign in; the user does that themselves. */
const BROWSER_CREDENTIALS = new Set(["request_credentials", "autofill_credential", "enter_verification_code", "list_granted_credentials", "release_credentials"]);
const BROWSER_LOOK = new Set(["screenshot", "scroll", "scroll_to", "zoom", "hover", "wait"]);
/** Words in a click or typing step that mean it acts as the user. */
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
  // javascript_tool, file_upload, upload_image and anything new: can change things in ways a summary won't show.
  return { kind: "ask", question: `use ${action.replace(/_/g, " ")} in your browser`, risky: true, always: true };
}

/**
 * How risky a step is that Claude Code's rules didn't already allow. `blockedPath` is the
 * path Claude Code flagged, e.g. the target of a `>` redirect.
 */
export function classify(tool: string, input: Record<string, unknown>, cwd: string, blockedPath?: string): Verdict {
  if (tool.startsWith(CHROME)) return browserStep(tool.slice(CHROME.length), input);
  // Workers are background sessions, so computer use is always refused here (src/computer-use.ts).
  if (tool.startsWith(COMPUTER_USE_PREFIX))
    return computerStep(tool.slice(COMPUTER_USE_PREFIX.length), input, { mode: currentMode(), session: "background", allowlist: loadAllowlist() });
  if (ALWAYS_ALLOW.has(tool)) return { kind: "allow" };

  if (EDIT_TOOLS.has(tool)) {
    const file = String(input.file_path ?? input.notebook_path ?? "");
    return file && inside(cwd, file) ? { kind: "allow" } : { kind: "ask", question: `edit a file outside its project: ${file}`, risky: true };
  }

  if (tool === "Bash") {
    const cmd = String(input.command ?? "");
    // Say what the step does, not the shell code: the user hears this and can't see the command.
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

/** For the quick `lookup` path: only reads, never anything that changes or sends. */
export function isReadOnlyTool(tool: string): boolean {
  if (READ_TOOLS.has(tool)) return true;
  // Even a screenshot of the user's screen is out of bounds for a background lookup.
  if (tool.startsWith(COMPUTER_USE_PREFIX)) return false;
  if (tool.startsWith("mcp__")) return !OUTBOUND_MCP.test(tool.split("__").pop() ?? tool);
  return false;
}
