# An update the voice model refused goes back in the queue

Status: Accepted. 2026-12-04 (f38).

## Context
The user heard the update chime but no update, and had to ask whether something had finished. The ear log showed why: 11 times since 1 Dec, an update was sent while the voice model was already working on a reply. That happened after the user's question, before Ion's answer started playing, or right after the user woke Ion, before their first words reached the model. The ear played the chime, added the update to the conversation and asked for a reply. The model refused ("Conversation already has an active response"). ion-core had already counted the update as delivered, so it was lost.

Two gaps caused it:
- The ear reported `listening` while Ion was preparing an answer, so Attention saw a lull.
- Opening the window (wake word, stem, shortcut) looked like a lull too, because quiet time was counted from the last conversation.

## Decision
- The ear reports `agent_speaking` while it waits for Ion's reply (`awaitingReply`), not only while audio plays.
- When the user opens the window, Attention holds updates until the user has spoken or the window closes again. The update then follows the usual gap and lull rules.
- Delivery is confirmed by failure, not by success: if the model refuses the reply within 10 s of an update, the ear sends `announce_failed` with the update's id. Attention puts it back at the front of the queue, and it is spoken at the next gap.

We chose re-queueing in ion-core over holding the update inside the ear. ion-core already owns ordering, priorities and the "already told" rules, and it is tested. The ear stays a thin pipe.

## Consequences
- An update refused once may be heard twice if the model also picks up the first copy from the conversation in a later reply. We prefer a rare repeat over a silent loss.
- If the ear never clears `awaitingReply`, updates wait until the window closes. Every path that ends a reply clears it today.
- The design note [Task update queue](../design/update-queue.md) lists the further steps that are not built yet.

## Where
- `ion-core/src/attention.ts`: `Attention.setVoiceState`, `Attention.notSpoken`, `Attention.tick`
- `ion-core/src/server.ts`: the `announce_failed` event
- `ion-ear/Sources/IonEar/AppController.swift`: `reportVoiceState`, `onActiveResponseConflict`
- `ion-ear/Sources/IonEar/RealtimeClient.swift`: the `error` event
