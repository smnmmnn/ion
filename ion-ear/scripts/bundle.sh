#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
swift build -c release
APP=build/Ion.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/IonEar "$APP/Contents/MacOS/IonEar"
cp Resources/Info.plist "$APP/Contents/Info.plist"
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
IDENTITY="${ION_SIGN_IDENTITY:-}"
if [ -z "$IDENTITY" ] && security find-certificate -c "Ion Local Signing" >/dev/null 2>&1; then
  IDENTITY="Ion Local Signing"
fi
if [ -z "$IDENTITY" ]; then
  echo "Signing ad-hoc: macOS will forget Ion's permissions on the next rebuild. Run scripts/make-signing-cert.sh once to fix that."
fi
codesign --force --sign "${IDENTITY:--}" --identifier dev.ion.ear "$APP"
echo "Built $APP. Start it with: open $APP"
