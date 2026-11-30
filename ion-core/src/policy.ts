import { homedir } from "node:os";
import path from "node:path";

/**
 * Decides which worker tool calls run silently and which become a spoken
 * decision. The rule of thumb: reading and local, reversible work runs;
 * anything outbound, destructive or outside the task's folder asks you first.
 */
/** `risky` asks: outbound, destructive or outside the project. Other asks are just unfamiliar local steps. */
/** `always`: ask even in autonomous mode, because the step acts as the user in public (sending, posting, connecting). */
export type Verdict = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "ask"; question: string; risky: boolean; always?: boolean };

const ALWAYS_ALLOW = new Set([
  "Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch", "TodoWrite", "NotebookRead",
  "Task", "Agent", "ToolSearch", "BashOutput", "TaskOutput", "KillShell", "EnterPlanMode", "ExitPlanMode", "Skill",
]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

// Git global options that don't change what a subcommand does.
const GIT = String.raw`git(?:\s+(?:-C\s+\S+|--no-pager|--no-optional-locks))*\s+`;

const SAFE_COMMANDS: RegExp[] = [
  /^(ls|cat|head|tail|wc|pwd|echo|printf|which|type|file|stat|du|df|date|tree|sort|uniq|diff|cmp|comm|grep|egrep|fgrep|rg|fd|find|awk|jq|cut|tr|nl|column|basename|dirname|realpath|readlink|shasum|md5|xxd|od|strings|uname|whoami|read|id|hostname|sw_vers|ps|true|false|test|\[|\[\[)(\s|$)/,
  /^command -v\s/,
  /^sed -n\s/,
  new RegExp(
    `^${GIT}(status|diff|log|show|branch|rev-parse|rev-list|fetch|stash|add|commit|init|checkout -b|switch -c|blame|ls-files|ls-tree|cat-file|describe|shortlog|reflog|grep|check-ignore|count-objects|config (--get|--list|-l)|worktree list)(\\s|$)`,
  ),
  new RegExp(`^${GIT}(remote(\\s+(-v|show|get-url)\\b.*)?|tag(\\s+(-l|--list)\\b.*)?)$`),
  /^(npm|pnpm|yarn|bun) (test|run|install|i|ci|ls|outdated|exec|add)(\s|$)/,
  /^(npx|bunx|pnpx) (tsc|vitest|jest|eslint|prettier|tsx|playwright test)(\s|$)/,
  /^(node|tsx|deno|python3?|pytest|ruby|make|uv|swift (build|test|run)|go (test|build|vet|run|mod)|cargo (build|test|check|clippy|run|fmt))(\s|$)/,
  /^(cd|mkdir|touch|cp|mv)(\s|$)/,
];

const RISKY_PATTERNS: RegExp[] = [
  /\bgit\b.*\s(push|clean|rebase|merge)\b/, /\bgit\b.*\sreset\s+--hard\b/, /\bgit\b.*\sbranch\s+(-\w*\s+)*-\w*D/,
  /\bgit\b.*\sstash\s+(drop|clear)\b/, /\bgit\b.*\scheckout\b.*\s--(\s|$)/, /\bgit\b.*\srestore\b/,
  /\brm\s+(-\w*\s+)*-\w*[rf]/, /\bsudo\b/, /\b(npm|pnpm|yarn)\s+publish\b/,
  /\bcurl\b[^|]*\|\s*(sh|bash|zsh)/, /\bgh\s+(pr\s+(create|merge|close)|release|repo\s+(create|delete)|issue\s+(create|close))/,
  /\b(deploy|kubectl|terraform\s+apply|docker\s+push|fly\s+deploy|vercel)\b/, /\b(chmod|chown|killall|launchctl|defaults\s+write)\b/,
  // Flags that turn read-only tools into ones that write, delete or run other commands.
  /^find\b.*\s-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)\b/, /^fd\b.*\s(-x|-X|--exec|--exec-batch)\b/,
  /^sed\b.*\s-i/, /^sort\b.*\s-o\b/,
];

const OUTBOUND_MCP = /(send|create|delete|remove|update|post|reply|forward|trash|archive|write|label|move|publish|invite|cancel|pay|transfer|upload|edit|set_|draft|schedule)/i;

const SHELL_KEYWORD = /^(do|then|else|if|elif|while|until|!)\s+/;
const SHELL_END = /^(done|fi|esac|then|do|else|\{|\}|\(|\))$/;
const FOR_LOOP = /^for\s+\w+(\s+in\b.*)?$/;
const SAFE_REDIRECT = /^(\/dev\/(null|stdout|stderr|tty))$/;

interface Parsed {
  /** Simple commands, with quoted text blanked out (`"a b"` becomes `""`). */
  segments: string[];
  /** Commands inside `$(...)`, backticks and process substitution; checked on their own. */
  subs: string[];
  /** Files written by `>` / `>>` redirects. */
  redirects: string[];
  ok: boolean;
}

/** A small, quote-aware split of a shell command. Anything it can't follow makes `ok` false, which means "ask". */
export function parseShell(cmd: string): Parsed {
  const segments: string[] = [];
  const subs: string[] = [];
  const redirects: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  const flush = () => {
    if (cur.trim()) segments.push(cur.trim());
    cur = "";
  };
  // Returns the index of the `)` matching the `(` at `open`, or -1.
  const matchParen = (open: number) => {
    let depth = 0;
    let q: string | null = null;
    for (let j = open; j < cmd.length; j++) {
      const c = cmd[j];
      if (q) {
        if (c === q) q = null;
        else if (c === "\\" && q === '"') j++;
        continue;
      }
      if (c === "'" || c === '"') q = c;
      else if (c === "\\") j++;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return j;
    }
    return -1;
  };

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const next = cmd[i + 1];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
        cur += "'";
      }
      continue;
    }
    if (ch === "\\") {
      if (!quote) cur += ch + (next ?? "");
      i++;
      continue;
    }
    // Command substitution runs even inside double quotes.
    if ((ch === "$" && next === "(") || (!quote && (ch === "<" || ch === ">") && next === "(")) {
      const close = matchParen(i + 1);
      if (close < 0) return { segments, subs, redirects, ok: false };
      subs.push(cmd.slice(i + 2, close));
      if (!quote) cur += "SUB";
      i = close;
      continue;
    }
    if (ch === "`") {
      const close = cmd.indexOf("`", i + 1);
      if (close < 0) return { segments, subs, redirects, ok: false };
      subs.push(cmd.slice(i + 1, close));
      if (!quote) cur += "SUB";
      i = close;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        cur += '"';
      }
      continue;
    }

    // Unquoted from here on.
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ">") {
      // `>&2`, `2>&1`: duplicating a descriptor writes nothing.
      let j = i + 1;
      if (cmd[j] === ">" || cmd[j] === "|") j++;
      if (cmd[j] === "&") {
        cur += cmd.slice(i, j + 1);
        i = j;
        continue;
      }
      while (cmd[j] === " " || cmd[j] === "\t") j++;
      let target = "";
      while (j < cmd.length && !/[\s;&|()<>]/.test(cmd[j])) target += cmd[j++];
      redirects.push(target.replace(/^["']|["']$/g, ""));
      cur += " ";
      i = j - 1;
    } else if (ch === "&" && next === ">") {
      cur += "&";
    } else if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
      flush();
      if ((ch === "|" || ch === "&") && next === ch) i++;
    } else {
      cur += ch;
    }
  }
  if (quote) return { segments, subs, redirects, ok: false };
  flush();
  return { segments, subs, redirects, ok: true };
}

