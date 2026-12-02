# Say an update again once if the user talked over it

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
When the user starts talking while Ion is reading an update, the update is cut off and they likely didn't hear it. On 1 Dec a task result was cut off this way and the user later said "You didn't inform me".

## Decision
When the user interrupts Ion, `Attention.interrupted` looks at the update just spoken. If it was spoken less than `INTERRUPT_WINDOW_MS` (30 s) ago, and the user hadn't said anything since it began, it is queued again once, at the next lull, with a note to say it briefly. If the user had already spoken after the update started, they were replying to it, so it is not repeated.

Some updates are never repeated: the repeat itself (so it can't loop) and greetings. Both are marked with `Notice.repeat`. Decisions are not repeated this way either, since they have their own reminders.

## Consequences
- Without this, cut-off results are lost and the user thinks Ion never told them.
- Without the "already replied" check, Ion repeats things the user has answered.
- Without the `repeat` mark, a repeat that is cut off again could repeat forever, and greetings would be said twice.

## Where
- `ion-core/src/attention.ts`: `Attention.interrupted`, `INTERRUPT_WINDOW_MS`, `Notice.repeat`, `Attention.lastSpoken`
