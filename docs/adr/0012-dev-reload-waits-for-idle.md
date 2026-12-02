# In development, ion-core restarts itself only when the code typechecks and Ion is idle

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Under `npm run dev`, ion-core restarts when its source changes. Workers often change it, in bursts of edits. A restart at the wrong moment kills running tasks, drops a waiting decision, cuts off a conversation, or loses updates queued to be spoken, which live only in memory. This happened: a restart right after two tasks finished dropped both results before Ion said them. A broken edit that restarts the server would take Ion down.

## Decision
- Changes are debounced, so a burst of edits causes one restart.
- The new code must typecheck first. If it doesn't, the old server keeps running and the next edit tries again.
- The restart waits while a task is running, a decision is waiting, a conversation is open, or updates (not digest ones) are queued to be spoken. It goes ahead once Ion is idle. If the server can't be reached, there is nothing to protect, so it goes ahead.
- A manual restart (typing `rs` in the dev terminal) skips the wait, but not the typecheck.
- Changes that arrive during a check or restart get their own round.
- The reloader does nothing but restart: no git, no network.
- Because ion-core reloads itself, a voice merge of ion-core code tells the voice model there is nothing to do and never to start a task to restart it. When it was told to "restart ion-core", it started tasks to do it, which can't work.

## Consequences
Removing the busy check or `queuedUpdates` brings back lost results and killed tasks. Removing the typecheck gate lets one bad edit take Ion down. Changing the merge note to "restart ion-core" brings back useless restart tasks.

## Where
- `ion-core/src/reload.ts`: `Reloader`, `Reloader.tick`, `Reloader.force`, `busyReason`, `Activity`
- `ion-core/scripts/dev.ts`
- `ion-core/src/feedback.ts`: `FeedbackLoop.merge`
