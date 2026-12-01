/**
 * What the user last said, as the ear transcribed it. Merging, discarding and answering a
 * worker's question need a spoken yes or no, and the voice model's word for it isn't enough:
 * this morning it took "Nono.", "Běr." and an unrelated "yeah" as answers. Tools check the
 * user's actual words here instead.
 */

export type Heard = { text: string; at: number };
export type SpokenAnswer = "yes" | "no";

let last: Heard | undefined;
const waiters = new Set<() => void>();

/** Called for every finished user transcript from the ear. */
export function heardUser(text: string, at = Date.now()) {
  if (!text.trim()) return;
  last = { text: text.trim(), at };
  for (const wake of waiters) wake();
}

export function lastHeard(): Heard | undefined {
  return last;
}

/** For tests. */
export function forgetHeard() {
  last = undefined;
}

// English, German, Swiss German, French, Spanish and Italian: the user switches, and so does the transcriber.
const words = (list: string) => new RegExp(`(?<![\\p{L}'])(${list})(?![\\p{L}'])`, "iu");
const YES = words(
  "yes|yeah|yep|yup|ya|yea|sure|ok|okay|alright|go ahead|go for it|do it|merge it|approve|approved|sounds good|fine|correct|absolutely|please do|ja|jep|jo|jawohl|gerne|klar|oui|si|sí|certo",
);
const NO = words("no|nope|nah|nono|don't|do not|dont|stop|wait|cancel|not now|not yet|hold on|never mind|nevermind|leave it|skip it|nein|nö|nee|non");

/** A clear yes or no in what the user said; undefined when it's neither, or both. */
export function spokenAnswer(text: string): SpokenAnswer | undefined {
  const t = text.normalize("NFC").replace(/[\u2018\u2019]/g, "'");
  const yes = YES.test(t);
  const no = NO.test(t);
  if (yes === no) return undefined;
  return yes ? "yes" : "no";
}

/**
 * The user's latest words, waiting briefly when none are recent: the transcript of an answer
 * sometimes lands just after the voice model's tool call.
 */
export async function recentWords(freshMs = 4000, waitMs = 2000, now = Date.now): Promise<Heard | undefined> {
  if (last && now() - last.at <= freshMs) return last;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, waitMs);
    waiters.add(done);
  });
  return last;
}

/** How long a yes stays good for: an answer to the question just asked, not one from minutes ago. */
export const ANSWER_WINDOW_MS = 60_000;

/**
 * Checks that the user's own latest words say `want`. Returns an error for the voice model
 * when they don't, quoting what was heard, so it asks again plainly.
 */
export async function checkSpoken(want: SpokenAnswer, what: string, now = Date.now): Promise<{ error: string; heard: string } | undefined> {
  const h = await recentWords(4000, 2000, now);
  if (!h || now() - h.at > ANSWER_WINDOW_MS) {
    return { error: `I haven't heard the user answer. Ask them plainly: ${what}? Yes or no.`, heard: "" };
  }
  const said = spokenAnswer(h.text);
  if (said === want) return undefined;
  if (said === undefined) {
    return { error: `"${h.text}" isn't a clear ${want}. Nothing was done. Ask again in a few words: ${what}? Yes or no.`, heard: h.text };
  }
  return {
    error: `The user's last words, "${h.text}", sound like ${said}, not ${want}. Nothing was done. If they were answering something else, ask them plainly: ${what}? Yes or no.`,
    heard: h.text,
  };
}
