# The automatic review after each conversation records numbers, and files only repeated voice errors

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion reviews each conversation after it ends. It used to file eval rule hits as improvement items too. Those found wording slips and missed the problems that mattered. The one automatic finding that kept turning out real was the voice backend failing again and again.

## Decision
- Every conversation's numbers (reply times, interruptions, tool and voice errors, rule hits, prompt version) are appended to `~/.ion/retro.jsonl`, for before-and-after comparisons.
- Reply-time samples under 50 ms are measurement errors and are left out.
- Only three or more voice errors of one kind in one conversation become an improvement item, with source "self".
- Finding what actually went wrong is a review a person starts: the `ion-review` skill reads the conversations and checks them against the code.
- On startup, conversations from the last day that were cut off by a restart (so never ended cleanly) are reviewed.
- What the review files is told to the user as one digest notice, heard on "what's new?", never as an interruption.

## Consequences
Filing rule hits again would fill the list with noise. Removing the startup catch-up would skip every conversation that a restart cut short. Making the notice urgent would interrupt the user for something they didn't ask about.

## Where
- `ion-core/src/retro.ts`: `analyze`, `Retro.catchUp`, `Retro.tell`, `MIN_REAL_LATENCY_MS`, `VOICE_ERROR_MIN`
- `skills/ion-review`
- `docs/self-review.md`
