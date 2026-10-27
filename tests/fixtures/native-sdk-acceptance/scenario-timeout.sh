timeout 60 node openclaw.mjs agent --agent main --message "call keeper" --timeout 4 --json > /tmp/agent1.json 2>/tmp/agent1.err; echo "agent-exit=$?"
node -e 'const r=JSON.parse(require("fs").readFileSync("/tmp/agent1.json","utf8"));console.log(JSON.stringify({status:r.status,summary:r.summary,payloads:r.result?.payloads,stop:r.result?.meta?.stopReason,err:r.result?.meta?.error},null,1))'
sleep 12
echo "--- full gw log tail"; tail -15 /tmp/gw.log | cut -c1-400