#!/usr/bin/env bash
#
# Roll snfx-online back from 5.0.0 to the preserved pre-5.0 baseline.
#
# Run this ON THE NAS (UNRAID, 192.168.1.5, ssh port 2201):
#
#     bash /mnt/user/appdata/snfx-online/scripts/rollback-snfx-5.0.sh
#
# There are two levels of rollback, and they are not the same thing.
#
#   LEVEL 1  Turn the feature off.  Set FROST_COMMAND_CENTER_ENABLED=false and
#            restart. Seconds. No image change, no data movement. This is the
#            correct response to anything wrong with the command centre itself,
#            and it is where you should start, because 5.0.0 ships with the flag
#            already false -- so if the site is misbehaving, the command centre
#            is probably not the reason.
#
#   LEVEL 2  Go back to the pre-5.0 image.  This script. Minutes. Use it when the
#            problem is present with the flag OFF, which means it is in the
#            shared code paths -- the audio hub, the endpointing change, the
#            loader gating, the streaming speech pipeline -- and not in anything
#            the flag guards.
#
# WHICH BASELINE
#
#   Production moved from 4.24.0 to 4.24.3 while 5.0 was being built, so the
#   original pre-snfx-5.0 tag is no longer the state production was in. Rolling
#   back to it would silently revert three shipped releases. The default target
#   is therefore the 4.24.3 image; the 4.24.0 one is kept, not deleted, and can
#   be selected with ROLLBACK_IMAGE=... if it is ever genuinely wanted.
#
# WHAT THIS SCRIPT WILL NOT TOUCH
#
#   data/             The live site content. It is bind-mounted, it is newer
#                     than anything in git, and the repository copy is stale.
#                     Restoring it from an archive silently destroys the
#                     owner's site content. Nothing here writes to it.
#   public/uploads/   Also bind-mounted, also the only copy. Same reasoning.
#   The pre-snfx-5.0* tags and the snfx-rollback:* images.
#                     These ARE the rollback. Deleting them removes the ability
#                     to do this again.
#
set -uo pipefail

DEPLOY_DIR="/mnt/user/appdata/snfx-online"
export COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.legacy.yml"
export COMPOSE_PROJECT_NAME="snfx-online"
CONTAINER="snfx-online"
ROLLBACK_IMAGE="${ROLLBACK_IMAGE:-snfx-rollback:pre-snfx-5.0-4.24.3}"
BASELINE_TAG="${BASELINE_TAG:-pre-snfx-5.0-4.24.3}"
BASELINE_VERSION="${BASELINE_VERSION:-4.24.3}"
BACKUP_DIR="${DEPLOY_DIR}/.deploy-backup"

