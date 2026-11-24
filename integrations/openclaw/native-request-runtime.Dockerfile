ARG NATIVE_BASE
FROM ${NATIVE_BASE}
USER root
COPY native-request-contracts.cjs native-tool-results.mjs /tmp/snfx-request-contracts/
RUN --network=none node /tmp/snfx-request-contracts/native-request-contracts.cjs --image-build /app \
    && node --check /app/dist/snfx-native-tool-results.mjs \
    && node --check /app/dist/tool-search-CGFLo52n.mjs \
    && node --check /app/dist/tool-contract-error-BvgeNfwy.mjs \
    && node --check /app/dist/attempt-system-prompt-prepare-DtoGtPmb.mjs \
    && node --check /app/dist/builtin-openclaw-DBLj2bV-.mjs
LABEL org.snfx.native-request-contracts="schema-discovery-lossless-results-request-budget-v1"
COPY qualify-native-request-contracts.mjs /tmp/snfx-request-contracts/
USER node
RUN --network=none env HOME=/tmp OPENCLAW_STATE_DIR=/tmp/native-request-qualification \
    node /tmp/snfx-request-contracts/qualify-native-request-contracts.mjs /app patched
