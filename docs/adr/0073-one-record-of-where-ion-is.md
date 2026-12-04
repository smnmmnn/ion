# One record of where Ion is, and updates go there

Status: Accepted. 2026-12-04.

## Context
After phase 1 of the [audio handoff](../design/audio-handoff.md), updates still went to the phone page whenever it was open, even with no call and the AirPods on the Mac. They showed up as text on the phone and weren't spoken on the Mac. Opening the page after being away also streamed queued updates onto it one by one, instead of the one briefing the Mac gives ([ADR 0072](0072-airpods-out-means-work-stops.md)). Where updates went was decided in several places, each from a different signal (`phone.active`, `macHeadset`, `attention.headset`).

## Decision
- ion-core keeps one value, `where`: `phone` during a call with Ion on the phone (`PhoneLink.inCall`), else `mac` when the Mac's AirPods are connected and the ear is connected, else `nowhere`. `relocate()` recomputes it on every change of those inputs and logs `ion.where`.
- `attention.headsetOn` is `where !== "nowhere"`, so time away is measured from leaving every surface.
- Updates go to `where`; when it's `nowhere` they wait. Messages about a conversation (ending it, tool results) follow the conversation: to the phone during a call, otherwise to the ear, which also covers a talk-shortcut conversation without AirPods.
- Going from `nowhere` to `mac` or `phone` is an arrival and queues the briefing (`welcomeBack`). Moving between the Mac and the phone mid-work isn't.
- An open phone page without a call is `nowhere`: tapping Talk is the phone's "I'm working", as putting the AirPods in is on the Mac. The page shows where Ion is, or how many updates wait, from `/phone/tasks`.

## Consequences
- With the phone page open and the AirPods on neither device, updates wait until you tap Talk. The task list on the page still shows what finished.
- On the phone the briefing comes after your first words, because updates wait for the user to speak after they open a conversation (ADR 0067).

## Where
- `ion-core/src/where.ts`: `whereIonIs`, `routeFor`, `isArrival`
- `ion-core/src/server.ts`: `relocate`, `deliver`, the `headset` case, the ear connection
- `ion-core/phone/where.js`, `ion-core/phone/app.js`: `whereText`, `renderWhere`
