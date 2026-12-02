# Ion finds Claude Code sessions it didn't start from the process list

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion can tell the user about Claude Code sessions running on the Mac outside its own tasks. Claude Code is installed in several ways (`claude`, `…/claude/versions/X`, inside the Claude desktop app), its executable path can contain spaces, and it starts helper processes that are not sessions. `lsof` exits with an error when one of the processes it was asked about has already gone.

## Decision
- A process is a session when its executable is the `claude` binary itself or a `claude/versions/X` binary. Helpers, the Chrome bridge (`--chrome-native-host`) and `mcp serve` are left out.
- The executable is everything before the first ` -` flag, since paths may contain spaces.
- Ion's own workers are its child processes, so anything whose parent is this process is left out.
- The working folder comes from `lsof`. When `lsof` fails, whatever it printed is still used.

## Consequences
Splitting the command line on spaces breaks paths with spaces. Dropping the parent check would list Ion's own tasks as outside sessions. Treating an `lsof` error as "no folders" would lose every folder whenever one process exits during the lookup.

## Where
- `ion-core/src/sessions.ts`: `isClaudeSession`, `outsideSessions`, `findOutsideSessions`
