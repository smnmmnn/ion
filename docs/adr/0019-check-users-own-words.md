# Check the user's own words before acting on a yes

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Merging, discarding and answering a worker's question need a spoken yes or no. The voice model's own reading of the answer isn't enough: one morning it took "Nono.", "Běr." and an unrelated "yeah" as answers.

## Decision
ion-core keeps the last thing the user said, as the ear transcribed it. Tools that need a yes or no check those words themselves (`checkSpoken`):
- The words must be recent: within `ANSWER_WINDOW_MS` (60 s), an answer to the question just asked, not one from minutes ago.
- The transcript of an answer sometimes lands just after the voice model's tool call, so `recentWords` waits up to 2 s for fresh words.
- `spokenAnswer` looks for a clear yes or no in English, German, Swiss German, French, Spanish and Italian, since the user switches language and so does the transcriber. Both or neither counts as unclear.
- When the words don't say what the tool wants, it does nothing and returns an error for the voice model that quotes what was heard, so it asks again plainly.
- `answer_decision` only checks the words for a decision that is still waiting. Repeating an answer to a decision already answered changes nothing, so it needs no check.

## Consequences
- Trusting the voice model's flag alone brings back actions taken on a misheard or unrelated "yes".
- Dropping the short wait makes real answers fail when the transcript is a little late.
- Removing languages makes real answers count as unclear.

## Where
- `ion-core/src/heard.ts`: `heardUser`, `spokenAnswer`, `recentWords`, `ANSWER_WINDOW_MS`, `checkSpoken`
- `ion-core/src/tools.ts`: `answer_decision` and `act_on_feedback` in `TOOLS`
