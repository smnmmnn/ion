import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checkTurns, RULES } from "../eval/rules.js";
import type { EvalCase, Issue, Turn } from "../eval/types.js";
import { config } from "./config.js";
import type { Feedback, FeedbackInput, FeedbackStatus } from "./feedback.js";
import { log } from "./log.js";
import { notice } from "./phrasing.js";
import { readEvents, turnsFromEvents, type LogEvent } from "./transcript.js";

/**
 * The post-conversation retro: after each voice session ends, Ion reviews its own recording
 * the way `npm run eval` would, plus the timing and error events, and files what it finds as
 * improvement items (source "self") in the feedback loop. The user still decides: Ion only
 * proposes, never builds or merges on its own findings, and won't re-propose what the user
 * parked or dropped. Each item carries the evidence and, for speech problems, an eval case
 * that reproduces it, so a build can be checked against the conversation that went wrong.
 */

export interface SessionMetrics {
  sessionId: string;
  at: string;
  backend?: string;
  promptVersion?: string;
  userTurns: number;
  replies: number;
  /** From you stopping speaking to Ion's first sound, ms. Values under 50 ms are measurement errors and left out. */
  turnLatencyP50?: number;
  turnLatencyP90?: number;
  latencySamples: number;
  interrupted: number;
  toolCalls: number;
  toolErrors: number;
  voiceErrors: number;
  ruleHits: Record<string, number>;
}

export interface Finding {
  /** Stable across sessions, so the same problem updates one item instead of filing new ones. */
  key: string;
  kind: "bug" | "improvement" | "skill";
  area: string;
  summary: string;
  what: string;
  impact: number;
  frequency: number;
  urgency: number;
  effort: number;
  /** One line of evidence from this session. */
  evidence: string;
  /** Speech problems the eval replay can reproduce. */
  replayable: boolean;
}

/** Rules that matter even on one hit; the rest need two in a conversation before they count. */
const SERIOUS = new Set([
  "goodbye_not_ended",
  "gesture_reanswered",
  "spoken_id",
  "time_unknown",
  "false_memory_promise",
  "false_feedback_promise",
  "connector_dispatched",
  "question_dispatched",
  "status_without_tool",
  "local_work_confirmed",
]);
const VOICE_ERROR_MIN = 3;
const MIN_REAL_LATENCY_MS = 50;
const SLOW_MS = Number(process.env.ION_RETRO_SLOW_MS ?? 2500);

const TOOL_AREA: Record<string, string> = {
  lookup: "lookup",
  remember: "memory",
  answer_decision: "decisions",
  dictate: "ear",
};
const areaFor = (tool: string) => TOOL_AREA[tool] ?? (/task|whats_new|project/.test(tool) ? "tasks" : /feedback|improve/.test(tool) ? "skills" : "other");

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : undefined);
const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
/** "no pending decision d12" and "no pending decision d3" are the same problem. */
const shape = (s: string) => s.replace(/\b[a-z]?\d+\b/gi, "#").replace(/'[^']*'|"[^"]*"/g, "…").replace(/\s+/g, " ").trim().slice(0, 60);
/** "Reply opens with filler (\"Let me think…\")" → "reply opens with filler" */
const ruleSummary = (rule: string) => {
  const d = (RULES[rule] ?? rule).replace(/\s*\(.*\)\s*/g, " ").trim();
  return d.charAt(0).toLowerCase() + d.slice(1);
};

