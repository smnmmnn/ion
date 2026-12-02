# Heredoc text fed to a non-shell program isn't checked for risky commands

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Workers often write files or run scripts with a heredoc, such as `python3 - <<EOF … EOF`. The text inside is data (file content, a script's strings), not shell commands. A worker editing its own script this way was asked about twice as risky, because the text it inserted mentioned `launchctl` and `rm -f`.

## Decision
`withoutHeredocText` drops the body of each heredoc before the risk check, unless the line that starts it runs `bash`, `sh` or `zsh`: a heredoc fed to a shell is still checked line by line. If a heredoc has no closing line, nothing is dropped, to be safe.

## Consequences
- Removing it brings back false "risky" questions whenever a heredoc's content mentions a risky word.
- Dropping shell-fed heredocs too would hide real commands from the check.
- Dropping text up to the end when the closing line is missing would let a broken heredoc hide everything after it.

## Where
- `ion-core/src/policy.ts`: `withoutHeredocText`, `HEREDOC`, `isRiskyCommand`