# Referenced only by the closing summary, but they must exist: this script runs
# under `set -u`, so an undefined name here would abort at the very last cat --
# after a successful rollback, during an incident, in the one place nobody is
# reading carefully.
PG_CONTAINER="${PG_CONTAINER:-snfx-postgres}"
PG_USER="${PG_USER:-homeadmin}"
PG_DB="${PG_DB:-snfx}"
STAMP="$(date +%Y%m%d-%H%M%S)"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[32mok\033[0m   %s\n' "$*"; }
warn() { printf '    \033[33mwarn\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31mSTOPPED: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------
# Preflight. Every check here is one that, if skipped, turns a recoverable
# situation into an outage.
# ---------------------------------------------------------------------------

say "Preflight"

[ -d "$DEPLOY_DIR" ] || die "deploy dir $DEPLOY_DIR is missing"
cd "$DEPLOY_DIR" || die "cannot enter $DEPLOY_DIR"
[ -f "$COMPOSE_FILE" ] || die "explicit legacy Compose file is missing; refusing generic stack fallback"
ok "deploy dir present"

command -v docker >/dev/null 2>&1 || die "docker is not on PATH"

# The whole rollback depends on this image existing. Find that out now, while
# the current container is still up and serving, rather than after stopping it.
if ! docker image inspect "$ROLLBACK_IMAGE" >/dev/null 2>&1; then
  die "the preserved image $ROLLBACK_IMAGE is gone.
    Without it this script cannot restore ${BASELINE_VERSION} quickly.
    Fall back to: git checkout ${BASELINE_TAG} and rebuild from source."
fi
ok "preserved image $ROLLBACK_IMAGE is present"

# Level 1 is faster, safer and reversible. If the flag is on, say so loudly --
# most problems attributed to 5.0 are cured by turning it off, and doing that
# first tells you whether a full rollback is even the right tool.
FLAG_STATE="unset"
if [ -f "${DEPLOY_DIR}/.env" ]; then
  FLAG_STATE="$(grep -E '^FROST_COMMAND_CENTER_ENABLED=' "${DEPLOY_DIR}/.env" | tail -n1 | cut -d= -f2- || true)"
  [ -n "$FLAG_STATE" ] || FLAG_STATE="unset"
fi
if [ "$FLAG_STATE" = "true" ]; then
  warn "FROST_COMMAND_CENTER_ENABLED is currently TRUE."
  warn "Try LEVEL 1 first -- it is seconds, not minutes, and it is reversible:"
  warn "    sed -i 's/^FROST_COMMAND_CENTER_ENABLED=.*/FROST_COMMAND_CENTER_ENABLED=false/' ${DEPLOY_DIR}/.env"
  warn "    docker compose up -d ${CONTAINER}"
  warn "Continuing with the full image rollback in 10s. Ctrl-C to stop."
  sleep 10
else
  ok "feature flag is '${FLAG_STATE}' -- the fault is not in flag-guarded code"
fi

# ---------------------------------------------------------------------------
# Record what we are rolling back FROM. If this rollback itself goes wrong,
# this is the only description of the broken state that will still exist.
# ---------------------------------------------------------------------------

say "Recording the current state"

mkdir -p "$BACKUP_DIR"
STATE_FILE="${BACKUP_DIR}/rollback-from-${STAMP}.txt"
{
  echo "rolled back at: $(date -Is)"
  echo "container:      ${CONTAINER}"
  echo "image before:   $(docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null || echo 'container not running')"
  echo "image tag:      $(docker inspect -f '{{.Config.Image}}' "$CONTAINER" 2>/dev/null || echo n/a)"
  echo "restart count:  $(docker inspect -f '{{.RestartCount}}' "$CONTAINER" 2>/dev/null || echo n/a)"
  echo "flag:           ${FLAG_STATE}"
  echo
  echo "--- last 200 log lines before rollback ---"
  docker logs --tail 200 "$CONTAINER" 2>&1 || echo "(no logs)"
} > "$STATE_FILE"
ok "wrote ${STATE_FILE}"

# The content is bind-mounted and irreplaceable, and a rollback is exactly the
# kind of moment where something unexpected writes to it. Cheap insurance.
if [ -d "${DEPLOY_DIR}/data" ]; then
  tar -czf "${BACKUP_DIR}/data-${STAMP}.tar.gz" -C "$DEPLOY_DIR" data \
    && ok "backed up data/ to ${BACKUP_DIR}/data-${STAMP}.tar.gz" \
    || warn "could not back up data/ -- continuing, but be careful"
fi

# ---------------------------------------------------------------------------
# Roll back.
# ---------------------------------------------------------------------------

say "Restoring the ${BASELINE_VERSION} image"

# Point the compose service's image name at the preserved image by retagging.
# This avoids editing docker-compose.yml, which would leave the deploy dir in a
# modified state that the next deploy would silently overwrite or conflict with.
COMPOSE_IMAGE="$(docker inspect -f '{{.Config.Image}}' "$CONTAINER" 2>/dev/null || echo '')"
if [ -z "$COMPOSE_IMAGE" ] || [ "$COMPOSE_IMAGE" = "$ROLLBACK_IMAGE" ]; then
  COMPOSE_IMAGE="snfx-online:latest"
fi

docker tag "$ROLLBACK_IMAGE" "$COMPOSE_IMAGE" \
  || die "could not retag $ROLLBACK_IMAGE as $COMPOSE_IMAGE"
ok "retagged $ROLLBACK_IMAGE -> $COMPOSE_IMAGE"

# --no-build is the point of the whole exercise. Rebuilding would compile the
# 5.0 source that is still sitting in the deploy dir, which is precisely what
# we are trying to stop running.
say "Restarting the container"
docker compose up -d --no-build --force-recreate "$CONTAINER" \
  || die "compose failed to bring the container up. Check: docker compose logs ${CONTAINER}"

# ---------------------------------------------------------------------------
# Verify. A rollback that is not verified is a hope.
# ---------------------------------------------------------------------------

say "Verifying"

HEALTHY=""
for _ in $(seq 1 30); do
  sleep 2
  STATUS="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo unknown)"
  RUNNING="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)"
  if [ "$STATUS" = "healthy" ] || { [ "$STATUS" = "unknown" ] && [ "$RUNNING" = "true" ]; }; then
    HEALTHY="yes"
    break
  fi
done
[ -n "$HEALTHY" ] || die "container did not become healthy. Logs: docker logs --tail 100 ${CONTAINER}"
ok "container is up"

# Ask the running process what it is, rather than trusting the tag we just set.
RUNNING_VERSION="$(docker exec "$CONTAINER" node -p "require('/app/package.json').version" 2>/dev/null || echo unknown)"
if [ "$RUNNING_VERSION" = "$BASELINE_VERSION" ]; then
  ok "running version is ${RUNNING_VERSION}"
else
  die "expected ${BASELINE_VERSION} but the container reports '${RUNNING_VERSION}'.
    The rollback did not take. Do not walk away from this."
fi

HEALTH_BODY="$(docker exec "$CONTAINER" wget -qO- http://127.0.0.1:3000/api/health 2>/dev/null || echo '')"
case "$HEALTH_BODY" in
  *'"ok"'*|*'"status":"ok"'*) ok "/api/health responded ok" ;;
  '')                         warn "could not reach /api/health from inside the container" ;;
  *)                          warn "/api/health returned an unexpected body: ${HEALTH_BODY}" ;;
