#!/usr/bin/env bash
set -euo pipefail

config=ion-ear/Sources/IonEar/Config.swift
spec=$(sed -n 's/.*static let hotkey = .*?? *"\([^"]*\)".*/\1/p' "$config" | head -1)
if [ -z "$spec" ]; then
  echo "Couldn't find the default hotkey in $config." >&2
  exit 1
fi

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

wrong=$(grep -rnoE --exclude-dir=adr "[⌃⌥⇧⌘]+${key}\b" docs README.md | grep -vF ":${display}" || true)
if [ -n "$wrong" ]; then
  echo "These docs name a different talk shortcut than the code's default ($display):"
  echo "$wrong"
  exit 1
fi
echo "Docs agree on $display."
