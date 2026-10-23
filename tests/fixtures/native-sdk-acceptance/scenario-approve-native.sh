export FX_TOKEN=acceptance-token-0123456789abcdef0123456789
SC=operator.read,operator.write,operator.approvals
export APPROVER_SCOPES=operator.approvals,operator.admin
G() { node /fx/gw-call.mjs "$@"; }
APPROVER_DECISIONS=deny,allow-once node /fx/approver.mjs > /tmp/approver.log 2>&1 &
sleep 4; echo "approver: $(head -c 300 /tmp/approver.log)"
for C in deny allow-once; do
  rm -f /tmp/m-case; RID=$(cat /proc/sys/kernel/random/uuid)
  P="{\"message\":\"go\",\"agentId\":\"main\",\"sessionKey\":\"agent:main:snfx-web-$C\",\"thinking\":\"off\",\"deliver\":false,\"timeout\":40,\"idempotencyKey\":\"$RID\"}"
  echo "[$C] start: $(G agent "$P" $SC | head -c 200)"
  sleep 12
  [ -e /tmp/m-case ] && echo "[$C] marker=PRESENT" || echo "[$C] marker=ABSENT"
done
echo "--- approver log"; cut -c1-520 /tmp/approver.log
echo "--- gw log"; grep -Ei "approv|exec failed" /tmp/gw.log | tail -8 | cut -c1-250
