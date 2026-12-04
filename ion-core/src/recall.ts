import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { config } from "./config.js";

type Kind = "said" | "lookup" | "task" | "prompt" | "memory";

interface Doc {
  id: number;
  at: number;
  kind: Kind;
  who: string;
  text: string;
  thread: string;
  label?: string;
  length: number;
}

export interface RecallOptions {
  since?: string;
  until?: string;
  limit?: number;
  now?: number;
}

export interface RecallResult {
  hits: number;
  text: string;
}

const STOP = new Set(
  (
    "a an the and or but if of to in on at by for from with about into over as is are was were be been being am do does did done have has had " +
    "i me my mine you your yours we us our it its this that these those there here what which who whom whose when where why how " +
    "say said says tell told ask asked remember recall know think thing things something anything again last time ago just " +
    "ich du er sie es wir ihr mir mich dich der die das den dem des ein eine und oder aber ist war bin hab habe hat was wer wie wo wann " +
    "nicht noch schon auch mal so dann denn ja nein ok okay yes no yeah mhm hm uh um"
  ).split(" "),
);

const CONTEXT = 2;
const LINE_CHARS = 300;
const EXCERPT_CHARS = 500;
const MAX_CHARS = 6000;
const OWN_QUESTION_MS = 90_000;
const REFRESH_MS = 2000;
const PERIOD_TASKS = 25;
const PERIOD_LINE_CHARS = 160;

