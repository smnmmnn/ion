# Tests use real git and a temp Ion home, and fake the agents, screen and clock

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Much of ion-core works by running git (worktrees, branches, merges) and by driving Claude Agent SDK sessions. Faking git would hide the bugs that matter most there. Running real agents in tests would be slow, cost money and give different results each time. And ion-core modules read their config, including `ION_HOME`, when they are first imported.

## Decision
- Feedback-loop tests build a throwaway Ion-shaped repo on `main` in a temp folder (`fakeRepo`), so worktrees and merges are real git operations.
- Workers are stood in for: `FakeWorkers` records each dispatch and lets the test play the worker (change files, commit on the branch). Where real `Workers` are used, the Agent SDK's `query` is a fake (`fakeSdk`).
- A test file that loads config sets `ION_HOME` (and any other env it needs, like `ION_VOICE`) before it imports ion-core modules, using `await import` after the assignment, so tests never touch `~/.ion`.
- Clocks are injected. In `controls.test.ts` the fake screen's clock starts at the real time, because that test's `Workers` is built with `Date.now` and stamps handovers with it; a screen clock starting at 0 would make the two disagree.

## Consequences
- Git behaviour (merge detection, branch state) is tested for real, at the cost of needing `git` on the test machine.
- Switching to static imports in a test would load config before `ION_HOME` is set, and the test would read or write the real `~/.ion`.
- Starting the fake screen clock at 0 in `controls.test.ts` would break the handover timing checks.

## Where
- `ion-core/test/feedback.test.ts`: `fakeRepo`, `FakeWorkers`
- `ion-core/test/controls.test.ts`: `fakeSdk`, `fakeScreen`
- `ion-core/test/settings.test.ts`: the env set before import
