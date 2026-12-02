# Eval replays are text only, and nothing real runs

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
An eval replays a recorded conversation against Ion's current instructions and tools, to see if a change made Ion say or do better. A replay that ran tools for real would send emails, start tasks and change files again, and its results would change from run to run. Audio would add cost and noise without telling us more about what Ion says.

## Decision
- The replay talks to OpenAI Realtime in text: each user utterance goes in as text, and each ion-core notice as `[ion-core] ...`.
- When the replay calls a tool, it gets back what that tool returned in the recording (same name, in order). If the replay calls a tool the recording never called, `standIn` returns a fixed fake result.
- `run.ts` reads the real `.env` (for `OPENAI_API_KEY`), then points `ION_HOME` at a fresh temp folder before it imports any ion-core module, so the replay's task store and logs never touch `~/.ion`. That is why those modules are loaded with `await import` after the swap.
- It costs Realtime text tokens. The judge runs on the user's Claude Code login. Results go to `~/.ion/evals/<time>-<promptVersion>.json`.

## Consequences
- An eval tests what Ion says and which tools it calls, not how it sounds or how fast it is.
- A replay that calls a new tool gets a canned answer, so what it says next is only as good as that stand-in.
- Turning the dynamic imports into static ones would load `config` before `ION_HOME` is swapped, and the replay would write into the real `~/.ion`.

## Where
- `ion-core/eval/run.ts`: `RealtimeText`, `replay`, `realHome`
- `ion-core/eval/standins.ts`: `standIn`
