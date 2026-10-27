#!/bin/sh
set -eu
cd /work
mkdir -p state tls workspace home tmp
chmod 700 tmp
export HOME=/work/home TMPDIR=/work/tmp
openssl req -x509 -newkey rsa:2048 -nodes -keyout tls/key.pem -out tls/cert.pem \
  -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost >openssl.log 2>&1
export NODE_EXTRA_CA_CERTS=/work/tls/cert.pem
export SNFX_KNOWLEDGE_READ_TOKEN=fixture-read-token-0123456789abcdef0123456789
export SNFX_KNOWLEDGE_WRITE_TOKEN=fixture-write-token-0123456789abcdef0123456789
export OPENCLAW_STATE_DIR=/work/state OPENCLAW_CONFIG_PATH=/work/state/openclaw.json
node /fx/config.mjs
node /fx/services.mjs >services.log 2>&1 &
services=$!
node /app/openclaw.mjs gateway --port 18789 >gateway.log 2>&1 &
gateway=$!
trap 'kill "$gateway" "$services" 2>/dev/null || true' EXIT
ready=no
for i in $(seq 1 60); do
  if curl --fail --silent http://127.0.0.1:18789/healthz >health.json; then ready=yes; break; fi
  sleep 1
done
if [ "$ready" != yes ]; then tail -40 gateway.log; exit 1; fi
node /fx/driver.mjs
