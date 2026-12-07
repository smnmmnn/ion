# How Ion works

Ion has two parts that run on your Mac:

```
AirPods ──► ion-ear (Swift menu-bar app)
              finds the AirPods · wake phrase / stem press · nod & shake · plays voice
              │  audio                             │ tool calls, transcripts, voice state
              ▼                                    ▼
          OpenAI Realtime  ◄── token from ───────── ion-core (TypeScript, 127.0.0.1:7811)
          (speech to speech, direct)                tools · task list · attention manager
                                                    │
                                                    ▼
                                         Claude Code workers (Agent SDK)
                                         one session per task, risky steps → spoken decision
```

## ion-ear: the sound

ion-ear handles everything you hear and say:
- It waits for a Bluetooth device named "AirPods" and makes it the Mac's input and output.
- It listens for "hey Ion" on the device. It keeps the last 2.5 s of audio, so the words right after "hey Ion" aren't lost.
- It opens a conversation window that closes after 10 s of quiet.
- It sends your audio to the voice model and plays the replies. You can talk over Ion to interrupt it.
- It handles stem presses, head nods and shakes, the talk shortcut (⌃Space) and Ion's look in the notch.

The voice model hears your audio directly. A separate transcriber writes down what you said, for the logs, for reviews and for checking a spoken yes. It gets a short hint with the names it tends to get wrong (Ion, Claude, Claude Code and up to eight of your connectors; only a few names, since on a cough or near-silence the transcriber sometimes writes the hint itself down as your words; such an echo is logged as `said.noise`, not as something you said), and so does the voice model: for example, "test" usually means "task" (`transcriptionPrompt` and `vocabulary` in `ion-core/src/realtime.ts`).

More in [The ear](ear.md).

## ion-core: the brain behind the voice

ion-core holds the OpenAI key and starts each voice session.

**Voice.** Ion speaks through OpenAI Realtime. ion-core gives ion-ear a 10-minute token, and ion-ear talks to OpenAI directly, so audio never passes through ion-core.

**Instructions.** The voice model's instructions open with your own description of who Ion is and how it works with you (`IDENTITY` in `ion-core/src/realtime.ts`, after the [Manifesto](MANIFESTO.md)). The working rules follow: how to speak, when to look something up or start a task, decisions, what Ion can do. Then come your connected services, installed skills, recent tasks and what's going on right now.

**Tools.** ion-core runs the tools the voice model calls: quick lookups, tasks, settings and more. See [Voice tools](voice-tools.md).

**Tasks.** Each task is its own Claude Code session. ion-core keeps the list in `~/.ion/tasks.json`. Workers use your normal Claude Code setup: its login, settings, MCP servers and CLAUDE.md files. When a worker wants to do something risky, you get a spoken question first. See [Safety](safety.md). To take a task over on screen, say "my controls"; say "your controls" to hand it back. See [Taking the controls](voice-tools.md#taking-the-controls).

## When you're away

Putting your AirPods in means you're working. Taking them out means work stops. Tasks keep running, but nothing reaches you: no updates and no notifications (unless you turned [phone notifications](phone.md#notifications) on). Updates wait in the queue, saved in `~/.ion/updates.json`, so a restart doesn't lose them. An update only counts as heard once Ion starts saying it: if the conversation ends first, for example because you moved the AirPods from the Mac to the phone, it goes back in the queue and you hear it where you are next.

When you put the AirPods back in, nothing happens until there's something to say. If something happened while you were away, Ion catches you up in one short briefing: what finished or failed, how many tasks wait for your yes or no, and where you left off. Then it asks where you want to start, and you get details only for what you pick. Questions come right after the briefing. Like any update, the briefing waits out the first 10 s and any call. Design: [Coming back](design/update-queue.md#coming-back).

## When Ion speaks up

ion-core decides when to interrupt you:
- **now:** decisions and failures. With the conversation window closed, right away. While you're talking with Ion, at the next short gap: 1.5 s with nobody talking (`ION_GAP_MS`), so a pause between your sentences or the moment before Ion answers you isn't interrupted.
- **soon:** finished tasks, after 4 s of quiet (`ION_LULL_MS`). If no such lull comes within 20 s (`ION_SOON_MAX_WAIT_MS`), at the next short gap instead, so a long conversation doesn't hold results back.

Updates that arrive while you're talking or explaining something wait in this queue; nothing is spoken over you or over Ion's answer to you. That includes the moment Ion is still working out its answer. When you start a conversation yourself, your request comes first: updates wait until you've spoken, or until you close the window without saying anything. If an update can't be spoken right then, it isn't lost. It goes back to the front of the queue, so the update chime is always followed by the update. Design and next steps: [Task update queue](design/update-queue.md).
- **digest:** held until you ask "what's new?".

An update goes into the conversation as a message from ion-core, not as a one-off announcement, so the voice model remembers what it just told you and "yes, do that" makes sense. The phone page does the same.

If you don't answer a decision, Ion asks again after a minute, up to three times.

If you talk over an update before you've said anything back, Ion assumes you didn't hear it and says it again once at the next lull.

An update you already got another way is dropped from the queue: a task result Ion read out to you (`get_task`, or `list_tasks`, which hands over results not yet told), or an improvement that has since been merged. Decisions stay until answered.

Small or clear tasks just get done. For a bigger change or an open question where the right way isn't clear, the task looks into it first and comes back with the options, their trade-offs and what it would pick, before making the change. You talk it through with Ion and your answer goes back to the same task.

When Ion starts a task, it says what the task is doing, never that it's done: you hear about the result when it finishes. Work that needs a running task's result (refine the note that task is still saving) goes to that same task, which runs it next, instead of a second task that would race it. The eval rule `done_on_dispatch` flags "Saved…" said the moment a task started.

When a task finishes or fails, Ion opens by saying which one it was ("The Mia email draft is done: it's in your drafts."), since you may have moved on since you asked. It never reports just "Done." The eval rule `unnamed_finish` flags a report that doesn't name the task.

## How long Ion talks

Answers are as long as they need to be and no longer. Most are one short sentence. When you ask Ion to explain something, go into detail, walk you through it, read something out or sum up several things, or when the question itself needs it (how something works, why, the difference between options), it says as much as the answer needs instead of stopping at a fixed word count, without padding or recaps. If it would run past a minute or so, Ion gives the main points and you can ask for the rest.

Ion answers each thing you say once. When it needs to look something up or start a task, it does that quietly first and then speaks, instead of saying "I'll start a task…" and then confirming it again.

## How Ion talks about tasks

Ion names tasks, decisions and improvements by what they do ("the login fix"), never by their id ("t12"). The messages ion-core sends the voice model end with a tag like `[ref: task t3]`, which the model uses for tool calls and never reads out. Task tools also accept words from a task's title. The eval rule `spoken_id` flags any id Ion says out loud.

## Phrasing templates

Everything ion-core tells the voice model to say comes from templates in `ion-core/src/phrasing.ts`, and so do the example phrases in its instructions. You can override any of them in `~/.ion/phrasing.json`, for example:

```json
{ "taskDone": "Finished {title}. {result}" }
```

New wording for messages applies straight away. New wording for the examples applies from the next conversation.
