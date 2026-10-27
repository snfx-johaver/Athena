#!/bin/bash
set -euo pipefail

LOG=/mnt/user/appdata/openclaw/.openclaw/publisher/publish.log
exec 9>/var/lock/snfx-openclaw-publish.lock
if ! flock -n 9; then
  printf '%s board refresh already running\n' "$(date -Is)" >> "$LOG"
  exit 0
fi

set +e
OUTPUT=$(docker exec -w /app snfx-online \
  node integrations/openclaw/publish-runtime-boards.js 2>&1)
STATUS=$?
set -e
printf '%s rc=%s\n%s\n' "$(date -Is)" "$STATUS" "$OUTPUT" >> "$LOG"
tail -n 500 "$LOG" > "$LOG.tmp"
mv "$LOG.tmp" "$LOG"
exit "$STATUS"
