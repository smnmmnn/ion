# `npm run retro -- --apply` files through the running ion-core

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The improvement list (`feedback.json`) is written by ion-core's feedback loop while it runs. `npm run retro` is a separate process. If it wrote the list itself, two processes could write the same file at once and one would lose the other's changes.

## Decision
Without `--apply`, `npm run retro` only reads and prints each conversation's numbers and any alarm it would file. With `--apply`, it doesn't write anything itself: it sends the sessions to the running ion-core (`POST /retro`, with the token from `~/.ion/token`), which reviews them and files the alarms. If ion-core isn't reachable, it says so and files nothing.

## Consequences
- The improvement list has one writer.
- `--apply` needs ion-core running.
- Letting the script write `feedback.json` directly would race the live feedback loop.

## Where
- `ion-core/scripts/retro.ts`
- `ion-core/src/server.ts`: the `POST /retro` route
