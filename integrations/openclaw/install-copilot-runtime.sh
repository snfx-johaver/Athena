#!/usr/bin/env bash
set -euo pipefail

CONTAINER="${OPENCLAW_CONTAINER:-openclaw}"
HOST_CONFIG="${OPENCLAW_HOST_CONFIG:-/mnt/user/appdata/openclaw/.openclaw/openclaw.json}"
CONTAINER_CONFIG="${OPENCLAW_CONTAINER_CONFIG:-/home/node/.openclaw/openclaw.json}"
PLUGIN_SPEC="${OPENCLAW_COPILOT_PLUGIN_SPEC:-@openclaw/copilot@2026.9.8}"
AGENTS="${OPENCLAW_COPILOT_AGENTS:-FORGE}"
MODEL="${OPENCLAW_COPILOT_MODEL:-github-copilot/auto}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SAFE_CATALOGUE="$SCRIPT_DIR/safe-mcp-catalogue.js"
SAFE_CATALOGUE_POLICY="$SCRIPT_DIR/../../config/openclaw-mcp-catalogue.policy.json"

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
receipt() { printf 'RECEIPT %s=%s\n' "$1" "$2"; }

command -v docker >/dev/null 2>&1 || die "docker is required"
[ -f "$HOST_CONFIG" ] || die "host config not found: $HOST_CONFIG"
docker inspect "$CONTAINER" >/dev/null 2>&1 || die "container not found: $CONTAINER"

HOST_VERSION_RAW="$(docker exec "$CONTAINER" openclaw --version)"
HOST_VERSION="$(printf '%s\n' "$HOST_VERSION_RAW" | sed -nE 's/.*([0-9]{4}\.[0-9]+\.[0-9]+).*/\1/p')"
[ -n "$HOST_VERSION" ] || die "could not parse OpenClaw version: $HOST_VERSION_RAW"
receipt host_version "$HOST_VERSION_RAW"
docker exec "$CONTAINER" node -e '
  const v = process.argv[1].replace(/^v/, "").split(".").map(Number);
  const min = [2026, 5, 28];
  const ok = v.some((n, i) => n > min[i] && v.slice(0, i).every((x, j) => x === min[j]))
    || v.every((n, i) => n === min[i]);
  if (!ok) process.exit(1);
' "$HOST_VERSION" || die "OpenClaw >=2026.5.28 is required"

docker exec "$CONTAINER" openclaw plugins install "$PLUGIN_SPEC"

PATCHER="/tmp/configure-copilot-runtime.js"
CONTRACT_PATCHER="/tmp/configure-agent-contract.js"
docker cp "$SCRIPT_DIR/configure-copilot-runtime.js" "$CONTAINER:$PATCHER"
docker cp "$SCRIPT_DIR/configure-agent-contract.js" "$CONTAINER:$CONTRACT_PATCHER"
docker exec "$CONTAINER" node "$PATCHER" \
  --config "$CONTAINER_CONFIG" \
  --agents "$AGENTS" \
  --model "$MODEL" \
  --write

IFS=',' read -r -a AGENT_IDS <<< "$AGENTS"
for raw_agent in "${AGENT_IDS[@]}"; do
  agent="$(printf '%s' "$raw_agent" | xargs)"
  [ -n "$agent" ] || die "OPENCLAW_COPILOT_AGENTS contains an empty agent id"
  contract="$SCRIPT_DIR/contracts/$agent.md"
  if [ ! -f "$contract" ]; then
    contract="$SCRIPT_DIR/contracts/$(printf '%s' "$agent" | tr '[:lower:]' '[:upper:]').md"
  fi
  target="/home/node/.openclaw/workspaces/$agent/AGENTS.md"
  [ -f "$contract" ] || die "contract not found for agent $agent: $contract"
  docker exec "$CONTAINER" test -f "$target" ||
    die "live contract not found for agent $agent: $target"
  container_contract="/tmp/$agent-copilot-contract.md"
  docker cp "$contract" "$CONTAINER:$container_contract"
  docker exec "$CONTAINER" node "$CONTRACT_PATCHER" \
    --target "$target" \
    --contract "$container_contract" \
    --agent "$agent"
  docker exec -u 0 "$CONTAINER" rm -f "$container_contract"
done
docker exec -u 0 "$CONTAINER" rm -f "$PATCHER" "$CONTRACT_PATCHER"

docker exec "$CONTAINER" openclaw doctor
docker restart "$CONTAINER" >/dev/null

for _ in $(seq 1 30); do
  if docker exec "$CONTAINER" openclaw status >/dev/null 2>&1; then break; fi
  sleep 2
done
docker exec "$CONTAINER" openclaw status >/dev/null 2>&1 ||
  die "Gateway did not become healthy after restart"

PLUGIN_JSON="$(docker exec "$CONTAINER" openclaw plugins inspect copilot --runtime --json)"
printf '%s\n' "$PLUGIN_JSON" | grep -q '"copilot"' ||
  die "runtime inspection did not identify the copilot plugin"

AUTH_JSON=""
if AUTH_JSON="$(docker exec "$CONTAINER" openclaw models list --json 2>/dev/null)" &&
   printf '%s\n' "$AUTH_JSON" | grep -q '"github-copilot/'; then
  receipt copilot_auth usable
else
  receipt copilot_auth action_required
  printf '%s\n' \
    "Run interactively in the container:" \
    "  openclaw models auth login-github-copilot" \
    "Then rerun a bounded FORGE task pinned to $MODEL."
fi

receipt plugin_spec "$PLUGIN_SPEC"
receipt runtime copilot
receipt agents "$AGENTS"
receipt model "$MODEL"
receipt host_config "$HOST_CONFIG"

SAFE_CATALOGUE_TMP="/tmp/snfx-safe-mcp-catalogue.js"
SAFE_CATALOGUE_POLICY_TMP="/tmp/snfx-safe-mcp-catalogue.policy.json"
docker cp "$SAFE_CATALOGUE" "$CONTAINER:$SAFE_CATALOGUE_TMP"
docker cp "$SAFE_CATALOGUE_POLICY" "$CONTAINER:$SAFE_CATALOGUE_POLICY_TMP"
docker exec "$CONTAINER" node "$SAFE_CATALOGUE_TMP" --policy "$SAFE_CATALOGUE_POLICY_TMP"
docker exec -u 0 "$CONTAINER" rm -f "$SAFE_CATALOGUE_TMP" "$SAFE_CATALOGUE_POLICY_TMP"
