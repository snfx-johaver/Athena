FROM node:24.20.0-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm install --global @github/copilot@1.0.98 --ignore-scripts --no-audit --no-fund \
    && mkdir /state \
    && chown node:node /state
COPY adapter.js server.js ./

ENV HOME=/state \
    COPILOT_HOME=/state \
    COPILOT_CHAT_HOME=/state \
    GH_CONFIG_DIR=/state/unused-gh-config \
    COPILOT_CHAT_HOST=0.0.0.0 \
    COPILOT_CHAT_PRIVATE_BIND=1 \
    COPILOT_CHAT_PORT=3211

USER node
EXPOSE 3211
CMD ["node", "server.js"]
