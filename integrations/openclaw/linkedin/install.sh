#!/usr/bin/env bash
set -euo pipefail

PACKAGE='@agntdata/openclaw-linkedin@1.0.14'
EXPECTED_INTEGRITY='sha512-xSYDt1Ga5ljGLfjk8CZw32Y33GpWXNbipCCEKW5Ys5IxokROg46MbXvTwGj3Ng5iIhzRKaiiBwK5r8jyoutBxg=='
PLUGIN_ID='agntdata-linkedin'
STATE_DIR="${OPENCLAW_STATE_DIR:-/home/node/.openclaw}"
CONFIG_PATH="${OPENCLAW_CONFIG_PATH:-${STATE_DIR}/openclaw.json}"
ENVOY_AGENTS_PATH="${ENVOY_AGENTS_PATH:-${STATE_DIR}/workspaces/envoy/AGENTS.md}"
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PATCH_PATH="${SCRIPT_DIR}/config.patch.json"
POLICY_PATH="${SCRIPT_DIR}/envoy-mandate.md"
VALIDATOR_PATH="${SCRIPT_DIR}/validate-agntdata.mjs"

fail() {
  printf 'LinkedIn activation blocked: %s\n' "$*" >&2
  exit 3
}

command -v openclaw >/dev/null 2>&1 || fail 'openclaw CLI is not installed'
command -v node >/dev/null 2>&1 || fail 'Node.js is not installed'
command -v npm >/dev/null 2>&1 || fail 'npm is not installed'
[[ -f "${CONFIG_PATH}" ]] || fail "OpenClaw config is not a regular file: ${CONFIG_PATH}"
[[ -f "${ENVOY_AGENTS_PATH}" ]] || fail "ENVOY contract is not a regular file: ${ENVOY_AGENTS_PATH}"
[[ -f "${PATCH_PATH}" ]] || fail "tracked config patch is missing: ${PATCH_PATH}"
[[ -f "${VALIDATOR_PATH}" ]] || fail "authenticated validator is missing: ${VALIDATOR_PATH}"

if [[ -z "${AGNTDATA_API_KEY:-}" ]]; then
  if [[ ! -f "${STATE_DIR}/.env" ]] || ! grep -Eq '^AGNTDATA_API_KEY=.+$' "${STATE_DIR}/.env"; then
    fail "AGNTDATA_API_KEY is absent; add a dedicated agntdata key to ${STATE_DIR}/.env"
  fi
fi
node "${VALIDATOR_PATH}" "${STATE_DIR}/.env"

published_integrity="$(npm view "${PACKAGE}" dist.integrity)"
[[ "${published_integrity}" == "${EXPECTED_INTEGRITY}" ]] ||
  fail 'published package integrity does not match the reviewed artifact'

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
config_backup="${CONFIG_PATH}.pre-linkedin-${stamp}"
agents_backup="${ENVOY_AGENTS_PATH}.pre-linkedin-${stamp}"
cp -p -- "${CONFIG_PATH}" "${config_backup}"
cp -p -- "${ENVOY_AGENTS_PATH}" "${agents_backup}"

rollback() {
  status=$?
  if [[ $status -ne 0 ]]; then
    cp -p -- "${config_backup}" "${CONFIG_PATH}"
    cp -p -- "${agents_backup}" "${ENVOY_AGENTS_PATH}"
    printf 'LinkedIn activation failed; config and ENVOY contract restored from backups.\n' >&2
  fi
  exit "$status"
}
trap rollback EXIT

openclaw plugins install "${PACKAGE}"
openclaw config set "plugins.entries.${PLUGIN_ID}.enabled" true --strict-json
openclaw config set \
  "plugins.entries.${PLUGIN_ID}.config.apiKey" \
  '"${AGNTDATA_API_KEY}"' \
  --strict-json
openclaw config set agents.entries.envoy.tools.allow "${merged_allow}" --strict-json
node "${SCRIPT_DIR}/apply-envoy-policy.mjs" "${POLICY_PATH}" "${ENVOY_AGENTS_PATH}"

openclaw config validate
openclaw mcp doctor
openclaw mcp status
node "${VALIDATOR_PATH}" "${STATE_DIR}/.env"

trap - EXIT
printf 'LinkedIn plugin activated for ENVOY. Backups:\n  %s\n  %s\n' \
  "${config_backup}" "${agents_backup}"
