#!/bin/bash
# Turns Ion session recordings into a readable transcript: who said what, tool calls and
# results, task and decision events, failed replies. Times are UTC, as recorded.
#
#   transcript.sh                     # conversations since the last review (~/.ion/last-review)
#   transcript.sh <session.jsonl> ... # those files
set -euo pipefail
ION_HOME="${ION_HOME:-$HOME/.ion}"
if [ $# -eq 0 ]; then
  if [ -f "$ION_HOME/last-review" ]; then
    set -- $(find "$ION_HOME/sessions" -name '*.jsonl' -newer "$ION_HOME/last-review" | sort)
  else
    set -- $(find "$ION_HOME/sessions" -name '*.jsonl' -mtime -1 | sort)
  fi
fi
[ $# -eq 0 ] && { echo "No conversations since the last review."; exit 0; }
for f in "$@"; do
  echo "######## $(basename "$f" .jsonl)"
  jq -r '
    def short: tostring | .[0:400];
    (.t[11:19]) as $t |
    if .event=="said.user" then "\($t) USER: \(.text)"
    elif .event=="said.assistant" then "\($t) ION: \(.text)"
    elif .event=="tool.call" then "\($t)   [call \(.name)] \(.args|short)"
    elif .event=="tool.result" then "\($t)   [result \(.name)] \(.output|short)"
    elif .event=="ear.response_status" and .status!="completed" then "\($t)   [reply \(.status) \(.error // "" | short)]"
    elif .event=="ear.interrupted" then "\($t)   [interrupted]"
    elif (.event|test("^(task\\.|notice\\.delivered|decision\\.|permission\\.ask|feedback\\.status|lookup\\.done)")) then "\($t)   [\(.event)] \(del(.t,.event,.sessionId)|short)"
    else empty end' "$f"
done
