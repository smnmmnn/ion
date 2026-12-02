#!/usr/bin/env bash
# Checks that every talk shortcut written in the docs (like "⌃Space") matches the default
# in ion-ear/Sources/IonEar/Config.swift (like "control+space"). Run from the repo root.
# Exits 1 and lists the wrong lines if any page names a different shortcut.
set -euo pipefail

config=ion-ear/Sources/IonEar/Config.swift
spec=$(sed -n 's/.*static let hotkey = .*?? *"\([^"]*\)".*/\1/p' "$config" | head -1)
if [ -z "$spec" ]; then
  echo "Couldn't find the default hotkey in $config." >&2
  exit 1
fi

# Same display rules as GlobalHotkey in Hotkey.swift: modifiers in the order ⌃⌥⇧⌘, then the key.
mods="" key=""
IFS='+' read -ra parts <<< "$(echo "$spec" | tr '[:upper:]' '[:lower:]' | tr -d ' ')"
for p in "${parts[@]}"; do
  case "$p" in
    ctrl|control) mods+="⌃" ;;
    opt|option|alt) mods+="⌥" ;;
    shift) mods+="⇧" ;;
    cmd|command) mods+="⌘" ;;
    *) if [ ${#p} -eq 1 ]; then key=$(echo "$p" | tr '[:lower:]' '[:upper:]'); else key="$(echo "${p:0:1}" | tr '[:lower:]' '[:upper:]')${p:1}"; fi ;;
  esac
done
display=""
for m in ⌃ ⌥ ⇧ ⌘; do
  case "$mods" in *"$m"*) display+="$m" ;; esac
done
display+="$key"
echo "Default talk shortcut in code: $spec ($display)"

# Any modifier symbols followed by the same key name, e.g. ⌥Space or ⌘⇧Space.
wrong=$(grep -rnoE "[⌃⌥⇧⌘]+${key}\b" docs README.md | grep -vF ":${display}" || true)
if [ -n "$wrong" ]; then
  echo "These docs name a different talk shortcut than the code's default ($display):"
  echo "$wrong"
  exit 1
fi
echo "Docs agree on $display."
