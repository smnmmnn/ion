# The phone page plays no chime

Status: Accepted. 2026-12-04. Supersedes the chime point of ADR 0068.

## Context
The phone page played a short chime before an update, through a Web Audio context unlocked on every tap, so the first tap was usually Talk. After that change reached the iPhone (4 Dec), Talk connected and the microphone indicator came on, but Ion heard nothing and said nothing: no transcript reached the Mac, and the page reported no error. Typed messages still worked. WebKit has a known bug where an audio context used alongside a WebRTC call leaves its input and output silent ([WebKit bug 239996](https://bugs.webkit.org/show_bug.cgi?id=239996)). The page before the chime had no audio context, and voice worked.

## Decision
The phone page plays no chime and never opens an audio context. An update the user isn't hearing shows in the conversation, and Ion's voice is the only sound in a call.

## Consequences
- On the phone, an update has no sound before it. When talking, Ion's words are the signal. When the page is open but quiet, the update only shows on screen, and a notification covers the time the page isn't open.
- A chime could come back as a plain audio element (no audio context), but only after it's been tried on an iPhone during a call.

## Where
- `ion-core/phone/app.js`: `onCoreMessage`, `Live.start`
- `ion-core/test/phone-turns.test.ts`: the test that no phone script uses `AudioContext`
