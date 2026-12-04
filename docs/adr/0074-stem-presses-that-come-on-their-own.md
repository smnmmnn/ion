# Stem presses that come on their own

Status: Accepted. 2026-12-04.

## Context
On 4 Dec, right after the ear restarted, a media "pause" reached Ion about every 6.5 s for six minutes. The iPhone was idle, and no other process on the Mac used audio. Ion took each one as a stem press and opened or closed a conversation, and every open or close switched the AirPods between media and call mode, which the user heard as the AirPods reconnecting. Real presses also arrive as "pause" (2 and 3 Dec), so the command alone can't tell them apart. Two 40 s test runs didn't bring the repeats back and ruled out the new mic check, so the sender is still unknown. Both runs did show the "pause" macOS sends after the AirPods connect arriving 7–8 s later, just past the 6 s grace, and opening a conversation nobody asked for.

## Decision
- The grace after the headset connects is 10 s instead of 6 s.
- A conversation opened by a press that closes with nothing said is a sign the press wasn't the user. After two of them within a minute (`SilentPressWindows`), the ear stops acting on media presses (play, pause, play/pause) until the AirPods next connect, and logs why. The mute gesture, "Hey Ion" and the talk shortcut still work.

## Consequences
- A user who presses, says nothing, and presses again twice within a minute turns media presses off until the AirPods reconnect. The log line says so and how to talk instead.
- The source of the repeating "pause" is still unknown. If it comes back, the log shows `stem: ignored pause (media presses are off …)` instead of a loop, and `ear.stem_media_off` in ion-core's log marks when.

## Where
- `ion-ear/Sources/IonEar/Inputs.swift`: `StemPressFilter.connectGrace`, `SilentPressWindows`, `StemControls.ignoreMediaKeys`
- `ion-ear/Sources/IonEar/AppController.swift`: `openGate`, `closeGate`, `headsetChanged`
