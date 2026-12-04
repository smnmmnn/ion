# The Mac ear stands by while the phone page is open

Status: Accepted. 2026-12-04.

## Context
On 4 Dec, Talk on the phone connected but stayed silent. The AirPods were moving between the iPhone and the Mac every few seconds. Each time they came back to the Mac, the Mac ear started its mic, played the headset sound and greeted the user ("The user just put their AirPods in"). The sound on the Mac pulled the AirPods back from the iPhone, so the phone call had no microphone and no speaker. The phone ran on a separate test ion-core, so the Mac's ion-core didn't know the phone was in use. One ion-core in phone mode already skipped the greeting, but the ear still started its mic and played the headset sound.

## Decision
- Phone mode runs in the same ion-core as the Mac ear, not in a second one.
- While the phone page is open (`PhoneLink.active`, which includes its 20 s grace period), ion-core sends the ear `{ type: "standby", on: true }`, and `on: false` when it closes. It sends the current state again whenever the ear connects.
- Standing by, the ear stops listening (mic, wake phrase, stem, voice session), refuses to open a conversation window, and plays nothing. It still reports AirPods coming and going, so ion-core knows where they are when the phone is done.
- Stand-by is separate from the user's own Pause: neither undoes the other.

## Consequences
- While the phone page is open, "Hey Ion" and the talk shortcut don't work on the Mac. The phone is Ion until its page closes.
- After the page closes, the Mac starts listening again without greeting, because ion-core already counted the AirPods as present.

## Where
- `ion-core/src/server.ts`: `phone.onActiveChange`, the ear connection
- `ion-core/src/protocol.ts`: the `standby` message
- `ion-ear/Sources/IonEar/AppController.swift`: `setStandby`, `headsetChanged`, `openGate`