const SECRETS: [RegExp, string][] = [
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, "$1[secret]@"],
  [/(?<!\[)\b(bearer\s+)(?!\[secret\])[^\s"',;]{6,}/gi, "$1[secret]"],
  [/(?<!\[)\b(token|api[_-]?key|secret|password|passwd|pwd)(["']?\s*[:=]\s*["']?)(?!\[secret\])[^\s"',;]{4,}/gi, "$1$2[secret]"],
  [/\b(sk-|rnd_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA)[A-Za-z0-9_-]{8,}/g, "[secret]"],
  [/\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z_-]*\d)(?=[\d_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, "[secret]"],
];

export function scrubSecrets(text: string): string {
  return SECRETS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

function stem(word: string): string {
  return word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

export function terms(text: string): string[] {
  const words = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.filter((w) => !STOP.has(w)).map(stem);
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function excerpt(text: string, query: Set<string>, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const words = flat.split(" ");
  const first = words.findIndex((w) => terms(w).some((t) => query.has(t)));
  let start = 0;
  if (first > 0) start = flat.indexOf(words[first]) - Math.floor(max / 3);
  start = Math.max(0, Math.min(start, flat.length - max));
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + max - 1)}…`;
}

function parseBound(value: string | undefined, endOfDay: boolean): number | undefined {
  if (!value) return undefined;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return undefined;
  return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? at + 24 * 3600_000 - 1 : at;
}

export function when(at: number, now = Date.now(), timeZone = config.timezone): string {
  const sameYear = new Date(at).getUTCFullYear() === new Date(now).getUTCFullYear();
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(at);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
  return `${day}, ${time}`;
}

interface Tail {
  offset: number;
  rest: string;
}

export class RecallIndex {
  private docs: (Doc | undefined)[] = [];
  private postings = new Map<string, Map<number, number>>();
  private threads = new Map<string, number[]>();
  private tails = new Map<string, Tail>();
  private wholeFiles = new Map<string, { mtime: number; ids: number[] }>();
  private totalLength = 0;
  private liveDocs = 0;
  private refreshedAt = 0;

  constructor(
    private home: string,
    private claudeDir: string,
  ) {}

  get size(): number {
    return this.liveDocs;
  }

  refresh(force = false): void {
    const now = Date.now();
    if (!force && now - this.refreshedAt < REFRESH_MS) return;
    this.refreshedAt = now;
    const sessions = join(this.home, "sessions");
    if (existsSync(sessions)) {
      for (const name of readdirSync(sessions).filter((f) => f.endsWith(".jsonl")).sort()) {
        this.readTail(join(sessions, name), (line) => this.addSessionLine(name.replace(/\.jsonl$/, ""), line));
      }
    }
    this.readTail(join(this.claudeDir, "history.jsonl"), (line) => this.addPrompt(line));
    this.readWhole(join(this.home, "tasks.json"), (text) => this.addTasks(text));
    this.readWhole(join(this.claudeDir, "CLAUDE.md"), (text, file) => this.addMemory(text, file, "your Claude instructions"));
    const projects = join(this.claudeDir, "projects");
    if (existsSync(projects)) {
      for (const project of readdirSync(projects)) {
        const dir = join(projects, project, "memory");
        if (!existsSync(dir)) continue;
        for (const name of readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "MEMORY.md")) {
          this.readWhole(join(dir, name), (text, file) => this.addMemory(text, file, `Claude memory, ${project.replace(/^-Users-[^-]+-?/, "") || "home"}`));
        }
      }
    }
  }

  search(question: string, options: RecallOptions = {}): RecallResult {
    this.refresh();
    const now = options.now ?? Date.now();
    const query = [...new Set(terms(question))];
    const since = parseBound(options.since, false) ?? -Infinity;
    const until = Math.min(parseBound(options.until, true) ?? Infinity, now - OWN_QUESTION_MS);
    const count = this.liveDocs || 1;
    const average = this.totalLength / count;
    const scores = new Map<number, number>();
    for (const term of query) {
      const list = this.postings.get(term);
      if (!list) continue;
      const idf = Math.log(1 + (count - list.size + 0.5) / (list.size + 0.5));
      for (const [id, tf] of list) {
        const doc = this.docs[id];
        if (!doc || doc.at < since || doc.at > until) continue;
        const score = idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * doc.length) / average)));
        scores.set(id, (scores.get(id) ?? 0) + score);
      }
    }
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || this.docs[b[0]]!.at - this.docs[a[0]]!.at);
    const limit = options.limit ?? 6;
    const shown = new Set<number>();
    const blocks: string[] = [];
    let used = 0;
    let hits = 0;
    for (const [id] of ranked) {
      if (hits >= limit || shown.has(id)) continue;
      const block = this.block(this.docs[id]!, new Set(query), shown, now);
      if (used + block.length > MAX_CHARS && hits > 0) break;
      blocks.push(block);
      used += block.length;
      hits++;
    }
    const period = options.since || options.until ? this.tasksBetween(since, until, now) : "";
    if (period) blocks.push(period);
    return { hits: hits + (period ? 1 : 0), text: scrubSecrets(blocks.join("\n\n")) };
  }

  private tasksBetween(since: number, until: number, now: number): string {
    const tasks = this.docs
      .filter((d): d is Doc => d?.kind === "task" && d.at >= since && d.at <= until)
      .sort((a, b) => a.at - b.at)
      .slice(0, PERIOD_TASKS)
      .map((d) => `  ${when(d.at, now)}: "${d.label}": ${clip(d.text.split("\n")[0], PERIOD_LINE_CHARS)}`);
    return tasks.length ? ["Ion tasks started in that time:", ...tasks].join("\n") : "";
  }

  private block(doc: Doc, query: Set<string>, shown: Set<number>, now: number): string {
    if (doc.kind === "task") {
      shown.add(doc.id);
      return `${when(doc.at, now)}, Ion task "${doc.label}": ${excerpt(doc.text, query, EXCERPT_CHARS)}`;
    }
    if (doc.kind === "memory") {
      shown.add(doc.id);
      return `${doc.label} (saved ${when(doc.at, now)}): ${excerpt(doc.text, query, EXCERPT_CHARS)}`;
    }
    const thread = this.threads.get(doc.thread) ?? [doc.id];
    const at = thread.indexOf(doc.id);
    const window = thread.slice(Math.max(0, at - CONTEXT), at + CONTEXT + 1).filter((id) => this.docs[id]);
    for (const id of window) shown.add(id);
    const where = doc.kind === "prompt" ? `in Claude Code (${doc.label})` : "talking with Ion";
    const lines = window.map((id) => {
      const d = this.docs[id]!;
      return `  ${d.who}: ${id === doc.id ? excerpt(d.text, query, LINE_CHARS) : clip(d.text, LINE_CHARS)}`;
    });
    return [`${when(doc.at, now)}, ${where}:`, ...lines].join("\n");
  }

  private add(fields: Omit<Doc, "id" | "length">): number | undefined {
    const words = terms(fields.text);
    if (!fields.text.trim()) return undefined;
    const id = this.docs.length;
    const doc: Doc = { ...fields, id, length: words.length };
    this.docs.push(doc);
    this.liveDocs++;
    this.totalLength += words.length;
    for (const word of words) {
      let list = this.postings.get(word);
      if (!list) this.postings.set(word, (list = new Map()));
      list.set(id, (list.get(id) ?? 0) + 1);
    }
    let thread = this.threads.get(doc.thread);
    if (!thread) this.threads.set(doc.thread, (thread = []));
    thread.push(id);
    return id;
  }

  private remove(id: number) {
    const doc = this.docs[id];
    if (!doc) return;
    this.docs[id] = undefined;
    this.liveDocs--;
    this.totalLength -= doc.length;
    for (const word of new Set(terms(doc.text))) this.postings.get(word)?.delete(id);
    const thread = this.threads.get(doc.thread);
    if (thread) this.threads.set(doc.thread, thread.filter((t) => t !== id));
  }

  private readTail(file: string, onLine: (line: string) => void) {
    if (!existsSync(file)) return;
    const size = statSync(file).size;
    const tail = this.tails.get(file) ?? { offset: 0, rest: "" };
    if (size < tail.offset) {
      tail.offset = 0;
      tail.rest = "";
    }
    this.tails.set(file, tail);
    if (size === tail.offset) return;
    const fd = openSync(file, "r");
    try {
      const buffer = Buffer.alloc(size - tail.offset);
      readSync(fd, buffer, 0, buffer.length, tail.offset);
      const text = tail.rest + buffer.toString("utf8");
      const lines = text.split("\n");
      tail.rest = lines.pop() ?? "";
      tail.offset = size;
      for (const line of lines) if (line.trim()) onLine(line);
    } finally {
      closeSync(fd);
    }
    this.tails.set(file, tail);
  }

  private readWhole(file: string, onText: (text: string, file: string) => (number | undefined)[]) {
    if (!existsSync(file)) return;
    const mtime = statSync(file).mtimeMs;
    const known = this.wholeFiles.get(file);
    if (known?.mtime === mtime) return;
    for (const id of known?.ids ?? []) this.remove(id);
    let ids: number[] = [];
    try {
      ids = onText(readFileSync(file, "utf8"), file).filter((id): id is number => id !== undefined);
    } catch {
      ids = [];
    }
    this.wholeFiles.set(file, { mtime, ids });
  }

  private addSessionLine(thread: string, line: string) {
    let e: { t?: string; event?: string; text?: unknown; question?: unknown; answer?: unknown };
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    const at = Date.parse(e.t ?? "");
    if (Number.isNaN(at)) return;
    if (e.event === "said.user") this.add({ at, kind: "said", who: "you", text: String(e.text ?? ""), thread });
    else if (e.event === "said.assistant") this.add({ at, kind: "said", who: "Ion", text: String(e.text ?? ""), thread });
    else if (e.event === "notice.delivered" && e.text) this.add({ at, kind: "said", who: "update", text: String(e.text).replace(/\s*\[ref: [^\]]*\]/g, ""), thread });
    else if (e.event === "lookup.done" && e.answer) this.add({ at, kind: "lookup", who: "lookup", text: `${String(e.question)} → ${String(e.answer)}`, thread });
  }

  private addPrompt(line: string) {
    let e: { display?: string; timestamp?: number; project?: string; sessionId?: string };
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    const text = (e.display ?? "").trim();
    if (!e.timestamp || text.length < 3 || /^\/\S+\s*$/.test(text) || /^!|^\[Pasted text #\d+[^\]]*\]$/.test(text)) return;
    this.add({ at: e.timestamp, kind: "prompt", who: "you", text, thread: `cc:${e.sessionId ?? e.project}`, label: basename(e.project ?? "") || "home" });
  }

  private addTasks(text: string): (number | undefined)[] {
    const tasks = JSON.parse(text) as { id: string; title: string; instructions?: string; summary?: string; result?: string; status?: string; createdAt: string }[];
    return tasks.map((t) =>
      this.add({
        at: Date.parse(t.createdAt),
        kind: "task",
        who: "Ion",
        label: t.title,
        text: [t.summary, t.title, t.instructions, t.result].filter(Boolean).join("\n"),
        thread: `task:${t.id}`,
      }),
    );
  }

  private addMemory(text: string, file: string, label: string): (number | undefined)[] {
    const body = text.replace(/^---\n[\s\S]*?\n---\n?/, (front) => (front.match(/^description:\s*(.+)$/m)?.[1] ?? "") + "\n");
    return [this.add({ at: statSync(file).mtimeMs, kind: "memory", who: "memory", text: body, thread: `memory:${file}`, label: `${label} (${basename(file)})` })];
  }
}

export const recallIndex = new RecallIndex(config.home, config.claudeDir);

export const recordServer = createSdkMcpServer({
  name: "record",
  tools: [
    tool(
      "search_record",
      "Search everything the user said to Ion, Ion's tasks, their Claude memory and every prompt they typed into Claude Code, at once. Returns the best matching passages with a few lines around each and when they were said. Not in it: the full Claude Code sessions (Grep those).",
      {
        query: z.string().describe("The question or the words that matter: names, topics, places."),
        since: z.string().optional().describe("Only from this date or time on, e.g. 2026-12-01."),
        until: z.string().optional().describe("Only up to this date or time, e.g. 2026-12-03."),
      },
      async ({ query, since, until }) => {
        const r = recallIndex.search(query, { since, until, limit: 8 });
        return { content: [{ type: "text" as const, text: r.hits ? r.text : "Nothing in the record matches. Try other words, or Grep the full Claude Code sessions." }] };
      },
      { alwaysLoad: true },
    ),
  ],
});
