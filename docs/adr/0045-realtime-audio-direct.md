# Voice audio goes straight to OpenAI; ion-core handles tools

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
A conversation streams audio both ways with the OpenAI Realtime API (speech to speech). Passing that audio through ion-core would add delay and load. But ion-core owns the API key, the session setup and every tool.

## Decision
`RealtimeClient` opens its own WebSocket to OpenAI. ion-core only hands out a short-lived token and the session configuration (`VoiceSessionInfo`, from `CoreLink.fetchRealtimeSession`). Tool calls go to ion-core over `CoreLink`, a separate WebSocket that reconnects on its own; results and announcements come back the same way.

## Consequences
The ear never holds the real API key. Routing audio through ion-core would make Ion slower to answer. Running tools in the ear would split tool logic across two programs.

## Where
- `ion-ear/Sources/IonEar/RealtimeClient.swift`: `RealtimeClient`
- `ion-ear/Sources/IonEar/CoreLink.swift`: `CoreLink`, `VoiceSessionInfo`, `CoreLink.fetchRealtimeSession`
