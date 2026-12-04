# A stem press is caught on two paths, and Ion never mutes

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
An AirPods stem press reaches the Mac in one of two ways, depending on the AirPods' mode. In music mode (the mic is off, or recording in high quality, 48 kHz) it arrives as a play/pause media key. In call mode (the mic is open in the low-latency headset mode, 16 or 24 kHz) it arrives as the mute gesture, through `AVAudioApplication`'s input-mute handler. The mute gesture belongs to an open input: after the mic restarts (a device change, a new conversation), a handler registered earlier stops getting presses. That is how presses in call mode stopped arriving on 2 December.

macOS also sends events that aren't presses: a "play" or a mute change a few seconds after a headset connects, and one press can come through more than one path.

## Decision
- `StemControls` listens on both paths: the play, pause and play/pause remote commands, and the input-mute handler. It claims "now playing" so presses come to Ion rather than to a music app.
- It registers the mute handler again each time the mic starts (`MicCapture.onStarted` → `StemControls.inputStarted`).
- Ion never mutes. A mute gesture is a press: Ion unmutes the mic right away so it keeps sending sound. Unmuting calls the handler again on the same thread, so a lock (`unmuting`) marks Ion's own unmute and the handler ignores it.
- `StemPressFilter` decides which raw events count: nothing for 10 s after the headset connects (`connectGrace`; 6 s until [ADR 0074](0074-stem-presses-that-come-on-their-own.md)), and one press per 0.5 s across all paths (`duplicateWindow`). It has no MediaPlayer or AVFAudio in it, so it is tested without AirPods.
- Every raw event is logged with its path (`stem: play/pause`, `stem: mute`, `stem: unmute`), so a press that goes missing shows which path it should have come through.

## Consequences
- Registering the mute handler only once would lose presses in call mode after the mic restarts.
- Letting the mute stand would silence the mic in the middle of a conversation.
- Without the grace period, putting the AirPods in would open a conversation by itself. Without the duplicate window, one press could open and close it.

## Where
- `ion-ear/Sources/IonEar/Inputs.swift`: `StemPressFilter`, `StemControls` (`activate`, `inputStarted`, `registerMuteHandler`, `muteGesture`, `event`)
- `ion-ear/Sources/IonEar/Audio.swift`: `MicCapture.onStarted`
- `ion-ear/Sources/IonEar/AppController.swift`: wiring of `mic.onStarted` and `stem.onPress`
- `ion-ear/Tests/IonEarTests/StemPressFilterTests.swift`
