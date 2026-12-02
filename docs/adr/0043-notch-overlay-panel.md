# The notch overlay is a click-through panel that polls the pointer

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion shows what it is doing in the MacBook notch. The overlay sits over the menu bar, so it must not steal clicks from it, and it must show on every Space and over full-screen apps. macOS has no API that gives the notch's size directly. Hover detection must not need extra permissions.

## Decision
- `NotchOverlay` is a borderless, non-activating panel above the menu bar, on every Space and over full-screen apps. It ignores the mouse except while hovered.
- The notch's width is the gap between `auxiliaryTopLeftArea` and `auxiliaryTopRightArea`, the menu-bar areas on either side of the camera. On a Mac without a notch, it shows a pill of the same shape in the menu bar.
- `trackHover` polls the pointer 12 times a second instead of using event monitors: no permissions, and cheap. It opens only after a short dwell, so passing through on the way to a menu doesn't pop it open. Once open, it stays open while the pointer is anywhere over the wider card.
- `ClickThroughHostingView` accepts the first mouse click, because Ion never becomes the active app.

## Consequences
Leaving the panel taking mouse events would block clicks on the menu bar. Event monitors would need Accessibility permission. Without the dwell, the card would flash open whenever you move to a menu. Without `acceptsFirstMouse`, the first click on the notch would do nothing.

## Where
- `ion-ear/Sources/IonEar/Notch.swift`: `NotchOverlay`, `NotchOverlay.layout`, `NotchOverlay.trackHover`, `ClickThroughHostingView`
