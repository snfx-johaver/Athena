#!/usr/bin/env bash
set -euo pipefail

STATE_DIR="${OPENCLAW_STATE_DIR:-/home/node/.openclaw}"
CONFIG_PATH="${OPENCLAW_CONFIG_PATH:-${STATE_DIR}/openclaw.json}"
PLUGINS_CONFIG_PATH="${OPENCLAW_PLUGINS_CONFIG_PATH:-${STATE_DIR}/plugins.json5}"
ENVOY_AGENTS_PATH="${ENVOY_AGENTS_PATH:-${STATE_DIR}/workspaces/envoy/AGENTS.md}"
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PATCH_PATH="${SCRIPT_DIR}/config.patch.json"
POLICY_PATH="${SCRIPT_DIR}/envoy-mandate.md"
VALIDATOR_PATH="${SCRIPT_DIR}/validate-agntdata.mjs"
LEAD_PLUGIN_PATH="${SCRIPT_DIR}/lead-plugin"

PACKAGES=(
  '@agntdata/openclaw-linkedin@1.0.14'
  '@agntdata/openclaw-instagram@1.0.14'
  '@agntdata/openclaw-youtube@1.0.14'
  '@agntdata/openclaw-reddit@1.0.14'
)
INTEGRITIES=(
  'sha512-xSYDt1Ga5ljGLfjk8CZw32Y33GpWXNbipCCEKW5Ys5IxokROg46MbXvTwGj3Ng5iIhzRKaiiBwK5r8jyoutBxg=='
  'sha512-hJ4K0cZPCR6tCSJ6Oo++jJ4fCx1w7tYdtgtN4ClLyHgSRjJt99zN9ov5ygkYU5OKGH9pegrwV7UqWHCHfbY/PQ=='
  'sha512-VYvADpkKmJLtQK43tx2RxQXKNQK6obJDYn7jPScAuQj7Y4HAiSZrL7E2CF1phZWSe2Azp7oXScyAl7dYxkasbA=='
  'sha512-K5KBG0vz5U8gEjbjP7AO0AccVSHavX/LyOcgy7AYMuRC0wFp+px1E5A2Gg4lWflYl/g5qor1ZoTae0jLlSH4Ow=='
)
PLUGIN_IDS=(
  'agntdata-linkedin'
  'agntdata-instagram'
  'agntdata-youtube'
  'agntdata-reddit'
  'snfx-agntdata-lead'
)

fail() {
  printf 'agntdata activation blocked: %s\n' "$*" >&2
  exit 3
}

command -v openclaw >/dev/null 2>&1 || fail 'openclaw CLI is not installed'
command -v node >/dev/null 2>&1 || fail 'Node.js is not installed'
command -v npm >/dev/null 2>&1 || fail 'npm is not installed'
[[ -f "${CONFIG_PATH}" ]] || fail "OpenClaw config is not a regular file: ${CONFIG_PATH}"
[[ -f "${PLUGINS_CONFIG_PATH}" ]] ||
  fail "canonical plugin include is not a regular file: ${PLUGINS_CONFIG_PATH}"
[[ -f "${ENVOY_AGENTS_PATH}" ]] || fail "ENVOY contract is not a regular file: ${ENVOY_AGENTS_PATH}"
[[ -f "${PATCH_PATH}" ]] || fail "tracked config patch is missing: ${PATCH_PATH}"
[[ -f "${VALIDATOR_PATH}" ]] || fail "authenticated validator is missing: ${VALIDATOR_PATH}"
[[ -f "${LEAD_PLUGIN_PATH}/openclaw.plugin.json" ]] ||
  fail "bounded Lead plugin is missing: ${LEAD_PLUGIN_PATH}"

node --input-type=module - "${CONFIG_PATH}" <<'NODE' ||
  fail 'openclaw.json does not use the supported single plugin include'
