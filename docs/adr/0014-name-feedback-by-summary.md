# The user names a feedback item by what it's about, not by its id

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Items have ids like `f12`, but Ion doesn't say ids out loud. So the user refers to an item by what it is about: "the shorter updates one".

## Decision
Looking up an item tries the exact id first. If that fails, it matches the words the user said (longer than two letters, minus filler like "the", "one", "change") against each item's summary and original words, and picks the item with the most hits.

## Consequences
Replacing this with an exact id lookup would break every spoken "build the X one" or "merge the Y change". Prompts tell the voice model not to read ids aloud, which only works because of this lookup.

## Where
- `ion-core/src/feedback.ts`: `FeedbackLoop.get`
