# The phone confirms an update by its reply, and waits out short drops

Status: Accepted. 2026-12-04.

## Context
The first real iPhone session (4 Dec) showed the phone page missing what f38 gave the Mac ear. The page reported `listening` while the model was still preparing its answer, so updates went out into a busy reply, and a refused update was lost: the page showed the error and ion-core had already counted it as told. The chime played when the update arrived, so it could play with nothing after it. It also played through an audio context that iOS had suspended, which means it sounded on the next tap instead. A Tailscale blip ended the conversation at once and sent updates back to the Mac, and a late "end" from a double tap ended the new conversation.

## Decision
- **Confirm by the reply, not by sending.** The page sends `response.create` with `metadata: { ion_notice: <id> }`. When a reply starts with that id (or with no id while the update waits), the update is spoken: the chime plays then. If the model refuses it, nothing starts within 10 s, a newer update replaces it, or the voice connection closes, the page posts `announce_failed`, and Attention puts it back at the front of the queue (`Attention.notSpoken`).
- **The chime only plays on a running audio context.** Sound is unlocked on every tap. A chime that can't play is skipped and reported, never queued.
- **A 20 s grace period** before ion-core treats the phone as gone. In that time `active` stays true, so updates are held for the phone (`send` returns false, and they stay queued) rather than sent to the Mac. Notifications look at `connected` instead, so a drop that turns out to be long doesn't skip a notification; at worst you get a notification and then hear the update.
- **The page keeps what it says in an outbox** and sends it in order once the Mac is back, so a blip doesn't cut a transcript.
- `session/end` carries its session id and ends only that session.

## Consequences
- An update may be heard twice: once when the refused copy is picked up by a later reply, once when it's retried. As in ADR 0067, we prefer a rare repeat to a silent loss.
- A reply the user starts by speaking at the same moment as an update can be counted as the update's reply. The update is in the conversation either way, so Ion usually says it.
- An update can wait up to 20 s longer when the phone has really gone.

## Where
- `ion-core/phone/turns.js`: `Turns`
- `ion-core/phone/link.js`: `Outbox`, `StreamWatch`, `reconnectDelay`
- `ion-core/phone/app.js`: `Live.notify`, `followEvents`, `playVoice`
- `ion-core/phone/chime.js`: `playChime`, `unlockChime`
- `ion-core/src/phone.ts`: `PhoneLink.openEvents`, `PhoneLink.gone`, the `/phone/event` route
- `ion-core/src/server.ts`: `notifyPhone`
