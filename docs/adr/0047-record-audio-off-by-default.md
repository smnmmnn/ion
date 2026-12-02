# Saving conversation audio is off by default

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Saving each conversation's audio (your side and Ion's) next to its session log helps when looking into what went wrong. But the mic picks up whoever is near you, not only you.

## Decision
`recordAudio` defaults to `false`. You turn it on yourself with `recordAudio` in ear.json or `ION_RECORD_AUDIO`.

## Consequences
By default there is no audio to replay when a conversation goes wrong. Turning the default on would record other people without their knowing.

## Where
- `ion-ear/Sources/IonEar/Config.swift`: `Config.recordAudio`
