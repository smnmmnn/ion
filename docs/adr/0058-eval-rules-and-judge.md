# Eval checks are regex rules from real problems, plus an LLM judge

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
We want evals to catch the mistakes Ion actually made in real conversations, cheaply and the same way every time. Some mistakes have a clear shape in the text (a filler opener, a spoken id, a task started for a plain question). Others need judgment (a wrong claim about what Ion can do, a needless confirmation).

## Decision
- Each rule in `rules.ts` is a deterministic check, and each one was added for a problem seen in a real conversation. `RULES` holds its one-line description.
- What a regex can't judge goes to an LLM judge in `run.ts` (`judge`, `JUDGE_RULES`): wrong capability claims, needless confirmations, the wrong language, unclear questions.

## Consequences
- Rules are fast, free and stable, so the same transcript always gives the same rule hits. They miss anything phrased in a way the regex doesn't expect.
- The judge costs a Claude call and can vary between runs; `--no-judge` skips it.
- A rule with no real conversation behind it tends to flag good replies; add rules from problems seen, not guessed.

## Where
- `ion-core/eval/rules.ts`: `RULES`, `checkTurns`
- `ion-core/eval/run.ts`: `judge`, `JUDGE_RULES`
