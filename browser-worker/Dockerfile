FROM mcr.microsoft.com/playwright:v1.55.0-noble

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends iptables \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY entrypoint.sh policy.js worker.js ./
RUN chmod 0755 /app/entrypoint.sh

ENV NODE_ENV=production
ENV PORT=3210

HEALTHCHECK --interval=20s --timeout=5s --retries=3 --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:3210/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
