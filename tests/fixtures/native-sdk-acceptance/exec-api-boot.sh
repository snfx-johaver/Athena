#!/bin/sh
set -eu
cd /work
mkdir -p state
export OPENCLAW_STATE_DIR=/work/state OPENCLAW_CONFIG_PATH=/work/state/openclaw.json
node -e 'require("fs").writeFileSync(process.env.OPENCLAW_CONFIG_PATH,JSON.stringify({gateway:{mode:"local",bind:"loopback",port:18789,auth:{mode:"password",password:"exec-fixture-not-a-secret"}},agents:{defaults:{workspace:"/work/workspace"}},plugins:{slots:{memory:"none"},entries:{"memory-core":{enabled:false}}},tools:{exec:{security:"deny"},elevated:{enabled:false}}}))'
node /app/openclaw.mjs gateway --port 18789 >gateway.log 2>&1 &
gateway=$!
trap 'kill "$gateway" 2>/dev/null || true' EXIT
ready=no
for i in $(seq 1 90); do
  if curl --fail --silent http://127.0.0.1:18789/healthz >health.json; then ready=yes; break; fi
  sleep 1
done
if [ "$ready" != yes ]; then tail -60 gateway.log; exit 1; fi
node /fx/exec-api-driver.mjs
