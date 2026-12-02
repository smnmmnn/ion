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
  "coreURL": "http://127.0.0.1:7811",
  "recordAudio": false,
  "logWakeTranscripts": false,
  "notch": true,
  "hotkey": "control+space"
}
```

## Listening

- `"listenMode": "wake"` keeps the mic open, listening for the wake phrase. The AirPods are then on a call the whole time they're in.
- `"listenMode": "press"` keeps the mic closed until you press the stem. The AirPods stay in their better-sounding, lower-drain mode until you start talking.
- `windowSeconds`: how long the conversation stays open after the last thing said.
- `headsetMatch`: the name of the headset to look for. `takeOverDefaults` makes it the Mac's input and output.
- `coreURL`: where ion-core runs.
- Clearing your throat, a cough or a sigh during a conversation shouldn't get a reply: Ion is told to stay silent on sounds that aren't words. It still hears them, so now and then one may slip through.

## The wake phrase

- `wakePhrases`: what wakes Ion, comma-separated. Misheard versions like "hey ian" are on purpose.
- `wakePhrasesAtPause`: phrases the recognizer often stops at, like "Hey I" for "Hey Ion". They wake Ion if you pause after them.
- The recognizer often hears "Hey Ion" as "Hey I am". That wakes Ion too, but only when you start speaking with it (first words, or after a short silence), so "hey, I am…" mid-sentence doesn't.
- `wakeLocale`: the language of the wake recognizer.
- Recognition is Apple's SpeechAnalyzer, on device, biased toward "Ion" with hint words and a small custom language model. The model is built once into `~/.ion/wake-model`. The speech model downloads on first use; until it's ready, use the stem or the talk shortcut.
- On 24 synthetic clips in three macOS voices, it woke on 11 of 12 wake phrases and ignored all 9 near misses. On a later set of 10 (one voice), it got all 10 right.
- `.build/debug/IonEar --wake-test <folder>` plays your own `.wav` clips through the detector. Name clips that shouldn't wake Ion `neg_*`.
- `logWakeTranscripts` writes the last few words the wake recognizer heard to `~/.ion/ear.log`, to help you tune `wakePhrases`. It's off by default because it logs what people near you say.

## Stem press and talk shortcut

**Stem press:** opens or closes the conversation, and stops Ion if it's talking.
- The press reaches the Mac in one of two ways. With the mic off, or recording in high quality (48 kHz), it's a play/pause media key. With the mic open in the AirPods' call mode (16 or 24 kHz, see `mic: started at …` in `ear.log`), it's the mute gesture. Ion listens for both and never actually mutes.
- Each press is logged with its path: `stem: play/pause`, `stem: mute`, `stem: unmute`. If a press does nothing and no `stem:` line appears, the Mac didn't deliver it; `stem: could not register…` says the mute gesture is unavailable. Use the talk shortcut meanwhile.

**Talk shortcut** (`hotkey`, default ⌃Space) does the same from any app. It also works without AirPods: Ion then uses the Mac's own mic and speakers, takes turns instead of letting you talk over it (press the shortcut to cut it off), and closes the mic when the conversation ends.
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

## The task window

"Show Tasks…" in the menu-bar menu opens a window listing Ion's tasks. Tasks waiting for you come first, then running ones, then the ones that finished in the last week. Each shows its project and when it last changed. Select one to see what it was asked and what came back. Double-click a task, or press Return or ⌘O, to open its Claude Code session in Terminal, the same as asking Ion to show it. ⌘F filters the list. The window updates every 2 seconds while it's open. The design and what comes next are in [the task window design](design/task-overview.md).

`.build/debug/IonEar --tasks-demo` opens the window with made-up tasks, and `--tasks-demo --live` opens it with ion-core's tasks. `--tasks-snapshot out.png` saves the window as a PNG and quits.

## Recording

`"recordAudio": true` also saves each conversation's audio, your side and Ion's, as WAV files next to its session log. It's off by default because it records the people around you too.

