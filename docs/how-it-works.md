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
- It handles stem presses, head nods and shakes, the talk shortcut (⌥Space) and Ion's look in the notch.

The voice model hears your audio directly. A separate transcriber writes down what you said, for the logs, for reviews and for checking a spoken yes. It gets a short hint with the names it tends to get wrong (Ion, Claude, Claude Code, your connectors and your project folders; only names, since the transcriber sometimes writes the hint itself down as your words), and so does the voice model: for example, "test" usually means "task" (`transcriptionPrompt` and `vocabulary` in `ion-core/src/realtime.ts`).

More in [The ear](ear.md).

## ion-core: the brain behind the voice

ion-core holds the OpenAI key and starts each voice session.

**Voice.** Ion speaks through OpenAI Realtime. ion-core gives ion-ear a 10-minute token, and ion-ear talks to OpenAI directly, so audio never passes through ion-core.

**Tools.** ion-core runs the tools the voice model calls: quick lookups, tasks, settings and more. See [Voice tools](voice-tools.md).

**Tasks.** Each task is its own Claude Code session. ion-core keeps the list in `~/.ion/tasks.json`. Workers use your normal Claude Code setup: its login, settings, MCP servers and CLAUDE.md files. When a worker wants to do something risky, you get a spoken question first. See [Safety](safety.md). To take a task over on screen, say "my controls"; say "your controls" to hand it back. See [Taking the controls](voice-tools.md#taking-the-controls).

## When Ion speaks up

ion-core decides when to interrupt you:
- **now:** decisions and failures. With the conversation window closed, right away. While you're talking with Ion, at the next short gap: 1.5 s with nobody talking (`ION_GAP_MS`), so a pause between your sentences or the moment before Ion answers you isn't interrupted.
- **soon:** finished tasks, after 4 s of quiet (`ION_LULL_MS`). If no such lull comes within 20 s (`ION_SOON_MAX_WAIT_MS`), at the next short gap instead, so a long conversation doesn't hold results back.

Updates that arrive while you're talking or explaining something wait in this queue; nothing is spoken over you or over Ion's answer to you.
- **digest:** held until you ask "what's new?".

If you don't answer a decision, Ion asks again after a minute, up to three times.

If you talk over an update before you've said anything back, Ion assumes you didn't hear it and says it again once at the next lull.

An update you already got another way is dropped from the queue: a task result Ion read out to you (`get_task`, or `list_tasks`, which hands over results not yet told), or an improvement that has since been merged. Decisions stay until answered.

When Ion starts a task, it says what the task is doing, never that it's done: you hear about the result when it finishes. Work that needs a running task's result (refine the note that task is still saving) goes to that same task, which runs it next, instead of a second task that would race it.

## What the voice model is told

As little as possible. Its whole prompt is a short hand-written text on who Ion is and how it works with you (`IDENTITY` in `ion-core/src/realtime.ts`, after the [Principles](PRINCIPLES.md)): own the computer work, protect your thinking space, speak for the ear, stay calm and steady. Then a short map of how Ion is built (lookup reads your connected services; tasks are for anything that changes things, takes several steps or needs a website or app; feedback becomes an improvement that's built and merged on your yes), with the names of your connected services and installed skills. Last, one sentence saying that `[ion-core]` messages are updates from Ion, with ids in a `[ref: …]` tag for tool calls. The map holds only facts the model needs to pick the right tool first: on 2 Dec, without them, it asked lookup for LinkedIn and looked for "merge" in the wrong place.

Nothing else is preloaded. The model fetches what it needs when it needs it: the time with `current_time`, tasks and decisions with `list_tasks` or `whats_new`, and details about your services, Ion's own setup or the models it runs on through `lookup`, which has your connectors and Ion's docs. Decisions waiting for you still reach it on their own, as updates from ion-core.

Everything Ion can do is its tools, each described in a sentence (`ion-core/src/tools.ts`). Tool results and updates are plain facts ("started", `"login fix" finished. All tests pass.`); nothing tells the model what to say or how to phrase it. How long to talk, how to name a task, when to ask: that's left to the model.

Mistakes are caught afterwards, not prevented with more rules: the eval rules (`ion-core/eval/rules.ts`) check recorded conversations for things like ids said out loud (`spoken_id`) or "done" said the moment a task started (`done_on_dispatch`), and Ion's own review files what went wrong. Safety doesn't rely on the prompt: a spoken yes is checked against what you actually said, and risky steps go through the policy in code.