export function analyze(events: LogEvent[], sessionId: string): { metrics: SessionMetrics; findings: Finding[]; turns: Turn[]; issues: Issue[] } {
  const meta = events.find((e) => e.event === "session.meta");
  const turns = turnsFromEvents(events);
  const issues = checkTurns(turns);
  const latencies = events
    .filter((e) => e.event === "ear.turn_latency")
    .map((e) => Number(e.ms))
    .filter((ms) => Number.isFinite(ms) && ms >= MIN_REAL_LATENCY_MS)
    .sort((a, b) => a - b);
  const toolErrors = events.filter((e) => e.event === "tool.result" && typeof (e.output as { error?: unknown } | undefined)?.error === "string");
  const voiceErrors = events.filter(
    (e) => e.event === "live.error" || e.event === "live.relay.error" || e.event === "realtime.session.error" || (e.event === "ear.response_status" && e.status === "failed"),
  );
  const ruleHits: Record<string, number> = {};
  for (const i of issues) ruleHits[i.rule] = (ruleHits[i.rule] ?? 0) + 1;

  const metrics: SessionMetrics = {
    sessionId,
    at: events.at(-1)?.t ?? new Date().toISOString(),
    backend: meta?.backend as string | undefined,
    promptVersion: meta?.promptVersion as string | undefined,
    userTurns: turns.filter((t) => t.input.kind === "user").length,
    replies: events.filter((e) => e.event === "said.assistant").length,
    turnLatencyP50: pct(latencies, 0.5),
    turnLatencyP90: pct(latencies, 0.9),
    latencySamples: latencies.length,
    interrupted: events.filter((e) => e.event === "ear.interrupted").length,
    toolCalls: events.filter((e) => e.event === "tool.call").length,
    toolErrors: toolErrors.length,
    voiceErrors: voiceErrors.length,
    ruleHits,
  };

  const findings: Finding[] = [];
  const where = `conversation ${sessionId}`;

  // What Ion said: the eval rules, on the real recording.
  for (const [rule, count] of Object.entries(ruleHits)) {
    if (count < 2 && !SERIOUS.has(rule)) continue;
    const examples = issues.filter((i) => i.rule === rule).slice(0, 2);
    const shown = examples.map((i) => `turn ${i.turn + 1}: "${clip(i.detail)}"`).join("; ");
    findings.push({
      key: `rule:${rule}`,
      kind: "improvement",
      area: "voice",
      summary: ruleSummary(rule),
      what: `Ion's own review found the eval rule ${rule} (${RULES[rule] ?? rule}) ${count} time${count > 1 ? "s" : ""} in one conversation, e.g. ${shown}. The eval case named in the evidence reproduces it: \`npm run eval -- <case> --no-judge\` should stop reporting ${rule}.`,
      impact: 2,
      frequency: count >= 3 ? 3 : 2,
      urgency: 1,
      effort: 1,
      evidence: `${where}, ${count}× ${shown}`,
      replayable: true,
    });
  }

  // Voice backend errors, grouped by kind.
  const byVoiceError = new Map<string, LogEvent[]>();
  for (const e of voiceErrors) {
    const err = (e.error ?? {}) as { code?: string; message?: string };
    // "Invalid value: 'conversation.item.create'" and "Invalid value: 'input_audio_buffer.clear'" are different bugs.
    const subject = String(err.message ?? "").match(/'([\w.]+)'/)?.[1];
    const k = e.event === "ear.response_status" ? "response_failed" : `${e.event}:${err.code ?? shape(String(err.message ?? e.body ?? e.error ?? ""))}${subject ? `:${subject}` : ""}`;
    byVoiceError.set(k, [...(byVoiceError.get(k) ?? []), e]);
  }
  for (const [k, list] of byVoiceError) {
    if (list.length < VOICE_ERROR_MIN) continue;
    const first = list[0];
    const err = (first.error ?? {}) as { message?: string };
    const message = clip(String(err.message ?? first.body ?? first.error ?? first.status ?? ""), 160);
    const backend = metrics.backend ?? "voice";
    findings.push({
      key: `voice_error:${k}`,
      kind: "bug",
      area: "voice",
      summary:
        k === "response_failed"
          ? `${backend} replies failing`
          : k.split(":")[2]
            ? `${backend} rejects messages Ion sends${k.split(":")[2].includes("...") ? "" : ` (${k.split(":")[2]})`}`
            : `${backend} errors: ${clip(shape(message), 50)}`,
      what: `Ion's own review: the ${backend} voice backend reported ${list.length} errors in one conversation (${first.event}). First: ${message}. Find what sends or causes it (ion-core/src/realtime.ts, ion-ear/Sources/IonEar) and stop it.`,
      impact: 3,
      frequency: 3,
      urgency: 2,
      effort: 2,
      evidence: `${where}, ${list.length}× ${first.event}: ${message}`,
      replayable: false,
    });
  }

  // Tools that returned errors.
  const byTool = new Map<string, LogEvent[]>();
  for (const e of toolErrors) {
    const k = `${e.name}:${shape(String((e.output as { error: string }).error))}`;
    byTool.set(k, [...(byTool.get(k) ?? []), e]);
  }
  for (const [k, list] of byTool) {
    const name = String(list[0].name);
    const error = clip(String((list[0].output as { error: string }).error), 160);
    findings.push({
      key: `tool_error:${k}`,
      kind: "bug",
      area: areaFor(name),
      summary: `${name.replace(/_/g, " ")} errors: ${clip(shape(error), 50)}`,
      what: `Ion's own review: the voice tool ${name} returned an error ${list.length} time${list.length > 1 ? "s" : ""} in one conversation: "${error}". Work out whether the voice model called it wrongly (fix the tool description or instructions) or the tool is wrong (fix ion-core/src/tools.ts), with a test.`,
      impact: 2,
      frequency: list.length >= 2 ? 3 : 2,
      urgency: 1,
      effort: 2,
      evidence: `${where}, ${list.length}× ${name}: ${error}`,
      replayable: false,
    });
  }

  // Slow replies.
  if (metrics.latencySamples >= 3 && (metrics.turnLatencyP50 ?? 0) > SLOW_MS) {
    findings.push({
      key: `slow_turns:${metrics.backend ?? "voice"}`,
      kind: "improvement",
      area: "voice",
      summary: `slow replies on ${metrics.backend ?? "voice"}`,
      what: `Ion's own review: the typical reply took ${metrics.turnLatencyP50} ms from the end of speech to Ion's first sound (slowest tenth ${metrics.turnLatencyP90} ms, over ${metrics.latencySamples} turns); the target is under ${SLOW_MS} ms. Find where the time goes (ear.turn_latency, ear.tool_roundtrip in the session log) and cut it.`,
      impact: 2,
      frequency: 3,
      urgency: 1,
      effort: 3,
      evidence: `${where}, median ${metrics.turnLatencyP50} ms, slowest tenth ${metrics.turnLatencyP90} ms`,
      replayable: false,
    });
  }

  return { metrics, findings, turns, issues };
}

