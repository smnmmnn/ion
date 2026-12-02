# ion-core's announcements are added to the conversation

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
ion-core sometimes needs Ion to say something, like a task that finished. You should be able to answer it, as you would anything else Ion says.

## Decision
`RealtimeClient.inject` adds the text as a user message starting with `[ion-core]`, then asks for a response. It is not an out-of-band reply, so it stays in the conversation and the model sees it when you reply.

## Consequences
Speaking it as a one-off response outside the conversation would leave the model with no memory of what it just said, and replies like "yes, do that" would make no sense to it.

## Where
- `ion-ear/Sources/IonEar/RealtimeClient.swift`: `RealtimeClient.inject`
