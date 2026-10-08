FROM node:24.20.0-alpine

RUN apk add --no-cache docker-cli

WORKDIR /runner
COPY runner.js ./

# This sidecar owns the Docker socket and therefore already has host-root
# authority. It has no listener, application credentials, or source mounts;
# running as root also lets it initialize the shared queue for the non-root web
# process on first boot.
CMD ["node", "runner.js"]
