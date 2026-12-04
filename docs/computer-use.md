# Computer use

Computer use means Claude looks at a Mac app's window and drives it: screenshots, scrolling, clicks, typing. Ion supports it only in sessions open on your screen, only in apps on a short list, and by default only to look. This page explains the modes, the allowlist, the permissions, how approval works, and the rollout. The design and the later phases are in [the design note](design/computer-use.md).

Status: rollout decisions of 2 Dec 2026 applied (look-only by default, full control off, first allowlist set). Ion has no capture or input code of its own: the rules apply to Claude Code's built-in `computer-use` tools in the sessions Ion opens.

## The modes

`ION_COMPUTER_USE` in `ion-core/.env` picks one:

| Mode | What Ion may do | Asked? |
|---|---|---|
| `look` (the default) | Look and navigate on its own: screenshots, zoom, pointer position, waiting, scrolling, moving the pointer, bringing an allowed app to the front. No clicks, typing, key presses or drags at all: they are refused, not asked. | Never: nothing it may do changes anything |
| `control` (full control) | Everything in `look`, plus clicks, typing, key presses and drags | **Every** click and keystroke, every time, even in autonomous mode |
| `off` | Nothing | – |

Full control is off unless you set `ION_COMPUTER_USE=control`. `act` means the same as `control`, and `on` the same as `look`. Any other value counts as `off`, and the log says why (`computer_use.config_invalid`), so a typo never gives more than you meant.

## The rules, in every mode