/** A kind of task the user keeps asking for, tracked across conversations by its title words. */
export interface Flow {
  key: string;
  words: string[];
  titles: string[];
  sessions: string[];
}

/** Times a kind of task must come up, in at least two conversations, before Ion proposes a skill for it. */
const FLOW_MIN = Number(process.env.ION_RETRO_FLOW_MIN ?? 3);
const STOP = new Set(["a", "an", "the", "my", "me", "to", "for", "and", "of", "on", "in", "from", "with", "about", "new", "latest", "today", "this", "that", "up", "out"]);
const flowWords = (title: string) => [...new Set(title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)))];
const similar = (a: string[], b: string[]) => {
  const shared = a.filter((w) => b.includes(w)).length;
  return shared >= 2 && shared / new Set([...a, ...b]).size >= 0.5;
};

/** Titles of the tasks the user had Ion start in a conversation. */
export function dispatchedTitles(events: LogEvent[]): string[] {
  return events
    .filter((e) => e.event === "tool.call" && e.name === "dispatch_task")
    .map((e) => {
      try {
        return String((typeof e.args === "string" ? JSON.parse(e.args) : e.args)?.title ?? "");
      } catch {
        return "";
      }
    })
    .filter(Boolean);
}

/**
 * Add this conversation's tasks to the tracked flows (mutates them) and return a skill finding
 * for each flow that has now come up FLOW_MIN times across two or more conversations.
 */
