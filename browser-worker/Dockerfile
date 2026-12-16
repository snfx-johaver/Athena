FROM mcr.microsoft.com/playwright:v1.64.1-noble

WORKDIR /app/browser-worker
RUN apt-get update \
    && apt-get install -y --no-install-recommends iptables \
    && rm -rf /var/lib/apt/lists/*
COPY browser-worker/package.json browser-worker/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY browser-worker/entrypoint.sh browser-worker/policy.js browser-worker/taskFlow.js browser-worker/worker.js ./
COPY lib/browserTaskUrl.js /app/lib/browserTaskUrl.js
COPY lib/aiChatOptions.js /app/lib/aiChatOptions.js
COPY lib/llamaConnection.js /app/lib/llamaConnection.js
RUN chmod 0755 /app/browser-worker/entrypoint.sh

ENV NODE_ENV=production
ENV PORT=3210

HEALTHCHECK --interval=20s --timeout=5s --retries=3 --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:3210/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/browser-worker/entrypoint.sh"]
