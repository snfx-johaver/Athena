#!/usr/bin/env bash
#
# Deploy snfx-online to the NAS.
#
# Run this ON THE NAS after the payload has been copied across:
#
#     bash /mnt/user/appdata/snfx-online/scripts/deploy-snfx-5.0.sh /tmp/snfx-payload.tar
#
# The archive is built on the workstation. That command is not incidental --
# every part of it is load-bearing, and two of the parts cost real time to
# learn:
#
#   git -c core.autocrlf=false -c core.eol=lf archive HEAD \
#       ':(exclude)public/models' \
#       ':(exclude)public/audio' \
#       ':(exclude)public/models-alternative' \
#       ':(exclude)data' \
#       '.' -o snfx-payload.tar
#
#   core.autocrlf=false     git archive HONOURS core.autocrlf, which is true on
#                           the Windows checkout. Without this every file lands
#                           on the Linux host with CRLF endings. It is silent.
#                           Shell scripts break in ways that read as corruption.
#
#   exclude data            data/ is tracked in git AND bind-mounted as the live
#                           site content. The repo copy is stale -- production
#                           content.json has been 4383 bytes against the repo's
#                           2931. Extracting it over the deploy dir destroys the
#                           owner's site. .dockerignore does NOT protect against
#                           this: it scopes the build context, not the host.
#
#   the three big excludes  public/models, public/audio and public/models-
#                           alternative are ~570MB of tracked binaries. Skipping
#                           them takes the payload from 633MB to ~23MB. tar does
#                           not delete what is not in the archive, so files
#                           already on the host survive untouched.
#                           ONLY safe while those directories are unchanged.
#
set -uo pipefail

