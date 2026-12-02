# Ion's transcript is also taken from response.done

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The Realtime API sends the transcript of Ion's reply in `response.output_audio_transcript.done`. But a reply that is interrupted often never gets that event, so what Ion said would be missing from the log and the notch.

## Decision
`RealtimeClient.handle` also reads the message items in `response.done` and reports their text. `reportedItems` remembers which items already had their transcript reported, so a reply is not reported twice.

## Consequences
Dropping the `response.done` path loses the transcript of interrupted replies. Dropping `reportedItems` reports normal replies twice.

## Where
- `ion-ear/Sources/IonEar/RealtimeClient.swift`: `RealtimeClient.handle`, `RealtimeClient.reportedItems`
