# The app icon is drawn in code, and Ion shows in the Dock only while the Tasks window is open

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
Ion is a menu-bar app, so it normally has no Dock icon and no place in Cmd-Tab. It still needs an icon for Finder, Spotlight and System Settings. And the Tasks window is a normal window that can end up behind others, where a menu-bar app can't be found with Cmd-Tab.

## Decision
- `scripts/make-icon.swift` draws the icon with AppKit and writes `Resources/AppIcon.icns` (with `iconutil`) and a 1024 px PNG. It needs nothing beyond a Mac. `bundle.sh` copies the `.icns` into the app, and `Info.plist` names it.
- The design follows Apple's macOS icon grid: an 824 pt rounded square centred in 1024, corner radius about 185, with a soft drop shadow. On it, a waveform of seven rounded bars, tallest in the middle, in the blue of the notch's "Ion speaking" state (deep 0.13/0.24/0.96 at the edges to icy 0.80/0.90/1.0 in the middle), so it matches the menu-bar icon.
- While the Tasks window is open, Ion switches to a regular app (`setActivationPolicy(.regular)`), so it shows in the Dock and Cmd-Tab. Closing the window switches it back to an accessory app.

## Consequences
- Changing the icon means changing the script and running it again, not editing the image by hand.
- Leaving Ion a regular app all the time would put a Dock icon up for an app that mostly lives in the menu bar.

## Where
- `ion-ear/scripts/make-icon.swift`
- `ion-ear/scripts/bundle.sh`, `ion-ear/Resources/Info.plist` (`CFBundleIconFile`)
- `ion-ear/Sources/IonEar/TaskOverview.swift`: `TaskOverviewWindow.show`, `windowWillClose`