export function repeatedFlows(flows: Flow[], titles: string[], sessionId: string): Finding[] {
  const touched = new Set<Flow>();
  for (const title of titles) {
    const words = flowWords(title);
    if (words.length < 2) continue;
    let flow = flows.find((f) => similar(f.words, words));
    if (!flow) flows.push((flow = { key: words.slice().sort().join("-"), words, titles: [], sessions: [] }));
    flow.titles = [...flow.titles, title].slice(-10);
    flow.sessions = [...flow.sessions, sessionId].slice(-10);
    touched.add(flow);
  }
  const findings: Finding[] = [];
  for (const f of touched) {
    const times = f.sessions.length;
    if (times < FLOW_MIN || new Set(f.sessions).size < 2) continue;
    const examples = [...new Set(f.titles)].slice(-3).map((t) => `"${t}"`).join(", ");
    findings.push({
      key: `flow:${f.key}`,
      kind: "skill",
      area: "skills",
      summary: `a skill for ${f.titles.at(-1)}`,
      what: `Ion's own review: the user has asked for the same kind of task ${times} times across conversations (${examples}). Each time a worker works out the steps from scratch. Write a skill for it (skills/<kebab-name>/SKILL.md with name and description frontmatter) that captures the steps, the tools or sites used and the user's preferences, so the next one is faster and done the same way. Check the recent task logs for how it was done.`,
      impact: 2,
      frequency: times >= 5 ? 3 : 2,
      urgency: 1,
      effort: 1,
      evidence: `conversation ${sessionId}, ${times}× similar tasks: ${examples}`,
      replayable: false,
    });
  }
  return findings;
}

/** The part of the feedback loop the retro uses. FeedbackLoop implements it. */
export interface FeedbackSink {
  add(input: FeedbackInput): Promise<{ item: Feedback }>;
  get(id: string): Feedback | undefined;
  addEvidence(id: string, line: string): void;
}

export interface RetroOptions {
  home?: string;
  casesDir?: string;
  /** New items per calendar day, so a bad day doesn't flood the list. */
  maxPerDay?: number;
  notify?: (text: string, urgency: "now" | "soon" | "digest") => void;
  now?: () => Date;
}

export interface RetroResult {
  sessionId: string;
  metrics: SessionMetrics;
  created: Feedback[];
  updated: Feedback[];
  /** Found but not filed: the user parked or dropped that item, or the daily cap (those wait in the backlog). */
  skipped: { finding: Finding; reason: string }[];
  evalCase?: string;
}

interface RetroState {
  /** Finding key → feedback id it was filed as. */
  keys: Record<string, string>;
  /** YYYY-MM-DD → items created that day. */
  perDay: Record<string, number>;
  reviewed: string[];
  /** Findings the daily cap held back, by key. Filed first on a later day, worst first. */
  backlog: Record<string, { finding: Finding; evidence: string }>;
  /** Kinds of task the user asked for, to spot ones that come back and could be a skill. */
  flows: Flow[];
}

/** Statuses where the user is still deciding or it's in progress: add evidence, don't file again. */
const OPEN: FeedbackStatus[] = ["proposed", "queued", "building", "verifying", "ready", "failed"];
/** The user said no or later: respect that and stay quiet. */
const RESPECTED: FeedbackStatus[] = ["parked", "declined", "noted"];

export class Retro {
  private stateFile: string;
  private metricsFile: string;
  private casesDir: string;
  private maxPerDay: number;
  private notify: NonNullable<RetroOptions["notify"]>;
  private now: () => Date;

