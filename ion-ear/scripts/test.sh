#!/bin/bash
# Runs the ear's Swift tests (logic that needs no AirPods or microphone).
# With only the Command Line Tools installed, Swift Testing isn't on the default search path.
set -euo pipefail
cd "$(dirname "$0")/.."
F=/Library/Developer/CommandLineTools/Library/Developer/Frameworks
if [ -d "$F/Testing.framework" ] && ! xcode-select -p | grep -q Xcode.app; then
  exec swift test -Xswiftc "-F$F" -Xswiftc -Xfrontend -Xswiftc -disable-cross-import-overlays \
    -Xlinker "-F$F" -Xlinker -rpath -Xlinker "$F" "$@"
fi
exec swift test "$@"
