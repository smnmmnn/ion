# The mic's old audio engine is released off the main thread

Status: Accepted. 2026-12-03.

## Context
`MicCapture.start` makes a fresh `AVAudioEngine` each time, so the mic follows whatever input is the default now (the AirPods that just connected). Replacing the old engine frees it, and freeing an `AVAudioEngine` waits, synchronously, for its private audio queue to finish what it is doing.

On 2026-12-03 the AirPods connected while that queue was busy with a stream of "hardware format changed" callbacks from CoreAudio. The main thread sat waiting for the queue to free the old engine and never came back: no mic, no wake phrase, no menu. Only killing the ear fixed it.

## Decision
`MicCapture.start` hands the old engine to `MicCapture.discardInBackground`, which lets it go on a background queue. The main thread only creates and starts the new engine.

## Consequences
If freeing the old engine still blocks, it blocks a background thread, and the ear keeps listening. Freeing it on the main thread again, for example by just assigning a new engine, brings the freeze back whenever the headset connects during a burst of audio changes.

## Where
- `ion-ear/Sources/IonEar/Audio.swift`: `MicCapture.start`, `MicCapture.discardInBackground`, `DiscardedEngine`
