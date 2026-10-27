T="--token acceptance-token-0123456789abcdef0123456789"
run_case() { # $1=decision $2=marker
  RID=$(cat /proc/sys/kernel/random/uuid); rm -f /tmp/$2
  P="{\"message\":\"go\",\"agentId\":\"main\",\"sessionKey\":\"agent:main:snfx-web-$2\",\"thinking\":\"off\",\"deliver\":false,\"timeout\":40,\"idempotencyKey\":\"$RID\"}"
  node openclaw.mjs gateway call agent $T --params "$P" --json >/dev/null 2>&1
  ID=""
  for i in $(seq 1 20); do
    L=$(node openclaw.mjs gateway call exec.approval.list $T --json 2>/dev/null)
    ID=$(echo "$L" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const a=(Array.isArray(j)?j:j.approvals||j.items||j.pending||[]);console.log(a[0]?.id||"")}catch{console.log("")}})')
    [ -n "$ID" ] && break; sleep 1
  done
  echo "[$1] pending-approval-id=${ID:-NONE}"
  [ -z "$ID" ] && { echo "[$1] list-sample: $(echo "$L" | head -c 300)"; return; }
  node openclaw.mjs gateway call exec.approval.resolve $T --params "{\"id\":\"$ID\",\"decision\":\"$1\"}" --json 2>&1 | head -c 300; echo
  sleep 5
  [ -e /tmp/$2 ] && echo "[$1] marker=PRESENT" || echo "[$1] marker=ABSENT"
  echo "[$1] replay-resolve:"; node openclaw.mjs gateway call exec.approval.resolve $T --params "{\"id\":\"$ID\",\"decision\":\"allow-once\"}" --json 2>&1 | head -c 250; echo
}
run_case deny m-deny
run_case allow-once m-allow
echo "--- gw log"; grep -Ei "approv" /tmp/gw.log | tail -8 | cut -c1-250