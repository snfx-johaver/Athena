# Manual full checkpoint and deployment

This host-only route is deliberately separate from Athena's installed update
executor. It does not use that executor's automatic recovery behavior and has no
live restore command. If post-deploy acceptance fails, stop and use the operator's
reviewed manual restore procedure against the named checkpoint.

## Prerequisites

Run on the Linux deployment host with:

- Node.js 26.15.1 or later (enforced by the script), Docker Engine, Docker Compose v2 and GNU tar.
- Root or equivalent host privileges for Docker inspection and PostgreSQL HBA
  fencing, complete `lsof` inventory, bind-file metadata and private checkpoint
  capture.
- `sqlite3` CLI for SQLite's online `.backup`; Node's built-in `node:sqlite`
  performs the read-only `PRAGMA integrity_check`. `lsof` provides the
  host-process open-file inventory.
- Docker access to the already-running app, operator, Kometa, Gateway and
  database containers; the pinned archive-helper image must already be loaded.
- Enough private storage for five saved images, a PostgreSQL custom-format
  dump, six writable-mount archives, OpenClaw configuration, a SQLite copy,
  and the reviewed deployment/runtime files.
- An operator-reviewed JSON config that records the actual Compose project,
  ordered Compose files, active image selection, services, container names,
  mount mapping, database identity, recovery lock and image references. Do not
  copy identity values from another installation.
- The release manifest, pinned public key, and signed app archive; also the
  signed operator archive when the signed release includes one.

The config is a private host file, mode `0600`; checkpoints and their
configuration/database contents are private, mode `0700`. Do not put instance
credentials or actual deployment paths in this repository.

## Reviewed config

Required top-level values:

| Key | Meaning |
|---|---|
| `schemaVersion` | Integer `2` |
| `deployDir`, `composeFiles`, `activeImageFile`, `checkpointDir`, `openclawConfigDir`, `cronDb`, `recoveryLock` | Existing absolute paths on the host; Compose files are ordered and the lock is the host's existing recovery lock |
| `runtimeMetadataFiles`, `extraHostFiles` | Arrays (empty when none) of absolute regular-file paths, including runtime/image-selection metadata and operator-selected files needed to reconstruct the deployment |
| `projectName` | The reviewed Compose project |
| `containers` | Exact `app`, `operator`, `kometa`, `gateway`, and `database` container names |
| `auxiliaryWriterContainers` | Optional, operator-reviewed list of additional writer container names outside Compose; omitted or empty when none |
| `services` | Compose service names `app` and `migration`; `operator` is required when the release signs an operator image |
| `database` | Exact database `name` (verified against `POSTGRES_DB`), application login `user`, database `owner`, reviewed administrative `adminUser`, exact `writerContainers` allowed during deployment, absolute disposable-container `dataDir`, `restoreTmpfsSize`, `restoreMemoryLimit`, and `restoreRoles` needed by the dump (including app login and owner unless owner is admin) |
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

The active-image file is a Compose services override. The recovery lock path
must be the same exclusive lock used by other host recovery operations.
Image repository names must not be bare digest algorithms (`sha256`, `sha384`
or `sha512`); these malformed inputs are rejected before stopping writers.
Runtime metadata and `extraHostFiles` must include every reviewed file needed to
reconstruct Compose/runtime selection, including operator-selected external
files; each is archived with its path, mode, owner/group IDs and SHA-256.
The deployment config itself, ordered Compose inputs, and active-image selection
are included automatically. These are stored only in the private checkpoint,
not in the repository.

The shared Kometa mapping must be populated from the actual reviewed deployment;
the script refuses an empty or mismatched mapping. The app mount inventory must
contain exactly these writable destinations. Bind mounts and named volumes are
both supported; any extra, missing or read-only destination fails before
checkpoint capture.

Auxiliary writer names must be unique and must not collide with any reviewed
core or database container. The script captures each auxiliary container's
original running state and immutable image ID, stops it gracefully with the
other writers, and includes the state inventory in the durable checkpoint.
After a verified deployment, only auxiliaries that were originally running are
restarted, and only if their image ID is unchanged. The restore dry-run checks
that the checkpoint's auxiliary inventory still matches the reviewed config
and current container images.

## Commands

All commands require `--config` with an absolute path. Operations that stop live
writers or deploy require explicit `--yes`.

### Create a checkpoint

```bash
scripts/full-checkpoint-deploy checkpoint \
  --config /private/athena/manual-deploy.json \
  pre-v5.122.1 --yes
```

