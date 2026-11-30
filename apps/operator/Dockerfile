FROM docker:29.5.3-cli AS docker-client
FROM node:24.22.1-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 tar gzip \
    && rm -rf /var/lib/apt/lists/*
COPY --from=docker-client /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-client /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
WORKDIR /opt/athena
COPY apps/operator/package*.json /tmp/athena-operator-dependencies/
RUN npm ci --prefix /tmp/athena-operator-dependencies --omit=dev --ignore-scripts --no-audit --no-fund \
    && mv /tmp/athena-operator-dependencies/node_modules ./node_modules \
    && rm -rf /tmp/athena-operator-dependencies
COPY apps/operator/ ./apps/operator/
COPY apps/kometa-runner/runner.js ./apps/kometa-runner/runner.js
COPY apps/media-worker/*.js apps/media-worker/accept.py apps/media-worker/purge-backup.py ./apps/media-worker/
COPY lib/updateSpool.js lib/platformRelease.js lib/platformReleaseArchive.js lib/kometaLog.js ./lib/
COPY package.json ./
COPY scripts/athena-host.js scripts/athena-existing-driver.js scripts/app-deployment-readiness.cjs scripts/openclaw-native-cli*.cjs ./scripts/
COPY scripts/athena-compose.cjs scripts/athena-module-deployment.cjs ./scripts/
COPY integrations/openclaw/guidance-sync.cjs integrations/openclaw/configure-model-efficiency.cjs ./integrations/openclaw/
COPY public/images/athena-fox.png ./public/images/athena-fox.png
ENV NODE_OPTIONS=--max-old-space-size=128 GOMAXPROCS=2
CMD ["node", "apps/operator/runtime.js"]
