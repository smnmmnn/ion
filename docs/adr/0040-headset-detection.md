# AirPods are detected from CoreAudio's device list

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion should wake up when you put your AirPods in. From the Mac's side, that looks like a Bluetooth audio device whose name matches (default "AirPods") appearing in CoreAudio's device list. Such devices often appear in two steps: output first, then input. AVAudioEngine always uses the system's default input and output.

## Decision
`HeadsetMonitor` listens for changes to the device list and scans for Bluetooth devices whose name contains `Config.headsetMatch`. After a change it waits half a second before scanning, so both halves of the device have arrived. `makeDefault` makes the headset the system default input and output, so AVAudioEngine uses it.

## Consequences
Scanning right away often reports a headset with only an output, and then changes again a moment later. Without `makeDefault`, the engine would keep using the Mac's own mic and speakers.

## Where
- `ion-ear/Sources/IonEar/HeadsetMonitor.swift`: `HeadsetMonitor.start`, `HeadsetMonitor.scan`, `HeadsetMonitor.makeDefault`
