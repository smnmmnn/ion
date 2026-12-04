# Evals

## Evals

Evals replay your past conversations against Ion's current instructions and grade what it says.

```bash
cd ion-core
npm run eval:extract -- ~/.ion/sessions/<id>.jsonl --name some-name   # or core.log.jsonl with --from/--to
npm run eval                                                         # replay every case and grade it
npm run eval -- first-run --no-judge                                 # one case, rules only
```

The rules in `eval/rules.ts` catch things like:
- filler openers ("Let me think…")
- more than a couple of words after an approval
- answering a question again that a nod already answered
- a goodbye without `end_conversation`
- talking about a task's status without checking first
- replies over 45 words, or over 160 when you asked for detail ("explain", "walk me through", "read it out") or asked something that needs it ("how does it work", "what's the difference")
- closing offers and sign-offs nobody asked for ("If you want, I can…", "Have a great day")
- two replies to one thing you said
- calling a newly started task queued or waiting, when tasks run in parallel

A Claude judge, using your Claude Code login, also checks for wrong claims about what Ion can do, needless confirmations, the wrong language, and unclear questions. Results go to `~/.ion/evals/`.

The replay is text only, and tools return what they returned in the recording. So it tests what Ion says and which tools it calls, not how it sounds or how fast it is.

Cases are your real conversations, so they stay on your Mac in `~/.ion/eval-cases` (or `ION_EVAL_CASES`), never in the repo.

On the first live session (case `first-run`), the problem count dropped from 111 in the recording to 11 in the replay.
