import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checkTurns } from "../eval/rules.js";
import { config } from "./config.js";
import type { Feedback, FeedbackInput, FeedbackStatus } from "./feedback.js";
import { log } from "./log.js";
import { tagged } from "./attention.js";
import { readEvents, turnsFromEvents, type LogEvent } from "./transcript.js";

/**
 * After each conversation: its numbers, and an alarm when the voice backend keeps failing.
 *
 * - Every conversation's numbers (reply times, interruptions, tool and voice errors, eval rule
 *   hits, prompt version) go to ~/.ion/retro.jsonl, for before/after comparisons.
 * - Three or more voice errors of one kind become an improvement item (source "self"). That
 *   was the one automatic finding that kept turning out real.
 *
 * Everything else, finding what actually went wrong, is a review a person starts: the
 * ion-review skill (skills/ion-review) reads the conversations and checks them against the
 * code. Rule hits used to be filed as items too; they found wording slips and missed the
 * problems that mattered (see docs/self-review.md).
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
}

const VOICE_ERROR_MIN = 3;
const MIN_REAL_LATENCY_MS = 50;

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : undefined);
const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
/** "no pending decision d12" and "no pending decision d3" are the same problem. */
const shape = (s: string) => s.replace(/\b[a-z]?\d+\b/gi, "#").replace(/'[^']*'|"[^"]*"/g, "…").replace(/\s+/g, " ").trim().slice(0, 60);
export function analyze(events: LogEvent[], sessionId: string): { metrics: SessionMetrics; findings: Finding[] } {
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
    });
  }

  return { metrics, findings };
}

/** The part of the feedback loop the retro uses. FeedbackLoop implements it. */
export interface FeedbackSink {
  add(input: FeedbackInput): Promise<{ item: Feedback }>;
  get(id: string): Feedback | undefined;
  addEvidence(id: string, line: string): void;
}

export interface RetroOptions {
  home?: string;
  notify?: (text: string, urgency: "now" | "soon" | "digest") => void;
  now?: () => Date;
}

export interface RetroResult {
  sessionId: string;
  metrics: SessionMetrics;
  created: Feedback[];
  updated: Feedback[];
  /** Found but not filed, because the user parked or dropped that item. */
  skipped: { finding: Finding; reason: string }[];
}

interface RetroState {
  /** Finding key → feedback id it was filed as, so a repeat adds evidence instead of a new item. */
  keys: Record<string, string>;
  reviewed: string[];
}

/** Statuses where the user is still deciding or it's in progress: add evidence, don't file again. */
const OPEN: FeedbackStatus[] = ["proposed", "queued", "building", "verifying", "ready", "failed"];
/** The user said no or later: respect that and stay quiet. */
const RESPECTED: FeedbackStatus[] = ["parked", "declined", "noted"];

export class Retro {
  private stateFile: string;
  private metricsFile: string;
  private notify: NonNullable<RetroOptions["notify"]>;
  private now: () => Date;

  constructor(
    private feedback: FeedbackSink,
    opts: RetroOptions = {},
  ) {
    const home = opts.home ?? config.home;
    this.stateFile = join(home, "retro.json");
    this.metricsFile = join(home, "retro.jsonl");
    this.notify = opts.notify ?? (() => {});
    this.now = opts.now ?? (() => new Date());
    mkdirSync(home, { recursive: true });
  }

  /** Conversations cut off by a restart never ended cleanly. On startup, review those from the last day. */
  async catchUp(sessionsDir: string, { withinMs = 24 * 3600_000, skip }: { withinMs?: number; skip?: string } = {}): Promise<RetroResult[]> {
    if (!existsSync(sessionsDir)) return [];
    const reviewed = new Set(this.load().reviewed);
    const cutoff = this.now().getTime() - withinMs;
    const files = readdirSync(sessionsDir)
      .filter((f) => f.endsWith(".jsonl") && !reviewed.has(basename(f, ".jsonl")) && basename(f, ".jsonl") !== skip)
      .map((f) => join(sessionsDir, f))
      .filter((f) => statSync(f).mtimeMs >= cutoff)
      .sort();
    const results: RetroResult[] = [];
    for (const f of files) {
      const r = await this.review(f, { quiet: true });
      if (r) results.push(r);
    }
    this.tell(results.flatMap((r) => r.created), results.length === 1 ? "our last conversation" : "recent conversations");
    return results;
  }

  /** Review one finished conversation from its session file. Safe to call twice: a session is reviewed once. */
  async review(sessionFile: string, { force = false, quiet = false } = {}): Promise<RetroResult | undefined> {
    const sessionId = basename(sessionFile, ".jsonl");
    const state = this.load();
    if (!force && state.reviewed.includes(sessionId)) return undefined;
    if (!existsSync(sessionFile)) return undefined;

    const { metrics, findings } = analyze(readEvents(sessionFile), sessionId);
    const result: RetroResult = { sessionId, metrics, created: [], updated: [], skipped: [] };
    state.reviewed = [...state.reviewed.filter((s) => s !== sessionId), sessionId].slice(-500);
    appendFileSync(this.metricsFile, JSON.stringify(metrics) + "\n");

    for (const finding of findings) {
      const existing = state.keys[finding.key] ? this.feedback.get(state.keys[finding.key]) : undefined;
      if (existing && OPEN.includes(existing.status)) {
        this.feedback.addEvidence(existing.id, finding.evidence);
        result.updated.push(existing);
        continue;
      }
      if (existing && RESPECTED.includes(existing.status)) {
        result.skipped.push({ finding, reason: `the user ${existing.status === "noted" ? "noted" : existing.status} ${existing.id}` });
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
        evidence: finding.evidence,
      });
      state.keys[finding.key] = item.id;
      result.created.push(item);
    }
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
    });
    if (!quiet) this.tell(result.created, "our last conversation");
    return result;
  }

  /** One digest notice for what was filed: heard on "what's new?", never as an interruption. */
  private tell(created: Feedback[], when: string) {
    if (!created.length) return;
    const top = [...created].sort((a, b) => b.score - a.score)[0];
    this.notify(tagged(`Ion's review of ${when} filed ${created.length === 1 ? "one thing" : `${created.length} things`} to fix in itself, the main one "${top.summary}".`, top.id), "digest");
  }

  private load(): RetroState {
    const empty: RetroState = { keys: {}, reviewed: [] };
    if (!existsSync(this.stateFile)) return empty;
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, "utf8")) as Partial<RetroState>;
      return { keys: raw.keys ?? {}, reviewed: raw.reviewed ?? [] };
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