PAYLOAD="${1:-}"
DEPLOY_DIR="/mnt/user/appdata/snfx-online"
CONTAINER="snfx-online"
BACKUP_DIR="${DEPLOY_DIR}/.deploy-backup"
LABEL="${DEPLOY_LABEL:-snfx-5.0}"
STAMP="$(date +%Y%m%d-%H%M%S)"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[32mok\033[0m   %s\n' "$*"; }
warn() { printf '    \033[33mwarn\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31mSTOPPED: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------
say "Preflight"
# ---------------------------------------------------------------------------

[ -n "$PAYLOAD" ] || die "usage: $0 /path/to/snfx-payload.tar"
[ -f "$PAYLOAD" ] || die "payload $PAYLOAD not found"
[ -d "$DEPLOY_DIR" ] || die "deploy dir $DEPLOY_DIR is missing"
cd "$DEPLOY_DIR" || die "cannot enter $DEPLOY_DIR"
ok "payload $(du -h "$PAYLOAD" | cut -f1) at $PAYLOAD"

# Refuse a payload that would overwrite live content. This is the single most
# destructive mistake available here, it is completely silent when it happens,
# and it is trivial to detect beforehand -- so detect it.
if tar -tf "$PAYLOAD" | grep -qE '^(\./)?data/'; then
  die "this payload CONTAINS data/. Extracting it would overwrite the live site
    content with the stale copy from git. Rebuild the archive with
    ':(exclude)data'."
fi
ok "payload excludes data/"

# Same check for uploads, which became a bind mount in 4.24.0.
if tar -tf "$PAYLOAD" | grep -qE '^(\./)?public/uploads/'; then
  warn "payload contains public/uploads/ -- that path is bind-mounted and the
       host copy is authoritative. Extraction may clobber uploaded images."
fi

# CRLF detection. A payload built without core.autocrlf=false looks completely
# normal until something tries to execute it.
FIRST_SH="$(tar -tf "$PAYLOAD" | grep -m1 -E '\.sh$' || true)"
if [ -n "$FIRST_SH" ]; then
  if tar -xOf "$PAYLOAD" "$FIRST_SH" 2>/dev/null | head -c 4000 | grep -q $'\r'; then
    die "payload has CRLF line endings ($FIRST_SH).
    It was built without: git -c core.autocrlf=false -c core.eol=lf archive ..."
  fi
  ok "line endings are LF"
fi

command -v docker >/dev/null 2>&1 || die "docker is not on PATH"

# ---------------------------------------------------------------------------
say "Backing up"
# ---------------------------------------------------------------------------

mkdir -p "$BACKUP_DIR"
BACKUP="${BACKUP_DIR}/${LABEL}-${STAMP}.tar.gz"

# Back up the deploy dir WITHOUT the giant binary trees and without the backup
# directory itself, which would otherwise grow geometrically.
tar -czf "$BACKUP" \
  --exclude='./.deploy-backup' \
  --exclude='./public/models' \
  --exclude='./public/audio' \
  --exclude='./public/models-alternative' \
  --exclude='./node_modules' \
  -C "$DEPLOY_DIR" . 2>/dev/null \
  || warn "backup reported errors -- check $BACKUP before continuing"
[ -f "$BACKUP" ] || die "backup was not created; refusing to deploy without one"
ok "backup $(du -h "$BACKUP" | cut -f1) at $BACKUP"

# Preserve the currently-running image before we replace it. This is what makes
# a fast rollback possible at all; rebuilding from source takes minutes and
# needs a working build.
CURRENT_IMAGE="$(docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null || echo '')"
if [ -n "$CURRENT_IMAGE" ]; then
  PREV_VERSION="$(docker exec "$CONTAINER" node -p "require('/app/package.json').version" 2>/dev/null || echo unknown)"
  docker tag "$CURRENT_IMAGE" "snfx-rollback:pre-${LABEL}" 2>/dev/null \
    && ok "preserved running image (${PREV_VERSION}) as snfx-rollback:pre-${LABEL}" \
    || warn "could not preserve the running image"
fi

# ---------------------------------------------------------------------------
say "Extracting"
# ---------------------------------------------------------------------------

# --no-overwrite-dir keeps existing directory permissions, which matters because
# the container runs as a non-root user and a permissions change on data/ has
# already caused an EACCES crash-loop on this host once.
tar -xf "$PAYLOAD" -C "$DEPLOY_DIR" --no-overwrite-dir \
  || die "extraction failed; restore from $BACKUP"
ok "extracted"

# ---------------------------------------------------------------------------
say "Reconciling the uploads bind mount"
# ---------------------------------------------------------------------------

# public/uploads is bind-mounted, so the host directory SHADOWS whatever the
# image contains -- anything baked in at that path becomes invisible. If a new
# image ships images the host does not have, they vanish on start with no error.
HOST_UPLOADS="${DEPLOY_DIR}/public/uploads"
mkdir -p "$HOST_UPLOADS"
HOST_COUNT="$(find "$HOST_UPLOADS" -type f 2>/dev/null | wc -l | tr -d ' ')"
ok "host uploads dir holds ${HOST_COUNT} files"

if docker ps --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  MISSING=0
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if [ ! -e "${HOST_UPLOADS}/${f}" ]; then
      docker cp "${CONTAINER}:/app/public/uploads/${f}" "${HOST_UPLOADS}/${f}" 2>/dev/null \
        && { warn "copied missing upload from image: ${f}"; MISSING=$((MISSING+1)); }
    fi
  done < <(docker exec "$CONTAINER" sh -c 'ls -1 /app/public/uploads 2>/dev/null' || true)
  [ "$MISSING" -eq 0 ] && ok "no uploads were only present inside the image"
fi

# ---------------------------------------------------------------------------
say "Building and starting"
# ---------------------------------------------------------------------------

docker compose up -d --build "$CONTAINER" \
  || die "build or start failed. The previous image is preserved as
    snfx-rollback:pre-${LABEL} -- see scripts/rollback-snfx-5.0.sh"

# ---------------------------------------------------------------------------
say "Verifying"
# ---------------------------------------------------------------------------

HEALTHY=""
for _ in $(seq 1 45); do
  sleep 2
  STATUS="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo unknown)"
  RUNNING="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)"
  if [ "$STATUS" = "healthy" ] || { [ "$STATUS" = "unknown" ] && [ "$RUNNING" = "true" ]; }; then
    HEALTHY="yes"; break
  fi
  if [ "$STATUS" = "unhealthy" ]; then break; fi
done
[ -n "$HEALTHY" ] || die "container did not become healthy.
    docker logs --tail 100 ${CONTAINER}
    rollback: bash ${DEPLOY_DIR}/scripts/rollback-snfx-5.0.sh"
ok "container is healthy"

VERSION="$(docker exec "$CONTAINER" node -p "require('/app/package.json').version" 2>/dev/null || echo unknown)"
ok "running version ${VERSION}"

# The crash-loop this host suffered was a write permission failure on the
# bind-mounted content file, and it only appeared once the app tried to write.
# Prove writability explicitly rather than inferring it from a healthy check.
if docker exec "$CONTAINER" sh -c 'touch /app/data/.writecheck && rm -f /app/data/.writecheck' 2>/dev/null; then
  ok "container can write /app/data"
else
  die "container CANNOT write /app/data -- this is the EACCES crash-loop.
    Fix ownership on ${DEPLOY_DIR}/data before continuing."
fi
if docker exec "$CONTAINER" sh -c 'touch /app/public/uploads/.writecheck && rm -f /app/public/uploads/.writecheck' 2>/dev/null; then
  ok "container can write /app/public/uploads"
else
  warn "container cannot write /app/public/uploads -- image uploads will fail"
fi

if docker exec "$CONTAINER" node -e "JSON.parse(require('fs').readFileSync('/app/data/content.json','utf8'))" 2>/dev/null; then
  ok "data/content.json parses"
else
  die "data/content.json does not parse. Restore it, then investigate."
fi

FLAG="$(docker exec "$CONTAINER" sh -c 'echo "$FROST_COMMAND_CENTER_ENABLED"' 2>/dev/null || echo '')"
ok "FROST_COMMAND_CENTER_ENABLED=${FLAG:-<unset, defaults to false>}"

say "Deployed ${VERSION}"
cat <<EOF

    backup    ${BACKUP}
    rollback  bash ${DEPLOY_DIR}/scripts/rollback-snfx-5.0.sh

EOF
