# Ear settings are read once, from ear.json and then environment variables

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The ear's settings are used from many threads: the main thread, audio callbacks and log writes. They also need to be easy to set both in a file and for a single run from the shell.

## Decision
`Config` reads `~/.ion/ear.json` (every key is optional). An environment variable with the same meaning wins over the file. Each setting is a `static let`, so it is read once and never changes. Because nothing changes after the first read, any thread may use them, and the parsed file is marked `nonisolated(unsafe)`.

JSON booleans come out of `JSONSerialization` as `NSNumber`. Turning one into a string with `"\(true)"` gives `"1"`, not `"true"`. So `Config.value` checks for a real CFBoolean first and spells it out as `"true"` or `"false"`.

## Consequences
Changing a setting needs a restart of the ear. Making any setting writable at run time would break the reason `nonisolated(unsafe)` is safe here. Removing the boolean check would turn `true` into `"1"`; `flag` still accepts that, but any setting read as a plain string would get the wrong value.

## Where
- `ion-ear/Sources/IonEar/Config.swift`: `Config`, `Config.file`, `Config.value`
