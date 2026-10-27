export FX_TOKEN=acceptance-token-0123456789abcdef0123456789
SC=operator.read,operator.write,operator.approvals
G() { node /fx/gw-call.mjs "$@"; }
run_case() { # $1=decision $2=marker $3=replay-decision
  RID=$(cat /proc/sys/kernel/random/uuid); rm -f /tmp/$2
  P="{\"message\":\"go\",\"agentId\":\"main\",\"sessionKey\":\"agent:main:snfx-web-$1\",\"thinking\":\"off\",\"deliver\":false,\"timeout\":40,\"idempotencyKey\":\"$RID\"}"
  G agent "$P" $SC | head -c 200 > /tmp/start-$2.txt; echo "[$1] start: $(cat /tmp/start-$2.txt)"
  ID=""
  for i in $(seq 1 20); do
    L=$(G exec.approval.list '{}' $SC)
    ID=$(echo "$L" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const a=(Array.isArray(j)?j:j.approvals||j.items||j.pending||[]);console.log(a[0]?.id||"")}catch{console.log("")}})')
    [ -n "$ID" ] && break; sleep 1
  done
  echo "[$1] pending-approval-id=${ID:-NONE}"
  [ -z "$ID" ] && { echo "[$1] list-sample: $(echo "$L" | head -c 300)"; return; }
  echo "[$1] list-entry: $(echo "$L" | head -c 500)"
  echo "[$1] resolve: $(G exec.approval.resolve "{\"id\":\"$ID\",\"decision\":\"$1\"}" $SC | head -c 300)"
  sleep 6
  [ -e /tmp/$2 ] && echo "[$1] marker=PRESENT" || echo "[$1] marker=ABSENT"
  echo "[$1] replay-resolve($3): $(G exec.approval.resolve "{\"id\":\"$ID\",\"decision\":\"$3\"}" $SC | head -c 250)"
  [ -e /tmp/$2 ] && echo "[$1] marker-after-replay=PRESENT" || echo "[$1] marker-after-replay=ABSENT"
}
run_case deny m-case allow-once
run_case allow-once m-case allow-once
echo "--- gw log"; grep -Ei "approv" /tmp/gw.log | tail -10 | cut -c1-250
