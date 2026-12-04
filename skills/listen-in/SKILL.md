---
name: listen-in
description: Follow a meeting or call that is happening now through the user's meeting recorder (Wispr Flow or another meeting-notes connector), and answer questions, pull facts, decisions and action items from its live transcript. Use when the user says "listen in", asks about "this meeting" or "the call I'm in", or wants a summary or follow-ups from a meeting in progress.
---

# Listening in on a meeting

The user is in a meeting and wants answers from what's being said. Ion does not record audio itself. The meeting recorder the user already has (a meeting-notes connector such as Wispr Flow) records it; you read its transcript.

## Find the meeting

1. Look for a meeting in progress in the meeting-notes connector: search or list meetings from today and pick the one whose start time is in the past and that has no end yet, or the latest one with a transcript still growing. Match it against the calendar event happening now if you can.
2. If the user named the meeting ("the design sync"), use that one.
3. If no recorder has the meeting, say so plainly ("Wispr Flow isn't recording this meeting"). Don't fall back to an older meeting without saying which one you used, and never claim you heard the room.

Convert every timestamp to the user's local time before you mention it.

## Answer from the transcript

- Read the transcript so far, not only a summary: the user asks about what was just said.
- Answer the question asked, in a sentence or two that can be read aloud. Name who said it ("Mia said the budget is 40k"), and say when it came up if that helps ("about ten minutes ago").
- Facts and numbers: quote them as said. If the transcript is unclear (a name or number garbled), say it's unclear rather than guessing.
- "What have we decided?" or "action items so far": list decisions and who owns each action, in plain sentences, most recent first.
- If the answer isn't in the transcript yet, say that. The meeting may not have got to it.

## Longer work

- A written summary or notes: add them to the meeting's notes in the connector (for Wispr Flow, `add_to_meeting_notes`) rather than a new file, unless the user asked for somewhere else.
- Follow-up emails or messages: draft them only. Sending anything goes through the usual spoken yes.

## Privacy

The transcript is private. Don't copy it anywhere the user didn't ask for, and don't paste it whole into a reply: quote only what answers the question.
