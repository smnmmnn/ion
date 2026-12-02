# Merge an improvement even with uncommitted changes, by stashing them by name

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The Ion repo often has uncommitted changes when the user says "merge it". Asking them to clean up first needs a round trip. The git stash stack is shared with other checkouts of the same repo (worktrees), so the stash at a given position may not be ours.

## Decision
`mergeSettingAside` puts uncommitted changes in a stash with a unique name, merges, and puts them back. It always finds its stash by that name, never by position. Nothing is lost: if the changes touch the same files as the merge, or can't be put back cleanly, the stash is kept under its name and the user is told to restore it on screen. If the merge itself fails, the changes are put back first.

## Consequences
- Using `stash@{0}` or `stash pop` can apply or drop another checkout's stash.
- Putting back changes that overlap the merge can bury the merge under conflicts; keeping the named stash avoids that.

## Where
- `ion-core/src/tools.ts`: `mergeSettingAside`
