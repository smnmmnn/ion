# Greet only when the headset has just gone on

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
macOS often reports one headset connection twice. Each report would start a greeting. Two greetings at once start two replies, and the realtime backend fails them.

## Decision
`Attention.headset` returns true only when the headset goes from off to on. A second "connected" report while it is already on returns false, so only one greeting is started.

## Consequences
Greeting on every "connected" report brings back the double greeting and the failed replies.

## Where
- `ion-core/src/attention.ts`: `Attention.headset`
