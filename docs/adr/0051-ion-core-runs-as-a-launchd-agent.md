# ion-core runs as a launchd agent, set up by ./ion

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
ion-core has to keep running when no terminal is open: after login, after a crash, and while it reloads itself after code changes. launchd can do that, but a launchd job starts with a bare PATH, so the workers ion-core spawns would not find `node`, `git`, `claude` and the other tools. People also start ion-core by hand (`npm start`, `npm run dev`), and only one process can hold the port.

## Decision
`./ion` writes a LaunchAgent plist (`dev.ion.core`) with `RunAtLoad` and `KeepAlive`, running `scripts/dev.ts` so the reload-after-changes behaviour stays. The plist copies the PATH of the shell that ran `./ion`, so workers find the same tools you have. The plist is only rewritten when it changed; then the agent is booted out and bootstrapped again, otherwise it is just kickstarted.

Before it starts the agent, `./ion` stops any other process listening on Ion's port (a hand-started ion-core), killing its whole process group. It skips this when the launchd agent itself is running, since that listener is ours and launchd restarts it. It never kills its own process group.

## Consequences
- If you install a tool later or change PATH, run `./ion` again so the plist picks it up.
- Dropping the PATH entry makes workers fail under launchd while they work fine in a terminal.
- Dropping the stray-process step makes the agent crash-loop on a busy port whenever someone ran ion-core by hand.

## Where
- `ion`: `write_plist`, `stop_stray_core`, `restart_core`
