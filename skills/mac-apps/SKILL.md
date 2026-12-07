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
5. **Clicking through the interface** (System Events UI scripting) only as a last resort. It needs Accessibility permission (see "Before reading what's on screen" below), breaks easily and moves things on the user's screen while they may be using it.

For one action inside an app (a new chat, a new document, a search), look for the menu item or keyboard shortcut first and use it: list the menu with `osascript -e 'tell application "System Events" to get name of every menu item of menu 1 of menu bar item "File" of menu bar 1 of process "<App>"'`, then press the shortcut with `keystroke`. Don't read the app's bundle (`app.asar`, its resources or code) to look for hidden routes or deep links. If two or three tries don't work, stop and say what it would take; on 2 Dec a task spent minutes digging through an app's files to open a new chat.

## Apps that are already open

When the task is about something the user has open ("the email I have open", "my front window", "the doc in Pages"), start from what is running instead of opening anything new:

- Which apps are open: `osascript -e 'tell application "System Events" to get name of every application process whose background only is false'`
- Which one is in front, and its windows: `osascript -e 'tell application "System Events" to get {name, name of every window} of first application process whose frontmost is true'`
- What's in a scriptable app's open window, through its own dictionary, for example the selected email: `osascript -e 'tell application "Mail" to get {subject, sender, content} of item 1 of (get selection)'`, the front Safari page: `osascript -e 'tell application "Safari" to get {name, URL} of current tab of front window'`, or the open document in Pages, Numbers, Keynote, TextEdit or Preview: `get name of front document` (and `path of front document` where it has one; read the file itself when you can).
- An app that isn't scriptable: read its window's text with Accessibility, `osascript -e 'tell application "System Events" to get value of every static text of entire contents of front window of process "<App>"'` (needs Accessibility, see below; trim it, it can be long). A screenshot is the fallback: `screencapture -x /tmp/ion-screen.png`, then read the image (needs Screen Recording).
- Act in the open app through its dictionary or its menu items, as above. Don't bring it to the front, quit it, or close the user's windows unless that is the task: they may be using the Mac.

For Grok Bot chats, use the grok-bot skill: it reads them without clicking.

Computer use (mcp__computer-use__*) is never available in background tasks: Ion refuses it there. If a task truly needs an app that only clicking can reach, say the user can open the task with "my controls" to do it on screen. There it works only in allowed apps (at first Grok Bot, Notion, Figma, Messages) and, by default, only looks: clicks and typing need full control, and then each one is asked.

## Installing apps and getting through installers

Most installs need no clicking at all. Do them from the shell, in this order:

1. **Homebrew**, if it has the app: `brew search --cask <name>`, then `brew install --cask <name>`.
2. **A disk image (`.dmg`) with an app to drag into Applications:** `hdiutil attach -nobrowse -readonly <file>.dmg` prints the mount point; copy the app with `ditto "/Volumes/<Vol>/<App>.app" "/Applications/<App>.app"`, then `hdiutil detach "/Volumes/<Vol>"`. Remove the quarantine flag only for an app the user asked for from its official site: `xattr -dr com.apple.quarantine "/Applications/<App>.app"`.
3. **A zip:** `ditto -x -k <file>.zip <folder>`, then copy the app as above.
4. **A package (`.pkg`):** check it first with `pkgutil --check-signature <file>.pkg`. Installing it needs an administrator password (`sudo installer -pkg <file>.pkg -target /`), which a task must never type. Stop, open it for the user with `open <file>.pkg`, and say the installer is waiting for them.
5. **An installer app that only works by clicking** (a setup wizard in its own window): background tasks can't click. Say the user can open the task with "my controls"; there it needs full control on and the installer app on the computer-use allowlist, and every click is asked.

After installing, check it's there (`ls /Applications | grep -i <name>` or `mdfind`) and say the version. Name the install plainly in the step so the user can say yes or no. Only install what the user asked for, from the maker's own site or Homebrew; never run a downloaded install script you haven't read.

## Before reading what's on screen

Reading an app's window needs Screen Recording, and clicking through it needs Accessibility. `./ion permissions` asks for both at setup. Check before you rely on them, so the task doesn't hang on a macOS question nobody is there to answer:

- Screen Recording: `osascript -l JavaScript -e 'ObjC.import("CoreGraphics"); $.CGPreflightScreenCaptureAccess()'` prints `true` when allowed. Without it, `screencapture` silently returns only the wallpaper, so don't trust a screenshot that shows no windows.
- Accessibility: `osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'` fails with "not allowed assistive access" (-1719) when missing.

If either is missing, stop and say which one: the user can allow `node` in System Settings, Privacy & Security, Screen Recording or Accessibility, or run `./ion permissions` in the Ion folder to be asked again. Prefer the app's own data (steps 1 to 3 above) over reading pixels whenever it can answer the question.

Reading an app's own data files (Messages history in `~/Library/Messages/chat.db`, Safari, Mail's store) needs Full Disk Access. When a read fails with "operation not permitted", stop and say: Full Disk Access for `node` is missing; the user can run `./ion permissions` in the Ion folder, which opens the right page in System Settings, then restart Ion. Don't call it access "for Ion": the switch to turn on is `node`.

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