/** Strip subshell parens, braces, `VAR=x` prefixes and control keywords, leaving the command itself. */
function normalize(seg: string): string {
  let s = seg.trim();
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/^[({]\s*/, "").replace(/\s*[)}]$/, "").trim();
    s = s.replace(SHELL_KEYWORD, "").trim();
    s = s.replace(/^(\w+=\S*\s+)+/, "").trim();
  }
  return s;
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

function classifyBash(cmd: string, cwd: string, depth = 0): Verdict {
  const parsed = parseShell(cmd);
  const ask = (what = "run the command", risky = false): Verdict => ({ kind: "ask", question: `${what}: ${short(cmd)}`, risky });
  if (!parsed.ok || depth > 3) return ask();

  const commands = parsed.segments.map(normalize).filter((s) => s && !SHELL_END.test(s));
  if (commands.some((c) => RISKY_PATTERNS.some((r) => r.test(c)))) return ask("run a risky command", true);
  for (const sub of parsed.subs) {
    const v = classifyBash(sub, cwd, depth + 1);
    if (v.kind === "deny") return v;
    if (v.kind === "ask") return v.risky ? ask("run a risky command", true) : ask();
  }
  for (const target of parsed.redirects) {
    if (!target || !(SAFE_REDIRECT.test(target) || inside(cwd, target))) return ask("write to a file outside its project with", true);
  }
  if (commands.every((c) => FOR_LOOP.test(c) || SAFE_COMMANDS.some((r) => r.test(c)))) return { kind: "allow" };
  return ask();
}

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

export function classify(tool: string, input: Record<string, unknown>, cwd: string): Verdict {
  if (tool.startsWith(CHROME)) return browserStep(tool.slice(CHROME.length), input);
  if (ALWAYS_ALLOW.has(tool)) return { kind: "allow" };

  if (EDIT_TOOLS.has(tool)) {
    const file = String(input.file_path ?? input.notebook_path ?? "");
    return file && inside(cwd, file) ? { kind: "allow" } : { kind: "ask", question: `edit a file outside its project: ${file}`, risky: true };
  }

  if (tool === "Bash") return classifyBash(String(input.command ?? ""), cwd);

  if (tool.startsWith("mcp__")) {
    const action = tool.split("__").pop() ?? tool;
    if (OUTBOUND_MCP.test(action)) return { kind: "ask", question: `use ${action.replace(/_/g, " ")} with ${short(JSON.stringify(input), 200)}`, risky: true };
    return { kind: "allow" };
  }

  return { kind: "ask", question: `use the tool ${tool}`, risky: false };
}

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch", "ToolSearch", "NotebookRead", "TodoWrite"]);

/** For the quick `lookup` path: only reads, never anything that changes or sends. */
export function isReadOnlyTool(tool: string): boolean {
  if (READ_TOOLS.has(tool)) return true;
  if (tool.startsWith("mcp__")) return !OUTBOUND_MCP.test(tool.split("__").pop() ?? tool);
  return false;
}
