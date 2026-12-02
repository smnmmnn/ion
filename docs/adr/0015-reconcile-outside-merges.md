# The improvement list notices fixes that reached main some other way

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
A fix can reach the base branch without going through the voice merge: merged on screen, merged by a task, or fixed by hand with an `fN: …` commit. Without a check, the list kept saying "ready" for a fix that was already in. Also, once an item is merged, any queued spoken update ("ready, merge it?") about it is out of date.

## Decision
- `reconcile` looks only at items with no build in flight (proposed, queued, ready, failed, parked). An item counts as merged when its branch is an ancestor of the base branch, or when the base branch has a commit starting with `fN:` or `Merge fN:`.
- The branch check applies only to items that were "ready". A freshly made branch already sits on the base branch, so it would wrongly look merged.
- Whenever an item becomes merged, the loop calls `forget` so the queued update about it is dropped.

## Consequences
Checking branches of items that were never ready would mark brand-new builds as merged. Dropping `forget` would have Ion ask "merge it?" about something already merged.

## Where
- `ion-core/src/feedback.ts`: `FeedbackLoop.reconcile`, `FeedbackLoop.setStatus`, `LoopOptions.forget`
