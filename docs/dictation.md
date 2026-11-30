# Dictation

Say **"Dictate"** and then what you want typed. When you stop talking, Ion types a cleaned-up version into the text field you're in.

You say: "Dictate. Hi Mia, um, thanks for the deck, I'll be there at three, no wait, four."
Ion types: "Hi Mia, thanks for the deck. I'll be there at four."

## Starting

- "Dictate" as the first word after a pause starts it straight away, without opening a conversation. This needs the wake recognizer, so it works in `"wake"` mode.
- In a conversation, or in `"press"` mode, "hey Ion, dictate …" works too. Ion calls `dictate`, the conversation closes, and dictation takes over.
- Either way, the words you said right after "dictate" are kept.
- The menu bar's **Dictate** item starts one by hand.
- A bottle sound means go ahead.
- `dictateWords` sets the words that start a dictation, comma-separated. `""` turns spoken "dictate" off; the `dictate` tool still works.

## Ending

- `dictateSilenceSeconds` (default 2.5 s) of quiet after you've spoken, a stem press, the talk shortcut, or a click on the notch.
- It stops at 4 minutes. If you say nothing, it gives up after a few seconds.
- While you dictate, the notch shows the ribbon in silver and your words as you say them.

## Cleanup

ion-core sends the audio to OpenAI speech-to-text (`ION_TRANSCRIBE_MODEL`). Then a small model (`ION_DICTATE_MODEL`) tidies it:
- removes filler words, stutters, and the word "dictate" itself
- applies your corrections ("no wait…", "scratch that")
- fixes punctuation, and turns "new line" and "new paragraph" into line breaks
- spells names the way `~/.ion/memory.md` does

It never answers or rewrites what you said. If its answer is much longer, drops half the text, or takes longer than `ION_DICTATE_TIMEOUT_MS`, simple rules clean the text instead. `ION_DICTATE_MODEL=off` always uses the rules.

In testing, text appeared 1.3–2.2 s after you stopped speaking. gpt-4o-transcribe was faster but sometimes dropped whole sentences.

## Typing it in

Ion puts the text on the clipboard, presses ⌘V, then puts your clipboard back. It marks the text as temporary, so clipboard managers skip it.

Pasting needs Accessibility permission for Ion (System Settings → Privacy & Security → Accessibility, called Device Control and Data Access on newer macOS). If the switch is on but Ion still only copies, the permission belongs to an older build: remove Ion there with −, then allow it again. `ear.log` says at startup whether pasting is allowed. The signing certificate from [setup](setup.md) stops this from happening after rebuilds. macOS asks on the first dictation. Until you allow it, the text stays on the clipboard for you to paste. The menu also has **Copy last dictation**.

## Privacy

The logs record how long each dictation was and how many characters were typed, not the text. If ion-core can't be reached, the audio is kept in `~/.ion/dictation-failed.wav`.
