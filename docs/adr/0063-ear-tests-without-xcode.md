# The ear's tests also run with only the Command Line Tools

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The ear has Swift tests for logic that needs no AirPods or mic. With only Apple's Command Line Tools installed (no Xcode), `swift test` can't find Swift Testing: `Testing.framework` is there, but not on the default search path.

## Decision
`ion-ear/scripts/test.sh` runs `swift test`. When Swift Testing is in the Command Line Tools and the selected developer folder isn't Xcode's, it adds that framework folder to the compiler and linker search paths and the runtime path, and turns off cross-import overlays.

## Consequences
Running plain `swift test` works with Xcode but fails with only the Command Line Tools. Removing the extra flags would break the tests on such Macs.

## Where
- `ion-ear/scripts/test.sh`