  constructor(
    private feedback: FeedbackSink,
    opts: RetroOptions = {},
  ) {
    const home = opts.home ?? config.home;
    this.stateFile = join(home, "retro.json");
    this.metricsFile = join(home, "retro.jsonl");
    this.casesDir = opts.casesDir ?? process.env.ION_EVAL_CASES ?? join(home, "eval-cases");
    this.maxPerDay = opts.maxPerDay ?? Number(process.env.ION_RETRO_MAX_PER_DAY ?? 3);
    this.notify = opts.notify ?? (() => {});
    this.now = opts.now ?? (() => new Date());
    mkdirSync(home, { recursive: true });
  }

  /**
   * Conversations that ended without a clean session end (ion-core restarted or crashed)
   * never triggered a review. On startup, review those from the last day, worst first.
   */
  async catchUp(sessionsDir: string, { withinMs = 24 * 3600_000, skip }: { withinMs?: number; skip?: string } = {}): Promise<RetroResult[]> {
    if (!existsSync(sessionsDir)) return [];
    const reviewed = new Set(this.load().reviewed);
    const cutoff = this.now().getTime() - withinMs;
    const files = readdirSync(sessionsDir)
      .filter((f) => f.endsWith(".jsonl") && !reviewed.has(basename(f, ".jsonl")) && basename(f, ".jsonl") !== skip)
      .map((f) => join(sessionsDir, f))
      .filter((f) => statSync(f).mtimeMs >= cutoff)
      .sort();
    // Worst conversation first, so the daily cap keeps the most serious problems across all of them.
    const worst = new Map(files.map((f) => [f, Math.max(0, ...analyze(readEvents(f), basename(f, ".jsonl")).findings.map(rank))]));
    files.sort((a, b) => worst.get(b)! - worst.get(a)! || a.localeCompare(b));
    const results: RetroResult[] = [];
    for (const f of files) {
      const r = await this.review(f, { quiet: true });
      if (r) results.push(r);
    }
    this.tell(
      results.flatMap((r) => r.created),
      results.length === 1 ? "our last conversation" : "recent conversations",
    );
    return results;
  }

