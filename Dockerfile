# ============================================================================
# SNFX-Online Production Dockerfile
# Multi-stage build: dependencies installed at build time, not at runtime
# ============================================================================

# Stage 1: Install Node.js dependencies
FROM node:24.23.0-alpine AS deps
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# Run only reviewed native module setup and our prepare lifecycle.
# The production hook inventory is
# guarded by tests/dockerfile-prepare-script.js; review it when dependencies change.
COPY scripts/ ./scripts/
RUN npm ci --omit=dev --ignore-scripts && npm rebuild --omit=dev bcrypt msgpackr-extract && npm run prepare

# Stage 2: Production image
FROM node:24.23.0-alpine
ENV NODE_ENV=production \
    YTDLP_BINARY_PATH=/usr/local/bin/yt-dlp

# Install system dependencies (python3 for yt-dlp, ffmpeg for media processing)
#
# yt-dlp MUST stay pinned. An unpinned "pip3 install yt-dlp" resolves at build
# time and then silently freezes inside a cached layer: the image keeps serving
# whatever version happened to be current when that layer was first built, while
# YouTube moves on underneath it. That is what produced the HTTP 403 download
# failures. The fix is not to unpin it -- unpinning is what caused the freeze --
# but to bump this ARG deliberately, which invalidates the layer below it.
#
# Update this pin through a reviewed image build. No private host updater is
# required, and the container does not mutate its packaged executable.
ARG YTDLP_VERSION=2026.11.23
RUN apk add --no-cache python3 py3-pip ffmpeg wget \
    && pip3 install --break-system-packages "yt-dlp==${YTDLP_VERSION}" \
    && test -x /usr/bin/yt-dlp \
    && ln -s /usr/bin/yt-dlp /usr/local/bin/yt-dlp \
    && /usr/local/bin/yt-dlp --version

WORKDIR /app

# Copy node_modules from builder stage
COPY --from=deps /app/node_modules ./node_modules

# Copy application code
COPY package.json package-lock.json server.js config.js THIRD_PARTY_NOTICES.md CHANGELOG.md readme.txt ./
COPY apps/ ./apps/
COPY config/ ./config/
COPY docs/ ./docs/
COPY integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json ./integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json
COPY integrations/openclaw/snfx-board-publisher/hearth-energy.mjs ./integrations/openclaw/snfx-board-publisher/hearth-energy.mjs
COPY integrations/openclaw/publish-runtime-boards.js ./integrations/openclaw/publish-runtime-boards.js
COPY integrations/openclaw/frost-core/ ./integrations/openclaw/frost-core/
COPY integrations/openclaw/native-guidance/ ./integrations/openclaw/native-guidance/
COPY integrations/openclaw/snfx-media/ ./integrations/openclaw/snfx-media/
COPY integrations/openclaw/snfx-todo/ ./integrations/openclaw/snfx-todo/
COPY integrations/openclaw/snfx-calendar/ ./integrations/openclaw/snfx-calendar/
COPY integrations/openclaw/snfx-navigator/ ./integrations/openclaw/snfx-navigator/
COPY integrations/openclaw/snfx-calls/ ./integrations/openclaw/snfx-calls/
COPY integrations/openclaw/snfx-unifi/ ./integrations/openclaw/snfx-unifi/
COPY integrations/openclaw/build-native-candidate.cjs integrations/openclaw/guidance-sync.cjs integrations/openclaw/configure-model-efficiency.cjs integrations/openclaw/configure-frost-experiences.cjs integrations/openclaw/local-endpoint.cjs integrations/openclaw/README.md ./integrations/openclaw/
COPY integrations/openclaw/contracts/FORGE.md integrations/openclaw/contracts/GRID.md ./integrations/openclaw/contracts/
COPY lib/ ./lib/
COPY tests/golden/frost-chat.json ./tests/golden/frost-chat.json
COPY social/ ./social/
COPY migrate/ ./migrate/
COPY scripts/athena-module-seed.cjs ./scripts/athena-module-seed.cjs
COPY public/ ./public/

ARG ATHENA_SOURCE_REVISION
ARG ATHENA_COMPATIBLE_SOURCE_BUILDS=[]
RUN node -e "const fs=require('node:fs');const sourceRevision=process.env.ATHENA_SOURCE_REVISION;if(sourceRevision&&!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sourceRevision))throw Error('Invalid source revision');if(sourceRevision){const compatibleSourceBuilds=require('./lib/buildIdentity').validateCompatibleBuilds(JSON.parse(process.env.ATHENA_COMPATIBLE_SOURCE_BUILDS));fs.writeFileSync('build-identity.json',JSON.stringify({version:require('./package.json').version,sourceRevision,compatibleSourceBuilds}))}"

# Create data directory (will be mounted as volume)
RUN mkdir -p /app/data

# Non-root user for security
RUN addgroup -S snfx && adduser -S snfx -G snfx
RUN chown -R snfx:snfx /app
USER snfx

EXPOSE 3000

# Healthcheck using wget (available in alpine)
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=30s \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/health || exit 1

CMD ["node", "server.js"]
