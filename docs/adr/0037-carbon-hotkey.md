# The talk shortcut uses a Carbon hot key

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The talk shortcut (default control+space) must work from any app. The newer ways to watch keys system-wide, like global NSEvent monitors, need Accessibility permission.

## Decision
`GlobalHotkey` registers a Carbon hot key with `RegisterEventHotKey`. It works from any app and needs no permission. The shortcut is written like "control+space", "ctrl+shift+i" or "cmd+f5".

## Consequences
Swapping it for an event monitor would add a permission prompt and break the shortcut until it is granted.

## Where
- `ion-ear/Sources/IonEar/Hotkey.swift`: `GlobalHotkey`, `GlobalHotkey.register`
