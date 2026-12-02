# Drop queued updates the user already has

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The user can learn a task's or an improvement's news before its queued update is spoken: Ion reads them the result when asked, or the improvement gets merged. On 2 Dec a "built, shall I merge it?" update was spoken minutes after the merge, and a task result was told twice after Ion had already read it out.

## Decision
`Attention.forget(id)` removes queued updates that are about that task or improvement (from their `[ref: …]` tag) and returns their text. Decisions stay queued, since they still need an answer.

The voice tools use it:
- `list_tasks` calls `forget` for each finished task. Any results that were still queued come back as `not_yet_told`, so Ion tells them now and doesn't announce them again later.
- `get_task` calls `forget` for a finished task, because Ion is about to tell the result.

## Consequences
- Without this, the user hears the same result twice, or a merge question after the merge.
- Dropping decisions too would leave a worker waiting with no question asked.

## Where
- `ion-core/src/attention.ts`: `Attention.forget`
- `ion-core/src/tools.ts`: `list_tasks` and `get_task` in `TOOLS`
