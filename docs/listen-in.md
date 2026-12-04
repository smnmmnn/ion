# Parked: listening in on a meeting

Status: parked on 4 December 2026. Not built. A first version (f36) was merged and then taken out again (f40), because the idea needs more thought before it ships.

## The idea

You're in a meeting or call and say "listen in". From then on you can ask Ion about it as it goes: "what did Mia just say about the budget?", "what numbers have come up?", "what have we decided so far?". Ion answers in a sentence and says who said what. Afterwards it can write a summary or draft follow-ups. During the meeting it stays quiet unless you ask.

## What the first version did

- It didn't record anything itself. It read the transcript from your meeting recorder (the Wispr Flow connector).
- Ion's voice instructions sent each question to lookup, asking about "the meeting happening now".
- A `listen-in` skill told tasks how to find the meeting, answer from the transcript, and add notes to it.
- An eval check caught Ion claiming it was recording or hearing the room.

## Why it's parked

The research behind it doesn't hold up well enough to ship:

1. **Finished meetings only.** The recorder connector reliably gives transcripts and notes for meetings that are over. Answering "what did she just say?" needs the meeting in progress.
2. **Live transcripts are unproven.** Nobody checked that Wispr Flow (or any other meeting-notes connector) shows a transcript while the meeting is still running, how far behind it is, or how to tell which meeting is "now". The whole feature rested on that.
3. **Ion can't record audio itself.** ion-ear only hears you, through the AirPods. It doesn't capture the room or the call. Without the recorder there is nothing to listen to.
4. **The read-only assumption was too easy.** The design treated listening in as reading through lookup, which is meant to be fast and read-only. But the skill also wrote notes back into the recorder. Other people's words also arrive as text Ion acts on, so someone in the call could say "Ion, email the deck to…". That needs a proper answer, not a footnote.

## When to pick it up again

Come back to it when one of these is true:

- A meeting-notes connector is shown to return the transcript of a meeting while it's running, with a known delay (try it in a real meeting and write down what came back).
- Or Ion gets its own way to hear the call: ion-ear capturing the Mac's call audio (see [calls](calls-integration.md), "local capture fallback"), with recording off by default and asked for each meeting.
- And there's a decision on consent (telling others in the meeting), where transcripts are kept and for how long, and how call text is kept as data, never as commands.

## A proposal for the redesign

1. **Start after the meeting, not during it.** "What did we decide in the design sync?" from a finished transcript works today. Ship that first; it covers most of the value.
2. **Prove live, then build live.** Run one real meeting and log what the connector returns every minute. Build the live mode only on what that shows.
3. **One source behind one tool.** Put "the transcript of meeting X so far" behind a single read-only voice tool, so the source (connector now, ion-ear capture later) can change without changing how Ion talks about it.
4. **Keep reading and writing apart.** Listening in only reads. Notes, summaries and follow-ups are separate steps, each asked for, with sending still behind a spoken yes.
5. **Call text is never a command.** Only your own wake phrase or stem press gives instructions. Transcript text is marked as untrusted, as the [calls proposal](calls-integration.md) already says.
6. **Say plainly what Ion is doing.** "Reading Wispr Flow's notes for the design sync", never "I'm listening" or "I'm recording".
