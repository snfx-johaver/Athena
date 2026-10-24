FROM ghcr.io/openclaw/openclaw:2026.10.6@sha256:7dbff0fe5f5359b1badefe90a23efa9f203cd0d3c36bee095f4896c7a1d3864b
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/openclaw-browsers \
    OPENCLAW_BROWSER_HEADLESS=1
RUN node /app/node_modules/playwright-core/cli.js install --with-deps chromium \
    && chmod -R a+rX /opt/openclaw-browsers
COPY upgrade-runtime.cjs nemotron-exact-fetch.mjs deferred-result-projection.cjs compaction-thinking-override.cjs /tmp/snfx-upgrade/
RUN node /tmp/snfx-upgrade/upgrade-runtime.cjs /app \
    && node --check /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-O5JWdUL4.mjs \
    && node --check /app/node_modules/@openclaw/ai/dist/openai-completions-transport-BV-OXX85.mjs \
    && node --check /app/node_modules/@openclaw/ai/dist/snfx-nemotron-exact-fetch.mjs
RUN node --check /app/dist/tool-search-D_s5U4af.mjs
RUN node --check /app/dist/compact-CtMGhqaR.mjs
RUN node --check /app/dist/agent-core-CTKWI3oI.mjs
LABEL org.snfx.reasoning-budget="model-configured-exact-context-v3"
LABEL org.snfx.deferred-result-projection="lossless-json-details-v1"
LABEL org.snfx.compaction-thinking="explicit-off-template-precedence-v1"
COPY qualify-browser-runtime.mjs /tmp/snfx-upgrade/
USER node
RUN node /tmp/snfx-upgrade/qualify-browser-runtime.mjs /app/dist