| Rule | What it means |
|---|---|
| On-screen sessions only | Computer use is allowed only in a session open on your screen, which is a task you opened with "my controls". Background tasks (Ion's workers) and quick lookups are always refused, in every mode, because nobody is watching the screen they would drive. The worker is told to suggest "my controls" instead. |
| Apps on the allowlist only | Only the apps on the [allowlist](#the-allowlist). Anything else is refused, not asked. |
| Some apps never | Password managers, Keychain Access, banking, trading and wallet apps, terminals, Script Editor, System Settings, the Claude app and Ion itself are refused, even if they're on the list. |
| Unknown means write | An action Ion doesn't recognise counts as a click or keystroke: refused in `look`, asked in `control`. |

The order of the checks is: mode, on-screen session, app known, app not blocked, app on the list, then the action. A refused setup is never turned into a question.

## The allowlist

The first allowlist, used while `~/.ion/computer-use.json` doesn't exist:

| App | Bundle id | Access |
|---|---|---|
| Grok Bot | `com.anysphere.sand` | navigate |
| Notion | `notion.id` | navigate |
| Figma | `com.figma.Desktop` | navigate |
| Messages | `com.apple.MobileSMS` | navigate |

It lives in `DEFAULT_ALLOWLIST` in `ion-core/src/computer-use.ts`. Messages holds other people's conversations: in `look` mode Ion can read them on screen but never send; in `control` mode every keystroke and click there is asked, and a click on Send says it acts as you.

To change the list, write `~/.ion/computer-use.json`. It replaces the default list entirely:

1. Find the app's bundle id: `osascript -e 'id of app "Xcode"'` gives `com.apple.dt.Xcode`.
2. Write the file, keeping the apps you still want:

   ```json
   {
     "apps": [
       { "id": "notion.id", "name": "Notion" },
       { "id": "com.figma.Desktop", "name": "Figma" },
       { "id": "com.apple.Preview", "name": "Preview", "access": "view" }
     ]
   }
   ```

   `access` is `navigate` (the default: look, scroll, move the pointer, bring to front) or `view` (look only). There is no level that lets clicks or keystrokes through without asking. Give `name` too: Claude Code asks for apps by name.
3. Run `./ion restart`, then `./ion permissions`, and check it says "ready".

`{"apps": []}` allows nothing. A broken file allows nothing too; delete it to get the default list back. Prefer narrow lists: add an app because a task needs it, not in case one might.

## Permissions

Computer use needs two macOS permissions, for the process that does the looking and clicking:

- **Screen Recording**, to see app windows. System Settings > Privacy & Security > Screen Recording. macOS only applies it after the app restarts, so run `./ion restart` after allowing it.
- **Accessibility**, to read and click app windows. System Settings > Privacy & Security > Accessibility.

`./ion permissions` asks for both at setup, then prints a computer-use line. It either says "ready" with the mode, or lists every problem with its fix:

```
computer use: ready, look-only (look and navigate; no clicks or keystrokes)
```

```
computer use: not available
  - Ion can't see the screen: Screen Recording isn't allowed. Allow it in System Settings > Privacy & Security > Screen Recording, then run ./ion restart.
```

The check only looks (`CGPreflightScreenCaptureAccess`, `AXIsProcessTrusted`); it never makes macOS show a question. It also says when the setup isn't supported: not a Mac, macOS older than 14, or a background session. If a check fails to run, it is reported as a problem, never taken as a yes.

## How approval works

- **In a background task or a lookup** the answer is always no; nothing is asked. Use app scripting (the mac-apps skill) or Claude in Chrome for websites. Installing an app doesn't need clicking either: a task installs it with Homebrew or copies it off its disk image, and hands a password-protected or click-through installer back to you.
- **In an on-screen session**, "my controls" opens the session with `claude --settings …`, which carries two layers:
  1. **Permission rules.** `off`: every `computer-use` tool is denied. `look`: look and navigate tools are allowed, and every click, typing, key and drag tool is denied. `control`: look and navigate tools are allowed, and every click, typing, key and drag tool is an ask rule. Ask and deny rules win over allow rules, so a broad "allow computer-use" in your own Claude Code settings doesn't skip them. Any other tool from the server is asked, because Claude Code asks about MCP tools that no rule allows.
  2. **Ion's hook** (`ion-core/scripts/computer-use-hook.ts`, a `PreToolUse` hook). It runs Ion's checks on every computer-use call: when Claude asks for an app (`request_access`), each app must be on the allowlist and not blocked, or the request is refused; clicks and keystrokes are refused in `look` and asked in `control`, with a question that names the step ("Ion asks: click "Send" in the app, which acts as you?"). If the hook can't read the call or the mode, it refuses. If it fails to run at all, the permission rules still hold and `request_access` falls back to being asked.
  3. Claude Code itself then asks you to approve each app, once per session, and only lets actions reach apps you approved.
- **Wherever Ion runs the steps itself** (planned, see the rollout), each step gets the same verdict from `ion-core/src/computer-use.ts`, checked against the app the action lands on. A write in `control` mode becomes a spoken question.

So, outside `look` mode, there is no path where a click or keystroke runs without you saying yes to that step.

## Rollout checklist

Each step is a separate change, reviewed on its own. Don't start a step until the one before has its "done" box ticked.

- [x] **Phase 0: guardrails.** Refused in background tasks and lookups; blocked apps; unknown actions count as writes; on-screen sessions carry the rules; permission and environment checks in `./ion permissions`. Tests in `ion-core/test/computer-use.test.ts`.
- [x] **Rollout decisions (2 Dec 2026).** Support on for on-screen sessions only, under the guardrails above. Look-only mode (`look`) is the default and runs without asking: looking and navigating only, no clicks or keystrokes. Full control (`control`) stays off by default. First allowlist: Grok Bot, Notion, Figma, Messages. Every click and keystroke outside look-only mode is asked.
- [x] Allowlist enforced in on-screen sessions too: Ion's `PreToolUse` hook checks every `request_access` against the list and blocked apps, and refuses or asks every write by mode. Tested end to end in `computer-use.test.ts`.
- [ ] **Phase 1: on-screen hand-off, by hand.** In `look` mode, do a real task by "my controls" in each allowed app (for example "what's on my Figma canvas?", "read the latest Notion page"). Done when a click or typed key is refused every time, and an app not on the list (try Mail) is refused at `request_access`.
- [ ] Then the same with `ION_COMPUTER_USE=control` in one app: done when every click and keystroke is asked, and Messages' Send is asked with "acts as you".
- [ ] Check the hook's inputs against Claude Code's real tool calls (the names in `WRITE_ACTIONS` and the `request_access` app format); fix `requestedApps` if they differ. Until then, an unknown format is refused.
- [x] Say in the voice context which mode computer use is in (look-only, full control or off), so Ion says a click needs "my controls" and full control instead of starting a task that can't click. Still open: saying whether the permissions are ready, using `checkEnvironment`.
- [ ] Eval rule `computer_for_website`: flags computer use where Chrome or a connector would have done.
- [ ] **Phase 2: look only, in the background.** Only after a separate decision to let Ion run its own loop (API cost of about 1–2k tokens a screenshot). Screenshots of allowed apps only, no input events. Needs a new session kind with its own tests; the background refusal stays for every write.
- [ ] **Phase 3: guarded actions outside the screen session.** Separate decision. Needs the element under each click read from the Accessibility tree, the rules in the design note (no secrets, no links, no money), a test app with Send, Delete and Pay buttons, eval rule `computer_unasked_action`, and two weeks of use with no action you didn't approve.
- [ ] Before any phase that adds a new mode or app: update this page, the tests and [Safety](safety.md).

## Where it lives

- `ion-core/src/computer-use.ts`: the modes, the allowlist (`DEFAULT_ALLOWLIST`), blocked apps, `computerStep` (the verdict for one step), `onScreenPermissions` and `onScreenSettings` (the rules and hook for on-screen sessions), `hookDecision` and `checkEnvironment`.
- `ion-core/scripts/computer-use-hook.ts`: the `PreToolUse` hook on-screen sessions run.
- `ion-core/src/policy.ts`: workers' `computer-use` tools go through `computerStep` as background sessions, and lookups never get them.
- `ion-core/src/controls.ts`: "my controls" opens the session with the on-screen settings.
- `ion-core/scripts/permissions.ts`: the computer-use line in `./ion permissions`.
