#!/usr/bin/env bash
# Send one "task finished" push to the paired iPhone.
# Call this once, as the last step, only when the task is concluded.
# Never call it when a task starts, during a task, or when waiting on a question.
# Usage: scripts/notify.sh "<short title>" "<one-line body>" ["<sender name>" [ok|working|waiting|error]]
# A sender name gives that tool its own bubble on the app's home screen.
set -euo pipefail

title="${1:?usage: notify.sh <title> <body>}"
body="${2:-}"
source_name="${3:-}"
state="${4:-ok}"
secrets="$HOME/.config/secrets/si-notify.json"
port="${PORT:-8787}"

token=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["notifyToken"])' "$secrets")
payload=$(python3 -c 'import json,sys; print(json.dumps(dict(zip(("title","body","source","status"), sys.argv[1:]))))' "$title" "$body" "$source_name" "$state")

# The token goes to curl on standard input: command lines can be seen by other users of the computer.
printf 'x-notify-token: %s\n' "$token" | curl -fsS -X POST "http://127.0.0.1:${port}/api/notify" \
  -H 'content-type: application/json' \
  -H @- \
  --data "$payload"
echo