import fs from 'node:fs';
const path = process.argv[2];
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
if (
  !config.plugins ||
  Object.keys(config.plugins).length !== 1 ||
  config.plugins.$include !== './plugins.json5'
) {
  process.exit(1);
}
NODE

if [[ -z "${AGNTDATA_API_KEY:-}" ]]; then
  if [[ ! -f "${STATE_DIR}/.env" ]] || ! grep -Eq '^AGNTDATA_API_KEY=.+$' "${STATE_DIR}/.env"; then
    fail "AGNTDATA_API_KEY is absent; this optional accelerator remains disabled"
  fi
fi
node "${VALIDATOR_PATH}" "${STATE_DIR}/.env"

for index in "${!PACKAGES[@]}"; do
  published_integrity="$(npm view "${PACKAGES[$index]}" dist.integrity)"
  [[ "${published_integrity}" == "${INTEGRITIES[$index]}" ]] ||
    fail "published package integrity does not match the reviewed artifact: ${PACKAGES[$index]}"
done

current_allow="$(openclaw config get agents.entries.envoy.tools.allow --json)" ||
  fail 'cannot read ENVOY tool allowlist'
merged_allow="$(
  node --input-type=module - "${PATCH_PATH}" "${current_allow}" <<'NODE'
import fs from 'node:fs';

const [patchPath, currentJson] = process.argv.slice(2);
const current = JSON.parse(currentJson);
if (!Array.isArray(current) || current.length === 0) {
  console.error('ENVOY tools.allow is missing or empty; refusing to replace its existing policy');
  process.exit(3);
}
const patch = JSON.parse(fs.readFileSync(patchPath, 'utf8'));
const additions = patch.agents.entries.envoy.tools.allow;
process.stdout.write(JSON.stringify([...new Set([...current, ...additions])]));
NODE
)" || fail 'cannot safely merge ENVOY tool policy'

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
config_backup="${CONFIG_PATH}.pre-agntdata-${stamp}"
plugins_backup="${PLUGINS_CONFIG_PATH}.pre-agntdata-${stamp}"
agents_backup="${ENVOY_AGENTS_PATH}.pre-agntdata-${stamp}"
cp -p -- "${CONFIG_PATH}" "${config_backup}"
cp -p -- "${PLUGINS_CONFIG_PATH}" "${plugins_backup}"
cp -p -- "${ENVOY_AGENTS_PATH}" "${agents_backup}"

rollback() {
  status=$?
  if [[ $status -ne 0 ]]; then
    cp -p -- "${config_backup}" "${CONFIG_PATH}"
    cp -p -- "${plugins_backup}" "${PLUGINS_CONFIG_PATH}"
    cp -p -- "${agents_backup}" "${ENVOY_AGENTS_PATH}"
    printf 'agntdata activation failed; root config, plugin include, and ENVOY contract restored.\n' >&2
  fi
  exit "$status"
}
trap rollback EXIT

for package in "${PACKAGES[@]}"; do
  openclaw plugins install "${package}"
done
openclaw plugins install "${LEAD_PLUGIN_PATH}"

for plugin_id in "${PLUGIN_IDS[@]}"; do
  openclaw config set "plugins.entries.${plugin_id}.enabled" true --strict-json
  openclaw config set \
    "plugins.entries.${plugin_id}.config.apiKey" \
    '"${AGNTDATA_API_KEY}"' \
    --strict-json
done
openclaw config set agents.entries.envoy.tools.allow "${merged_allow}" --strict-json
node "${SCRIPT_DIR}/apply-envoy-policy.mjs" "${POLICY_PATH}" "${ENVOY_AGENTS_PATH}"

openclaw config validate
openclaw mcp doctor
openclaw mcp status
node "${VALIDATOR_PATH}" "${STATE_DIR}/.env"

trap - EXIT
printf 'Optional agntdata research plugins activated for ENVOY. Backups:\n  %s\n  %s\n  %s\n' \
  "${config_backup}" "${plugins_backup}" "${agents_backup}"
