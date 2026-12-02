# Run programs without a shell; the user's words are only arguments

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion runs programs (git, osascript, shortcuts, claude) with text that can come from the user. If that text reached a shell or a script's source, it could run as code. Lookups also have no shell of their own, so they used to answer "the Notes database is locked" (1 Dec).

## Decision
`sh` is `execFile`: it runs one program with an argument list, never through a shell, and fails on a non-zero exit. (The name says "sh", but there is no shell.)

Apple Notes for lookups works through two fixed AppleScripts run by the Notes app (`FIND` and `READ`). The user's words only reach them as an argument, never as script text.

## Consequences
- Switching `sh` to a shell, or building AppleScript from the user's words, opens the door to injection.
- Notes access needs macOS Automation permission; without it the tool says how to allow it.

## Where
- `ion-core/src/util.ts`: `sh`
- `ion-core/src/notes.ts`: `notes`, `notesServer`, `FIND`, `READ`
