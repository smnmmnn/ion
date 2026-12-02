# Callbacks are delivered on the main thread and asserted, not hopped

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Most of the ear is `@MainActor`. Its URLSession delegates, timers and the audio tap are called from APIs that Swift's concurrency checker can't see into. Hopping to the main actor with a `Task` would add a delay and reorder events.

## Decision
- `CoreLink` and `RealtimeClient` create their URLSession with `delegateQueue: .main`. Their `nonisolated` delegate methods are therefore already on the main thread and use `MainActor.assumeIsolated`.
- `Timer.onMain` schedules on the main run loop, so its block runs there; the `Timer` it passes on is marked `nonisolated(unsafe)` because it is only ever touched on that run loop.
- In `OnDeviceTranscriber`, `append` is called on the audio thread with the mic's native buffers; everything else runs on the main thread. What `append` touches is behind `lock`.
- `convertOnce` marks its locals `nonisolated(unsafe)` because `AVAudioConverter` calls the input block synchronously, on the same thread.

## Consequences
Changing a delegate queue away from `.main` makes `assumeIsolated` crash. Touching `OnDeviceTranscriber` state from `append` without the lock causes data races with the audio thread.

## Where
- `ion-ear/Sources/IonEar/CoreLink.swift`: `CoreLink.init`, `CoreLink.urlSession`
- `ion-ear/Sources/IonEar/RealtimeClient.swift`: `RealtimeClient.init`, `RealtimeClient.urlSession`
- `ion-ear/Sources/IonEar/Config.swift`: `Timer.onMain`
- `ion-ear/Sources/IonEar/OnDeviceSpeech.swift`: `OnDeviceTranscriber`, `OnDeviceTranscriber.append`, `convertOnce`
