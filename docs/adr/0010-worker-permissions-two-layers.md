# Worker permissions have two layers: Claude Code's rules, then Ion's risk check

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Workers are background Claude Code sessions. Most of their steps are reads and local, reversible work that should just run. A few are outbound, destructive, outside the task's folder, or act as the user in public, and those need the user. Parsing shell commands well (quotes, pipes, `&&`, subshells, `$(…)`, redirects, writing flags like `find -delete`) is hard, and Claude Code already does it.

## Decision
- Layer 1: Claude Code's own permission engine, given `WORKER_PERMISSIONS`. Allow rules cover reading and local build or test steps, and run without asking anyone. Ask rules win over allow rules in Claude Code, so they carve risky cases (`git branch -D`, `git stash drop`, `git commit --amend`) out of broad allows like `git branch`. Commands that run arbitrary code (`npm run`, `node`, `make`) are left out on purpose, so they reach layer 2.
- Layer 2: every other step reaches `classify` through the SDK's `canUseTool`. It only says how risky the step is; `workers.ts` then asks the user or not, by autonomy level. `blockedPath` is the path Claude Code flagged, such as the target of a `>` redirect.
- A verdict's `risky` marks outbound, destructive or outside-the-project steps; other asks are just unfamiliar local steps. `always` means ask even in autonomous mode, because the step acts as the user in public (sending, posting, connecting).
- Rule of thumb: reading and local, reversible work runs; anything outbound, destructive or outside the task's folder asks first.

## Consequences
- Adding `npm run`, `node` or `make` to the allow list would let any code run without the careful-mode question.
- Turning the ask rules into a narrower allow list would let a broad allow (`git branch`) delete branches.
- Dropping `always` would let autonomous tasks post or send as the user.

Checked live with Haiku: `cd src && ls` and `git log | head` ran without asking; `git stash drop`, `git branch -D`, `ls && rm -rf x`, `echo $(git push)`, `cp` out of the project and `echo hi > notes.txt` came to `canUseTool`. Tests: `ion-core/test/policy.test.ts`.

## Where
- `ion-core/src/policy.ts`: `WORKER_PERMISSIONS`, `Verdict`, `classify`
- `ion-core/src/workers.ts`: where the verdict meets the autonomy level
