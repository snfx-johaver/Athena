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
COPY upgrade-runtime.cjs openclaw-2026.11.2.cjs deferred-result-projection.cjs compaction-thinking-override.cjs context-pressure-boundary.cjs durable-terminal-receipts.cjs durable-terminal-store.mjs agent-run-authority.cjs plugin-effect-context.mjs native-continuation-producer.cjs native-continuation-producer.mjs native-continuation-read.mjs native-continuity-journal-patch.cjs native-continuity-journal.mjs native-continuation-reset.cjs native-continuation-reset.mjs maintenance-config.cjs maintenance-config.mjs browser-dashboard-scopes.cjs /tmp/snfx-upgrade/
RUN node /tmp/snfx-upgrade/upgrade-runtime.cjs /app \
    && node --check /app/node_modules/@openclaw/ai/dist/provider-transport-turn-state-O5JWdUL4.mjs \
    && node --check /app/node_modules/@openclaw/ai/dist/openai-completions-transport-BV-OXX85.mjs
RUN node --check /app/dist/tool-search-D_s5U4af.mjs
RUN node --check /app/dist/compact-CtMGhqaR.mjs
RUN node --check /app/dist/agent-core-CTKWI3oI.mjs
RUN node --check /app/dist/context-engine-lifecycle-IG5n3p4a.mjs
RUN node --check /app/dist/attempt-system-prompt-prepare-CPDfxUUf.mjs
RUN node --check /app/dist/agent-job-DnnZJ7iX.mjs \
    && node --check /app/dist/session-lifecycle-events-CfTrpgyR.mjs \
    && node --check /app/dist/snfx-durable-terminal-store.mjs
RUN node --check /app/dist/openclaw-tools-CxUqgPlW.mjs \
    && node --check /app/dist/agent-tools-BShSbQUS.mjs \
    && node --check /app/dist/gateway-caller-context-B7uUpcbg.mjs \
    && node --check /app/dist/tool-authority.runtime-BXEQPc-G.mjs \
    && node --check /app/dist/plugin-effect-context.mjs
RUN node --check /app/dist/agent-turn-service-BYPyyepV.mjs \
    && node --check /app/dist/chat-send-handler-D6ZFHaia.mjs \
    && node --check /app/dist/agent-runner-run-DG5k7lnU.mjs \
    && node --check /app/dist/internal-facade-Bgzq2Q3d.mjs \
    && node --check /app/dist/subagent-registry-BKR5xEUf.mjs \
    && node --check /app/dist/subagent-announce.requester-settle-wake-BOuWAJm0.mjs \
    && node --check /app/dist/subagent-announce-delivery-CPJ8Ah6O.mjs \
    && node --check /app/dist/subagent-completion-mutation.kernel-B8NByZr3.mjs \
    && node --check /app/dist/session-request-targets-CENcpsGJ.mjs \
    && node --check /app/dist/snfx-native-continuation-producer.mjs \
    && node --check /app/dist/snfx-native-continuation-read.mjs \
    && node --check /app/dist/snfx-native-continuity-sql.mjs \
    && node --check /app/dist/snfx-native-continuation-reset.mjs \
    && node --check /app/dist/subagent-registry.store.sqlite-2_jZFaYc.mjs \
    && node --check /app/dist/openclaw-state-read-worker-cK1CpIpd.mjs \
    && node --check /app/dist/state/openclaw-state-read.worker.js \
    && node --check /app/dist/github-personal-publication-lifecycle-BSt1tezv.mjs \
    && node --check /app/dist/session-accessor.sqlite-deletion-Db73CZM2.mjs \
    && node --check /app/dist/openclaw-state-worker-runtime-C2bD2ltd.mjs
LABEL org.snfx.deferred-result-projection="lossless-json-details-v1"
LABEL org.snfx.compaction-thinking="explicit-off-template-precedence-v1"
LABEL org.snfx.context-pressure="provider-boundary-foreground-once-v1"
LABEL org.snfx.terminal-receipts="native-durable-snapshots-v1"
LABEL org.snfx.native-continuity="native-registry-journal-v1"
RUN node --check /app/dist/snfx-maintenance-config.mjs \
    && node --check /app/dist/gateway-suspend-coordinator-T1XVdZkG.mjs \
    && node --check /app/dist/gateway-work-admission-BI6ttcDD.mjs \
    && node --check /app/dist/suspend-DmuAr7Ua.mjs \
    && node --check /app/dist/server-methods-BX0E4PSb.mjs \
    && node --check /app/dist/core-method-policy-DkntKRY_.mjs \
    && node --check /app/dist/config-BbCfeRqf.mjs
LABEL org.snfx.maintenance-config="lease-owned-workshop-cas-v1"
LABEL org.snfx.agent-run-authority="f5194115598a530dd3cdf846e08aca3838c0963e2a85a0d98286521aef903e11"
COPY qualify-browser-runtime.mjs qualify-agent-authority.mjs /tmp/snfx-upgrade/
USER node
RUN SNFX_AGENT_AUTHORITY_DISPOSABLE=yes node /tmp/snfx-upgrade/qualify-agent-authority.mjs
RUN node /tmp/snfx-upgrade/qualify-browser-runtime.mjs /app/dist
