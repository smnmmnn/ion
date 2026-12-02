# The docs review only opens guarded pull requests

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
After code lands on main, a workflow asks Claude whether docs/ still describes Ion correctly and lets it edit the docs. Once, a docs PR from this workflow tried to switch the talk shortcut back to the old one: it trusted older docs over the code. An automated writer can also undo doc changes that were made on purpose, or work from docs that are already outdated.

## Decision
The workflow never pushes to main and never merges. It commits only docs/ and README.md to a `docs/update-*` branch and opens a pull request, with these checks:
1. The talk shortcut written anywhere in docs/ or README.md must match the default `hotkey` in ion-ear's Config.swift. `check-talk-shortcut.sh` turns that default into the symbols the app shows, using the same rules as `GlobalHotkey` in Hotkey.swift (modifiers in the order ⌃⌥⇧⌘, then the key). It then flags any modifier symbols followed by the same key (like ⌥Space or ⌘⇧Space) that differ. Other shortcuts are left alone, and so is docs/adr/: decision records quote other shortcuts on purpose, this one included. If the check fails, no pull request is opened.
2. If main has moved on and changed the same doc pages since the reviewed commit, the edit is dropped as outdated; the next run reviews the newer code.
3. If the edit removes doc lines that the reviewed commits themselves added, the PR gets the `needs-careful-review` label and a warning at the top.
Every PR gets the `automation` and `documentation` labels and asks the repo owner for a review.

## Consequences
- If the display rules in `GlobalHotkey` change, `check-talk-shortcut.sh` must change with them, or the check passes wrong docs or rejects right ones.
- Loosening any of these checks brings back the failure that caused them: a bot quietly reverting correct docs.
- The script must run from the repo root, since it uses relative paths.

## Where
- `.github/workflows/docs.yml`: the "Review the docs" step
- `.github/scripts/check-talk-shortcut.sh`
- `ion-ear/Sources/IonEar/Hotkey.swift`: `GlobalHotkey`
