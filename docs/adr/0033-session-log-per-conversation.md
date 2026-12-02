# One log file per conversation, starting with the exact instructions

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The eval tools in `ion-core/eval` and the post-conversation retro need each conversation on its own, along with the setup it ran with.

## Decision
Each conversation (one realtime session) gets its own file, `~/.ion/sessions/<id>.jsonl`. Its first line is a `session.meta` event with the model, the voice and the exact instructions used. Every log line is also written there while the session is open.

Readers skip lines that don't parse: a crash can leave the last line cut off.

## Consequences
- Changing the file layout or the meta line breaks the eval tools and the retro.
- Making the reader strict would fail on any log written during a crash.

## Where
- `ion-core/src/log.ts`: `startSession`, `endSession`
- `ion-core/src/transcript.ts`: `readEvents`
