import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";

const HOME = homedir();
const CODEX = join(process.env.CODEX_HOME ?? join(HOME, ".codex"), "sessions");
const GEMINI = join(HOME, ".gemini", "tmp");
const ION_PROMPT = "You are working for the user through Ion.";

function files(dir, test, from, depth = 4) {
  if (!existsSync(dir) || depth < 0) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...files(path, test, from, depth - 1));
    else if (test(entry.name) && (!from || statSync(path).mtime >= from)) found.push(path);
  }
  return found;
}

function lines(path) {
  const records = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    try {
      records.push(JSON.parse(line));
    } catch {}
  }
  return records;
}

function blank(id, path, agent) {
  return { id, path, agent, prompts: [], turns: [], texts: [], edited: new Set(), entrypoints: new Set(), commits: [] };
}

function at(session, timestamp) {
  if (!timestamp) return;
  session.start ??= timestamp;
  session.end = timestamp;
}

function said(session, who, text, timestamp) {
  text = text?.trim();
  if (!text) return;
  if (who === "you") {
    if (text.startsWith("<") || session.prompts.at(-1) === text) return;
    session.prompts.push(text);
  } else session.texts.push(text);
  session.turns.push({ who, at: timestamp, text });
}

function ran(session, command) {
  const text = Array.isArray(command) ? command.at(-1) : command;
  if (typeof text !== "string" || !/\bgit\s+commit\b/.test(text)) return;
  const subject = text.match(/<<\s*'?"?EOF'?"?\s*\n\s*([^\n]+)/)?.[1] ?? text.match(/-m\s+["']([^"'\n]+)/)?.[1];
  session.commits.push(subject ? subject.replace(/\s+/g, " ").trim().slice(0, 120) : "(message not readable)");
}

function edited(session, path) {
  if (path && !path.includes("/scratchpad/")) session.edited.add(path.trim());
}

function patched(session, patch) {
  for (const match of String(patch ?? "").matchAll(/^\*\*\* (?:Update|Add) File: (.+)$/gm)) edited(session, match[1]);
}

function classify(session, source) {
  const first = session.prompts[0] ?? "";
  if (first.startsWith(ION_PROMPT)) {
    const thread = first.match(/host the thread "(.*)" \(([^)]+)\)/);
    session.source = "ion";
    session.ionId = thread?.[2];
    session.title = thread?.[1];
    session.prompts[0] = first.split(/\nThread: .*\n\n/).at(-1);
    if (session.turns[0]?.who === "you") session.turns[0].text = session.prompts[0];
    return;
  }
  session.source = source;
}

function codexSession(path) {
  const session = blank(basename(path, ".jsonl").replace(/^rollout-[\dT-]{19}-/, ""), path, "codex");
  let source = "terminal";
  for (const rec of lines(path)) {
    const p = rec.payload ?? {};
    if (rec.type === "session_meta") {
      session.id = p.id ?? session.id;
      session.cwd ??= p.cwd;
      session.branch ??= p.git?.branch;
      source = p.originator === "Codex Desktop" ? "app" : p.source === "exec" ? "script" : "terminal";
      continue;
    }
    at(session, rec.timestamp);
    if (rec.type === "event_msg" && p.type === "user_message") said(session, "you", p.message, rec.timestamp);
    if (rec.type === "event_msg" && p.type === "task_complete" && p.error?.message) said(session, "agent", `It stopped with an error: ${p.error.message}`, rec.timestamp);
    if (rec.type === "event_msg" && p.type === "item_completed") {
      const item = p.item ?? {};
      if (item.type === "UserMessage") said(session, "you", item.content?.map((c) => c.text ?? "").join("\n"), rec.timestamp);
      if (item.type === "CommandExecution") ran(session, item.command);
      if (item.changes) for (const change of Array.isArray(item.changes) ? item.changes : Object.keys(item.changes)) edited(session, typeof change === "string" ? change : change.path);
    }
    if (rec.type !== "response_item") continue;
    if (p.type === "message" && p.role === "assistant") said(session, "agent", p.content?.filter((c) => c.type === "output_text").map((c) => c.text).join("\n"), rec.timestamp);
    if (p.type === "custom_tool_call" && p.name === "apply_patch") patched(session, p.input);
    if (p.type === "function_call") {
      let args = {};
      try {
        args = JSON.parse(p.arguments ?? "{}");
      } catch {}
      if (p.name === "apply_patch") patched(session, args.input ?? p.arguments);
      else ran(session, args.command ?? args.cmd);
    }
  }
  classify(session, source);
  return session;
}

function geminiSession(path) {
  const records = lines(path);
  const meta = records[0] ?? {};
  const session = blank(meta.sessionId ?? basename(path, ".jsonl"), path, "gemini");
  const root = join(path, "..", "..", ".project_root");
  session.cwd = existsSync(root) ? readFileSync(root, "utf8").trim() : undefined;
  const byId = new Map();
  for (const rec of records) if (rec.id && (rec.type === "user" || rec.type === "gemini")) byId.set(rec.id, rec);
  for (const rec of byId.values()) {
    at(session, rec.timestamp);
    const text = typeof rec.content === "string" ? rec.content : rec.content?.map((c) => c.text ?? "").join("\n");
    said(session, rec.type === "user" ? "you" : "agent", text, rec.timestamp);
    for (const call of rec.toolCalls ?? []) {
      if (call.name === "run_shell_command") ran(session, call.args?.command);
      if (["write_file", "replace", "edit"].includes(call.name)) edited(session, call.args?.file_path ?? call.args?.absolute_path);
    }
  }
  classify(session, "terminal");
  return meta.kind && meta.kind !== "main" ? undefined : session;
}

export function codexSessions(from) {
  return files(CODEX, (name) => name.startsWith("rollout-") && name.endsWith(".jsonl"), from).map(codexSession);
}

export function geminiSessions(from) {
  return files(GEMINI, (name) => name.startsWith("session-") && name.endsWith(".jsonl"), from, 2).map(geminiSession).filter(Boolean);
}
