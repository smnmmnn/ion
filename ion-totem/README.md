# Ion totem

An ear for Ion on an Android phone: the first body from the Venn + Ion paper. It speaks the same protocol as `ion-ear`, says hello as a `totem`, and plays through its own speaker.

- Tap the screen, or press volume down, to talk. Tap again to end; a tap while Ion speaks stops it.
- The ring is the light band: warm and breathing while it listens, blue circling while threads work, green sweeping when news waits, pink and steady when something needs you, off when there is nothing.
- Long-press to set the core's address and token.

The core must be reachable from the phone: on the Mac, `tailscale serve --bg --https=7811 7811`, then use `https://<mac>.<tailnet>.ts.net:7811` and the token from `~/.ion/token`.

Build: `gradle :app:assembleDebug` with the Android SDK, or take the APK from CI. Install with `adb install app/build/outputs/apk/debug/app-debug.apk`. It needs Android 12 or later.

Not yet: wake word, talking over Ion (the mic is muted while it speaks, as on the Mac without AirPods), UWB.
