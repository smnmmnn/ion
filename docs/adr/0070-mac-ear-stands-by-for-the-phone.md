# The Mac ear stands by during a phone call

Status: Accepted. 2026-12-04.

## Context
On 4 Dec, Talk on the phone connected but stayed silent. The AirPods were moving between the iPhone and the Mac every few seconds. Each time they came back to the Mac, the Mac ear started its mic, played the headset sound and greeted the user ("The user just put their AirPods in"). The sound on the Mac pulled the AirPods back from the iPhone, so the phone call had no microphone and no speaker. The phone ran on a separate test ion-core, so the Mac's ion-core didn't know the phone was in use.

## Decision
- Phone mode runs in the same ion-core as the Mac ear, not in a second one.
- While the phone is in a call with Ion (`PhoneLink.inCall`: from Talk, or a typed message, until the page ends the call or the phone is gone), ion-core sends the ear `{ type: "standby", on: true }`, and `on: false` when the call ends. It sends the current state again whenever the ear connects.
- Standing by, the ear stops listening (mic, wake phrase, stem, voice session), refuses to open a conversation window, and plays nothing. It still reports AirPods coming and going, so ion-core knows where they are when the phone is done.
- Stand-by is separate from the user's own Pause: neither undoes the other.
- The page merely being open is not enough: "Hey Ion" on the Mac keeps working until you actually talk to Ion on the phone. A first version stood by whenever the page was open; that was narrowed the same day ([design note](../design/audio-handoff.md)).

## Consequences
- During a phone call, "Hey Ion" and the talk shortcut don't work on the Mac.
- While the page is open but not in a call, updates still go to the page, not the Mac. Routing updates to where the AirPods are is phase 2 of the design note.

## Where
- `ion-core/src/phone.ts`: `PhoneLink.inCall`, `onCallChange`
- `ion-core/src/server.ts`: `phone.onCallChange`, the ear connection
- `ion-core/src/protocol.ts`: the `standby` message
- `ion-ear/Sources/IonEar/AppController.swift`: `setStandby`, `refreshListening`
