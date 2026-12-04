# Status

Ion is in Phase 0: it works on one Mac, with you nearby.

## Tested

- The live voice loop with AirPods Pro: workers, spoken questions, and nods.
- The unit tests in `ion-core` (`npm test`), including the improvement loop against a throwaway git repo, the auto-restart rules, and the self-review.
- Replaying the first session as an eval.

## Not yet tested on hardware

- The newer ear behaviour: ending the conversation, switching voices, recording, the timing events, and ignoring the stem event when the AirPods connect.
- The stem press while the mic is open in call mode (24 kHz), which arrives as the AirPods mute gesture. From 2 December presses in that mode stopped arriving; the ear now logs every stem event with its path and registers for the gesture again each time the mic starts, but a press on real AirPods hasn't confirmed the fix yet.
- How far you have to nod or shake. The thresholds still need tuning.
- The improvement loop end to end, with a real worker build and a live voice session. So far it's only tested with a fake worker.
- `./ion` beyond its first run: restarting the agent that's already running, launchd bringing ion-core back after a crash, and starting it at login after a reboot. The first run is tested: it stopped an ion-core running in a terminal, started the `dev.ion.core` agent, rebuilt and relaunched the ear, and the ear connected.
- The ear on Swift 6 with SpeechAnalyzer only (no SFSpeechRecognizer fallback): it builds without warnings and the wake test passes on 10 synthetic clips, but a live conversation hasn't been run on it yet.

## Known limits

- Bluetooth range, and the laptop must stay awake.
- Without the local signing certificate (`ion-ear/scripts/make-signing-cert.sh`), the app is signed ad hoc and macOS forgets its permissions after each rebuild.
- Taking over "now playing" for stem presses can clash with music apps.
- The wake phrase uses Apple's general speech recognizer, biased toward "Ion", so it can still miss. In live use it often hears "Hey Ion" as "Hey I am"; that now wakes Ion at the start of an utterance, but this hasn't been tried on the AirPods yet. Starting a sentence with "Hey, I am…" will wake it by mistake. Tune `wakePhrases` from what `ear.log` shows it heard.

## Next

- **Phase 1:** keep running with the lid closed, and start the ear at login. ion-core already starts at login once you've run `./ion`; until the ear does too, run `./ion` or add Ion.app to your Login Items.
- **Parked:** "listen in" on a meeting as it happens. It was built once and taken out; see [listening in](listen-in.md) for why and what would bring it back.
- **Phase 2:** an iPhone app for the audio (AirPods → iPhone → WebRTC), with ion-core as its server. ion-ear's audio and session code is meant to move to iOS.
