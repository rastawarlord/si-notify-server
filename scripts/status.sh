#!/usr/bin/env bash
# Update a tool's status bubble without sending a notification.
# Usage: scripts/status.sh "<sender name>" ok|working|waiting|error
set -euo pipefail

source_name="${1:?usage: status.sh <sender name> <ok|working|waiting|error>}"
state="${2:?usage: status.sh <sender name> <ok|working|waiting|error>}"
secrets="$HOME/.config/secrets/si-notify.json"
port="${PORT:-8787}"

token=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["notifyToken"])' "$secrets")
payload=$(python3 -c 'import json,sys; print(json.dumps({"source": sys.argv[1], "status": sys.argv[2]}))' "$source_name" "$state")

# The token goes to curl on standard input: command lines can be seen by other users of the computer.
printf 'x-notify-token: %s\n' "$token" | curl -fsS -X POST "http://127.0.0.1:${port}/api/status" \
  -H 'content-type: application/json' \
  -H @- \
  --data "$payload"
echo
