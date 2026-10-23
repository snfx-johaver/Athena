rm -f /tmp/m-exec
echo "=== exec effect through the SNFX adapter (exec approvals are not resolvable by SNFX)"
DATA_DIR_SUFFIX=main CASE=exec DECISION=allow-once node /fx/snfx-adapter.mjs 2>&1 | cut -c1-500
[ -e /tmp/m-exec ] && echo "exec-marker=PRESENT" || echo "exec-marker=ABSENT"
grep -Ei "approval|exec" /tmp/gw.log | cut -c1-240 | tail -5