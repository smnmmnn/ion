# Eval cases stay on this Mac, never in the repo

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
An eval case is a transcript of a real conversation with Ion: what the user said, what Ion said, and what its tools returned (emails, names, tasks). That is private data, and the repo may be shared or made public.

## Decision
`npm run eval:extract` writes cases to `~/.ion/eval-cases` (or `ION_EVAL_CASES`), and `npm run eval` reads them from there. Nothing under `ion-core/eval/` holds a case. The path comes from the real Ion home, read before the replay swaps `ION_HOME` for a temp folder.

## Consequences
- Each Mac has its own cases; a fresh clone has none, and `npm run eval` says so and stops.
- Moving cases into the repo (as fixtures, say) would publish private conversations.
- If the replay read `ION_EVAL_CASES`' default after swapping `ION_HOME`, it would look in the empty temp folder.

## Where
- `ion-core/eval/extract.ts`: `casesDir`
- `ion-core/eval/run.ts`: `realHome`, `casesDir`
