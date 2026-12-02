# Shell commands are checked for risk part by part, with a few whole-command and path rules

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
A command that Claude Code's rules didn't allow still needs a risk level: risky ones are asked even in balanced mode. Commands chain several programs, and some read-only tools have flags that make them write, delete or run other commands. Some editing commands are as harmless as the Edit tool when they stay in the task's folder.

## Decision
- `isRiskyCommand` splits the command at `;`, `&&`, `||`, `|`, `&`, `$(`, backticks and the like, and checks each part against `RISKY_PATTERNS`. The split ignores quotes, so it can cut a quoted string in two; that only ever adds checks.
- `partIsRisky` checks each part twice: as written, and as its words with the quotes removed (`unquotedWords`). So `'rm' -rf`, `r''m -rf` and `git 'push'` look the same as the plain commands.
- Program names are matched wherever a word starts, not only at the start of the part. Wrappers (`xargs`, `nice`, `env`, `time`, `timeout`, a full path like `/usr/bin/find`) put the real program anywhere, and finding "the program" would mean knowing every wrapper and which of its options take a value. Missing one would be a silent miss; matching anywhere errs toward asking.
- Quoted text is checked too, never skipped as "just an argument": `ssh host "…"`, `eval '…'` and `bash -c '…'` run it. So `echo "a; rm -rf x"` is rated risky. That costs a question now and then, which is the safe side.
- `RISKY_PATTERNS` includes flags that turn read-only tools into ones that write, delete or run other commands (`find -exec/-delete/-fprint`, `fd -x/--exec`).
- Piping a download into a shell (`curl … | sh`, also `wget`, and with a wrapper such as `| nice bash`) spans parts, so `PIPE_TO_SHELL` is checked on the whole command, as written and unquoted.
- In-place edits (`sed -i`, `sort -o`) are risky only when a word in that part (after removing quotes, so `'s/a /b/'` stays one word) looks like a path out of the task's folder: absolute, `~` or `..`. Inside the folder, they are the same as an edit the worker may make anyway. Without a `cwd`, every in-place edit is risky.

## Consequences
- Checking only the whole command would miss risky parts after the first program, or mark harmless chains as risky.
- Checking `curl | sh` per part would never match, since the split cuts it in two.
- Treating every `sed -i` as risky would ask about routine edits inside the project.
- Anchoring patterns to the start of a part let `nice find . -delete` and `ls | xargs find . -delete` run without asking in balanced mode ([#6](https://github.com/smnmmnn/ion/issues/6)).
- A command whose program name is in a variable (`$cmd -rf x`) is still not recognized; nothing short of running the shell could tell.

## Where
- `ion-core/src/policy.ts`: `isRiskyCommand`, `RISKY_PATTERNS`, `PIPE_TO_SHELL`, `IN_PLACE_EDITS`, `reachesOut`, `parts`, `partIsRisky`, `unquotedWords`
