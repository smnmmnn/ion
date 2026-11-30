# Evals and the voice benchmark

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
- replies over 45 words
- closing offers and sign-offs nobody asked for ("If you want, I can…", "Have a great day")
- two replies to one thing you said

A Claude judge, using your Claude Code login, also checks for wrong claims about what Ion can do, needless confirmations, the wrong language, and unclear questions. Results go to `~/.ion/evals/`.

The replay is text only, and tools return what they returned in the recording. So it tests what Ion says and which tools it calls, not how it sounds or how fast it is.

Cases are your real conversations, so they stay on your Mac in `~/.ion/eval-cases` (or `ION_EVAL_CASES`), never in the repo. [Self-review](self-review.md) adds cases by itself.

On the first live session (case `first-run`), the problem count dropped from 111 in the recording to 11 in the replay.

## Voice benchmark: Realtime vs GPT-Live

`npm run bench:voice` compares the two voice backends. Both get Ion's real instructions, context and tools. Each run speaks one synthetic request at real-time pace. The audio is made once into `~/.ion/bench/audio`. Tools return stand-in answers, so nothing real runs and nothing is sent. It records which tool was picked, timing, how interruptions went, and cost, to `~/.ion/bench/`.

```bash
npm run bench:voice -- --case lookup                               # one request, on ION_VOICE_BACKEND
npm run bench:voice -- --backend live --case lookup                # the same on GPT-Live
npm run bench:voice -- --backend live --case lookup --barge chit   # interrupt the reply with another question
npm run bench:voice -- --all --runs 3                              # both backends, every case, plus interruptions
npm run bench:voice -- --all --backend realtime                    # every case on one backend
npm run bench:voice -- --summary ~/.ion/bench/<file>.jsonl         # print a summary again
```

Each run costs about a cent and uses `OPENAI_API_KEY`.