The script validates normal Compose config and the exact mount inventory,
checks Kometa's shared mounts and Gateway's writable native-config mount, then
captures the original running state of app/operator/Kometa/Gateway and any
reviewed auxiliary writers and installs a temporary PostgreSQL HBA fence that
rejects new TCP clients to the target
database. After the original HBA is durably checkpointed, it stops those
writers gracefully, confirms no other container or host process can write
protected data, waits for all existing database client sessions to drain, and
then asserts there are no active queries or transactions before archiving.
In-flight queries can finish or close as writers shut down; any client that
remains (including host-routed proxies) makes the checkpoint fail closed. It
never force-disconnects a database network, escalates an unresponsive writer
to a forced kill, or terminates a PostgreSQL backend. The fence remains active
through snapshot capture, and standalone checkpoint cleanup restores the exact
original HBA and service states. If fencing cleanup cannot be verified,
writers are left stopped.
The host file-aware `lsof` controls still reject open handles in bind sources,
named-volume mountpoints, OpenClaw config, cron and deployment inputs.

It verifies database name, actual owner and system identifier; saves and
validates app/operator/Kometa/Gateway/database image archives; dumps PostgreSQL
as the reviewed admin and checks the dump list; archives all six writable
destinations (including named volumes); saves OpenClaw configuration and a
WAL-consistent SQLite online backup with an integrity check; and archives the
reviewed deployment files with path, mode, owner/group IDs and per-file hashes.
The OpenClaw archive uses GNU tar `--hard-dereference` so hardlinked files are
stored as regular file contents. Symbolic links remain links; the strict restore
type, path and symbolic-link guards are unchanged.
Before the first HBA mutation, the original HBA bytes and a recovery record
containing its container path, mode, owner/group IDs and SHA-256 are written
privately into the checkpoint and flushed to disk. These recovery artifacts
remain available even if the host stops before the full manifest is written.
Before stopping any writer, its original running state and each auxiliary
writer's image ID are also written to a private, flushed recovery file. This
file is hashed and checked against both the manifest and reviewed config during
restore readiness.
SHA-256 values for every checkpoint artifact are recorded in the private
manifest. Image archives are bound to the exact runtime image ID: classic
Docker-save archives match the config digest directly, while OCI archives
verify the runtime descriptor and its digest-linked path to the saved config.
Standalone checkpoint mode restores the original HBA file and exact original
writer states only after the complete manifest is written.
Before stopping production writers, it creates a uniquely named disposable
Docker volume, exercises the pinned helper's extraction and archive commands,
checks the marker's recovered bytes, and verifies that the test volume was
removed.

### Verify restore readiness in disposable targets

```bash
scripts/full-checkpoint-deploy restore-dry-run \
  --config /private/athena/manual-deploy.json \
  pre-v5.122.1
```

This checks every recorded hash, verifies the HBA snapshot against its recovery
metadata, validates the uncompressed Docker-save tar
archives and the compressed mount/config/cron/deployment archives, and extracts
all checkpointed files only beneath a temporary directory. It verifies
deployment-file hashes, modes and ownership, integrity-checks the restored cron
database, confirms database name/owner/system ID against the reviewed live
database, and restores the PostgreSQL dump into a `--network none` disposable
container. The exact saved image identities must already be available locally;
the dry-run does not load images into the host daemon. The disposable container
uses `--network none`, trust authentication inside that networkless disposable
container (no password or host credential file), explicit memory/tmpfs bounds
rechecked against currently available memory, `--rm`, and verified cleanup.
The bounded tmpfs is a sticky world-writable parent; `PGDATA` is its `/restore`
child, allowing non-root images to create their own private database directory.
Readiness requires TCP loopback, not initdb's temporary UNIX-socket server.
Existing schema3 checkpoints remain readable with all original integrity
checks, but cannot establish auxiliary-writer recovery when the reviewed config
requires it. New schema4 checkpoints must include durable writer-state metadata.
It does not write to live database/mount/config/SQLite state.

### Checkpoint and set interactive native model slots

The separate host-only slot operation changes only the `id_slot` parameter for
the current primary model of each of `frost-mind` and `frost-voice`. Supply
both reviewed provider/model references explicitly; the command refuses a
different primary model or an existing conflicting slot. It does not edit cron,
model policy, provider definitions or other agents. These are agent/model
parameters, not session-specific reservations: any invocation using that agent
and model can receive the slot, including background work. The config must be strict
JSON and the Gateway image must support the stock `openclaw.mjs config validate`
command without network access or declared image volumes.

```bash
node scripts/full-checkpoint-native-slots.cjs apply \
  --config /private/athena/manual-deploy.json \
  --mind-model PROVIDER/MIND_MODEL --voice-model PROVIDER/VOICE_MODEL \
  --yes pre-interactive-slots
```

