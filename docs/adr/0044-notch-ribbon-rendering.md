# The notch ribbon is drawn every frame without going through SwiftUI state

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The ribbon under the notch moves with the voice at up to 60 frames a second. Audio levels change far more often than SwiftUI should rebuild views. SwiftUI also skips redrawing a view that is handed the same object as before.

## Decision
- `micLevel` and `outLevel` on `NotchModel` are plain properties, not `@Published`. The audio callbacks write them on the main thread, and the ribbon reads them every frame. This keeps audio from churning the SwiftUI tree.
- Each frame, `NotchMotion.tick` returns a `MotionFrame` value that changes every frame. A view handed the same object each time would look unchanged to SwiftUI and never be redrawn.
- Speeds change with the voice, so `NotchMotion` adds up the phases step by step instead of computing them from the clock. That keeps the motion smooth when the level jumps.
- The level rises fast and falls slowly, so it reads as speech rather than flicker.
- `Palette.mix` blends the two colours by hand, which is cheaper per frame than drawing two strokes on top of each other.
- Your voice and Ion's get two palettes (after ElevenLabs' motion style): silver for you, deep to icy blue for Ion.

## Consequences
Publishing the levels would rebuild the view tree on every audio buffer. Passing a reference instead of a value would freeze the ribbon. Computing phases from the clock would make it jump when the voice level changes.

## Where
- `ion-ear/Sources/IonEar/Notch.swift`: `NotchModel`, `MotionFrame`, `NotchMotion.tick`, `Palette`
