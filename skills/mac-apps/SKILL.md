---
name: mac-apps
description: Use the apps installed on the user's Mac (the Claude app, Notes, Calendar, Mail, Messages, Music, Finder and the like) instead of a browser. Use when a task names a desktop app, or when an installed app does the job better than a website.
---

# Using the user's Mac apps

The user wants tasks to use the apps on their Mac, not always the browser. Before reaching for Chrome, check whether an installed app can do the job.

## Find the app

- Is it installed? `mdfind "kMDItemContentType == com.apple.application-bundle" | grep -i <name>` or `ls /Applications`.
- Does it have a command-line tool or URL scheme? Many do (`code`, `claude`, `open "x-apple.systempreferences:…"`). Prefer that over clicking.
- Is it scriptable? `sdef /Applications/<App>.app` prints its AppleScript dictionary. If that prints nothing, the app isn't scriptable.

## Use it, in this order

1. **Its own CLI or data.** Fastest and most reliable. For example `claude -p "…"` asks Claude from the terminal; the Claude desktop app itself isn't scriptable, so open it with `open -a Claude` when the user wants to see it there.
2. **AppleScript or JavaScript for Automation** through `osascript`, for scriptable apps:
   `osascript -e 'tell application "Notes" to get name of every note of folder "Notes"'`
3. **The user's Shortcuts:** `shortcuts list`, then `shortcuts run "<name>"`.
4. **Just open it** for the user to look at: `open -a "<App>"`, or `open -a "<App>" <file>`.
5. **Clicking through the interface** (System Events UI scripting) only as a last resort. It needs Accessibility permission for the terminal, breaks easily and moves things on the user's screen while they may be using it. If it fails with an accessibility error, stop and say the user needs to allow it in System Settings, Privacy & Security, Accessibility.

If there is a computer-use tool available (mcp__computer-use__*), you may use it instead of step 5, following its own rules.

## Notes: reading as well as writing

Read notes through AppleScript, the same way you create them. Never open the Notes database files (NoteStore.sqlite in ~/Library/Group Containers): Notes keeps them locked while it runs, and macOS blocks them anyway.

- Find notes by title: `osascript -e 'tell application "Notes" to get name of every note whose name contains "Groceries"'`
- Read one as plain text: `osascript -e 'tell application "Notes" to get plaintext of first note whose name is "Groceries"'` (`body` gives the HTML instead).
- Recent notes: `osascript -e 'tell application "Notes" to get name of notes 1 thru 5'` (newest first).
- Search contents: `osascript -e 'tell application "Notes" to get name of every note whose plaintext contains "wifi password"'`

A locked note returns no text; say it is locked rather than trying to unlock it. If osascript says it isn't allowed to control Notes, stop and say the user needs to allow it in System Settings, Privacy & Security, Automation, or run `./ion permissions` in the Ion folder to be asked again.

## Be careful

- Reading is fine. Anything that acts as the user (sending a message or email, posting, accepting an invite, buying, deleting) must be named plainly in the step so the user can say yes or no, e.g. `osascript … # sends an iMessage to Anna`. Never hide a send inside a longer script.
- Don't quit, close or rearrange apps and windows the user has open, unless the task is about that.
- Never type passwords or codes. If an app needs a sign-in, stop and say so.
- If an app can't do it, say so and fall back to the browser (Claude in Chrome) or a connector.
