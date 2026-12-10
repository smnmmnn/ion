#!/usr/bin/env node
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";

const HOME = homedir();
const PROJECTS = join(HOME, ".claude", "projects");
const APP_SESSIONS = join(HOME, "Library", "Application Support", "Claude", "claude-code-sessions");
const ION_HOME = process.env.ION_HOME ?? join(HOME, ".ion");
const USAGE = `sessions.mjs [--since 24h|3d|today|yesterday|2026-12-01] [--source ion|app|terminal|scheduled|script] [--grep words] [--show <session id or Ion task id>]`;

function parseArgs(argv) {
  const args = { since: "24h" };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, "");
    if (!["since", "source", "grep", "show"].includes(key) || argv[i + 1] === undefined) {
      console.error(USAGE);
      process.exit(2);
    }
    args[key] = argv[++i];
  }
  return args;
}

function window(since) {
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const now = new Date();
  if (since === "today") return { from: startOfDay(now), to: null };
  if (since === "yesterday") {
    const today = startOfDay(now);
    return { from: new Date(today.getTime() - 86400000), to: today };
  }
  const rel = since.match(/^(\d+)([hd])$/);
  if (rel) return { from: new Date(now.getTime() - Number(rel[1]) * (rel[2] === "h" ? 3600000 : 86400000)), to: null };
  const date = new Date(`${since}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    console.error(`Can't read --since ${since}. ${USAGE}`);
    process.exit(2);
  }
  return { from: date, to: null };
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function ionHomes() {
  const homes = [ION_HOME];
  for (const tmp of ["/private/tmp", "/tmp"]) {
    if (!existsSync(tmp)) continue;
    for (const name of readdirSync(tmp)) {
      const home = join(tmp, name);
      if (name.startsWith("ion") && existsSync(join(home, "tasks.json")) && !homes.includes(home)) homes.push(home);
    }
  }
  return homes;
}

function ionTasks() {
  const bySession = new Map();
  const byId = new Map();
  for (const home of ionHomes()) {
    const raw = readJson(join(home, "tasks.json"));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.tasks) ? raw.tasks : raw ? Object.values(raw) : [];
    for (const task of list) {
      if (!task?.id) continue;
      const entry = { ...task, home: home === ION_HOME ? null : home };
      if (home === ION_HOME) byId.set(task.id, entry);
      if (task.sessionId && !bySession.has(task.sessionId)) bySession.set(task.sessionId, entry);
    }
  }
  return { bySession, byId };
}

function appSessions() {
  const byCli = new Map();
  if (!existsSync(APP_SESSIONS)) return byCli;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".json")) {
        const record = readJson(path);
        if (!record) continue;
        const info = { title: record.title, archived: record.isArchived === true };
        for (const id of [record.cliSessionId, record.lastAssistantCliSessionId]) if (id && !byCli.has(id)) byCli.set(id, info);
      }
    }
  };
  walk(APP_SESSIONS);
  return byCli;
}

function transcriptFiles(from) {
  if (!existsSync(PROJECTS)) return [];
  const files = [];
  for (const folder of readdirSync(PROJECTS)) {
    const dir = join(PROJECTS, folder);
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(dir, name);
      if (!from || statSync(path).mtime >= from) files.push(path);
    }
  }
  return files;
}

function promptText(rec) {
  if (rec.type !== "user" || rec.isMeta || rec.isSidechain) return null;
  const content = rec.message?.content;
  let text = null;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content) && !content.some((b) => b.type === "tool_result")) {
    text = content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  }
  if (!text) return null;
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  if (!text || /^<(command-|local-command|bash-)/.test(text) || text.startsWith("Caveat:")) return null;
  return text;
}

