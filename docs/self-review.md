# Self-review

After each conversation, Ion reviews its own recording and proposes fixes for what went wrong. You don't have to notice and report everything yourself. The code is in `ion-core/src/retro.ts`.

## What it looks for

- **What Ion said**, checked with the [eval rules](evals.md). Most rules need two hits in one conversation. Serious ones count after one: saying an id out loud, a goodbye without `end_conversation`, sending a plain question off as a task, and a few more.
- **Voice errors**, three or more of the same kind, such as Realtime replies failing. For a failed reply the item quotes the reason OpenAI gave. Ion asks once more after a failed reply so you aren't left in silence; a second failure in a row is left alone.
- **Voice tools that returned an error.**
- **Slow replies**: a typical reply slower than `ION_RETRO_SLOW_MS`.
- **Tasks you keep asking for.** When the same kind of task (judged by its title, such as "check LinkedIn messages") has come up `ION_RETRO_FLOW_MIN` times (3 by default) across at least two conversations, Ion proposes a skill for it: a written how-to, so workers do it faster and the same way each time. You say whether to build it, like any other item.

If ion-core restarted during a conversation, it reviews the ones it missed from the last day when it starts again.

## What it does with them

Each problem becomes an item on the [improvement list](feedback-loop.md), marked as found by Ion, with where it happened.

For speech problems, Ion also saves the conversation as an eval case (`retro-<session>`). A fix can then be checked against the conversation that went wrong:

```bash
npm run eval -- retro-<session> --no-judge
```

The worker that builds a fix is told about the case.

## You stay in charge

- Ion only proposes. It never builds its own findings until you say "build it", even in `auto_small` mode.
- When the same problem comes back, Ion adds it to the open item instead of filing a new one. After three times, the item counts as frequent.
- If you parked or dropped an item, Ion doesn't bring it up again. If a problem comes back after its fix was merged, Ion files it again as "…, again".
- At most `ION_RETRO_MAX_PER_DAY` new items a day, worst first. The rest wait and are filed first on a later day.
- You hear about new findings when you ask "what's new?", never as an interruption.
- `ION_RETRO=0` turns it off.

## Numbers over time

Each conversation's numbers go to `~/.ion/retro.jsonl`: reply times, interruptions, errors, rule hits, and the prompt version. That lets you compare before and after a change. Ion's own bookkeeping is in `~/.ion/retro.json`.

## On screen

```bash
cd ion-core
npm run retro                        # the last 5 conversations: numbers, and what Ion would file (writes nothing)
npm run retro -- --all               # every conversation in ~/.ion/sessions
npm run retro -- --apply --all       # file the findings, through the running ion-core
```
