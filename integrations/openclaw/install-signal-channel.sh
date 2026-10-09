#!/usr/bin/env bash
set -euo pipefail

CONTAINER="${OPENCLAW_CONTAINER:-openclaw}"
HOST_CONFIG="${OPENCLAW_HOST_CONFIG:-/mnt/user/appdata/openclaw/.openclaw/openclaw.json}"
CONTAINER_CONFIG="${OPENCLAW_CONTAINER_CONFIG:-/home/node/.openclaw/openclaw.json}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SAFE_CATALOGUE="$SCRIPT_DIR/safe-mcp-catalogue.js"
SAFE_CATALOGUE_POLICY="$SCRIPT_DIR/../../config/openclaw-mcp-catalogue.policy.json"
SIGNAL_URL="${OPENCLAW_SIGNAL_REST_URL:-}"
SIGNAL_ACCOUNT="${OPENCLAW_SIGNAL_ACCOUNT:-}"
FROST_AGENT="${OPENCLAW_SIGNAL_FROST_AGENT:-main}"
HEARTH_AGENT="${OPENCLAW_SIGNAL_HEARTH_AGENT:-hearth}"

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
receipt() { printf 'RECEIPT %s=%s\n' "$1" "$2"; }

MUTATION_STARTED=0
ACTIVATION_COMPLETE=0
BACKUP_PATH=""
rollback_on_error() {
  status=$?
  trap - EXIT
  if [ "$status" -ne 0 ] && [ "$MUTATION_STARTED" -eq 1 ] &&
     [ "$ACTIVATION_COMPLETE" -eq 0 ] && [ -n "$BACKUP_PATH" ] &&
     [ -f "$BACKUP_PATH" ]; then
    cp -p "$BACKUP_PATH" "$HOST_CONFIG"
    docker restart "$CONTAINER" >/dev/null 2>&1 || true
    receipt rollback restored_config
  fi
  exit "$status"
}
trap rollback_on_error EXIT

command -v docker >/dev/null 2>&1 || die "docker is required"
[ -f "$HOST_CONFIG" ] || die "host config not found: $HOST_CONFIG"
[ -n "$SIGNAL_URL" ] || die "OPENCLAW_SIGNAL_REST_URL is required"
[ -n "$SIGNAL_ACCOUNT" ] || die "OPENCLAW_SIGNAL_ACCOUNT is required"
docker inspect "$CONTAINER" >/dev/null 2>&1 || die "container not found: $CONTAINER"

probe_script='
const base = new URL(process.argv[1]);
const account = process.argv[2];
const phase = process.argv[3];
const about = await fetch(new URL("/v1/about", base), { signal: AbortSignal.timeout(10000) });
if (!about.ok) throw new Error(`${phase} /v1/about HTTP ${about.status}`);
await about.arrayBuffer();
const protocol = base.protocol === "https:" ? "wss:" : "ws:";
const wsUrl = new URL(`/v1/receive/${encodeURIComponent(account)}`, base);
wsUrl.protocol = protocol;
await new Promise((resolve, reject) => {
  const socket = new WebSocket(wsUrl);
  const timer = setTimeout(() => { socket.close(); reject(new Error(`${phase} receive probe timed out`)); }, 10000);
  socket.addEventListener("open", () => { clearTimeout(timer); socket.close(); resolve(); }, { once: true });
  socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error(`${phase} receive WebSocket failed`)); }, { once: true });
});
'

docker exec "$CONTAINER" node -e "$probe_script" "$SIGNAL_URL" "$SIGNAL_ACCOUNT" before ||
  die "existing Signal REST endpoint failed pre-change HTTP/WebSocket health probes; MODE=json-rpc is required"
receipt signal_endpoint_before healthy

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_PATH="${HOST_CONFIG}.pre-signal-${STAMP}.bak"
cp -p "$HOST_CONFIG" "$BACKUP_PATH"
MUTATION_STARTED=1
receipt config_backup "$BACKUP_PATH"

docker exec "$CONTAINER" openclaw plugins install @openclaw/signal

