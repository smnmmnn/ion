#!/bin/bash
# Builds ion-ear and wraps it in a minimal .app so macOS can grant it mic, speech and motion permissions.
set -euo pipefail
cd "$(dirname "$0")/.."
swift build -c release
APP=build/Ion.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp .build/release/IonEar "$APP/Contents/MacOS/IonEar"
cp Resources/Info.plist "$APP/Contents/Info.plist"
# Ad-hoc signature by default. Set ION_SIGN_IDENTITY to a real identity to keep permissions across rebuilds.
codesign --force --sign "${ION_SIGN_IDENTITY:--}" --identifier dev.ion.ear "$APP"
echo "Built $APP. Start it with: open $APP"
