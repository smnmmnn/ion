# Shell commands are checked for risk part by part, with a few whole-command and path rules

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
A command that Claude Code's rules didn't allow still needs a risk level: risky ones are asked even in balanced mode. Commands chain several programs, and some read-only tools have flags that make them write, delete or run other commands. Some editing commands are as harmless as the Edit tool when they stay in the task's folder.

## Decision
- `isRiskyCommand` splits the command at `;`, `&&`, `||`, `|`, `&`, `$(`, backticks and the like, and checks each part against `RISKY_PATTERNS`.
- `RISKY_PATTERNS` includes flags that turn read-only tools into ones that write, delete or run other commands (`find -exec/-delete/-fprint`, `fd -x/--exec`).
- Piping a download into a shell (`curl … | sh`) spans parts, so `PIPE_TO_SHELL` is checked on the whole command.
- In-place edits (`sed -i`, `sort -o`) are risky only when a word in that part looks like a path out of the task's folder: absolute, `~` or `..`. Inside the folder, they are the same as an edit the worker may make anyway. Without a `cwd`, every in-place edit is risky.

## Consequences
- Checking only the whole command would miss risky parts after the first program, or mark harmless chains as risky.
- Checking `curl | sh` per part would never match, since the split cuts it in two.
- Treating every `sed -i` as risky would ask about routine edits inside the project.

## Where
- `ion-core/src/policy.ts`: `isRiskyCommand`, `RISKY_PATTERNS`, `PIPE_TO_SHELL`, `IN_PLACE_EDITS`, `reachesOut`, `parts`
