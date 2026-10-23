#!/usr/bin/env bash
set -euo pipefail
export OPENCLAW_STATE_DIR=/tmp/current-state
export OPENCLAW_CONFIG_PATH=$OPENCLAW_STATE_DIR/openclaw.json
export HOME=/tmp
mkdir -p "$OPENCLAW_STATE_DIR" /tmp/workspace
printf 'READONLY_NATIVE_SENTINEL\n' > /tmp/workspace/sentinel.txt
cat > "$OPENCLAW_CONFIG_PATH" <<'JSON'
{
  "gateway": {
    "mode": "local", "bind": "loopback", "port": 18789,
    "auth": { "mode": "password", "password": "disposable-fixture-password-not-production" }
  },
  "models": { "providers": { "mock": {
    "baseUrl": "http://127.0.0.1:9101/v1", "apiKey": "fixture-only",
    "api": "openai-completions",
    "models": [{ "id": "mock", "name": "mock", "reasoning": false,
      "input": ["text"], "contextWindow": 32000, "maxTokens": 2000,
      "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 } },
      { "id": "other", "name": "other", "reasoning": false,
      "input": ["text"], "contextWindow": 32000, "maxTokens": 2000,
      "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 } }]
  } } },
  "agents": { "defaults": {
    "workspace": "/tmp/workspace", "model": { "primary": "mock/mock" },
    "heartbeat": { "every": "0m" }
  } },
  "plugins": { "entries": { "memory-core": { "enabled": false } } },
  "cron": { "enabled": false },
  "tools": {
    "profile": "full", "exec": { "security": "allowlist", "ask": "always" },
    "elevated": { "enabled": false }
  }
}
JSON
if [[ "${CASE:-}" = mcp-* ]]; then
  node --input-type=module <<'JS'
import fs from 'node:fs';
const path = process.env.OPENCLAW_CONFIG_PATH;
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
config.mcp = { servers: { inert: { command: 'node', args: ['/fx/inert-mcp.mjs'] } } };
config.plugins.load = { paths: ['/fx/current-mcp-guard'] };
config.plugins.allow = ['snfx-current-mcp-guard'];
config.plugins.entries['snfx-current-mcp-guard'] = { enabled: true };
fs.writeFileSync(path, JSON.stringify(config));
JS
fi
node /fx/current-model.mjs > /tmp/current-model.log 2>&1 &
model_pid=$!
node /app/openclaw.mjs gateway --port 18789 > /tmp/current-gateway.log 2>&1 &
gateway_pid=$!
export FIXTURE_GATEWAY_PID=$gateway_pid
trap 'kill "$gateway_pid" "$model_pid" 2>/dev/null || true' EXIT
ready=false
for i in $(seq 1 60); do
  if curl --fail --silent http://127.0.0.1:18789/healthz > /dev/null; then
    ready=true
    break
  fi
  if ! kill -0 "$gateway_pid" 2>/dev/null; then
    cat /tmp/current-gateway.log
    exit 1
  fi
  sleep 1
done
if [ "$ready" != true ]; then
  cat /tmp/current-gateway.log
  exit 1
fi
if [ "${CASE:-}" = delegate-restart ]; then
  timeout 150 node /fx/current-restart.mjs
elif [ "${PROBE_MODE:-probe}" = adapter ]; then
  timeout 120 node /fx/current-adapter.mjs
else
  timeout 120 node /fx/current-probe.mjs
fi
