# The ear has two listen modes: wake phrase and stem press

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion has to know when you want to talk to it. Listening all the time is the most natural, but it keeps the mic open the whole time the AirPods are in. That costs battery and lowers the AirPods' audio quality, and some people don't want an always-on mic.

## Decision
`ListenMode` has two cases. In `wake` (the default), the mic stays open while the AirPods are in, and a wake phrase heard on the Mac opens the conversation. In `press`, the mic opens only after a stem press. You pick one with `listenMode` in ear.json or `ION_LISTEN`.

## Consequences
Both paths have to keep working. Dropping `press` would leave no way to use Ion without an always-on mic. Dropping `wake` would make every conversation start with a press.

## Where
- `ion-ear/Sources/IonEar/Config.swift`: `ListenMode`, `Config.listenMode`