  /** Review one finished conversation from its session file. Safe to call twice: a session is reviewed once. */
  async review(sessionFile: string, { force = false, quiet = false } = {}): Promise<RetroResult | undefined> {
    const sessionId = basename(sessionFile, ".jsonl");
    const state = this.load();
    if (!force && state.reviewed.includes(sessionId)) return undefined;
    if (!existsSync(sessionFile)) return undefined;

    const events = readEvents(sessionFile);
    const { metrics, findings, turns } = analyze(events, sessionId);
    const result: RetroResult = { sessionId, metrics, created: [], updated: [], skipped: [] };
    state.reviewed = [...state.reviewed.filter((s) => s !== sessionId), sessionId].slice(-500);
    appendFileSync(this.metricsFile, JSON.stringify(metrics) + "\n");
    findings.push(...repeatedFlows(state.flows, dispatchedTitles(events), sessionId));
    state.flows = state.flows.slice(-100);

    // Saved only if a speech finding gets filed, so the eval suite doesn't fill up with skipped ones.
    const caseId = metrics.userTurns > 0 ? `retro-${sessionId}` : undefined;
    let caseNeeded = false;

    const day = this.now().toISOString().slice(0, 10);
    // This conversation's findings plus what the cap held back before, worst first, so the cap keeps what matters most.
    const candidates = [
      ...findings.map((finding) => {
        const withCase = finding.replayable && caseId !== undefined;
        return { finding, withCase, evidence: withCase ? `${finding.evidence} (eval case ${caseId})` : finding.evidence };
      }),
      ...Object.values(state.backlog)
        .filter((b) => !findings.some((f) => f.key === b.finding.key))
        .map((b) => ({ ...b, withCase: false })),
    ].sort((a, b) => rank(b.finding) - rank(a.finding));
    for (const { finding, withCase, evidence } of candidates) {
      if ((state.perDay[day] ?? 0) < this.maxPerDay || state.keys[finding.key]) delete state.backlog[finding.key];
      const existing = state.keys[finding.key] ? this.feedback.get(state.keys[finding.key]) : undefined;
      if (existing && OPEN.includes(existing.status)) {
        this.feedback.addEvidence(existing.id, evidence);
        result.updated.push(existing);
        caseNeeded ||= withCase;
        continue;
      }
      if (existing && RESPECTED.includes(existing.status)) {
        result.skipped.push({ finding, reason: `the user ${existing.status === "noted" ? "noted" : existing.status} ${existing.id}` });
        continue;
      }
      if ((state.perDay[day] ?? 0) >= this.maxPerDay) {
        result.skipped.push({ finding, reason: `daily limit of ${this.maxPerDay} new items; kept for another day` });
        state.backlog[finding.key] = { finding, evidence };
        caseNeeded ||= withCase;
        continue;
      }
      // New, or came back after a merged fix.
      const cameBack = existing?.status === "merged";
      const { item } = await this.feedback.add({
        what: cameBack ? `${finding.what} This came back after ${existing!.id} ("${existing!.summary}") was merged.` : finding.what,
        summary: cameBack ? `${finding.summary}, again` : finding.summary,
        kind: finding.kind,
        area: finding.area,
        impact: finding.impact,
        frequency: finding.frequency,
        urgency: finding.urgency,
        effort: finding.effort,
        source: "self",
        evidence,
      });
      state.keys[finding.key] = item.id;
      state.perDay[day] = (state.perDay[day] ?? 0) + 1;
      result.created.push(item);
      caseNeeded ||= withCase;
    }
    if (caseNeeded && caseId) result.evalCase = this.saveCase(caseId, metrics, turns, sessionFile);
    for (const d of Object.keys(state.perDay)) if (d < day) delete state.perDay[d];
    this.save(state);

    log("retro.done", {
      sessionId,
      userTurns: metrics.userTurns,
      p50: metrics.turnLatencyP50,
      voiceErrors: metrics.voiceErrors,
      toolErrors: metrics.toolErrors,
      created: result.created.map((f) => f.id),
      updated: result.updated.map((f) => f.id),
      skipped: result.skipped.length,
      evalCase: result.evalCase,
    });
    if (!quiet) this.tell(result.created, "our last conversation");
    return result;
  }

  /** One digest notice for what was filed: heard on "what's new?", never as an interruption. */
  private tell(created: Feedback[], when: string) {
    if (!created.length) return;
    const top = [...created].sort((a, b) => b.score - a.score)[0];
    this.notify(notice("retroFound", { when, count: created.length === 1 ? "one thing" : `${created.length} things`, summary: top.summary }, top.id), "digest");
  }

  private saveCase(id: string, metrics: SessionMetrics, turns: Turn[], source: string): string {
    const c: EvalCase = { id, source, recordedAt: metrics.at, recordedPromptVersion: metrics.promptVersion ?? "legacy", turns };
    mkdirSync(this.casesDir, { recursive: true });
    writeFileSync(join(this.casesDir, `${id}.json`), JSON.stringify(c, null, 2) + "\n");
    return id;
  }

  private load(): RetroState {
    const empty: RetroState = { keys: {}, perDay: {}, reviewed: [], backlog: {}, flows: [] };
    if (!existsSync(this.stateFile)) return empty;
    try {
      return { ...empty, ...(JSON.parse(readFileSync(this.stateFile, "utf8")) as Partial<RetroState>) };
    } catch {
      return empty;
    }
  }

  private save(state: RetroState) {
    const tmp = this.stateFile + ".tmp";
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, this.stateFile);
  }
}

const rank = (f: Finding) => 2 * f.impact + f.frequency + f.urgency - f.effort + (f.kind === "bug" ? 1 : 0);
