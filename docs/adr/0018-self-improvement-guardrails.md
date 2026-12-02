# Ion's changes to itself are built apart, checked by ion-core, and merged only on a spoken yes

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The user tells Ion by voice what to do better, and a worker builds the change in Ion's own repo. That worker could change what Ion is allowed to do: permissions, autonomy, the feedback loop itself. A worker's own report ("tests pass") can be wrong. And a worker can change files with a shell command, which the per-edit permission check never sees.

## Decision
- Each item is built by a worker on its own branch (`ion-improve/fN`) in a separate git worktree, made from the base branch. The main repo's `ion-core/node_modules` is linked into the worktree so the worker can run tests, and `node_modules` is added to the repo's `info/exclude` so the link is never committed.
- A self-improvement build never runs fully autonomous: it runs at `balanced`, or `careful` if that is the user's setting, so risky steps always ask.
- After the build, ion-core runs `npm test` and `npm run typecheck` on the branch itself. A worker's "tests pass" is checked, not trusted.
- After the build, ion-core also diffs the branch against the base branch for protected files (`PROTECTED_PATHS`), because a shell command can change them without the per-edit check seeing it. The "ready" notice then names those files.
- Merging is checked again from the branch as it is at that moment: if it touches a protected file, it is never merged by voice, however the change was made. The user merges it on screen.
- Merging always needs a spoken yes, in every improve mode. A merge is a local `git merge --no-ff` into the base branch; nothing is ever pushed.
- `auto_small` mode builds without asking only items that are small (effort 1), valuable (P1 or P2), and don't touch safety. An item that touches permissions, autonomy, sending, spending or deleting is never built without a spoken yes.
- What Ion finds in its own review (source "self") is only ever proposed. The user decides what gets built.

## Consequences
- Dropping the post-build or merge-time protected-path check would let a worker loosen Ion's own rules through a shell command and have it merged by voice.
- Trusting the worker's summary instead of running the checks would merge broken branches.
- Letting `auto_small` build self-found items, or safety-touching ones, would let Ion change itself with no one asking.
- Because the worktree shares the main repo's `node_modules`, a build that needs a new dependency won't have it; the worker brief asks for no new dependencies.

## Where
- `ion-core/src/feedback.ts`: `FeedbackLoop.build`, `FeedbackLoop.prepareWorktree`, `FeedbackLoop.afterBuild`, `FeedbackLoop.merge`, `FeedbackLoop.add`, `npmVerify`, `autoBuildable`, `PROTECTED_PATHS`, `ImproveMode`, `Feedback.touchesSafety`
- `docs/feedback-loop.md`
