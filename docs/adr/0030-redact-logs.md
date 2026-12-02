# Mask the user's email and home folder in logs

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Logs and session files are used for review and evals, and get pasted into issues. They should not carry the user's email address or account name.

## Decision
`redact` turns email addresses into "[email]" and the home folder path ("/Users/<name>") into "~" in every log line and session file. `ION_LOG_REDACT=0` turns it off.

## Consequences
Logs stay useful, but a pasted log or transcript doesn't name the user. Writing log lines without `redact` would leak them.

## Where
- `ion-core/src/log.ts`: `redact`, `log`, `startSession`
