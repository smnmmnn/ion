#!/bin/bash
# Builds ion-ear and wraps it in a minimal .app so macOS can grant it mic, speech and motion permissions.
set -euo pipefail
cd "$(dirname "$0")/.."
swift build -c release
APP=build/Ion.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/IonEar "$APP/Contents/MacOS/IonEar"
cp Resources/Info.plist "$APP/Contents/Info.plist"
# The icon Finder, the Dock, Cmd-Tab and System Settings show. Redraw it with scripts/make-icon.swift.
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
# macOS ties permissions to the signature. An ad-hoc one changes with every build, so permissions
# (Device Control for pasting, the mic) would reset each time. Sign with ION_SIGN_IDENTITY if set,
# else "Ion Local Signing" from scripts/make-signing-cert.sh if it exists, else ad-hoc.
IDENTITY="${ION_SIGN_IDENTITY:-}"
if [ -z "$IDENTITY" ] && security find-certificate -c "Ion Local Signing" >/dev/null 2>&1; then
  IDENTITY="Ion Local Signing"
fi
if [ -z "$IDENTITY" ]; then
  echo "Signing ad-hoc: macOS will forget Ion's permissions on the next rebuild. Run scripts/make-signing-cert.sh once to fix that."
fi
codesign --force --sign "${IDENTITY:--}" --identifier dev.ion.ear "$APP"
echo "Built $APP. Start it with: open $APP"
