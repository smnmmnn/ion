# Self-review

Two parts: numbers Ion keeps by itself after every conversation, and a review you run when you want to know what actually went wrong.

## After each conversation, by itself

The code is in `ion-core/src/retro.ts`.

- **Numbers.** Each conversation's reply times, interruptions, tool and voice errors, [eval rule](evals.md) hits and prompt version go to `~/.ion/retro.jsonl`. That lets you compare before and after a change.
- **One alarm.** Three or more voice errors of one kind in a conversation, such as Realtime replies failing, become an item on the [improvement list](feedback-loop.md), marked as found by Ion. For a failed reply the item quotes the reason OpenAI gave. Seen again, the item gains evidence instead of a new one. If you parked or dropped it, Ion stays quiet; if it comes back after a merged fix, it's filed again as "…, again".

Nothing else is filed automatically. Rule hits used to be filed too. They turned up wording slips, plus false alarms such as a long answer you had asked for, and they missed the problems that mattered: Ion acting on a mumbled "Nono.", approval questions full of shell code, wrong answers about itself. Those show up in what you say ("What are you talking about?"), and finding them takes reading the conversation and checking the code.

If ion-core restarted during a conversation, it catches up on the ones it missed from the last day when it starts again. `ION_RETRO=0` turns all of this off.

```bash
cd ion-core
npm run retro                        # the last 5 conversations: numbers, rule hits, and any alarm (writes nothing)
npm run retro -- --all               # every conversation in ~/.ion/sessions
npm run retro -- --apply --all       # file the alarms, through the running ion-core
```

## The review, when you want it

The `ion-review` skill (`skills/ion-review/SKILL.md`) does the review. It reads the conversations since the last review and looks for where things went wrong for you:
- you were confused or had to correct Ion
- Ion acted without your clear yes
- Ion asked questions you couldn't answer
- Ion made wrong claims about itself
- tasks were wasted or started twice
- results were reported too early or not at all
- voice trouble

It checks each one against the code, ranks them with the cause and a proposed fix, and files only the ones you pick, marked as found by Ion. It never builds them: you say "build it" as usual.

Run it every few days, or after a bumpy session:
- In Claude Code, in the Ion repo: "review Ion's conversations from this morning".
- By voice: "hey Ion, review today's conversations". It runs as a task and reports the top findings. Say which to file, and Ion passes that on to the task.

A review costs a dollar or two of Claude usage. `~/.ion/last-review` marks where the last one stopped.
