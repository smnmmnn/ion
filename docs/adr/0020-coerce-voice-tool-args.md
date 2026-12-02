# Voice tool arguments are coerced, not trusted

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Tool arguments arrive as the voice model sent them: parsed JSON whose types are not guaranteed. Booleans, for example, sometimes arrive as the string "true".

## Decision
Tools read arguments through small helpers: `str` turns anything into a string (empty for missing), `yes` accepts `true` or `"true"`, `optInt` turns a value into a number when present. `Args` is typed as `Record<string, unknown>` so each tool has to go through them.

## Consequences
Checking `a.user_confirmed === true` directly would treat a real "true" string as no; typing `Args` strictly would hide these cases from the compiler.

## Where
- `ion-core/src/tools.ts`: `Args`, `str`, `yes`, `optInt`
