#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
base_url="${ATHENA_CHAT_BASE_URL:-http://127.0.0.1:3000}"
cookie_file="${ATHENA_SESSION_COOKIE_FILE:?set ATHENA_SESSION_COOKIE_FILE to a private Netscape cookie jar}"

# This is not a browser login, cookie export, or credential creator. It uses
# only a preexisting server-authorized session supplied by the operator.
# It does not read a browser profile or emit prompts or credential values.
if [[ ! -f "$cookie_file" || ! -r "$cookie_file" ]]; then
  echo "Private session cookie jar is unavailable." >&2
  exit 1
fi

measure() {
  local prompt="$1"
  local payload
  payload=$(node -e 'const { stringify } = JSON; process.stdout.write(stringify({messages:[{role:"user",content:process.argv[1]}]}));' "$prompt")

  local terminal
  if terminal=$(curl --fail-with-body --silent --show-error \
      --cookie "$cookie_file" \
      --header 'Accept: text/event-stream' \
      --header 'Content-Type: application/json' \
      --data-binary "$payload" \
      "$base_url/api/ai/chat" | node "$script_dir/validate-chat-terminal.cjs"); then
    printf '%s\n' "$terminal"
  else
    local status=$?
    printf 'Measurement rejected (pipeline exit %s).\n' "$status" >&2
    return "$status"
  fi
}

measure 'Hallo'
measure 'Wat is de tijd'
measure 'Wat is de temperatuur in het kantoor'