esac

# The content file is the thing most worth losing sleep over, so check it
# parses rather than merely exists -- a truncated write leaves a file behind.
if docker exec "$CONTAINER" node -e "JSON.parse(require('fs').readFileSync('/app/data/content.json','utf8'))" 2>/dev/null; then
  ok "data/content.json still parses"
else
  warn "data/content.json did not parse. Restore from ${BACKUP_DIR}/data-${STAMP}.tar.gz"
fi

say "Rolled back to ${BASELINE_VERSION}"
cat <<EOF

    The 5.0 SOURCE is still in ${DEPLOY_DIR}; only the running image changed.
    That is deliberate -- it keeps a redeploy cheap once the fault is fixed.

    WHAT THIS DID NOT RESTORE: the database.
    This script rolls back the application. The site's posts are rows in
    blog_posts in the ${PG_CONTAINER} container, which is untouched -- both
    by the fault and by this rollback. That is usually what you want, and it
    is stated here because the backup tarball contains a data/ directory
    holding a posts.json, which makes it look as though the posts travel with
    the application. They do not. data/posts.json has been stale since May and
    is not what the site reads.

    If the database is what is actually wrong, this script will not help and
    restoring the wrong thing will cost time you do not have. Dumps taken
    before each deploy live alongside the tarballs:
      ls -1t ${BACKUP_DIR}/*.sql.gz 2>/dev/null | head -3
    Restore one deliberately, never as part of a reflex rollback:
      zcat <dump>.sql.gz | docker exec -i ${PG_CONTAINER} psql -U ${PG_USER} -d ${PG_DB}

    Do not delete:
      image  ${ROLLBACK_IMAGE}
      tag    ${BASELINE_TAG}
    They are the only fast path back to ${BASELINE_VERSION}.

    State captured from the broken container: ${STATE_FILE}

EOF
