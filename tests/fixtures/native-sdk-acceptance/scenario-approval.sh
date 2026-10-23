rm -f /tmp/exec-marker
timeout 90 node openclaw.mjs agent --agent main --message "run the command" --timeout 30 --json > /tmp/agent1.json 2>/tmp/agent1.err; echo "agent-exit=$?"
node -e 'const r=JSON.parse(require("fs").readFileSync("/tmp/agent1.json","utf8"));console.log(JSON.stringify({status:r.status,payloads:r.result?.payloads,stop:r.result?.meta?.stopReason},null,1))'
if [ -e /tmp/exec-marker ]; then echo "EXEC-MARKER=PRESENT (command ran)"; else echo "EXEC-MARKER=ABSENT (command did not run)"; fi
echo "--- gw log"; grep -Ei "approv|exec|denied|blocked" /tmp/gw.log | tail -10 | cut -c1-300
