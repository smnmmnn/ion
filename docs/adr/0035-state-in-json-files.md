# Ion's state lives in small JSON files, written safely

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion runs for one user on one machine. Its state (tasks, settings) is small. A database would add setup for no gain. But a crash mid-write, or a damaged file, must not lose what was there.

## Decision
- `TaskStore` keeps all tasks in `~/.ion/tasks.json` and rewrites it on every change. That is enough for one user on one machine.
- `writeJson` writes to a temporary file and renames it, so a crash mid-write leaves the old file, never half a new one.
- `readJson` returns the fallback for a missing file. For an unreadable one it also returns the fallback, but first moves the bad file to `<file>.corrupt`, so the next save can't silently replace what was there.

## Consequences
- Writing in place can leave a half-written file after a crash.
- Without the `.corrupt` copy, the next save overwrites the user's data with an empty list.
- Running two ion-core processes against the same folder isn't supported: they would overwrite each other's changes.

## Where
- `ion-core/src/store.ts`: `TaskStore`
- `ion-core/src/util.ts`: `readJson`, `writeJson`
