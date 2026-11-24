FROM ghcr.io/openclaw/openclaw:2026.11.3@sha256:4f97f60d52e67f4acad1934c10d2abd52ed1a586dd9a4acd0bd4e23a7d1d98cc AS candidate
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/openclaw-browsers \
    OPENCLAW_BROWSER_HEADLESS=1
COPY install-pinned-browser.sh /tmp/snfx-upgrade/
RUN set -eu; \
    sources=/etc/apt/snfx-qualification-snapshot.list; \
    config=/etc/apt/apt.conf.d/99snfx-qualification-snapshot; \
    test ! -e "${sources}"; \
    test ! -e "${config}"; \
    printf '%s\n' \
      'deb [check-valid-until=no] https://snapshot.debian.org/archive/debian/20261112T000000Z/ bookworm main' \
      'deb [check-valid-until=no] https://snapshot.debian.org/archive/debian/20261112T000000Z/ bookworm-updates main' \
      'deb [check-valid-until=no] https://snapshot.debian.org/archive/debian-security/20261112T000000Z/ bookworm-security main' \
      > "${sources}"; \
    printf 'Dir::Etc::sourcelist "%s";\nDir::Etc::sourceparts "-";\n' "${sources}" > "${config}"; \
    node /app/node_modules/playwright-core/cli.js install-deps chromium; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl unzip; \
    sh /tmp/snfx-upgrade/install-pinned-browser.sh; \
    rm "${sources}" "${config}"; \
    rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    gh_version='2.67.0'; \
    target_arch="$(dpkg --print-architecture)"; \
    case "${target_arch}" in \
      amd64) gh_arch=amd64; gh_sha256=d77623479bec017ef8eebadfefc785bafd4658343b3eb6d3f3e26fd5e11368d5 ;; \
      arm64) gh_arch=arm64; gh_sha256=d286ed158b629cefe4732b4b6865a7e0f763164477e42b91ea4494c1bb241ae0 ;; \
      *) echo "Unsupported GitHub CLI target architecture: ${target_arch}" >&2; exit 1 ;; \
    esac; \
    gh_asset="gh_${gh_version}_linux_${gh_arch}.tar.gz"; \
    gh_release="https://github.com/cli/cli/releases/download/v${gh_version}"; \
    mkdir -p /usr/local/src/github-cli; \
    curl -fsSL "${gh_release}/${gh_asset}" -o "/usr/local/src/github-cli/${gh_asset}"; \
    cd /usr/local/src/github-cli; \
    printf '%s  %s\n' "${gh_sha256}" "${gh_asset}" | sha256sum --check -; \
    tar -xzf "${gh_asset}"; \
    install "gh_${gh_version}_linux_${gh_arch}/bin/gh" /usr/local/bin/gh; \
    gh_version_output="$(gh --version)"; \
    case "${gh_version_output}" in "gh version ${gh_version} "*) ;; \
      *) echo "Installed GitHub CLI version did not match ${gh_version}" >&2; exit 1 ;; \
    esac; \
    rm -rf /usr/local/src/github-cli
COPY upgrade-runtime.cjs openclaw-2026.11.2.cjs openclaw-2026.11.3.cjs deferred-result-projection.cjs compaction-thinking-override.cjs context-pressure-boundary.cjs durable-terminal-receipts.cjs durable-terminal-store.mjs agent-run-authority.cjs plugin-effect-context.mjs plugin-effect-context-2026.11.3.mjs native-continuation-producer.cjs native-continuation-producer.mjs native-continuation-read.mjs native-continuity-journal-patch.cjs native-continuity-journal.mjs native-continuation-reset.cjs native-continuation-reset.mjs maintenance-config.cjs maintenance-config.mjs browser-dashboard-scopes.cjs /tmp/snfx-upgrade/
RUN node /tmp/snfx-upgrade/upgrade-runtime.cjs /app \
    && node -e 'const {execFileSync}=require("node:child_process"); for (const name of Object.keys(require("/tmp/snfx-upgrade/openclaw-2026.11.3.cjs").OUTPUTS)) execFileSync(process.execPath, ["--check", "/app/dist/"+name], {stdio:"inherit"});' \
    && node -e 'const fs=require("node:fs"), {execFileSync}=require("node:child_process"), dir="/app/node_modules/@openclaw/ai/dist/"; for (const prefix of ["provider-transport-turn-state-", "openai-completions-transport-"]) { const files=fs.readdirSync(dir).filter(name=>name.startsWith(prefix)&&name.endsWith(".mjs")); if (!files.length) throw Error("Missing native transport: "+prefix); for (const name of files) execFileSync(process.execPath, ["--check", dir+name], {stdio:"inherit"}); }' \
    && node --check /app/dist/browser-request-pV9oDwPw.mjs \
    && node --check /app/dist/worker/worker-chunk-CPYssXnC.mjs \
    && node --check /app/dist/internal-facade-nifeudVU.mjs \
    && node --check /app/dist/openclaw-state-read-worker-B9_NrpKS.mjs \
    && node --check /app/dist/openclaw-state-read-worker-Bp1MZPYo.mjs
LABEL org.snfx.deferred-result-projection="lossless-json-details-v1"
LABEL org.snfx.compaction-thinking="explicit-off-template-precedence-v1"
LABEL org.snfx.context-pressure="provider-boundary-foreground-once-v1"
LABEL org.snfx.terminal-receipts="native-durable-snapshots-v1"
LABEL org.snfx.native-continuity="native-registry-journal-v1"
LABEL org.snfx.maintenance-config="lease-owned-workshop-cas-v1"
LABEL org.snfx.agent-run-authority="f5194115598a530dd3cdf846e08aca3838c0963e2a85a0d98286521aef903e11"
COPY qualify-browser-runtime.mjs qualify-agent-authority-2026.11.3.mjs /tmp/snfx-upgrade/
RUN cp /tmp/snfx-upgrade/qualify-browser-runtime.mjs /app/snfx-qualify-browser-runtime.mjs
USER node
RUN --network=none env SNFX_AGENT_AUTHORITY_DISPOSABLE=yes node /tmp/snfx-upgrade/qualify-agent-authority-2026.11.3.mjs
USER root
COPY native-request-contracts.cjs native-tool-results.mjs qualify-native-request-contracts.mjs /tmp/snfx-upgrade/
RUN --network=none node /tmp/snfx-upgrade/native-request-contracts.cjs --image-build /app \
    && node --check /app/dist/snfx-native-tool-results.mjs \
    && node --check /app/dist/tool-search-CGFLo52n.mjs \
    && node --check /app/dist/tool-contract-error-BvgeNfwy.mjs \
    && node --check /app/dist/attempt-system-prompt-prepare-DtoGtPmb.mjs \
    && node --check /app/dist/builtin-openclaw-DBLj2bV-.mjs
LABEL org.snfx.native-request-contracts="schema-discovery-lossless-results-request-budget-v1"
USER node
RUN --network=none env HOME=/tmp OPENCLAW_STATE_DIR=/tmp/native-request-qualification \
    node /tmp/snfx-upgrade/qualify-native-request-contracts.mjs /app patched

FROM candidate AS browser-validation
RUN --network=none node /app/snfx-qualify-browser-runtime.mjs /app/dist --require-sandbox

FROM candidate AS runtime
