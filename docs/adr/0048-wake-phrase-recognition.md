# The wake phrase is heard on the Mac and biased toward "Ion"

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
In wake mode the mic is open all the time, so what it hears must not leave the Mac. "Ion" is a short, unusual word. Speech recognition often hears it as "Aion", "Zion" or "Dion", or stops early at "Hey I". But "hey, I think…" must not wake Ion.

## Decision
- `OnDeviceTranscriber` uses Apple's SpeechAnalyzer and DictationTranscriber on the device. Nothing is sent anywhere.
- It is biased toward "Ion" in two ways: contextual strings, which fix most mishearings, and a small custom language model trained on phrases like "hey Ion …" with custom pronunciations of "Ion".
- The default `wakePhrases` list also includes the common mishearings that are left.
- `wakePhrasesAtPause` holds phrases the recognizer often stops at, like "hey i". They count only if nothing follows for a moment.
- `onResult` is called on the main thread with the session number that `start` returned, so results from an old session can be ignored. Final results are settled; a volatile result replaces the previous volatile one.

## Consequences
Sending wake audio to a server would break the privacy promise of wake mode. Dropping the bias or the mishearing list makes Ion miss most wake phrases. Treating the pause phrases like normal wake phrases makes Ion wake whenever someone says "hey, I…".

## Where
- `ion-ear/Sources/IonEar/OnDeviceSpeech.swift`: `OnDeviceTranscriber`, `OnDeviceTranscriber.buildLanguageModel`, `OnDeviceTranscriber.onResult`
- `ion-ear/Sources/IonEar/Config.swift`: `Config.wakePhrases`, `Config.wakePhrasesAtPause`
