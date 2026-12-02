# Feedback is ranked with a fixed four-part rubric

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Feedback comes in by voice, one item at a time, and the user asks "what's on the list?". Ion needs one order that puts daily annoyances and quick wins first, and the voice model needs fixed meanings for each rating so it rates the same way every time.

## Decision
Each item gets four ratings from 1 to 3:
- impact: 1 nice to have, 2 noticeably better, 3 blocks the user or annoys them daily
- frequency: 1 rarely, 2 weekly, 3 most conversations
- urgency: 1 whenever, 2 this week, 3 today
- effort: 1 small (one or two files), 2 a few files, 3 a new component or a big change

score = 2 × impact + frequency + urgency − effort, plus 1 for bugs. It runs from 1 to 12. P1 is 9 or more (do now), P2 is 6 to 8 (this week), P3 is 5 or less (backlog).

## Consequences
Impact counts double and effort is subtracted, so one daily annoyance beats several nice-to-haves and quick wins rise. `auto_small` mode and the order of queued builds both depend on these numbers, so changing the scale or the thresholds changes what gets built on its own.

## Where
- `ion-core/src/feedback.ts`: `Rating`, `score`, `autoBuildable`
- `docs/feedback-loop.md`
