export FX_TOKEN=acceptance-token-0123456789abcdef0123456789
SC=operator.read,operator.write
G() { node /fx/gw-call.mjs "$@"; }
kc() { grep -c keeper-request /tmp/accept.jsonl; }
mc() { grep -c model-request /tmp/accept.jsonl; }
RID=$(cat /proc/sys/kernel/random/uuid); SK=agent:main:snfx-web-feedfacefeedfacefeedfacefeedface
P="{\"message\":\"call keeper\",\"agentId\":\"main\",\"sessionKey\":\"$SK\",\"thinking\":\"off\",\"deliver\":false,\"timeout\":120,\"idempotencyKey\":\"$RID\"}"
echo "[1] start: $(G agent "$P" $SC | head -c 220)"
for i in $(seq 1 20); do [ "$(kc)" -ge 1 ] && break; sleep 1; done
echo "[1] keeper-requests-before-kill=$(kc) model-requests=$(mc)"
GP=$(pgrep -f 'openclaw.mjs gateway --port' | head -1); [ -z "$GP" ] && GP=$(pgrep -f 'openclaw-gateway' | head -1)
echo "[2] gateway pid=$GP -> kill -9"; kill -9 $GP; sleep 2
echo "[2] gateway-alive-after-kill=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18789/healthz)"
cp /tmp/gw.log /tmp/gw-before.log
(node openclaw.mjs gateway --port 18789 > /tmp/gw2.log 2>&1 &)
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18789/healthz && break; sleep 1; done
echo "[3] restarted-ready-after=${i}s"
sleep 3
echo "[3] replay same idempotencyKey: $(G agent "$P" $SC | head -c 300)"
echo "[3] agent.wait: $(G agent.wait "{\"runId\":\"$RID\",\"timeoutMs\":3000}" $SC | head -c 300)"
echo "[3] sessions.list: $(G sessions.list '{}' operator.read | head -c 400)"
sleep 30
echo "[4] keeper-requests-after-restart-window=$(kc) model-requests=$(mc)"
echo "--- keeper-seen"; grep keeper-request /tmp/accept.jsonl | cut -c1-260
echo "--- gw2 log (filtered)"; grep -Ei "recover|interrupt|orphan|resum|abort|stale|run |embedded run|keeper" /tmp/gw2.log | cut -c1-300 | head -25
