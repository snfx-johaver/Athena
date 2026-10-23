FROM ghcr.io/openclaw/openclaw:2026.10.6@sha256:7dbff0fe5f5359b1badefe90a23efa9f203cd0d3c36bee095f4896c7a1d3864b
USER root
COPY upgrade-runtime.cjs nemotron-exact-fetch.mjs /tmp/snfx-upgrade/
RUN node /tmp/snfx-upgrade/upgrade-runtime.cjs /app \
    && node --check /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-O5JWdUL4.mjs \
    && node --check /app/node_modules/@openclaw/ai/dist/openai-completions-transport-BV-OXX85.mjs \
    && node --check /app/node_modules/@openclaw/ai/dist/snfx-nemotron-exact-fetch.mjs
LABEL org.snfx.reasoning-budget="model-configured-exact-context-v3"
USER node
