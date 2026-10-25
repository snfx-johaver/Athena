FROM ghcr.io/openclaw/openclaw:2026.10.6@sha256:7dbff0fe5f5359b1badefe90a23efa9f203cd0d3c36bee095f4896c7a1d3864b
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/openclaw-browsers \
    OPENCLAW_BROWSER_HEADLESS=1
RUN node /app/node_modules/playwright-core/cli.js install --with-deps chromium \
    && chmod -R a+rX /opt/openclaw-browsers
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    gh_version='2.67.0'; \
    target_arch="$(dpkg --print-architecture)"; \
    case "${target_arch}" in \
      amd64|arm64) gh_arch="${target_arch}" ;; \
      *) echo "Unsupported GitHub CLI target architecture: ${target_arch}" >&2; exit 1 ;; \
    esac; \
    gh_asset="gh_${gh_version}_linux_${gh_arch}.tar.gz"; \
    gh_release="https://github.com/cli/cli/releases/download/v${gh_version}"; \
    mkdir -p /usr/local/src/github-cli; \
    curl -fsSL "${gh_release}/${gh_asset}" -o "/usr/local/src/github-cli/${gh_asset}"; \
    curl -fsSL "${gh_release}/gh_${gh_version}_checksums.txt" -o /usr/local/src/github-cli/checksums.txt; \
    awk -v asset="${gh_asset}" '$2 == asset || $2 == "*" asset { print; count++ } END { if (count != 1) exit 1 }' \
      /usr/local/src/github-cli/checksums.txt > /usr/local/src/github-cli/selected-checksum.txt; \
    cd /usr/local/src/github-cli; \
    sha256sum --check selected-checksum.txt; \
    tar -xzf "${gh_asset}"; \
    install "gh_${gh_version}_linux_${gh_arch}/bin/gh" /usr/local/bin/gh; \
    gh_version_output="$(gh --version)"; \
    case "${gh_version_output}" in "gh version ${gh_version} "*) ;; \
      *) echo "Installed GitHub CLI version did not match ${gh_version}" >&2; exit 1 ;; \
    esac; \
    rm -rf /usr/local/src/github-cli
COPY upgrade-runtime.cjs nemotron-exact-fetch.mjs deferred-result-projection.cjs compaction-thinking-override.cjs durable-terminal-receipts.cjs durable-terminal-store.mjs agent-run-authority.cjs plugin-effect-context.mjs /tmp/snfx-upgrade/
RUN node /tmp/snfx-upgrade/upgrade-runtime.cjs /app \
    && node --check /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-O5JWdUL4.mjs \
    && node --check /app/node_modules/@openclaw/ai/dist/openai-completions-transport-BV-OXX85.mjs \
    && node --check /app/node_modules/@openclaw/ai/dist/snfx-nemotron-exact-fetch.mjs
RUN node --check /app/dist/tool-search-D_s5U4af.mjs
RUN node --check /app/dist/compact-CtMGhqaR.mjs
RUN node --check /app/dist/agent-core-CTKWI3oI.mjs
RUN node --check /app/dist/agent-job-DnnZJ7iX.mjs \
    && node --check /app/dist/session-lifecycle-events-CfTrpgyR.mjs \
    && node --check /app/dist/snfx-durable-terminal-store.mjs
RUN node --check /app/dist/openclaw-tools-CxUqgPlW.mjs \
    && node --check /app/dist/agent-tools-BShSbQUS.mjs \
    && node --check /app/dist/gateway-caller-context-B7uUpcbg.mjs \
    && node --check /app/dist/tool-authority.runtime-BXEQPc-G.mjs \
    && node --check /app/dist/plugin-effect-context.mjs
LABEL org.snfx.reasoning-budget="model-configured-exact-context-v3"
LABEL org.snfx.deferred-result-projection="lossless-json-details-v1"
LABEL org.snfx.compaction-thinking="explicit-off-template-precedence-v1"
LABEL org.snfx.terminal-receipts="native-durable-snapshots-v1"
LABEL org.snfx.agent-run-authority="f5194115598a530dd3cdf846e08aca3838c0963e2a85a0d98286521aef903e11"
COPY qualify-browser-runtime.mjs /tmp/snfx-upgrade/
USER node
RUN node /tmp/snfx-upgrade/qualify-browser-runtime.mjs /app/dist
