rm -f /tmp/inert-effects.log
export APPROVAL_EVENTS=${APPROVAL_EVENTS:-}
for C in allow-once deny; do
  DATA_DIR_SUFFIX=main CASE=$C DECISION=$C REPLAY=1 node /fx/snfx-adapter.mjs 2>&1 | cut -c1-700
  echo "[$C] effects-log-now:"; cat /tmp/inert-effects.log 2>/dev/null
  echo
done
echo "--- gw log (approval/hook)"; grep -Ei "approv|inert|before_tool|pair" /tmp/gw.log | cut -c1-260 | tail -20
