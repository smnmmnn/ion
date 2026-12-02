# The review files one item per problem and respects the user's no

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The same problem shows up in many conversations, with different numbers and quoted values in its error text. Filing it again each time would flood the list. And once the user has parked or declined an item, Ion bringing it back is nagging.

## Decision
- Each finding has a key that stays the same across sessions. The retro remembers which item each key was filed as.
- Error text is normalized for the key: numbers and ids become `#` and quoted parts are dropped, so "no pending decision d12" and "no pending decision d3" are the same problem.
- But the quoted name of what was rejected is kept apart: "Invalid value: 'conversation.item.create'" and "Invalid value: 'input_audio_buffer.clear'" are different bugs.
- If the item is still open (proposed, queued, building, verifying, ready, failed), the new sighting is added as evidence instead of filing a new item.
- If the user parked, declined or noted it, the retro stays quiet.
- If it was merged and the problem came back, a new item is filed saying so.

## Consequences
Changing the normalization changes the keys, so old problems would be filed again as new items. Filing over a parked or declined item would ignore the user's decision.

## Where
- `ion-core/src/retro.ts`: `Finding.key`, `shape`, `analyze`, `Retro.review`, `RetroState`, `OPEN`, `RESPECTED`
- `ion-core/src/feedback.ts`: `FeedbackLoop.addEvidence`