Use the normal fresh operational preflight before running this command, including
current release identities, active tasks, other maintenance and scheduled work.
It holds the existing host recovery lock, creates a full checkpoint, and runs its
isolated restore check while the reviewed writers remain stopped and the database
fence remains active. It compares the native config with the checkpoint, checks
the stopped-writer window, validates the candidate using the captured Gateway
image in a networkless read-only container, then publishes a same-directory
rename. It preserves config metadata and checks the authored content and service
health after restarting the original writer set. The rename and revision guard
are **not** atomic compare-and-swap; the stopped-writer checks are operational
guards, not proof of exclusive slot reservation.

On failure, the command attempts to re-fence and stop writers as needed, restores
the original bytes only if the target still matches its own candidate, checks
against the checkpoint, and restores original writer states. If those checks or
recovery fail, it reports an unverified outcome rather than overwriting another
change. A host/process interruption can leave writers stopped, the database fence
active, and private `.athena-slot-*` files in the native config directory; use
the checkpoint and the existing manual recovery procedure, and inspect the state
before any retry. A successful config readback does not establish model request
routing, cache reuse, latency, or background-slot isolation; those require
separate measured acceptance. Config validation without the Gateway's live
plugin mounts and environment does not establish that those resources are ready.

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
operator asset. The script checks the pinned public key, signed manifest, repository, archive
byte counts, hashes and exported-image IDs before stopping writers. It creates
the checkpoint while leaving writers stopped, then runs the disposable restore
dry-run before loading signed release images. The publisher image identity and
exported archive identity may differ; it verifies the signed `archive.image`.
The existing active Board Publisher must be explicitly selected from the
checkpointed OpenClaw bind mount and the native config must be JSON. The host
requires GNU `cp` and `tar`, `getfacl`, and `getfattr`. Both the previous and
new Publisher sources must keep symbolic-link targets inside their source roots.
The stock Gateway reports its effective config path with `openclaw config file`;
it must be inside the reviewed bind mount. Other Gateway mounts may coexist
only when they do not overlap the config file, the selected Publisher source,
or the newly staged source. A separate nested mount is not captured merely
because its container destination lies below the config mount.
The deploy packages the Publisher source from the verified app image without
app mounts, installs dependencies with `npm ci` from the package lockfile on the
host, verifies the old source against the checkpoint, and stages the result
inside the Gateway mount.
While writers are stopped it validates a same-directory candidate with stock
OpenClaw, checks its content, owner, mode, ACLs and extended attributes, then
renames it into place. Gateway startup and reload must preserve the config and
select the staged source. Before alignment, the deploy waits up to four minutes
for Gateway health (when a Docker healthcheck exists) and an active Publisher
runtime; a stopped Gateway, invalid inspection or unresolved diagnostic fails
the deployment. The complete staged file inventory is checked before and after
reload. That inventory includes lockfile-installed dependency files;
it is not wholly sourced from the signed app image. The stock runtime digest is
not the staged file manifest.
An informational stock diagnostic that an explicitly configured Publisher
overrides a global duplicate is accepted only when the configured root and
reported selected entry agree. Other or ambiguous diagnostics remain blocking.
The rename is atomic, but the preceding hash and writer checks are not a
compare-and-swap and cannot exclude an uncooperative concurrent writer.
It writes the signed app/operator refs into the checkpointed active-image
selection and verifies that an ordinary Compose config resolves to those refs;
the selection persists after the script exits. A required migration runs in a
uniquely named, disposable container using the verified signed app image and
the database container's network namespace. The HBA fence allows only loopback
to reach the original authentication rules; the app's existing database
settings are read in memory, with only `PG_HOST` and `PG_PORT` changed for
loopback. The required database environment is piped to Docker through
`/dev/stdin` and is never placed in argv or a host file. After migration, the
original HBA file is restored byte-for-byte, reloaded, checked for parse
errors, and verified with a credentialed loopback connection before normal
published-port app startup. No HBA authentication rule is added or weakened.
If selection, migration, HBA verification or deployment fails, the fence
stays closed and writers remain stopped for manual recovery; no unverified
operator is started.

On an interrupted Publisher switch, once any stale host recovery lock has been
resolved under the operator's reviewed procedure, run:

```bash
scripts/full-checkpoint-deploy recover-publisher \
  --config /private/athena/manual-deploy.json --yes NAME
```

This stops writers and restores only the Publisher config from the named verified
checkpoint, if its current hash and metadata match the transaction. It refuses to overwrite an unexpected change.
Recovery identifies the config from the checkpoint journal, so the Gateway may
already be stopped; the current mount layout must still pass the same path checks.
Writers remain stopped: this is not a full app, database, or deployment rollback.
The restore dry-run never replaces production state; full checkpoint recovery
and production acceptance remain separate operator actions.
