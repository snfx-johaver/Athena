cd /app
mkdir -p /tmp/oc /tmp/tls
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/tls/k.pem -out /tmp/tls/c.pem -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost >/dev/null 2>&1
export NODE_EXTRA_CA_CERTS=/tmp/tls/c.pem
export SNFX_KNOWLEDGE_READ_TOKEN=fixture-read-token-0123456789abcdef0123456789
export OPENCLAW_STATE_DIR=/tmp/oc OPENCLAW_CONFIG_PATH=/tmp/oc/openclaw.json
export ACCEPT_LOG=/tmp/accept.jsonl
MCPSRV=; if [ -n "$INERT_MCP" ]; then MCPSRV='"inert":{"command":"node","args":["/fx/inert-mcp.mjs"]}'; fi
LP=; AL=; if [ -n "$INERT" ]; then LP=',"/fx/inert-effect"'; AL=',"snfx-inert-effect"'; fi
cat > /tmp/oc/openclaw.json <<EOF
{"gateway":{"mode":"local","bind":"loopback","port":18789,"auth":{"mode":"${AUTH_MODE:-token}","${AUTH_MODE:-token}":"acceptance-token-0123456789abcdef0123456789"}},
 "models":{"providers":{"mock":{"baseUrl":"http://127.0.0.1:9101/v1","apiKey":"fixture-not-a-secret","api":"openai-completions",
   "models":[{"id":"mock","name":"mock","reasoning":false,"input":["text"],"contextWindow":32000,"maxTokens":2000,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}}]}}},
 "agents":{"defaults":{"model":{"primary":"mock/mock"}}},
 "plugins":{"load":{"paths":["/plugin"$LP]},"allow":["snfx-keeper-native"$AL],"entries":{"snfx-keeper-native":{"enabled":true,"config":{"endpoint":"https://localhost:8443/api/frost/keeper-native"}},"memory-core":{"enabled":false}}},
 "mcp":{"servers":{${MCPSRV}}},"tools":{"profile":"full","alsoAllow":["snfx-keeper-native"$AL],"exec":{"security":"allowlist","ask":"always"},"elevated":{"enabled":false}}}
EOF
node /fx/mock-services.mjs > /tmp/mock.log 2>&1 &
(node openclaw.mjs gateway --port 18789 > /tmp/gw.log 2>&1 &)
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:18789/healthz && break; sleep 1; done
echo "gateway-ready-after=${i}s"
. /fx/scenario.sh
echo "--- gateway log (filtered)"; grep -Ei "keeper|cron|channel|error|assert|stale|revoked|abort" /tmp/gw.log | cut -c1-300 | head -40
echo "--- accept log"; grep -v "model-request" /tmp/accept.jsonl; grep model-request /tmp/accept.jsonl | tail -1 | cut -c1-1500
