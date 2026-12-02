# Exactly one of Ion or the user has the controls of a task

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
A task runs in a Claude Code session. Ion drives it in the background by voice; the user can take it over on screen. Two processes writing to one session would corrupt it, and a task that nobody drives just stops.

## Decision
Like two pilots, exactly one of them has the controls at a time, so only one process ever writes to the session.
- "My controls" stops Ion's worker and opens the task's own session (never a copy) in a terminal window (`ION_TERMINAL`). Unfinished work carries on there straight away, so the user watches and steers.
- If the window can't be opened, the task goes straight back to Ion, so the work isn't left stopped.
- "Your controls", or closing that session on screen, gives the task back to Ion, which reads what the user did and carries on if there's work left.
- Ion finds screen sessions with `ps`, skipping its own workers (children of ion-core). A handed-over task whose session never shows up within a grace period (`OPEN_GRACE_MS`) goes back to Ion.
- Before giving a task back after `ps`, Ion checks its status again, because "your controls" may have given it back while `ps` was running.
- To take a task back, Ion closes the screen session and waits until it's gone (SIGTERM, then SIGKILL after a wait), so Ion never writes to the session alongside it.
- The handover is said the way pilots say it, so the reply confirms who now has the controls ("Your controls.", "My controls."), never a softer "okay, it's yours".
- While the user has it, the task's status is `with_you`. `unfinished` records that Ion was still working when the user took over, so Ion carries on when it gets it back; `statusBefore` keeps the old status, which is put back if nothing is left to do.

## Consequences
- Not waiting for the screen session to exit would let two processes write to one session.
- Resuming a fork instead of the real session would lose what the user did on screen.
- Without `unfinished` and `statusBefore`, Ion can't tell whether to resume a task or just restore a finished one.
- Counting Ion's own workers as screen sessions would keep tasks "with you" forever.

## Where
- `ion-core/src/controls.ts`: `Controls` (`give`, `take`, `tick`, `closeAll`), `screenCommand`, `screenSessions`, `OPEN_GRACE_MS`
- `ion-core/src/phrasing.ts`: `DEFAULT_PHRASES` (`controlsGiven`, `controlsGivenRunning`, `controlsTaken`)
- `ion-core/src/store.ts`: `TaskStatus`, `Task.unfinished`, `Task.statusBefore`
