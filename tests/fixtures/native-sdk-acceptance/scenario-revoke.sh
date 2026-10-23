(timeout 90 node openclaw.mjs agent --agent main --message "call keeper" --timeout 40 --json > /tmp/agent1.json 2>/tmp/agent1.err; echo "agent-exit=$?") &
AP=$!
sleep 5
sed -i 's/"snfx-keeper-native":{"enabled":true/"snfx-keeper-native":{"enabled":false/' /tmp/oc/openclaw.json
grep -o '"snfx-keeper-native":{"enabled":[a-z]*' /tmp/oc/openclaw.json
wait $AP
node -e 'const r=JSON.parse(require("fs").readFileSync("/tmp/agent1.json","utf8"));console.log(JSON.stringify({status:r.status,payloads:r.result?.payloads,stop:r.result?.meta?.stopReason},null,1))'
sleep 6
echo "--- gw log tail"; grep -Ei "reload|plugin|restart|config" /tmp/gw.log | tail -12 | cut -c1-300