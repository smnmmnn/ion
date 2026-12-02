# Voice settings persist, and voice names are checked when loaded

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The user changes the voice and autonomy level by voice, and those changes must last. The Realtime API only rejects a wrong voice name when a session starts, which shows up as a broken conversation, not a clear error.

## Decision
- Settings changed by voice are saved in `~/.ion/settings.json`. Values from `.env` are only the starting point; saved settings win.
- Voice names are checked against `VOICES` when `.env` and the saved file are read. `parseVoice` returns undefined for an unknown name, so the caller falls back to a known voice and logs why.

## Consequences
- Passing an unchecked name through makes the next session fail.
- Letting `.env` override saved settings would undo what the user asked for by voice.

## Where
- `ion-core/src/settings.ts`: `VOICES`, `parseVoice`, `SettingsStore`
