# Manual full checkpoint and deployment

This host-only route is deliberately separate from Athena's installed update
executor. It does not use that executor's automatic recovery behavior and has no
live restore command. If post-deploy acceptance fails, stop and use the operator's
reviewed manual restore procedure against the named checkpoint.

## Prerequisites

Run on the Linux deployment host with:

- Node.js 24.20.0 or later (enforced by the script), Docker Engine, Docker Compose v2 and GNU tar.
- `sqlite3` CLI for SQLite's online `.backup` and `PRAGMA integrity_check`, plus
  `lsof` for a host-process open-file inventory.
- Docker access to the already-running app, operator, Kometa and database
  containers; the pinned archive-helper image must already be loaded.
- Enough private storage for four saved images, a PostgreSQL custom-format
  dump, six writable-mount archives, OpenClaw configuration and a SQLite copy.
- An operator-reviewed JSON config that records the actual Compose project,
  file, services, container names, mount mapping, database identity and image
  references. Do not copy identity values from another installation.
- The release manifest, pinned public key, and signed app archive; also the
  signed operator archive when the signed release includes one.

The config is a private host file, mode `0600`; checkpoints and their
configuration/database contents are private, mode `0700`. Do not put instance
credentials or actual deployment paths in this repository.

## Reviewed config

Required top-level values:

| Key | Meaning |
|---|---|
| `schemaVersion` | Integer `1` |
| `deployDir`, `composeFile`, `checkpointDir`, `openclawConfigDir`, `cronDb` | Existing absolute paths on the host |
| `projectName` | The reviewed Compose project |
| `containers` | Exact `app`, `operator`, `kometa`, and `database` container names |
| `services` | Compose service names `app` and `migration`; `operator` is required when the release signs an operator image |
| `database` | Exact database `name` (verified against the database container's `POSTGRES_DB`), dump `user` (verified against the live database owner), reviewed administrative `adminUser`, absolute `dataDir` in the disposable DB container, explicit `restoreTmpfsSize`, and `restoreRoles` needed by the dump (including `user`) |
| `images.appRepository`, `images.operatorRepository` | Local repository refs used to tag the signed image digests |
| `images.archiveHelper` | Already-loaded immutable `name@sha256:<digest>` image used only to archive/restore Docker named volumes in disposable containers |
| `releaseTrust.manifestUrl`, `releaseTrust.repository`, `releaseTrust.publicKeySha256` | Signed release URL, canonical `github.com/OWNER/REPOSITORY`, and SHA-256 pin of the trusted Ed25519 public key file |
| `migration.entrypoint`, `migration.args` | Reviewed argv for the release's one-off migration. For the standard app this is `node` and `["migrate/platform.js"]`; no shell string is accepted |
| `writableDestinations` | Exactly the six reviewed app paths listed below |
| `sharedKometaMounts` | Exact `{appDestination,kometaDestination}` pairs read from the reviewed live Docker inspect; every pair must resolve to the same writable host bind or named volume |

`writableDestinations` is exactly:

```json
[
  "/app/data",
  "/app/data/kometa-runner",
  "/app/kometa/separator-posters",
  "/app/kometa/workit",
  "/app/public/uploads",
  "/run/athena/requests"
]
```

The shared Kometa mapping must be populated from the actual reviewed deployment;
the script refuses an empty or mismatched mapping. The app mount inventory must
contain exactly these writable destinations. Bind mounts and named volumes are
both supported; any extra, missing or read-only destination fails before
checkpoint capture.

## Commands

All commands require `--config` with an absolute path. Operations that stop live
writers or deploy require explicit `--yes`.

### Create a checkpoint

```bash
scripts/full-checkpoint-deploy checkpoint \
  --config /private/athena/manual-deploy.json \
  pre-v5.122.1 --yes
```

The script validates Compose and the exact mount inventory, checks Kometa's
shared mount identities, stops app/operator/Kometa, verifies those containers
are stopped, confirms no remaining running container has write access to the
checkpointed storage (including overlapping bind subdirectories), runs an
`lsof` positive control and confirms no host process has files open under the
bind, OpenClaw config or cron sources, checks the
live database container's configured database name and actual database owner,
and rejects any other running container with writable mounts overlapping the
OpenClaw config or cron database sources. It also requires zero active
PostgreSQL client queries and open client transactions at the dump boundaries.
It records app/operator/Kometa/database image archives and verifies each Docker-save
config ID, dumps the configured PostgreSQL database and verifies its dump list,
archives each writable destination (including named volumes), saves OpenClaw
configuration, and takes a consistent SQLite online backup with an integrity
check. SHA-256 values for every archive and dump are stored in the checkpoint
manifest. Standalone checkpoint mode starts the three stopped writers after
the manifest is durably written.

### Verify restore readiness in disposable targets

```bash
scripts/full-checkpoint-deploy restore-dry-run \
  --config /private/athena/manual-deploy.json \
  pre-v5.122.1
```

This checks every recorded hash, validates the uncompressed Docker-save tar
archives and the compressed mount/config/cron archives, loads the saved images,
extracts archived files only beneath a temporary directory, integrity-checks
the restored cron database, confirms the checkpoint database name, owner and
system identifier match the reviewed live database, and restores the PostgreSQL
dump into a new `--network none` disposable container using the saved database image and
reviewed restore roles. Its temporary data filesystem is limited by the
reviewed `database.restoreTmpfsSize` value and the container is removed on exit.
This does not write to the live database, live mounts, config, or SQLite
database.

### Verify signed assets, checkpoint, migrate and deploy

```bash
scripts/full-checkpoint-deploy deploy \
  --config /private/athena/manual-deploy.json \
  --manifest /private/release/athena-release.json \
  --public-key /private/release/release-public.pem \
  --archive /private/release/athena-app.tar.gz \
  --operator-archive /private/release/athena-operator.tar.gz \
  pre-v5.122.1 --yes
```

Omit `--operator-archive` only when the signed manifest does not contain an
operator asset. The script checks the public-key pin, signed manifest, release
repository, archive byte counts, SHA-256 values and the signed exported-image
IDs before stopping writers. It creates the checkpoint while leaving the
writers stopped, and runs the same disposable restore dry-run before loading
the signed release images. The publisher image identity and exported archive
identity may differ; the script requires and verifies the signed
`archive.image` value. If the manifest requires migration, it runs the configured migration
argv via the reviewed Compose project/service with `--rm --no-deps` and a
unique one-off name. It then uses a temporary Compose override to select the
verified image references and recreates only the configured app service (and
operator service when that release includes an operator image), with
`--no-deps --no-build`. It checks the running app image ID and package version
against the signed release and the operator image ID when applicable, then
starts/verifies operator and Kometa. If migration or deployment fails, the
script does not restore. It leaves the app stopped after an unverified
post-migration attempt, leaves the operator stopped, starts only Kometa and
reports the failure for manual recovery. It does not start an unverified
operator image or attempt a rollback.

There is intentionally no rollback command. The restore dry-run establishes
that a human has a validated checkpoint available; it never replaces
production state. Production acceptance and any manual restore remain separate
operator actions.
