FROM openclaw:snfx-release-17c8d17a
LABEL org.snfx.reasoning-budget="model-configured-exact-context-v1"
USER root
COPY nemotron-budget.cjs /tmp/snfx-nemotron-budget.cjs
RUN node /tmp/snfx-nemotron-budget.cjs \
      /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-71_QCqIi.mjs \
      /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-71_QCqIi.mjs.corrected \
    && mv /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-71_QCqIi.mjs.corrected \
      /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-71_QCqIi.mjs \
    && rm /tmp/snfx-nemotron-budget.cjs
USER node
