# ion-ear and ion-core talk over a local, token-protected WebSocket

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion is two processes. ion-ear (Swift) owns audio and the realtime voice session. ion-core (TypeScript) owns tools, tasks, workers and attention. They need a simple channel that nothing else on the network can use.

## Decision
They exchange JSON text frames on `ws://127.0.0.1:<port>/ear`, authenticated with the bearer token in `~/.ion/token`. `EarMessage` and `CoreMessage` are the whole vocabulary.

Control messages wait for the current reply: `end_conversation` closes the window once the reply has finished playing, and `reset_session` starts a fresh realtime session after it (for example to apply a new voice). That way the goodbye, or the line in the new voice's announcement, is still heard.

## Consequences
- Listening on anything other than 127.0.0.1, or dropping the token, lets other programs drive Ion.
- Acting on control messages at once cuts off the last thing Ion says.

## Where
- `ion-core/src/protocol.ts`: `EarMessage`, `CoreMessage`
