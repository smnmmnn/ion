# The voice model is told the user's real services and skills

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion should say accurately what it can reach and what it can do. When asked "what can you do?", it answered in generalities (feedback f29). Reading the connected services (`claude mcp list`) takes seconds, and ion-core restarts after every merged improvement. On 2 Dec a conversation that started in that gap (f29) got no list at all, and Ion told the user four times that Slack wasn't connected when it was.

## Decision
- `refreshServices` reads `claude mcp list` at start and every 30 minutes, and keeps the last list on disk (`~/.ion/services.json`). At start, the cached list is used right away.
- If no list has loaded yet, the instructions tell the voice model not to say a service is missing, but to try it.
- `describeSkills` names each installed skill with the first sentence of its description, capped at 25 skills so the prompt stays small.

## Consequences
- Without the cache, conversations right after a restart wrongly say services are missing.
- Without the skill list, "what can you do?" gets a vague answer.
- An uncapped skill list makes the voice prompt grow without limit.

## Where
- `ion-core/src/services.ts`: `refreshServices`, `loadCached`, `cacheFile`, `describeServices`
- `ion-core/src/skills.ts`: `describeSkills`