function readSession(path) {
  const session = {
    id: basename(path, ".jsonl"),
    path,
    prompts: [],
    turns: [],
    texts: [],
    edited: new Set(),
    entrypoints: new Set(),
    commits: [],
  };
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    const interesting = line.includes('"type":"user"') || line.includes('"type":"assistant"') || line.includes("-title");
    if (!interesting) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type === "custom-title") session.customTitle = rec.customTitle;
    if (rec.type === "ai-title") session.aiTitle = rec.aiTitle;
    if (rec.type !== "user" && rec.type !== "assistant") continue;
    if (rec.isSidechain) continue;
    session.cwd ??= rec.cwd;
    session.branch ??= rec.gitBranch;
    session.entrypoint ??= rec.entrypoint;
    if (rec.timestamp) {
      session.start ??= rec.timestamp;
      session.end = rec.timestamp;
    }
    const prompt = promptText(rec);
    if (prompt) {
      if (session.prompts.length && rec.entrypoint) session.entrypoints.add(rec.entrypoint);
      session.prompts.push(prompt);
      session.turns.push({ who: "you", at: rec.timestamp, text: prompt });
    }
    if (rec.type === "assistant" && Array.isArray(rec.message?.content)) {
      for (const block of rec.message.content) {
        if (block.type === "text" && block.text.trim()) {
          session.texts.push(block.text.trim());
          session.turns.push({ who: "claude", at: rec.timestamp, text: block.text.trim() });
        }
        if (block.type === "tool_use") {
          const file = block.input?.file_path ?? block.input?.notebook_path;
          if (["Edit", "Write", "NotebookEdit", "MultiEdit"].includes(block.name) && file && !file.includes("/scratchpad/")) session.edited.add(file);
          const command = block.input?.command ?? "";
          if (block.name === "Bash" && /\bgit\s+commit\b/.test(command)) {
            const subject = command.match(/<<\s*'?"?EOF'?"?\s*\n\s*([^\n]+)/)?.[1] ?? command.match(/-m\s+["']([^"'\n]+)/)?.[1];
            session.commits.push(subject ? oneLine(subject, 120) : "(message not readable)");
          }
        }
      }
    }
  }
  return session;
}

function classify(session, tasks, app) {
  const label = (session.customTitle ?? "").match(/^\[ion (t\d+)\]\s*(.*)$/);
  const task = tasks.bySession.get(session.id);
  if (task || label || session.entrypoint === "sdk-ts") {
    session.source = "ion";
    session.task = task;
    session.ionId = task?.id ?? label?.[1];
    session.otherIon = task?.home ? `from the Ion at ${tilde(task.home)}` : task ? null : "not in any Ion's task list (a test run?)";
    session.title = task?.title ?? label?.[2] ?? session.customTitle ?? session.aiTitle;
    return;
  }
  const scheduled = (session.prompts[0] ?? "").match(/^<scheduled-task name="([^"]+)"/);
  if (scheduled) {
    session.source = "scheduled";
    session.title = scheduled[1];
    return;
  }
  const appInfo = app.get(session.id);
  if (appInfo || session.entrypoint === "claude-desktop") {
    session.source = "app";
    session.title = [appInfo?.title, session.customTitle, session.aiTitle].find((t) => t && t !== "New session");
    session.archived = appInfo?.archived;
    return;
  }
  session.source = session.entrypoint === "cli" ? "terminal" : "script";
  session.title = session.customTitle ?? session.aiTitle;
}

