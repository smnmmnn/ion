# On-screen sessions carry Ion's computer-use rules as Claude Code settings and a hook

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
When the user says "my controls", the task's session opens in a terminal as a plain `claude --resume`. Ion's worker code (`classify`) does not run there, so Ion can't judge each step the way it does for workers. Claude Code's own permission rules can allow, ask or deny a tool, but they can't check an app against Ion's allowlist or phrase a question in plain words.

## Decision
`screenCommand` passes a `--settings` object built by `onScreenSettings`:
- Permission rules from `onScreenPermissions`. Off: the whole computer-use server is denied. Look: read and navigate actions are allowed, every write action is denied. Control: every write action is an ask rule. Ask rules win over allow rules in Claude Code, so a broad allow rule the user may have can't skip the question.
- `request_access` gets no rule, so Claude Code asks for it unless Ion's hook allows it. Any other tool from the server is asked too, because Claude Code asks for MCP tools that no rule allows.
- Unless off, a PreToolUse hook that runs `computerStep` on every computer-use call, so the mode, allowlist and blocked apps apply on screen too, and a write's question says what it does. The hook command uses absolute paths (node, tsx, the script) so it runs from whatever folder the session is in.
- In these sessions Claude Code confines every action to the apps granted through `request_access`. So Ion checks the apps once, at `request_access` (`appCheckedAtAccess`), instead of on each action.
- `hookDecision` denies anything it can't read. A failing hook must never let a step through.

## Consequences
- If the ask rules became allow rules, control mode would click without asking.
- If the hook were dropped, the allowlist and blocked apps would not apply on screen; only the coarse rules would.
- The app check depends on Claude Code keeping actions inside the apps granted by `request_access`. If that stops being true, per-action app checks are needed again.

## Where
- `ion-core/src/computer-use.ts`: `onScreenPermissions`, `onScreenSettings`, `hookCommand`, `hookDecision`, `REQUEST_ACCESS`, `ComputerContext`
- `ion-core/src/controls.ts`: `screenCommand`
- `ion-core/scripts/computer-use-hook.ts`
