# AirPods out means work stops: updates wait, and coming back is one briefing

Status: Accepted. 2026-12-04.

## Context
Running many agents at once turns into a stream of "done" and "waiting" signals, and it becomes hard to stop working. For the user, putting the AirPods in is a conscious "I'm working now", and taking them out should end work. Tasks may keep running, but only if the user trusts that nothing is lost and that they pick up where they left off when they're back, on their terms. Before this change, three things broke that: notifications reached the phone whenever the AirPods were on neither device, updates lived only in memory (a restart lost them, so reloads had to wait for them), and coming back meant a string of separate updates.

## Decision
- **No notifications by default.** `ION_PHONE_PUSH` is off unless set to `1`.
- **The queue is saved.** `Attention` writes its queue and when the AirPods came out (`awaySince`) to `~/.ion/updates.json` on every change, and reads it on start. Queued questions are dropped on start: their worker died with the restart. Ids carry on from the highest saved one.
- **A restart no longer waits for unspoken updates.** `busyReason` ignores `queuedUpdates`. Running tasks, open questions and an open conversation still hold it.
- **One briefing on coming back.** When the Mac's AirPods connect (`welcomeBack`, not in the first 15 s after core starts), every queued update that isn't a question or a digest item is folded into one briefing at the front of the queue. If nothing is queued, Ion stays silent, keeping ADR 0071's no-greeting rule. The briefing is an ordinary `now` update, so the 10 s settle and the mic-in-use hold still apply.
- Questions stay in the queue behind the briefing. The briefing only counts them, so each is still asked on its own, its spoken announcement starts its reminder clock, and nothing is said twice.
- The user's last words count as "where you left off" only if they were said before the AirPods came out.

## Consequences
- With notifications on, a phone user hears about work while away, which is their choice.
- The briefing is marked `first`, so later updates can't jump ahead of it. Its `about` list is empty, so asking about one task doesn't drop the whole briefing. A briefing talked over is said again.
- The phone gets no briefing. When no call is running, the page shows updates as text, and showing the briefing's instructions to the model as text would be wrong.
- An `updates.json` that can't be read is moved aside (`readJson`), and Ion starts with an empty queue.

## Where
- `ion-core/src/attention.ts`: `Attention` (`restore`, `save`, `headsetOn`, `welcomeBack`), `welcomeBackText`
- `ion-core/src/server.ts`: the `headset` case
- `ion-core/src/config.ts`: `phonePush`
- `ion-core/src/reload.ts`: `busyReason`
