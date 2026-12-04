# Task update queue for a voice-only assistant

A design note from feedback f38: "I hear the finished-task sound, but Ion doesn't tell me what happened." It covers what was wrong, what is fixed now, and the rules to build on next.

## What went wrong

Every time it happened, the log shows the same thing. An update went out while the voice model was already working on a reply. The chime played, the model refused a second reply, and ion-core had already marked the update as told. There were 11 cases between 1 and 4 Dec. They came in two shapes:

1. **Between the user's question and Ion's answer.** The ear said "listening" while the model was thinking, so it looked like a lull.
2. **Right after the user woke Ion.** Opening the window looked like quiet, because quiet time was counted from the previous conversation.

## Rules (the UX contract)

1. **A chime always means words follow.** The chime is part of the update, not a separate signal. If the update can't be spoken, it isn't lost: it goes back in the queue and the chime plays again when it is spoken.
2. **Never over the user, never over Ion's own answer.** Updates wait while the user talks, while Ion is preparing an answer, and while it speaks.
3. **The user's turn comes first.** If the user opened the conversation, their request is handled before any update. Updates wait until they have spoken, or until they close the window without saying anything.
4. **Urgency decides the wait:**
   - Decisions and failures take the next short gap (1.5 s).
   - Finished tasks wait for a lull (4 s), or the next short gap once they have waited 20 s.
   - Digest items wait until the user asks.
5. **Order:** by urgency first, then oldest first. An update that was refused keeps its place at the front.
6. **Name it, then the result.** "The Mia email draft is done: it's in your drafts." Never "Done."
7. **Nothing is told twice on purpose.** An update the user already got another way (they asked about the task) is dropped from the queue. If they talked over an update, it is said again once.
8. **Several waiting at once:** say how many are waiting, then go through them. This is open below.

Rules 1, 2, 3 and 5 for refused updates are built in f38. Rules 4, 6 and 7 were already in place.

## How it works now

- **ion-core (Attention)** owns the queue: priority, order, timing, and dropping news already told. It sends one update at a time to the ear.
- **The ear** plays the chime and hands the update to the voice model. It reports "agent speaking" from the moment the user stops talking until Ion's answer is done. If the model refuses the update because a reply is already running, the ear tells ion-core (`announce_failed`), and the update goes back to the front of the queue.
- **Opening the window** holds updates until the user has been heard.

See [ADR 0067](../adr/0067-updates-never-lost-to-a-busy-reply.md) for the trade-offs.

**On the phone** ([phone.md](../phone.md)), the page does the ear's part and goes further, taking steps 1 and 3 below: it asks for the update's reply with the update's id in `response.create` metadata, plays the chime when that reply starts, and hands the update back (`announce_failed`) if the model refuses it, nothing starts within 10 s, or the voice connection drops. See [ADR 0068](../adr/0068-phone-confirms-updates-by-the-reply.md).

## Coming back

AirPods in means work, AirPods out means work stops ([ADR 0072](../adr/0072-airpods-out-means-work-stops.md)). This rule makes the queue a promise: nothing reaches the user while they're away, and nothing is lost before they're back.

- **While away:** updates wait. No notifications unless the user turned them on. The queue is saved in `~/.ion/updates.json` on every change, along with when the AirPods came out. A restart keeps it, except for questions: their task died with the restart.
- **Back, nothing happened:** silence. Putting the AirPods in isn't a request to talk ([audio handoff](audio-handoff.md)).
- **Back, something happened:** one briefing, first in line, in place of the updates it bundles. It names what happened without details, says how many tasks wait for a yes or no, says how long the user was away (from 2 minutes) and where they left off (their last words before leaving), then asks where to start. Digest items are only counted.
- **Questions stay separate.** They're asked right after the briefing, one by one, as before. Decisions are never bundled. Built for coming back after the AirPods were out ([Coming back](#coming-back)); not yet for updates that pile up while the user is in a conversation.
- **A briefing talked over is said again,** since it carries the news. A briefing isn't dropped when the user asks about one of its tasks.

On the phone, starting a call with Ion after being away is the same arrival: the briefing comes to the phone. An open page without a call gets no updates; it shows how many are waiting ([audio handoff](audio-handoff.md)).

## Next steps (not built)

In order of value:

1. **Confirm by success, not only by failure.** Count an update as delivered only when Ion's spoken reply to it starts (the ear already measures `notice_latency`). Re-queue it if nothing is spoken within about 10 s. That also covers failures we don't know about yet: a dropped connection, an empty reply.
2. **Bundle when several are waiting.** If three or more finished-task updates are due at once, send one combined update: "Three tasks finished: the LinkedIn check, the Tailscale setup and the phone test. Want them one by one?" This is shorter than three chimes and three reports in a row. Decisions are never bundled.
3. **Chime only when speech is certain.** Move the chime from "update sent" to "Ion's update reply has started". That needs the ear to know which reply belongs to the update (`response.create` with metadata).
4. **Persist the queue.** Built: see [Coming back](#coming-back).
5. **"I'm busy" mode.** In a meeting (listen-in), hold all but decisions until the user says "what did I miss?".
6. **Measure it.** Add to the retro: chimes with no spoken update, refused updates, and the time from a task finishing to the user hearing it.
