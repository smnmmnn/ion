# ./ion never cuts off work or leaves Ion broken

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
`./ion` is run after every change, by you or by a worker. A restart kills whatever ion-core is doing: running tasks, a decision waiting for your answer, an open conversation. A restart that fails halfway leaves you with no Ion at all, and the ear takes a while to build.

## Decision
- `./ion restart` and `./ion stop` first ask ion-core for its status and refuse if a task is running, a decision is waiting or a conversation is open. `--now` overrides this; running tasks are then marked failed.
- The ear is built before anything is stopped. Building is the slow part, and the running Ion stays up meanwhile.
- ion-core is typechecked before it is restarted. If it doesn't typecheck, nothing is restarted.

## Consequences
Moving the build after the stop, or skipping the busy check, turns a routine `./ion` into a gap where Ion is down or a task is lost. If ion-core isn't answering, the busy check passes, so a dead Ion can always be restarted.

## Where
- `ion`: `check_idle`, `restart_core`, the `restart|up` branch of the command `case`
