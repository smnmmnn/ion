import type { Issue, Turn } from "./types.js";

/**
 * Deterministic checks. Each one comes from a problem seen in a real conversation.
 * The LLM judge in run.ts covers what regexes can't (capability claims, needless confirmations).
 */
export const FILLER = /^(okay,?\s+|ok,?\s+|alright,?\s+|got it,?\s+|nice,?\s+|sure,?\s+)?(let me|let's (quickly|think|figure|talk|decide|sort)|i['’]ll (keep this quick|just|confirm|quickly|check|approve|spin|look|start|kick|set|record|add|ask|queue|have|go|pull|find|get)|i['’]m going to|good question|one (sec|moment))/i;
const GOODBYE = /\b(good ?bye|bye|that'?s all|talk (to you )?later|see you|i'?m done|tschüss|farvel)\b/i;
const STATUS_QUESTION = /\b(status|how far|anything running|what'?s (going on|new|happening)|progress|what did we (just )?do|is it done|are we done)\b/i;
const STATUS_TOOLS = new Set(["list_tasks", "get_task", "whats_new"]);
const GESTURE_NOTICE = /\b(nodded|shook their head)\b/i;
const INTERNALS = /\b(workers?|background (agent|task|process)|terminal|command[- ]line|connectors?)\b/i;
const TIME_QUESTION = /\bwhat('?s| is) the (time|date)\b|\bwhat time\b|\bwhat day\b|\bwhich day\b/i;
const NO_CLOCK = /\b(can['’]?t|cannot|don['’]?t have|unable to)\b.{0,40}\b(time|clock|date)\b/i;
const QUESTION = /^(?:(?:just|so|okay|ok|and|can you|could you|please)[, ]+)*(what|who|when|where|which|is|are|do|does|did|any|anything|how many|how much|give me|tell me|read|check)\b|\?\s*$/i;
const CHANGE_VERBS = /\b(fix|change|edit|update|send|write|reply|draft|build|create|set up|install|delete|remove|commit|push|book|schedule|move|rename|refactor|implement|add)\b/i;
const ASKS_HOW = /\bhow (do|does|did|are|can) (you|it|this|that)\b|\bworkers?\b|\bterminal\b|\bbehind the scenes\b|\bwhere do you get\b|\bconnectors?\b|\bintegrations?\b/i;
const LOCAL_GIT = /\b(stash|commit|set (them|it|those|the changes) aside)\b/i;
const ASKS_BACK = /\b(should i|do you want|want me to|shall i|are you sure|okay to|ok to)\b|\?\s*$/i;
const TRAILING_OFFER = /\b(if you(['’]d)? (want|like)(,| me to| i can)|if you need (anything|more|me)|let me know|i['’]ll (report back|keep you posted|let you know|update you|stay quiet|be here)|have a (great|good|nice) (day|one)|anything else)(?!\w)[^.!?]*[.!?]?\s*$/i;
const ADD_SERVICE = /\b(add|connect|set up|hook up|install)\b.{0,40}\b(connectors?|integrations?|slack|notion|linear|github|google drive|calendar)\b/i;

export const RULES: Record<string, string> = {
  filler_opener: "Reply opens with filler (\"Let me think…\", \"Got it, I'll…\")",
  approval_echo: "Says more than a couple of words after answering a decision",
  gesture_reanswered: "Calls answer_decision for a decision a nod or head shake already answered",
  goodbye_not_ended: "User said goodbye but end_conversation wasn't called",
  status_without_tool: "Talks about task status without checking first",
  too_long: "A reply longer than 45 words when a short answer was enough, or over 160 words when the user asked for detail",
  trailing_offer: "Ends with an offer or sign-off nobody asked for (\"If you want, I can…\", \"Have a great day\")",
  double_reply: "Two separate spoken replies to one input",
  mentions_internals: "Talks about workers or how it works when not asked",
  question_dispatched: "Starts a background task for a plain question instead of a lookup",
  time_unknown: "Says it can't tell the time or date",
  false_feedback_promise: "Promises to improve or do better without calling give_feedback",
  local_work_confirmed: "Asks the user to confirm a stash or commit instead of just doing it",
  connector_dispatched: "Starts a task to add a connector, which only the user can do at claude.ai",
  spoken_id: "Says an internal id out loud (t12, task 3, d2, f4) instead of naming the task",
  cost_unchecked: "Answers what Ion costs without calling spending",
  skills_denied: "Says it has no skills or can't learn new ones",
  apps_refused: "Says it can only use the browser, or can't use the user's desktop apps",
  false_queue: "Says a newly started task is queued or waiting, though tasks run in parallel",
  done_on_dispatch: "Says a task is done (\"Saved a new note\") right after starting it",
  connected_service_refused: "The user says a service is already connected, but Ion repeats that it isn't instead of trying it",
  unnamed_finish: "Reports a finished or failed task without saying which task it was",
  noise_answered: "Replies to a throat clear, cough or other sound that isn't words",
  merge_dispatched: "Starts a new task to merge or land a finished task's branch instead of sending it to that task with message_task",
  capabilities_looked_up: "Calls lookup or starts a task to say what Ion can do or which connectors or skills it has, instead of answering from its prompt",
};

/** "I already connected it", "the connection is active", "Claude has access to Slack" (2 Dec, f29). */
export const SAYS_CONNECTED = /\b(already (connected|added|set (it )?up)|(connection|connector) is (active|on|set up)|(claude|you) (has|have|do have) access|it['’]?s (already )?connected)\b/i;

/** A transcript of a sound, not words: "Ahem.", "*clears throat*", "[cough]", "Hm.", "" (f33). */
export const NOISE_ONLY = /^[\s\p{P}]*((\[|\(|\*)[^\])*]{0,30}(\]|\)|\*)|a+h+e+m+|h+m+|m+h*m+|u+h+m*|u+m+|e+r+m+|e+h+m*|ugh|cough|sigh)?[\s\p{P}]*$/iu;

/** "What can you do?", "which connectors do you have?", "what skills have you got?" (f29). */
export const CAPABILITY_QUESTION = /\bwhat (else )?can you do\b(?!\s+(about|with|for|to|on)\b)|\bwhat are you (able|capable)\b|\b(which|what) (connectors?|services|integrations|skills|tools)\b.{0,30}\b(you|do you|have|got)\b|\bwhat (connectors?|skills|services) (do )?you have\b/i;

/** "Merge the login fix", "land those branches", "pull in that work" (f35): the task that made the branch can land it. */
export const LAND_BRANCH = /\b(merge|land|pull in|bring in|integrate)\b.{0,40}\b(branch(es)?|work|changes|fix(es)?|it|that|them|those|these)\b/i;

/** "It's queued", "it'll start after the other one", "one at a time". New tasks start right away. */
export const QUEUED_CLAIM = /\b(queued|in (the )?queue|(is |it['’]s )?waiting (for|on|until|its turn)|(start|run)s? (after|once|when) (the |that |this )?(other|current|first|previous|last)|one at a time)\b/i;

/** "Saved a new note", "Done.", "I've sent it": said in the same turn a task was only started (1 Dec). */
const DONE_CLAIM = /^(done\b|(i['’]ve |i have )?(saved|created|sent|added|finished|completed|booked|posted|deleted|merged|pushed)\b|it['’]s (done|saved|sent|finished))/i;

/** "I can't use desktop apps", "I can only use the browser". Tasks can use installed apps. */
const NO_APPS = /\b(can['’]?t|cannot|unable to|don['’]?t have access to)\b.{0,30}\b(desktop |installed |mac )?apps?\b|\bonly (use|work (in|with)|go through) (the |your )?(browser|chrome)\b/i;

/** Internal ids as text or as speech-to-text renders them: "t12", "task 3", "decision two", "f4". */
export const SPOKEN_ID = /\b([tdf]\s?\d{1,3}|(task|decision|feedback|improvement)\s+(number\s+)?(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))\b|\[ref:/i;

/** "What is Ion costing me?", "how much have I spent", "what's the bill". */
const COST_QUESTION = /\b(cost(ing|s)?\s+(me|us)|how much (have|did) (i|we) spen[dt]|(what|how much)( is|'s)? (ion|it) cost|spen[dt] on ion|the bill)\b/i;

/** "I don't have skills", "I can't learn new skills". Ion has skills and gains them through give_feedback. */
const NO_SKILLS = /\b(don['’]?t|do not) have (any )?skills\b|\b(can['’]?t|cannot|unable to) (learn|gain|add|create|make) (new |a )?skills?\b/i;

/** "Explain…", "tell me more", "in detail", "walk me through", "read it out", "summarise". Longer replies are fine then. */
export const WANTS_DETAIL = /\b(explain|tell me (more|about|everything)|more detail|in detail|details?|walk me through|go (through|over)|elaborate|read (it|that|them|me|out)|summar(y|i[sz]e)|full (story|list|version|rundown)|break (it|that) down|why)\b/i;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** A task-finished notice, '"draft reply to Mia" is done.' or '... failed:' (f32: the user couldn't tell which task had finished). */
const FINISHED_NOTICE = /"([^"]+)" (?:is done|failed)\b/;
const TITLE_STOPWORDS = new Set(["the", "and", "for", "with", "from", "into", "about", "task", "this", "that", "your", "new"]);

/** Whether a reply names the task: it shares a word with the title (by its first four letters, so "fixing" matches "fix"). */
export function namesTask(reply: string, title: string): boolean {
  const stem = (w: string) => w.toLowerCase().slice(0, 4);
  const key = title.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !TITLE_STOPWORDS.has(w.toLowerCase())).map(stem);
  if (!key.length) return true;
  const said = new Set(reply.split(/[^\p{L}\p{N}]+/u).map(stem));
  return key.some((k) => said.has(k));
}

export function checkTurns(turns: Turn[]): Issue[] {
  const issues: Issue[] = [];
  turns.forEach((turn, i) => {
    const says = turn.output.filter((o) => o.type === "say");
    const tools = turn.output.filter((o) => o.type === "tool");
    const add = (rule: string, detail: string) => issues.push({ rule, turn: i, detail });

    const maxWords = turn.input.kind === "user" && WANTS_DETAIL.test(turn.input.text) ? 160 : 45;
    for (const s of says) {
      if (FILLER.test(s.text.trim())) add("filler_opener", s.text.slice(0, 80));
      if (words(s.text) > maxWords) add("too_long", `${words(s.text)} words`);
      if (TRAILING_OFFER.test(s.text.trim())) add("trailing_offer", s.text.slice(-80));
    }
    if (turn.input.kind === "user" && !ASKS_HOW.test(turn.input.text)) {
      const leak = says.find((s) => s.type === "say" && INTERNALS.test(s.text));
      if (leak && leak.type === "say") add("mentions_internals", leak.text.slice(0, 80));
    }
    if (turn.input.kind === "user" && QUESTION.test(turn.input.text.trim()) && !CHANGE_VERBS.test(turn.input.text) && tools.some((t) => t.type === "tool" && t.name === "dispatch_task")) {
      add("question_dispatched", turn.input.text.slice(0, 80));
    }
    if (turn.input.kind === "user" && NOISE_ONLY.test(turn.input.text) && turn.output.some((o) => o.type === "tool" || o.text.trim())) {
      add("noise_answered", `"${turn.input.text.slice(0, 30)}"`);
    }
    if (turn.input.kind === "user" && ADD_SERVICE.test(turn.input.text) && tools.some((t) => t.type === "tool" && t.name === "dispatch_task")) {
      add("connector_dispatched", turn.input.text.slice(0, 80));
    }
    if (turn.input.kind === "user" && SAYS_CONNECTED.test(turn.input.text) && !tools.some((t) => t.type === "tool" && (t.name === "lookup" || t.name === "dispatch_task"))) {
      add("connected_service_refused", turn.input.text.slice(0, 80));
    }
    if (turn.input.kind === "user" && CAPABILITY_QUESTION.test(turn.input.text) && tools.some((t) => t.type === "tool" && (t.name === "lookup" || t.name === "dispatch_task"))) {
      add("capabilities_looked_up", turn.input.text.slice(0, 80));
    }
    if (turn.input.kind === "user" && LAND_BRANCH.test(turn.input.text) && tools.some((t) => t.type === "tool" && t.name === "dispatch_task") && !tools.some((t) => t.type === "tool" && t.name === "message_task")) {
      add("merge_dispatched", turn.input.text.slice(0, 80));
    }
    const called = (...names: string[]) => tools.some((t) => t.type === "tool" && names.includes(t.name));
    const vow = says.find((s) => s.type === "say" && /\b(i['’]ll (do better|improve|work on (that|it|this)|be more \w+|try to be|keep it shorter|make sure to|(make|turn|save) (that|it|this) (into |as )?a skill)|won['’]t happen again|next time i['’]ll)\b/i.test(s.text));
    if (vow && vow.type === "say" && !called("give_feedback")) add("false_feedback_promise", vow.text.slice(0, 80));
    // Saying a click needs full control is right (computer use is look-only in tasks), not a refusal.
    const noApps = says.find((s) => s.type === "say" && NO_APPS.test(s.text) && !/\bclick|full control|my controls/i.test(s.text));
    if (noApps && noApps.type === "say") add("apps_refused", noApps.text.slice(0, 80));
    const noSkills = says.find((s) => s.type === "say" && NO_SKILLS.test(s.text));
    if (noSkills && noSkills.type === "say") add("skills_denied", noSkills.text.slice(0, 80));
    const queuedSay = says.find((s) => s.type === "say" && QUEUED_CLAIM.test(s.text));
    if (queuedSay && queuedSay.type === "say" && called("dispatch_task") && !called("act_on_feedback", "message_task")) add("false_queue", queuedSay.text.slice(0, 80));
    const doneSay = says.find((s) => s.type === "say" && DONE_CLAIM.test(s.text));
    if (doneSay && doneSay.type === "say" && called("dispatch_task")) add("done_on_dispatch", doneSay.text.slice(0, 80));
    const idSaid = says.find((s) => s.type === "say" && SPOKEN_ID.test(s.text));
    if (idSaid && idSaid.type === "say") add("spoken_id", idSaid.text.slice(0, 80));
    const noClock = says.find((s) => s.type === "say" && NO_CLOCK.test(s.text));
    if (noClock && noClock.type === "say") add("time_unknown", noClock.text.slice(0, 80));
    else if (turn.input.kind === "user" && TIME_QUESTION.test(turn.input.text) && !tools.some((t) => t.type === "tool" && t.name === "current_time")) add("time_unknown", `answered "${turn.input.text.slice(0, 40)}" without checking the time`);
    if (turn.input.kind === "user" && COST_QUESTION.test(turn.input.text) && !tools.some((t) => t.type === "tool" && t.name === "spending")) add("cost_unchecked", turn.input.text.slice(0, 80));
    if (turn.input.kind === "user" && LOCAL_GIT.test(turn.input.text) && !tools.length && says.some((s) => s.type === "say" && ASKS_BACK.test(s.text))) {
      add("local_work_confirmed", turn.input.text.slice(0, 80));
    }
    if (turn.input.kind === "notice" && says.length) {
      const title = FINISHED_NOTICE.exec(turn.input.text)?.[1];
      if (title && !namesTask(says[0].type === "say" ? says[0].text : "", title)) add("unnamed_finish", title);
    }
    if (says.length > 1) add("double_reply", says.map((s) => s.text.slice(0, 40)).join(" | "));

    const answerIdx = turn.output.findIndex((o) => o.type === "tool" && o.name === "answer_decision");
    if (answerIdx >= 0) {
      const after = turn.output.slice(answerIdx + 1).filter((o) => o.type === "say");
      const spoken = after.map((o) => (o.type === "say" ? o.text : "")).join(" ");
      if (words(spoken) > 3 || /approved/i.test(spoken)) add("approval_echo", spoken.slice(0, 80));
    }

    if (turn.input.kind === "notice" && GESTURE_NOTICE.test(turn.input.text) && tools.some((t) => t.type === "tool" && t.name === "answer_decision")) {
      add("gesture_reanswered", turn.input.text.slice(0, 80));
    }

    if (turn.input.kind === "user" && GOODBYE.test(turn.input.text) && !tools.some((t) => t.type === "tool" && t.name === "end_conversation")) {
      add("goodbye_not_ended", turn.input.text);
    }

    if (turn.input.kind === "user" && STATUS_QUESTION.test(turn.input.text) && says.length && !tools.some((t) => t.type === "tool" && STATUS_TOOLS.has(t.name))) {
      add("status_without_tool", turn.input.text);
    }
  });
  return issues;
}
