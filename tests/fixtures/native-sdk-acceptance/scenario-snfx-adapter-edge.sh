rm -f /tmp/inert-effects.log
echo "=== changed-parameter: hook rewrites value, approver allows"
DATA_DIR_SUFFIX=main CASE=rewrite DECISION=allow-once node /fx/snfx-adapter.mjs 2>&1 | cut -c1-600
echo "=== expiry: resolve 6s after request with 4s approval timeout"
DATA_DIR_SUFFIX=main CASE=expire DECISION=allow-once RESOLVE_DELAY_MS=6000 node /fx/snfx-adapter.mjs 2>&1 | cut -c1-600
echo "--- effects log"; cat /tmp/inert-effects.log