const oneLine = (text, max) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const tilde = (path) => (path && path.startsWith(HOME) ? `~${path.slice(HOME.length)}` : path ?? "?");
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const OPEN = /\b(not (yet )?(committed|pushed|merged|verified|tested|checked|running)|nothing is committed|haven't|hasn't|isn't (done|running)|still (open|needs|to do|waiting)|left (to|for you)|want me to|should I|shall I|your call|needs? your)\b|\?$/i;
const openItems = (text) =>
  (text ?? "")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.replace(/[*`#>-]/g, "").trim())
    .filter((x) => x.length > 8 && OPEN.test(x))
    .slice(0, 4);
const ago = (iso) => Math.round((Date.now() - new Date(iso).getTime()) / 60000);
const day = (iso) => new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const sourceLabel = (s) => (s.source === "ion" ? `Ion ${s.ionId ?? ""}`.trim() : { app: "App", terminal: "Terminal", script: "Script", scheduled: "Scheduled" }[s.source]);

function printList(sessions) {
  if (!sessions.length) {
    console.log("No sessions in that window.");
    return;
  }
  const counts = {};
  for (const s of sessions) counts[s.source] = (counts[s.source] ?? 0) + 1;
  console.log(`${sessions.length} sessions: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}. Times are local.`);
  let lastDay = "";
  for (const s of sessions) {
    if (day(s.end) !== lastDay) {
      lastDay = day(s.end);
      console.log(`\n${lastDay}`);
    }
    const where = `${tilde(s.cwd)}${s.branch && s.branch !== "HEAD" ? ` (${s.branch})` : ""}`;
    const facts = [
      `${s.prompts.length} prompt${s.prompts.length === 1 ? "" : "s"}`,
      s.edited.size ? `${s.edited.size} file${s.edited.size === 1 ? "" : "s"} edited` : null,
      s.commits.length ? `${s.commits.length} commit${s.commits.length === 1 ? "" : "s"}` : null,
      ago(s.end) < 15 ? `active ${ago(s.end)} min ago, may still be running` : null,
      s.task?.status ?? null,
      s.otherIon,
      s.source === "ion" && s.entrypoints.has("cli") ? "you continued it in the terminal" : null,
      s.source === "ion" && s.entrypoints.has("claude-desktop") ? "you continued it in the app" : null,
      s.archived ? "archived" : null,
    ].filter(Boolean);
    const started = day(s.start) === day(s.end) ? clock(s.start) : `(started ${day(s.start)}) ${clock(s.start)}`;
    console.log(`  ${started}–${clock(s.end)}  ${sourceLabel(s).padEnd(9)} ${s.title ? `"${oneLine(s.title, 70)}"  ` : ""}${where}  [${s.id.slice(0, 8)}]`);
    console.log(`      ${facts.join(", ")}`);
    if (s.prompts[0]) console.log(`      asked: ${oneLine(s.source === "ion" && s.task?.instructions ? s.task.instructions : s.prompts[0], 160)}`);
    const last = s.texts.at(-1);
    const ending = s.task?.summary ?? last;
    if (ending) console.log(`      ended: ${oneLine(ending, 400)}`);
    const open = openItems(last);
    if (open.length) console.log(`      open: ${open.map((x) => oneLine(x, 160)).join(" | ")}`);
    if (s.commits.length) console.log(`      commits: ${s.commits.join(" | ")}`);
  }
}

function printSession(s) {
  console.log(`${sourceLabel(s)}  ${s.title ? `"${s.title}"` : "(no title)"}`);
  console.log(`${tilde(s.cwd)}${s.branch && s.branch !== "HEAD" ? ` (${s.branch})` : ""}  ${day(s.start)} ${clock(s.start)} – ${day(s.end)} ${clock(s.end)}`);
  console.log(`session ${s.id}  file ${tilde(s.path)}`);
  if (s.task) console.log(`Ion task ${s.task.id}, ${s.task.status}${s.task.summary ? `: ${s.task.summary}` : ""}`);
  console.log("");
  for (const turn of s.turns) {
    const max = turn.who === "you" ? 1500 : 800;
    console.log(`${clock(turn.at)} ${turn.who === "claude" ? "CLAUDE" : s.source === "ion" ? "ION" : "YOU"}: ${oneLine(turn.text, max)}`);
  }
  if (s.edited.size) console.log(`\nFiles edited: ${[...s.edited].map(tilde).join(", ")}`);
  if (s.commits.length) console.log(`Commits: ${s.commits.join(" | ")}`);
}

const args = parseArgs(process.argv.slice(2));
const tasks = ionTasks();
const app = appSessions();

if (args.show) {
  const key = args.show;
  const task = tasks.byId.get(key);
  const id = task?.sessionId ?? key;
  const path = transcriptFiles(null).find((p) => basename(p).startsWith(id));
  if (!path) {
    console.error(task ? `Ion task ${key} has no saved session.` : `No session starting with ${key}.`);
    process.exit(1);
  }
  const session = readSession(path);
  classify(session, tasks, app);
  printSession(session);
  process.exit(0);
}

const { from, to } = window(args.since);
const needle = args.grep?.toLowerCase();
const sessions = transcriptFiles(from)
  .map(readSession)
  .filter((s) => s.end && new Date(s.end) >= from && (!to || new Date(s.start) < to))
  .filter((s) => s.prompts.length > 0 && s.id !== process.env.CLAUDE_CODE_SESSION_ID)
  .map((s) => {
    classify(s, tasks, app);
    return s;
  })
  .filter((s) => !args.source || s.source === args.source)
  .filter((s) => {
    if (!needle) return true;
    const haystack = [s.title, s.task?.instructions, s.task?.summary, ...s.prompts, ...s.texts].filter(Boolean).join("\n").toLowerCase();
    return haystack.includes(needle);
  })
  .sort((a, b) => b.end.localeCompare(a.end));
printList(sessions);
