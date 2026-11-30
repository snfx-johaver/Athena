FROM docker:29.5.3-cli AS docker-client
FROM node:24.22.1-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=docker-client /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /app/apps/media-worker
COPY runner.js batches.js backups.js policy.js tracks.js catalogue.js metadata.js devices.js accept.py purge-backup.py ./
ENV NODE_OPTIONS=--max-old-space-size=96 GOMAXPROCS=2
CMD ["node", "runner.js"]
