# Ion steps aside for calls and doesn't greet when the AirPods connect

Status: Accepted. 2026-12-04. Supersedes ADR 0023's greeting.

## Context
On 4 Dec the user joined a Google Meet on the Mac with AirPods in. As they connected, the ear started its mic, played its headset sound and greeted them through a voice session. During the call its wake listener transcribed the meeting, and the user's stem presses (meant for Meet's mute) opened Ion conversations twice. The AirPods dropped one bud, came back, and disconnected, and Ion was quit. Ion acted as if AirPods going in meant "talk to Ion"; it doesn't, and every sound Ion makes on a device is a claim on the AirPods.

## Decision
- **No greeting and no sound when the AirPods connect.** The ear starts listening silently. ion-core holds updates for 10 s after a fresh connection, so one isn't spoken into the start of a call.
- **Ion steps aside while another app uses the mic.** Every second the ear asks Core Audio which processes are running audio input (`kAudioHardwarePropertyProcessObjectList`, `kAudioProcessPropertyIsRunningInput`), not counting itself. After two checks in a row with another user it stops listening: no mic, no wake phrase, no stem (so presses go to the call), no voice session, and the talk shortcut is refused. It comes back after three free checks. It tells ion-core (`mic_taken`, with the bundle ids), and ion-core holds the Mac's updates until the mic is free.
- macOS's own background listeners don't count: `com.apple.CoreSpeech`, `assistantd`, `Siri` and Sound Recognition (`accessibility.heard`). On 4 Dec CoreSpeech turned the mic on and off every few seconds with no call running, which would have made Ion step aside and come back over and over. FaceTime and phone calls (`avconferenced`) still count.
- The menu bar shows a crossed-out mic and "Standing aside: mic in use by …".

## Consequences
- Any app on the mic counts, including dictation (Wispr Flow) and meeting recorders. Dictating while talking to Ion ends Ion's conversation after about two seconds.
- An update that arrives during a call is heard after it, not during. No notification is sent for it, because the AirPods are on the Mac.
- Another background process that holds the mic all the time would keep Ion switched off; the log names it (`mic: in use by …`), and it belongs on the list above.
- Apple dictation runs through CoreSpeech, so dictating doesn't make Ion step aside.

## Where
- `ion-ear/Sources/IonEar/MicUsers.swift`: `MicUsers.others`, `MicUseDebounce`
- `ion-ear/Sources/IonEar/AppController.swift`: `checkMicUsers`, `micUsersSeen`, `refreshListening`, `headsetChanged`
- `ion-core/src/server.ts`: `earCanSpeak`, the `mic_taken` and `headset` cases