PATCHER="/tmp/configure-signal-channel.js"
CONTRACT_PATCHER="/tmp/configure-agent-contract.js"
CONTRACT="/tmp/frost-signal-contract.md"
docker cp "$SCRIPT_DIR/configure-signal-channel.js" "$CONTAINER:$PATCHER"
docker cp "$SCRIPT_DIR/configure-agent-contract.js" "$CONTAINER:$CONTRACT_PATCHER"
docker cp "$SCRIPT_DIR/contracts/FROST-SIGNAL.md" "$CONTAINER:$CONTRACT"

docker exec "$CONTAINER" node "$PATCHER" \
  --config "$CONTAINER_CONFIG" \
  --account "$SIGNAL_ACCOUNT" \
  --url "$SIGNAL_URL" \
  --frost-agent "$FROST_AGENT" \
  --hearth-agent "$HEARTH_AGENT" \
  --write

FROST_CONTRACT="/home/node/.openclaw/workspace/AGENTS.md"
docker exec "$CONTAINER" test -f "$FROST_CONTRACT" ||
  die "Frost contract not found: $FROST_CONTRACT"
docker exec "$CONTAINER" node "$CONTRACT_PATCHER" \
  --target "$FROST_CONTRACT" \
  --contract "$CONTRACT" \
  --agent "FROST-SIGNAL"
docker exec -u 0 "$CONTAINER" rm -f "$PATCHER" "$CONTRACT_PATCHER" "$CONTRACT"

docker exec "$CONTAINER" openclaw config validate --json >/dev/null
docker exec "$CONTAINER" openclaw doctor
docker restart "$CONTAINER" >/dev/null
for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" openclaw gateway status --deep --require-rpc >/dev/null 2>&1; then break; fi
  sleep 2
done
docker exec "$CONTAINER" openclaw gateway status --deep --require-rpc >/dev/null 2>&1 ||
  die "OpenClaw Gateway did not become healthy after restart"

PLUGIN_JSON="$(docker exec "$CONTAINER" openclaw plugins inspect signal --runtime --json)"
printf '%s\n' "$PLUGIN_JSON" | grep -q '"@openclaw/signal"' ||
  die "runtime inspection did not identify the official Signal plugin package"
GRAPH_PLUGIN_JSON="$(docker exec "$CONTAINER" openclaw plugins inspect microsoft-graph --runtime --json)"
printf '%s\n' "$GRAPH_PLUGIN_JSON" | grep -q '"outlook_mail_read"' ||
  die "Microsoft Graph runtime does not expose outlook_mail_read"
printf '%s\n' "$GRAPH_PLUGIN_JSON" | grep -q '"outlook_mail_write"' ||
  die "Microsoft Graph runtime does not expose outlook_mail_write"
docker exec "$CONTAINER" openclaw agents list --bindings >/dev/null
docker exec "$CONTAINER" openclaw channels status --probe >/dev/null
docker exec "$CONTAINER" node -e "$probe_script" "$SIGNAL_URL" "$SIGNAL_ACCOUNT" after ||
  die "existing Signal REST endpoint failed post-change HTTP/WebSocket health probes"

SAFE_CATALOGUE_TMP="/tmp/snfx-safe-mcp-catalogue.js"
SAFE_CATALOGUE_POLICY_TMP="/tmp/snfx-safe-mcp-catalogue.policy.json"
docker cp "$SAFE_CATALOGUE" "$CONTAINER:$SAFE_CATALOGUE_TMP"
docker cp "$SAFE_CATALOGUE_POLICY" "$CONTAINER:$SAFE_CATALOGUE_POLICY_TMP"
docker exec "$CONTAINER" node "$SAFE_CATALOGUE_TMP" --policy "$SAFE_CATALOGUE_POLICY_TMP"
docker exec -u 0 "$CONTAINER" rm -f "$SAFE_CATALOGUE_TMP" "$SAFE_CATALOGUE_POLICY_TMP"

receipt signal_endpoint_after healthy
receipt plugin signal
receipt transport container
receipt ingress_agent "$FROST_AGENT"
receipt household_agent "$HEARTH_AGENT"
receipt hearth_outlook_tools outlook_mail_read,outlook_mail_write
receipt account unchanged
receipt registration_actions 0
receipt linking_actions 0
ACTIVATION_COMPLETE=1
