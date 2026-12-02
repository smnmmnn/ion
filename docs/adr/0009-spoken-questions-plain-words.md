# Permission questions and problems are worded to be heard, not read

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion is voice-first. The user hears a permission question or a problem; they can't see the shell command or the tool input behind it.

## Decision
- For a Bash step, the question uses the worker's own plain words (Claude Code's Bash `description`) when it gave some, and falls back to a shortened command only when it didn't.
- Computer-use problem messages are plain words, fit to be spoken, with the fix as a separate field.

## Consequences
Putting the raw command first would read shell code aloud, which the user can't follow or judge.

## Where
- `ion-core/src/policy.ts`: `plainWords`, `classify`
- `ion-core/src/computer-use.ts`: `Problem`
