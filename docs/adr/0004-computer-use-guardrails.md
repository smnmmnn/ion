# Computer use is limited by rules in code, and fails closed

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Computer use lets a Claude session see and drive native Mac apps. Ion has no screen capture or input of its own; it only decides what Claude Code's built-in computer use may do. A prompt can be argued with or forgotten, and a wrong click can send a message or spend money as the user. So the limits must hold even when the model gets something wrong, names an app wrongly, or calls an action Ion has never seen.

## Decision
The rules live in `computerStep`, not in a prompt:
- Three modes, set with `ION_COMPUTER_USE`. "look" is the default: look and navigate, no clicks or keystrokes. "control" is opt-in and asks before every click and keystroke. "off" refuses everything. Any value Ion doesn't know means off, with a warning, so a typo never grants more than was meant.
- Only on-screen sessions (a task the user opened with "my controls"). Background workers and quick lookups are always refused, because nobody is watching the screen they would drive. This covers even a screenshot: a background lookup must not see the user's screen.
- Only apps on the allowlist. While `~/.ion/computer-use.json` does not exist, `DEFAULT_ALLOWLIST` applies (Grok Bot, Notion, Figma, Messages: the user's first rollout choice). Writing the file replaces the default entirely; `{"apps": []}` allows nothing. A file that can't be read allows nothing.
- Some apps are never allowed, whatever the list says: password managers, terminals and script editors (they run anything), System Settings (it grants these very permissions), and Claude and Ion themselves. Bundle ids are listed, and a name pattern catches the same kinds of app (and banking, trading, wallets) when the bundle id isn't listed.
- The app checked is the one the action lands on (frontmost or under the pointer), as the caller resolved it, never the app the model says it is using.
- Every action is one of three kinds. Read: no input at all. Navigate: scrolling, moving the pointer, bringing an allowed app to the front; it changes nothing in the app. Write: everything else. An action Ion doesn't know is a write.
- Mode, session and app are checked before the action, so a setup that is refused never turns into a question to the user.
- Writes are refused in look mode, and asked every time in control mode, even when the task is autonomous.

## Consequences
- New actions Claude Code adds are treated as writes until someone adds them to the read or navigate lists on purpose.
- Removing the "unknown means write", "broken file means empty" or "unknown mode means off" fallbacks would turn a mistake into more access.
- Trusting the model's own app name would let it drive a blocked app by calling it something else.
- Letting background sessions use computer use would drive the screen while the user is away.

## Where
- `ion-core/src/computer-use.ts`: `computerStep`, `actionKind`, `NAVIGATE_ACTIONS`, `WRITE_ACTIONS`, `BLOCKED_APPS`, `BLOCKED_NAMES`, `DEFAULT_ALLOWLIST`, `loadAllowlist`, `parseMode`, `ComputerContext`
- `ion-core/src/policy.ts`: `classify`, `isReadOnlyTool`
