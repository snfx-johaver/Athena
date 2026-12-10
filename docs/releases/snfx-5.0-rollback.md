# Rolling back snfx 5.0

There are two levels. They answer different questions, and picking the wrong
one wastes time in an outage.

| | Level 1 — turn it off | Level 2 — restore 4.24.3 |
| --- | --- | --- |
| Time | seconds | minutes |
| Changes | one env var, one restart | the running image |
| Rebuild | no | no |
| Touches data | no | no |
| Use when | the command centre misbehaves | the fault is present with the flag **off** |

## Start here

**5.0.0 shipped with `FROST_COMMAND_CENTER_ENABLED=false`.**

So if production is misbehaving, the command centre is probably not the cause —
it is not running. What *is* new in 5.0 and runs regardless of the flag is the
shared audio path, the end-of-utterance timing, the loader gating, the
streaming speech pipeline, and the wake word models now being tracked in git.
Those are level 2 territory.

Set `SSH_PORT`, `DEPLOY_USER`, `DEPLOY_HOST`, `APP_DIR` and `PUBLIC_URL` from
private operator configuration before using these commands. Do not store their
values in the repository.

Check the flag before deciding:

```bash
ssh -p "$SSH_PORT" "$DEPLOY_USER@$DEPLOY_HOST" \
  "docker exec snfx-online sh -c 'echo \$FROST_COMMAND_CENTER_ENABLED'"
```

If it prints `true`, someone enabled it — do level 1. If it prints nothing or
`false`, level 1 will change nothing, so go to level 2.

## Level 1 — turn the feature off

```bash
ssh -p "$SSH_PORT" "$DEPLOY_USER@$DEPLOY_HOST"
cd "$APP_DIR"
sed -i 's/^FROST_COMMAND_CENTER_ENABLED=.*/FROST_COMMAND_CENTER_ENABLED=false/' .env
grep FROST_COMMAND_CENTER_ENABLED .env      # confirm before restarting
docker compose up -d snfx-online
```

Verify:

```bash
curl -s "$PUBLIC_URL/api/settings/public" | grep -o '"frostCommandCenter":[^,}]*'
```

It should report the feature disabled. The site is now behaving as 4.24.3 did
in every respect the flag controls.

## Level 2 — restore the 4.24.3 image

```bash
ssh -p "$SSH_PORT" "$DEPLOY_USER@$DEPLOY_HOST"
bash "$APP_DIR/scripts/rollback-snfx-5.0.sh"
```

The script refuses to start if the preserved image is missing, checks that
*before* touching the running container, captures the broken container's logs
first, restarts with `--no-build`, and then verifies that the container
actually reports `4.24.3` rather than assuming the retag worked.

### What it does not touch

- **`data/`** — the live site content. It is bind-mounted, it is newer than
  anything in git, and the repository copy is stale. Nothing in the rollback
  writes to it. It is backed up first anyway.
- **`public/uploads/`** — also bind-mounted, also the only copy.
- **The 5.0 source in the deploy directory** — only the running image changes.
  That is deliberate: it keeps a redeploy cheap once the fault is understood.

### Never delete these

```
image  snfx-rollback:pre-snfx-5.0.2-5.0.0   roll back to 5.0.0 (flag-off 5.0)
tag    v5.0.0

image  snfx-rollback:pre-snfx-5.0-4.24.3   the pre-5.0 rollback target
tag    pre-snfx-5.0-4.24.3                 (commit 083a450, version 4.24.3)

image  snfx-rollback:pre-snfx-5.0-4.24.0   superseded, kept anyway
image  snfx-rollback:pre-snfx-5.0          same image, original tag name
tag    pre-snfx-5.0                        (commit cb48676, version 4.24.0)
```

There are two different rollbacks available and they answer different
questions. `pre-snfx-5.0.2-5.0.0` goes back to an earlier 5.0 build, which is
what you want if a patch release misbehaves. `pre-snfx-5.0-4.24.3` leaves 5.0
entirely and returns to the last 4.x, which is what you want if the release
itself is the problem. Reach for the second one only if the first does not fix
it, because it also gives up the voice and performance work.

The 4.24.0 image carries two tags because the deploy script used to preserve
under a fixed name. Deploying 5.0.0 moved `snfx-rollback:pre-snfx-5.0` off the
4.24.0 image and onto the 4.24.3 one, which left the 4.24.0 image dangling and
one `docker image prune` away from deletion. It was re-tagged by hand as
`snfx-rollback:pre-snfx-5.0-4.24.0`, and the deploy script now stamps the
version into the tag and refuses to move an existing one. Deploying 5.0.2
confirmed the fix: it created `pre-snfx-5.0.2-5.0.0` and left all four earlier
tags pointing where they were. Both 4.24.0 names are correct; either reaches
the image.

Production moved from 4.24.0 to 4.24.3 while 5.0 was being built, so the
original pair is no longer the state production was in — rolling back to it
would silently revert three shipped releases along with 5.0. It is kept rather
than deleted, and `ROLLBACK_IMAGE=snfx-rollback:pre-snfx-5.0` selects it if it
is ever genuinely wanted.

They *are* the rollback. Without them, going back to 4.24.3 means checking out
the tag and rebuilding from source — minutes instead of seconds, and it needs a
working build at a moment when something is already wrong.

## If the script cannot run

```bash
cd "$APP_DIR"
docker tag snfx-rollback:pre-snfx-5.0-4.24.3 snfx-online:latest
docker compose up -d --no-build --force-recreate snfx-online
docker exec snfx-online node -p "require('/app/package.json').version"   # expect 4.24.3
```

`--no-build` is the important part. A rebuild would compile the 5.0 source
still sitting in the deploy directory — precisely the code being rolled back.

## If the preserved image is also gone

```bash
cd "$APP_DIR"
git fetch --tags
git checkout pre-snfx-5.0-4.24.3
docker compose up -d --build snfx-online
```

Slower, and it needs the build to succeed. This is the path the preserved image
exists to avoid.

## Verifying either level

```bash
docker inspect -f '{{.State.Health.Status}}' snfx-online     # healthy
docker exec snfx-online node -p "require('/app/package.json').version"
curl -sf "$PUBLIC_URL/api/health"
curl -so /dev/null -w '%{http_code}\n' "$PUBLIC_URL/"       # 200

# content survived and still parses
docker exec snfx-online node -e \
  "JSON.parse(require('fs').readFileSync('/app/data/content.json','utf8'));console.log('ok')"

# the container can WRITE its bind mounts -- this host has had an EACCES
# crash-loop that a health check did not catch, because the failure only
# appears when the app first tries to write
docker exec snfx-online sh -c 'touch /app/data/.w && rm /app/data/.w && echo data-writable'
docker exec snfx-online sh -c 'touch /app/public/uploads/.w && rm /app/public/uploads/.w && echo uploads-writable'
```

## Backups

Every deploy writes `.deploy-backup/<label>-<timestamp>.tar.gz` before
extracting anything, and refuses to continue if the backup was not created.
Rollbacks write `.deploy-backup/rollback-from-<timestamp>.txt` containing the
broken container's image ID, restart count, flag state and last 200 log lines —
usually the only surviving record of *why* the rollback happened.
