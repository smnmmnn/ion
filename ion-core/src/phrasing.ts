import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { log } from "./log.js";

/**
 * Everything Ion says about tasks, decisions and improvements, as templates.
 * Defaults live here; override any of them in ~/.ion/phrasing.json, e.g.
 *   { "taskDone": "Finished {title}. {summary}" }
 * Placeholders are {name}; unknown or empty ones collapse cleanly. Internal ids are never part
 * of a template: notices get a trailing [ref: …] tag that the voice model uses for tool calls
 * and never reads aloud.
 */
export const DEFAULT_PHRASES = {
  // Notices from ion-core to the voice model, which relays them.
  taskDone: "{title} is done. {result}",
  taskFailed: "{title} failed: {error}.",
  decision: "{title} needs your OK: it wants to {question}.{choices}",
  decisionReminder: "Still waiting on you for {title}: it wants to {question}. It's paused until you answer.",
  gestureAnswered: "The user {gesture} the decision. This is already recorded, so do not call answer_decision for it. Just confirm in three words.",
  improvementReady: "The improvement {summary} is built and tested on its own branch. {result}{warning} Want me to merge it?",
  improvementReadyProtected: "The improvement {summary} is built and tested, but it changes protected files ({files}), the ones that decide what Ion may do. It can only be reviewed and merged on screen, not by voice. {result}",
  improvementTestsFail: "The improvement {summary} is built, but its tests fail, so I won't merge it. I can have it fix them, or park it.",
  improvementFailed: "The improvement {summary} failed: {error}. I can retry it or park it.",
  improvementNoChange: "The improvement {summary} ended without any change. {result}",
  improvementCancelled: "The improvement {summary} was cancelled and parked.",
  improvementError: "The improvement {summary} hit an error while checking: {error}.",
  controlsBack: "My controls on {title}: you closed it on screen, so I'm carrying on.",
  retroFound: "Looking back at {when}, I logged {count} to fix in myself. The main one: {summary}. Build it?",

  // How the voice model itself speaks about tasks. Used as examples in its instructions.
  dispatched: "On it, {doing}.",
  progressDone: "{title} is done; {detail}.",
  progressRunning: "{title} is still running, {activity}.",
  progressWaiting: "{title} needs your OK to {question}.",
  progressSeveral: "{count} things are running: {titles}. {attention}",
  feedbackLogged: "Logged: {summary}, priority {priority}. Build it now?",
  // Handing a task over, as pilots do: the reply confirms who now has it.
  controlsGiven: "Your controls.",
  controlsGivenRunning: "Your controls. It's still going on your screen.",
  controlsTaken: "My controls.",
} as const;

export type PhraseKey = keyof typeof DEFAULT_PHRASES;

const file = join(config.home, "phrasing.json");

function overrides(): Partial<Record<PhraseKey, string>> {
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const out: Partial<Record<PhraseKey, string>> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k in DEFAULT_PHRASES && typeof v === "string" && v.trim()) out[k as PhraseKey] = v;
      else log("phrasing.ignored", { key: k, reason: k in DEFAULT_PHRASES ? "not a non-empty string" : "unknown key" });
    }
    return out;
  } catch (err) {
    log("phrasing.invalid", { file, error: String(err) });
    return {};
  }
}

/** The template in effect for a key. Read fresh each time, so edits apply without a restart. */
export function template(key: PhraseKey): string {
  return overrides()[key] ?? DEFAULT_PHRASES[key];
}

/** Fill a template. Titles and summaries are quoted so the voice model knows where a name starts and ends. */
export function phrase(key: PhraseKey, vars: Record<string, string | number | undefined> = {}): string {
  const quoted = new Set(["title", "summary"]);
  return template(key)
    .replace(/\{(\w+)\}/g, (_, name: string) => {
      const v = vars[name];
      if (v === undefined || v === "") return "";
      return quoted.has(name) ? `"${v}"` : String(v);
    })
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/([.,;:])(?=[.,;:])/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * A notice: the filled template plus the ids in a trailing tag for tool calls, e.g.
 * `"fix login test" is done. [ref: task t3]`.
 */
export function notice(key: PhraseKey, vars: Record<string, string | number | undefined>, ...ids: (string | undefined)[]): string {
  const tag = ref(...ids);
  return tag ? `${phrase(key, vars)} ${tag}` : phrase(key, vars);
}

export function ref(...ids: (string | undefined)[]): string {
  const named = ids.filter(Boolean).map((id) => `${id!.startsWith("d") ? "decision" : id!.startsWith("f") ? "feedback" : "task"} ${id}`);
  return named.length ? `[ref: ${named.join(", ")}]` : "";
}

/** Example lines for the voice model's instructions, rendered from the current templates. */
export function speakingExamples(): string {
  const ex = (key: PhraseKey, vars: Record<string, string | number>) => `"${phrase(key, vars).replace(/"/g, "")}"`;
  return [
    `Starting a task: ${ex("dispatched", { doing: "fixing the login test" })}`,
    `Progress: ${ex("progressDone", { title: "The login fix", detail: "all tests pass" })} ${ex("progressRunning", { title: "The pricing research", activity: "reading competitor sites" })} ${ex("progressWaiting", { title: "The Mia reply", question: "send it" })}`,
    `Several tasks: ${ex("progressSeveral", { count: "Two", titles: "the login fix and the Mia reply", attention: "The reply needs your OK to send." })}`,
    `Feedback: ${ex("feedbackLogged", { summary: "shorter task updates", priority: "two" })}`,
  ].join("\n- ");
}
