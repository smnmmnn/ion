# The ear (ion-ear)

ion-ear is the menu-bar app that listens and speaks. It reads its settings from `~/.ion/ear.json`. All keys are optional; these are the defaults:

```json
{
  "listenMode": "wake",
  "wakePhrases": "hey ion,hi ion,okay ion,hey ian,hey eon",
  "windowSeconds": 10,
  "headsetMatch": "AirPods",
  "takeOverDefaults": true,
  "wakePhrasesAtPause": "hey i,hi i,hey eye",
  "wakeLocale": "en-US",
  "wakeEngine": "auto",
  "coreURL": "http://127.0.0.1:7811",
  "recordAudio": false,
  "logWakeTranscripts": false,
  "liveIdleSeconds": 60,
  "notch": true,
  "hotkey": "option+space",
  "dictateWords": "dictate",
  "dictateSilenceSeconds": 2.5
}
```

## Listening

- `"listenMode": "wake"` keeps the mic open, listening for the wake phrase. The AirPods are then on a call the whole time they're in.
- `"listenMode": "press"` keeps the mic closed until you press the stem. The AirPods stay in their better-sounding, lower-drain mode until you start talking.
- `windowSeconds`: how long the conversation stays open after the last thing said.
- `headsetMatch`: the name of the headset to look for. `takeOverDefaults` makes it the Mac's input and output.
- `coreURL`: where ion-core runs.

## The wake phrase

- `wakePhrases`: what wakes Ion, comma-separated. Misheard versions like "hey ian" are on purpose.
- `wakePhrasesAtPause`: phrases the recognizer often stops at, like "Hey I" for "Hey Ion". They wake Ion if you pause after them. The older recognizer also wakes when an utterance starts with one. SpeechAnalyzer hears "Ion" well enough to skip that rule, which used to wake on "Hey, I think…".
- `wakeLocale`: the language of the wake recognizer.
- `wakeEngine`:
  - `auto` (default) uses Apple's SpeechAnalyzer on macOS 26 and later, biased toward "Ion" with hint words and a small custom language model. The model is built once into `~/.ion/wake-model`, and the speech model downloads on first use. Until then, and on older macOS, it uses SFSpeechRecognizer.
  - `legacy` always uses SFSpeechRecognizer. `analyzer` asks for SpeechAnalyzer.
- On 24 synthetic clips in three macOS voices, SpeechAnalyzer woke on 11 of 12 wake phrases, started 3 of 3 dictations, and ignored all 9 near misses.
- `.build/debug/IonEar --wake-test <folder>` plays your own `.wav` clips through the detector. Name clips that shouldn't wake Ion `neg_*`, and dictations `dictate_*`.
- `logWakeTranscripts` writes the last few words the wake recognizer heard to `~/.ion/ear.log`, to help you tune `wakePhrases`. It's off by default because it logs what people near you say.

## Stem press and talk shortcut

**Stem press:** opens or closes the conversation, and stops Ion if it's talking.

**Talk shortcut** (`hotkey`, default ⌥Space) does the same from any app. It also works without AirPods: Ion then uses the Mac's own mic and speakers, takes turns instead of letting you talk over it (press the shortcut to cut it off), and closes the mic when the conversation ends.
- Write it like `"ctrl+shift+i"` or `"cmd+f5"`. `"off"` turns it off.
- It needs no Accessibility permission. It fails (see `ear.log`) if another app already uses the same keys. Wispr Flow's Fn key is left alone.

## Head gestures

Nod to say yes and shake to say no when Ion asks you something. macOS asks for motion access the first time.

## The notch

`notch` (default on). While a conversation is open, the notch grows down at its own width, and a ribbon of fine lines moves inside it.
- Silver is you: the ribbon swells with your voice.
- Blue is Ion: a slow twist while it works (waiting for the reply or running a tool), then the ribbon follows its voice.
- With nobody talking, it rests in a gentle swell. When idle, it's hidden and the notch looks normal.

Hover over it to see the state, the last thing said, and the shortcut. Click it to talk. On Macs without a notch it's a pill at the top of the screen. It sits above all windows, on every Space and over full-screen apps, and only takes the mouse while you hover.

`.build/debug/IonEar --notch-demo` (after `swift build`) runs the overlay alone, cycling through the states with made-up audio, for working on the design.

## GPT-Live sessions

GPT-Live bills for every second a session is open. So ion-ear ends the session `liveIdleSeconds` after the conversation closes. The next conversation starts a fresh one: it takes about a second to connect, and the model no longer remembers the earlier conversation. Realtime sessions stay open while the AirPods are in.

## Recording

`"recordAudio": true` also saves each conversation's audio, your side and Ion's, as WAV files next to its session log. It's off by default because it records the people around you too.

## Dictation

`dictateWords` and `dictateSilenceSeconds` are explained in [Dictation](dictation.md).
