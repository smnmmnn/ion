#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${ION_HOME:-$HOME/.ion}/bin/ion-ax"
SUM="$(cat "$HERE"/*.swift "$HERE/Info.plist" | shasum -a 256 | cut -d' ' -f1)"
[ -x "$OUT" ] && [ "$(cat "$OUT.sha256" 2>/dev/null)" = "$SUM" ] && exit 0
mkdir -p "$(dirname "$OUT")"
swiftc -O -o "$OUT" "$HERE"/*.swift -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$HERE/Info.plist"
IDENTITY="-"
security find-certificate -c "Ion Local Signing" >/dev/null 2>&1 && IDENTITY="Ion Local Signing"
codesign --force --sign "$IDENTITY" --identifier dev.ion.ax "$OUT"
echo "$SUM" > "$OUT.sha256"
echo "ion-ax: built and signed ($IDENTITY) at $OUT"
