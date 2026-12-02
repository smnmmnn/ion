# OpenAI costs come from the organization Costs API, with an admin key

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The `spending` tool reports what Ion costs. OpenAI's billing data can't be read with the normal API key; it needs an admin key. The Costs API covers the whole organization, so it includes anything else using the same OpenAI account. It returns as far back as it is asked.

## Decision
`openaiCosts` reads the Costs API only when `OPENAI_ADMIN_KEY` is set, and otherwise says how to turn it on. The total is the whole organization's spend. For the period "all", `spending` asks for the last year, since the API has no "everything" option.

## Consequences
- Using the normal key fails.
- The OpenAI number can include other apps on the same account; the tool's note says so.
- "All" really means the last 365 days for OpenAI.

## Where
- `ion-core/src/costs.ts`: `openaiCosts`, `spending`
