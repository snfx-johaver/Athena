# Athena installation, updates and recovery

For a new deployment's service choices, full-stack prerequisites, OpenClaw
configuration and native workspace layout, start with the
[full-stack setup guide](full-stack-setup.md). This document owns the installer,
update and recovery lifecycle; optional services are not implicitly provisioned.

A main merge normally publishes a new signed release. When intentionally
merging source changes without releasing, include `[skip release]` in the final
merge commit message. This skips only the Release job, not CI or regression.
It does not change the installed app; delivery still requires a later signed
release and the normal update procedure.

To release deferred source without another source change, manually run the
Release workflow on `main` (`gh workflow run release.yml --ref main`). Manual
dispatch intentionally overrides the push-only skip marker, but cannot publish
from another ref. It retains full Regression, exact-revision checkout, serialized
execution, signed packaging and the fresh-main/atomic-push guards. Inspect existing
runs first: a normal merge already starts a release, so do not also dispatch one
for that same delivery.

PR and push CI run `npm run ci:fast`, which includes the build. Signed releases
retain the complete Regression workflow on the exact source revision, including
unit, security integration, dependency audit and offline secrets scan.
The fast command enforces a shared 240-second execution budget across all stages,
runs at most two independent checks concurrently, prints individual durations,
and fails on a nonzero exit or deadline.
On expiry it terminates the active process tree; Windows tree cleanup has a
separate five-second ceiling. The unchanged five-minute workflow deadline leaves
one minute for checkout, dependency installation and PR-only guards.
Fast offline units share 100 seconds, with a 30-second per-suite ceiling.
The measured slow `media-processing.js`, `product-modules.js` and `navigator.js`
suites remain in the full `test:unit` graph, not the fast allowlist; CI controls
reject removing their full-regression enrollment.
Fast CI runs workflow/enrollment, offline-denial and deadline controls. Full
Regression retains the complete `test:ci-controls` command, including the slower
lint-baseline, syntax/secrets fixtures and cross-spawn contracts. No assertions
or planted failures are removed.
Browser and server module syntax checks compile with V8 `SourceTextModule` in
one flagged process per runner rather than spawning Node per module. They never
link imports or execute module bodies; classic-script checks remain unchanged.

## Module deployment packaging

The fresh installer accepts `--modules-file PRIVATE_JSON`, `--deployment-file
PRIVATE_JSON`, `--instance NAME` and `--icon-path ABSOLUTE_PNG`. The
[setup guide](full-stack-setup.md#module-selection-and-dependency-recipes)
defines their private input shapes. Core remains app/PostgreSQL16/Redis;
TubeQR/Social/Media/Architecture backends run in the app. Selected Native AI uses
the internal `gateway` service, visibly named `athena-<instance>-openclaw-1`,
and unchanged native state/policy contracts.

`scripts/athena-compose.cjs` exports `generateModuleCompose({project, modules,
media, operator, images, iconPath})`, returning `{compose, operatorConfig}`.
It resolves only supported selected dependencies from authoritative module
state; a library-only Media module adds no service. The processor is an immutable
ephemeral image, never an always-running Compose service. Existing providers
are connected in Admin before provisioning replacements is considered.

The host-only `scripts/athena-module-deployment.cjs dispatch|tick PRIVATE_CONFIG`
implements the fixed recipe lane. The optional operator supervises `dispatch`;
a named, bounded, networkless one-shot performs `tick`, including operator
recreation without killing its own receipt writer. It shares the existing
exclusive `recovery/host.lock` with signed updates; no blanket pull/upgrade or
new release authority is introduced. App requests under `requests/modules`
contain exactly `{id,kind:"module-compose",moduleId,action}`; `id` is 32 lowercase
hex characters and actions are install/enable/disable/uninstall. App-readable
receipts under `status/modules` are running/succeeded/failed. An interrupted
running receipt is UNKNOWN and is never automatically replayed.

`compose-base.json` records the reviewed Core/native/browser topology.
`host.json.moduleBaseSha256` and the existing Compose digest guard regeneration;
only the trusted executor repins a successful change. Signed update selection
remains solely in `active-image.json`. The generated private
`module-deployment.json` holds trusted recipe/image/path inputs, not another
module-state store. `deployment/manifest.json` is a sanitized derived inventory;
the single DB `modules/selection` row remains authoritative. Config/state/roots
and dependency data are retained on disable/uninstall, without volume deletion.
The module executor must recognize every saved product module, including
Communication, even when the requested deployment changes only Media.
Startup failures preserve the saved module selection while denying runtime
activity and reporting degraded health. In particular, a Media worker startup
timeout must not persist a disable. Once the worker is available, retry activation
in Admin Modules or restart the app; explicit disable/uninstall remains authoritative.

Home Automation (`home-automation`) owns the Home (`heart`) template, Car, Home
Assistant, Cameras (the stable `unifi-cameras` widget ID) and household System
security. It defaults on, including when upgrading an existing selection that
predates this module; an explicit disabled/uninstalled state is never reset.
Admin > Integrations > Home Automation groups its connections, household mapping,
vehicle mapping and widget availability. Settings remain editable while disabled.
Uninstall retains them and the Site Editor composition, but withdraws its features.

Disabling withdraws household/camera/vehicle routes and widget presentation without
deleting personal layouts. Shared Awareness excludes household evidence from both
memory and persisted caches; Navigator continues without vehicle context; Pulse
reports unavailable environment context; infrastructure and GitHub retain their
independent sources. The shared Network connection and native OpenClaw authorities
remain operator-owned, not disabled by removing this presentation module. Active
Frost views refresh availability during their normal data polling; camera requests
are denied immediately, active streams are stopped and pending stream starts are
invalidated. Local playback clears at the next viewer poll.

Every provisioned service/one-shot belongs to `athena-<instance>` and has the
same verified local fox icon. The root source context is allowlisted and excludes
private runtime state, appdata, credentials and signing material recursively.
The app never receives a Docker socket or original-library mounts.

This is **not an existing-instance adoption tool**. Migration must explicitly
map private module state, worker receipts/roots, native identities, Compose roles
and the existing database image/extensions. In particular, an existing
PostgreSQL17/AGE/vector deployment keeps that image/data/extensions; do not attach
its data to the fresh PostgreSQL16 recipe. Preserve native stock contracts and
keep a live isolated Browser alternative until the actual native flow replaces it.
Only selected disposable helper/upstream images are loaded/pulled; managed app
release/update/recovery boundaries remain unchanged.

Existing-instance `module-deployment.json` may specify
`database: {user: "<existing-role>", name: "<existing-database>"}` for the bounded
read-only module-selection query; omission uses the fresh `athena` identity.
Existing app/database configuration safeguards remain authoritative.
Independent services use the name inventory below; their actual identities
are checked per operation rather than permanently pinned. The module helper
does not change that inventory.

On an `existing-compose` deployment, enabling or disabling an already-installed
Media module validates the existing review, live app/database identities and
operator configuration without regenerating Compose or requiring a fresh-install
`compose-base.json`. The normal app/worker lifecycle handshake still controls
runtime admission. Independently updated services and their resource/mount settings
are retained. Provider provisioning, module installation/removal or changed operator
capabilities require an explicit migration; the helper fails rather than applying
fresh-install recipes to existing services. Read-only admission verifies the app's
Docker mount inventory without mounting host-only checkpoint data into the
networkless executor; deployment and recovery retain their full path checks.

ATHENA OS means **AI Tool-enabled Human-centric Network Architecture OS**.
It is the platform, not the configured instance name. `package.json.version`
is the single authoritative semantic product version.
Release tags and the lockfile must match that version. `/api/version`
retains `version` and adds product metadata; installed/latest/update availability
are private authenticated-owner status, not public configuration.

Updates are available to every authenticated active account regardless of role,
including local accounts, eligible linked Microsoft sessions and the configured
globally authorized Microsoft account. Each request checks the persisted session,
current account credentials and applicable Microsoft authorization, so revocation
applies to existing sessions too. A completed operation remains visible as
history but does not prevent a fresh preflight for the next release. Expired
sessions require sign-in.

Deployment provenance distinguishes **current observation** from **last
operation**. A fresh ready executor heartbeat includes `installed` with the
observed package `version`, Docker config `image` ID and OCI `sourceRevision`
(null when unavailable). Stale, blocked or older executors do not establish a
current image/source identity. This observation never rewrites a completed
terminal operation receipt or attributes another operation's recovery evidence
to the current image.

A new update/checkpoint operation starts a new journal record; progression and
recovery within that operation retain its evidence. Signed updates record
`releaseImage` (publisher identity), `archiveImage` (schema2 exported identity)
and resolved `targetImage`. After health, the executor verifies the actual
running version/image and records `installedVersion`, `installedImage` and the
observed OCI `sourceRevision`. Rollback records the verified restored identity
while retaining the attempted target. Publisher and exported Docker identities
may legitimately differ; the existing `releaseImageId` resolution remains
authoritative. Do not rewrite receipts with guessed current values.
Completed checkpoints also record `checkpointBytes` and `checkpointDurationMs`.
Bytes are the logical sizes of regular files in the checkpoint, including staging
files and the manifest, counting hard-linked files once; directory overhead is
excluded. Symlinks and unsupported entries fail checkpoint measurement. Duration
uses a monotonic clock and includes archive creation, checksums and measurement.
The operation journal holds the latest operation, not an append-only history.
Each operation rereads that journal under the host lock. A named backup refuses
an interrupted or recovery-required operation without changing its receipt.
Advancing app code alone does not advance the separately maintained operator;
build/qualify its packaged executor from the selected source and install it
through the operator-owned deployment procedure.

## Supported boundary

Native conversation reconciliation never replays a reserved turn. A recoverable
native terminal receipt is reconciled normally; current native execution or
write/effect custody keeps the task active. For an abandoned running or
cancellation-requested conversation, two complete, stable native observations
must show no active run, child owner, continuation claim, worker task or write
custody before local ownership can settle as `cancelled` / `orphaned`.
The original native binding, cancellation request and last native observation
remain in private task history, with **native and effect outcome UNKNOWN**.
This is not native completion, effect verification or permission to retry.
Missing, partial, busy or changing observations cannot settle an orphan.

The lifecycle supports **Linux, Node >=26.15.1, Docker Compose v2, one app
container and a dedicated PostgreSQL database**. Fresh instances use the managed
driver. An existing deployment requires the explicit reviewed driver below;
having a compatible database is not itself permission to adopt it.
Use root for host installation/checkpoints; recovery files contain credentials.
Docker is exclusively host-owned. The app receives only a writable request
directory and a **read-only host status** directory, never a Docker socket,
host binary, arbitrary command, arbitrary image selector or release URL input.

The checked-in default `docker-compose.yml` is the portable Athena app +
PostgreSQL + Redis stack. Existing installations must keep their explicitly
reviewed Compose files, project, database and runtime identities; do not apply
the fresh topology to their state or rename persisted compatibility identifiers.
Existing deployments keep their behavior and are **not automatically adopted**. Their
Updates panel can report releases, but execution is explicitly unavailable
without a provisioned compatible host executor. Do not mount their existing
database/data into the new installer or point a fresh install at production.

| Platform-owned | Instance-owned, not replaced by updates |
| --- | --- |
| Immutable app image, application code, migration entrypoint | `state/data` (including content/settings), `state/uploads`, `state/config`, `state/custom` |
| Built-in components/themes | Dedicated PostgreSQL volume under `database/` |
| Version/release validation | `state/secrets/runtime.env`, `state/secrets/database.env` |
| Host tooling in a separately maintained trusted checkout | Named private `recovery/` checkpoints, request/status directories |

The app's `/app/data` and `/app/public/uploads` paths are persistent
mount targets. Larger custom resources have independent persistent mounts;
this does not introduce a new theme/plugin discovery capability.
Ordinary configuration is JSON/database state; generated credentials are
separate private files. Integration secrets already stored by the existing app
remain within its existing encryption/storage contract and are backed up too.

## Optional native Frost source installation

The default app/database/Redis stack remains unchanged. For a **new, separate**
Linux installation that should also own its own native Gateway, the existing
source installer accepts `--with-frost`. Its private install root must be
outside the source checkout:

```sh
sudo env FROST_MODEL='provider/model' node scripts/athena-install.js \
  --local /srv/athena 9900 --start --with-frost \
  --haassist-settings-file /etc/athena/haassist-settings.json
```

Replace `provider/model` with an explicit model supported by your native
installation. Missing/invalid `FROST_MODEL` fails before creating state.
The private HA Assist settings file is required with `--with-frost`; its
`url`, `bearerToken` and `weatherEntity` values configure the generated
`haassist` source and read-only weather fast path. Store it outside the source
checkout with owner-only permissions. The bearer is written only to the
private generated native configuration, never the plugin bundle or Compose.
The retired `llama-voice` provider and `qwen3-4b-instruct-2507` model ID are
rejected before any install state is created.
`--start` builds the app, pulls the stock Gateway, checks
native configuration, and waits for database, Redis, Gateway and app health.
The host prerequisites remain Linux, Node >=26.15.1, Docker Compose v2 and the
permissions required for Docker and bind-mount ownership. Image construction
requires access to the pinned upstream images and application package downloads.
This option is source-only; signed app updates do not upgrade the Gateway.
Use `--generate-only` instead only to review artifacts without building or
starting services. Generated roots are nonempty and cannot be resumed by
rerunning the installer; use `--start` for a normal fresh installation.

The installer selects the unchanged official OpenClaw 2026.12.5 Browser image,
digest-pinned in `scripts/frost-install.cjs`, and preserves its entrypoint.
It never rebuilds or patches native core. Repository plugins and a Browser
qualifier are copied from an explicit allowlist into `native/bundle` and mounted read-only at
`/app/athena-plugins` and `/app/athena-tools`. Board Publisher uses its existing
standalone packager; sibling plugin dependencies retain their layout.
`native/bundle-manifest.json` records the stock image and every plugin/tool
file's full byte count and SHA-256. No installed container, volume, raw host
configuration, OAuth token or live guidance is read.

Stock image selection is not Browser/GitHub acceptance. Check supported
executables/connections and account authorization separately; missing binaries
must remain explicit prerequisites, not trigger a patched image or sandbox
relaxation. The Browser qualifier fails when its required executable is absent.

Only a fresh `native/state/workspace` receives the six generic guidance files,
byte-for-byte. The native bootstrap remains AGENTS/SOUL/IDENTITY/USER; the
writing and calls method files remain on-demand. There is no additional policy
authority: OpenClaw owns native execution and Athena owns transport/presentation.
Native configuration uses the candidate helper's full tools profile and
tools-mode discovery. Workshop is enabled for fresh native installations with automatic learning and
ATHENA channel notices. `ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED=false` provides an
explicit opt-out for generated candidates. Existing native disabled or denied
policies are not silently overridden. This applies only to the generated
candidate, not live native configuration.
Existing native files are never
replaced: any nonempty install target is rejected, including a retry.

Gateway credentials are generated privately, shared only with the app runtime
environment, and never written into the image build inputs. Native state is
private under `native/state`; the app never mounts it. Native state is deliberately
outside the app lifecycle's `state/` snapshot/restore boundary: app updates
must not restore a running Gateway's sessions or policy files. Back up and
maintain native state through its native owner, separately. Both Git and the
app's Docker build context exclude the generated `native/` tree.

Fresh native installs also enable native UI mode and the native-primary
presentation/Browser binding. A separate `state/secrets/native.env` exposes
only the generated publisher token to the Gateway, matching the app's ingest
token; it contains no database/admin/session credentials. Other source/account
plugins and action-consumer credentials remain opt-in. Offline bundle checks
exercise plugin dependency loading; installed native registration and authority
still need runtime qualification.
Use [the board/Browser onboarding steps](full-stack-setup.md#board-automations-and-ai-browser-acceptance)
to prepare selected disabled jobs and qualify sandbox-preserving rendering.
Neither installation nor preparation starts a board run or enables schedules.
The Gateway is reachable
on the application's Compose network, with no published host port, host
network or Docker socket. This option is **not** adoption or migration: never
use it to add another Gateway to an existing installation. Existing deployments
continue using their configured native service and private policies.

After generation, configure provider authentication and authorized optional
plugins through OpenClaw's normal private configuration/onboarding. Bundling a
plugin does not enable it or grant tools; add its `/app/athena-plugins/<id>`
load path and native configuration only for integrations you use. Keep identity,
preferences, endpoints, credentials, channels and provider settings in private
state/Admin, never edit generic source templates to encode an installation.
Select OpenClaw in ATHENA Administration after first-login credential rotation.
Gateway health/config validation is **not** proof of model authentication,
tool access, Chromium sandbox readiness or successful reasoning. Missing
provider/optional service prerequisites must be resolved at their native owner.

Follow the [full-stack setup guide](full-stack-setup.md#4-critical-openclaw-configuration)
for provider authentication, exact device pairing, native configuration and the
case-sensitive six-file workspace. Keeper, model servers, speech and home
integrations are separately selected capabilities. They are not automatically
provisioned or qualified by a native installation.

## Reconciling an installed native workspace

App updates never change private native configuration or workspaces. An
installation whose Frost workspace is not `/home/node/.openclaw/workspace` is
moved by the operator with stock OpenClaw commands and the copy-only
`scripts/frost-workspace-reconcile.cjs`. Nothing is moved or deleted: the old
workspace stays as the rollback source. Sessions and transcripts stay in each
agent's own state directory, which this procedure does not touch.

The script copies every file of the current workspace into the canonical one and
then writes the six repository guidance files over it. Where both workspaces hold
a different file, the current workspace (or repository guidance) wins and the
previous canonical file is saved under `--backup`. Canonical-only files stay in
place and are listed as `targetOnly`; review them in the dry run, because Frost
will see them after the switch (for example `MEMORY.md`, `BOOTSTRAP.md` or
skills). Links, special files and file/directory clashes are refused. A completed
rerun checks the receipt and all six guidance hashes, then does nothing; it
never copies the old workspace again. Changed guidance or a mismatched receipt
stops for operator review rather than overwriting newer files.

In Wave 3, stage the script and the six files `AGENTS.md`, `SOUL.md`,
`IDENTITY.md`, `USER.md`, `frost-writing.md` and `frost-calls.md` from the
reviewed repository revision in a private host directory writable by the
container's `node` user. Verify the staged bytes against that revision before
running; for example, from the repository root:

```sh
S=/absolute/private/reconcile
for f in AGENTS.md SOUL.md IDENTITY.md USER.md frost-writing.md frost-calls.md; do
  cmp "integrations/openclaw/native-guidance/$f" "$S/guidance/$f" || exit 1
  sha256sum "integrations/openclaw/native-guidance/$f" "$S/guidance/$f"
done
cmp scripts/frost-workspace-reconcile.cjs "$S/frost-workspace-reconcile.cjs" || exit 1
```

For this run, the coordinator includes both `agents.defaults.workspace` and
`agents.entries.frost.workspace` in the **single W2 `config.patch`**, setting
them to `/home/node/.openclaw/workspace`. Do not issue separate `config set`
writes in W3. Quiesce ingress and agent work throughout W2 and W3 so Frost
cannot use the canonical workspace before the copy is verified.

Before W2, record the effective workspaces from `agents list --json`, both
workspace settings and the Frost legacy path; preserve the output privately.
The reported legacy path is
`/home/node/.openclaw/frost-native-5122rc/workspaces/frost-mind`, but verify it
rather than assuming it. Check that changing the default does not change any
other agent's effective workspace and that no other agent uses the canonical
workspace. Stop if either check fails. Stop the gateway and create the verified
native checkpoint **before** W2; the application's pre-install checkpoint
excludes native state. Keep the checkpoint private because it contains
credentials. Restart the gateway and verify it is ready before the coordinator
uses the live Gateway route for the single W2 patch; keep ingress and agent
work quiesced throughout. `config.patch` cannot reach a stopped gateway.

After W2, stop the gateway again and confirm it is stopped before copying.
Use the recorded pre-W2 Frost path for `OLD`, not the now-current canonical
workspace. For a completed rerun, retain that original path from the receipt.
`gateway` is the generated Compose service name; confirm it for the installation.

```sh
S=/absolute/private/reconcile
N=/home/node/.openclaw
oc() { docker compose run --rm --no-deps -v "$S:/reconcile" gateway "$@"; }

# Before W2, record these outputs privately:
oc node /app/openclaw.mjs config get agents --json
oc node /app/openclaw.mjs agents list --json
docker compose stop gateway
docker compose ps -a gateway
oc node /app/openclaw.mjs backup create --verify --output /reconcile
docker compose up -d gateway
docker compose ps gateway
docker compose exec -T gateway node /app/openclaw.mjs gateway call health --json
# Once ready, coordinator executes the single W2 config.patch through the live
# Gateway route; keep ingress quiesced. Verify its outcome before proceeding.

# W3, after W2 has completed:
docker compose stop gateway
docker compose ps -a gateway
oc node /app/openclaw.mjs config validate
oc node /app/openclaw.mjs config get agents.defaults.workspace --json
oc node /app/openclaw.mjs config get agents.entries.frost.workspace --json
oc node /app/openclaw.mjs agents list --json
# Confirm both settings and Frost resolve to "$N/workspace", all other agents
# retain their recorded workspaces, and the gateway is stopped. Set OLD to the
# recorded pre-W2 Frost path, then review the dry run before applying.
: "${OLD:?Set OLD to the recorded pre-W2 Frost workspace}"
oc node /reconcile/frost-workspace-reconcile.cjs --from "$OLD" --to "$N/workspace" \
  --guidance /reconcile/guidance
oc node /reconcile/frost-workspace-reconcile.cjs --from "$OLD" --to "$N/workspace" \
  --guidance /reconcile/guidance --apply --backup "$N/migration-backups/canonical-workspace"
# Verify the receipt and the six target hashes against the staged guidance:
oc node /reconcile/frost-workspace-reconcile.cjs --from "$OLD" --to "$N/workspace" \
  --guidance /reconcile/guidance
oc node /app/openclaw.mjs config validate
oc node /app/openclaw.mjs agents list --json
docker compose up -d gateway
docker compose ps gateway
```

Run one command at a time and stop on the first failure or unexpected state.
Compare the post-W2 and post-copy agent lists with the pre-W2 record; only
Frost's workspace may differ. An agent without its own `workspace` follows
`agents.defaults.workspace`. Do not resume ingress until the copied guidance
and gateway health are verified. If W2, the copy or verification fails, keep
ingress quiesced and follow the native checkpoint's matching restore procedure
to recover the pre-W2 configuration and workspace; account for all W2 changes,
not only the workspace settings. If copying failed before the receipt was
written, do not treat a rerun as completed: restore before retrying with a new
backup path. A completed rerun reports `alreadyReconciled: true` and does not
change workspace or backup files.

## Release trust, not an invented release feed

The main release workflow publishes signed app and operator Docker archives
alongside the changelog in GitHub Releases. It requires the publisher's existing
Ed25519 private key in the `ATHENA_RELEASE_SIGNING_KEY` Actions secret. It builds
the exact release-tag tree, verifies image package versions, signs image IDs,
archive SHA-256 and exact compressed byte counts, uploads all assets to a draft,
and only then publishes the release. Failed packaging does not publish an
incomplete "latest" release. Keep the signing key away from the app and instance.

Production JavaScript is cached as immutable for seven days. When changing a
client module, bump its versioned import and the importing entrypoint references
in both HTML pages so existing browsers actually load the released behavior.

The former Linux-only exception for **GHSA-ghv9-86vm-4v8m expired on
2026-12-03 00:00 UTC** and has not been extended. The application now pins
`cross-spawn` 7.1.2 to upstream commit
`9bfd202a902078177b7e80d5eed4514ee6efc2d0` using a GitHub source archive and
the lockfile's SHA-512 integrity, because the configured package mirror did not
provide the compatible fixed release. This preserves the CommonJS API used by
the MCP SDK and ESLint rather than forcing the incompatible version 8 API.
`tests/cross-spawn-backport.js` exercises real MCP stdio initialization and,
on Windows, literal batch arguments and rejected command-separator line breaks.
This pin changes Athena's dependency closure, not the independent OpenClaw
installation. Full dependency auditing, regression and signed publication
remain mandatory; see `scripts/audit-exceptions.js`. Return to a registry
release only after verifying the same fix, compatibility and lockfile integrity.

No local feed, registry, release container or GitHub Actions runner is required
on installations. Configure the repository API and an independently verified
public key:

```dotenv
ATHENA_RELEASE_URL=https://api.github.com/repos/OWNER/REPOSITORY/releases/latest
ATHENA_RELEASE_REPOSITORY=github.com/owner/repository
ATHENA_RELEASE_PUBLIC_KEY_FILE=/etc/athena/release-public.pem
```

Private repositories use the app's enabled GitHub integration credential or
`ATHENA_RELEASE_GITHUB_TOKEN_FILE`, a private read-only token-file mount. The
host executor independently needs `githubTokenFile` under its private lifecycle
root. The managed installer copies a supplied token file into private state and
mounts just that file read-only for the app. Neither a URL nor the signed
manifest contains a token. Public repositories need no credential or source
change; remove private credential configuration when no longer needed.

The app checks at startup and **once per hour**, single-flight. This discovers
updates; it never schedules installation. Manual checks remain available.
Apply still requires a fresh verified manifest and explicit administrator
request, with independent host validation, backup, health and recovery.
Athena updates the app only: PostgreSQL, Redis and OpenClaw remain separately
maintained Docker/Compose services. Athena does not select or install their
upgrades. Keep PostgreSQL extension/major-version compatibility and native
image build requirements with those service owners. Existing installations use
version 2 reviews, which resolve current service names and capture identities/configuration
for each operation, not as permanent independent-integration approval rules.
Existing database identity, app configuration and native-readiness checks remain.

The Redis Compose recipes and regression service pin `redis:8.12.0-alpine`,
including the RediShell (CVE-2025-49844) fix and subsequent security fixes.
Keep Lua scripting enabled for BullMQ. Before replacing an existing Redis
container, preserve its persistence configuration and pending Social and
agent-dispatch jobs; the fresh core recipe disables persistence, so a restart
alone does not preserve its queued work. Existing 7.x installations require
an operator-reviewed major-version upgrade, not a blind image replacement.
App updates do not apply this Redis version to an existing installation.

The core PostgreSQL recipe pins `postgres:16.16-alpine`, a same-major security
update within its existing PostgreSQL 16 line. This default does not replace or
downgrade an existing database; newer major versions and extension-bearing
images remain the database operator's separately reviewed responsibility.

GitHub schema-version 2 manifests bind `repository`, immutable Docker
`image` (`sha256:...`), and `archive` (`name`, `bytes`, `sha256`), plus the
optional operator image/archive. Names are fixed `athena-app.tar.gz` and
`athena-operator.tar.gz`; no arbitrary download URL or command is accepted.
Each archive also signs its exported configuration identity as `archive.image`:
classic Docker stores use that configuration digest, while containerd stores
can retain the publisher's index digest. The executor selects only an exact
signed local identity, never an imported mutable tag. Packaging reads and hashes
the actual exported configuration instead of assuming Docker's local ID survives
an image-store change.
Image archives are bounded to 2 GiB and 15 minutes, streamed to a private
temporary file, checksum/size verified before `docker load`, and then checked
against the signed Docker image ID and package version. Temporary downloads
are removed on completion or failure. Operator replacement remains a separately
reviewed installation operation, not an app-controlled Docker capability.

Before moving an existing installation, qualify the archive-capable executor,
preserve recovery images/data, migrate both app and host trust configuration,
and verify the actual signed GitHub assets before changing release sources.
Fresh signed installs accept the same GitHub API URL/repository arguments.

Schema-version 1 external signed feeds/registries are also supported:

Configure all of:

```dotenv
ATHENA_RELEASE_URL=https://releases.example.org/athena/stable.json
ATHENA_RELEASE_REPOSITORY=registry.example.org/athena/app
ATHENA_RELEASE_PUBLIC_KEY_FILE=/etc/athena/release-public.pem
```

The HTTPS URL cannot contain credentials, query or fragment. Generic feed
redirects are rejected. GitHub asset downloads allow one redirect only to
GitHub's approved HTTPS asset storage, without forwarding API credentials.
Manifest checks have an **8-second total header/body deadline and 64 KiB
per-response body limit**. Manual checks are throttled to once per 30 seconds.
Errors clear latest/update availability and appear in the panel; an unconfigured
feed is unavailable, not "up to date". Cached release preflight expires after
15 minutes. The host independently re-fetches/revalidates before every update.

Manifest format (this is a schema illustration, **not an existing release**):

```json
{
  "release": {
    "schemaVersion": 1,
    "version": "5.35.3",
    "minimumVersion": "5.35.2",
    "image": "registry.example.org/athena/app@sha256:<64 lowercase hex characters>",
    "migrationRequired": true,
    "notes": "Release notes",
    "publishedAt": "2026-10-24T12:00:00Z",
    "warnings": ["Read compatibility notes before upgrading"]
  },
  "signature": "<base64 Ed25519 signature>"
}
```

Sign the UTF-8 bytes of **`JSON.stringify(envelope.release)` in its published
property order**, without reformatting or sorting inside that object. Verification
checks that exact serialization, the release schema, numeric semantic version,
minimum supported source version, the exact pinned image repository and digest.
The host pulls only that digest and reads the image's `package.json.version`
before stopping the installed app. Request bodies accept only a release version;
the client cannot submit an image, command, URL or migration path.

## Fresh install

The first empty-database account is `admin` (or `INITIAL_ADMIN_USERNAME`).
For direct source deployments supply `INITIAL_ADMIN_PASSWORD` privately in the
deployment environment; there is no universal password. The installer generates
a unique password in `state/secrets/runtime.env`, or accepts a deployer-provided
`INITIAL_ADMIN_PASSWORD` environment value. Neither is printed by status or logs.
On first local sign-in the server permits only the setup screen, its static
resources, CSRF/auth status, logout and credential rotation. Both username and
password must change before any administrator API, updates, Frost or social
resources become available. Rotation is atomic and invalidates other local
sessions. Passwords must be 8-72 UTF-8 bytes with uppercase, lowercase, a number
and a special character. Keep the initial secret private and remove it from
deployment configuration after setup; changing it later does not reset accounts.

Migration `007_admin_bootstrap.sql` leaves existing database accounts unchanged
and not requiring reset. It runs before seeding during normal startup and in
the transactional platform migration. Never replace an existing database to
make an account appear: **Administration > Users** enumerates actual local
accounts plus the configured primary Microsoft email and linked emails.
Microsoft app registration and the allowlist are managed there with a dedicated
save button. The `?` button describes personal-account registration, exact SPA
redirect URI and authorization-code PKCE setup; client secrets and work/school-only
registrations are not supported by this consumer login flow.

### From a source checkout (no release publisher required)

Prerequisites: Linux with Node >=26.15.1 and Docker Compose v2, available build
disk space and internet access for the base images/packages. PostgreSQL and Redis
are included; do not install them separately or point this at an existing DB.
Run from a trusted checkout, choosing an **empty, separate** installation root:

```sh
sudo node scripts/athena-install.js --local /srv/athena 9900 --start
```

This uses the same `generateInstall` bootstrap and checked-in Compose topology
as signed-release installations below. It builds this checkout's Dockerfile,
generates private DB/session/admin credentials, prepares persistent directories
and their ownership, applies the transactional schema, and verifies the running
app. It never reads the checkout's `.env` or tracked `data/`. No release feed,
downloaded update image or fabricated "latest" version is required. Updates
remain unavailable until an operator configures a trusted release source and
compatible host executor; generating a local `host.json` does not enable one.
`--generate-only` produces reviewable artifacts without building or starting
anything. It is not a completed installation; rerunning the installer on that
nonempty root is refused. Prefer `--start` initially so image checks, ownership,
schema migration and health verification are performed as one bootstrap. The root
Compose file is valid Compose JSON and the canonical topology, not a
secret-generating bootstrap: a bare `docker compose up` in an unprepared clone
fails on missing `state/secrets/*.env` instead of connecting to someone else's
installation. The generated Compose uses a project name derived from its
installation root, so separate empty roots do not adopt each other's containers.

Only the app publishes a loopback port. DB/Redis use an internal `backend`
network with no host ports; the app also has a normal `application` network for
outbound API access and published HTTP. Do not mark the app's only network
`internal`: Docker can suppress host port bindings on that topology.
PostgreSQL persists under `database/`; app content/uploads/config/custom
resources persist under `state/`. Redis is an explicitly ephemeral cache/session
dependency: restart may invalidate sessions, not PostgreSQL settings/content.
Both dependencies have healthchecks and must be healthy before app startup.
Do not use `down --volumes` or remove persistent directories as an update step.

Whisper, XTTS, OpenClaw, model servers and other AI services remain independently
deployed and maintained. They are **not** required Compose services, model
downloads, special host mounts or GPU dependencies of the core application. Configure
their reachable URLs and credentials in Administration after sign-in; loopback
inside the app container is not the host. Use your operator-controlled service
DNS/address, with appropriate authentication and network access. An unconfigured
external service is unavailable, not silently provisioned by this installer.

### From a trusted signed release

Maintain a trusted checkout containing these tools and supply a real signed
release as described above. This command refuses a nonempty destination:

```sh
sudo node /opt/athena-tools/scripts/athena-install.js \
  /srv/athena \
  https://releases.example.org/athena/stable.json \
  registry.example.org/athena/app \
  /secure/operator/release-public.pem \
  9900 --start
```

Use `--generate-only` instead of `--start` to create artifacts without starting
containers. That is **not** a completed installation. Artifacts include
`compose.yaml` (Compose accepts JSON), `active-image.json`, `host.json`,
generated secrets, generic content and empty persistent directories.
`--start` verifies the image version, sets fresh bind-mount ownership to the
image's non-root UID/GID, starts the database/cache, runs a fail-closed
transactional schema-only migration, starts the app and verifies health,
version and database access. No `settings.json` import file is generated: its presence
would select the existing-instance import path. Fresh settings, identity, design
and music are initialized in PostgreSQL by the app.

Read the generated initial password locally in
`/srv/athena/state/secrets/runtime.env`; **do not paste it into logs/chat**.
Open **http://localhost:9900** on the deployment host. Sign in as `admin`,
change **both username and password**, then remove the initial password value
from runtime configuration. Configure identity, AI and integrations yourself.
The installer supplies no personal endpoints, relationships, Council/Board rows,
blog posts, example publisher, or external credentials.
`ATHENA_INSTANCE_MODE=clean` deliberately suppresses compatibility seed behavior at
every boot. Missing/invalid clean content is fatal rather than silently
restoring someone else's example content. Do not apply this mode to an existing
deployment; its existing initialization/data contracts must remain intact.

PostgreSQL `instance_settings` is authoritative for settings/presentation and
encrypted integrations. A `data/settings.json` import file, if present on an existing
instance, is an import source only when `system/settings` is absent; it is not an
ongoing persistence target. Database checkpoints include these rows as well as
Boards and content. Generated runtime secrets remain separate private files.

The app binds host **127.0.0.1:9900**, database/cache are not published.
The initially allowed browser origin is **http://localhost:9900**, not
`http://127.0.0.1:9900`; that distinct origin must be added explicitly if used.
Bootstrap is local HTTP with `SESSION_COOKIE_SECURE=false`; before exposing
through a TLS reverse proxy, set `SESSION_COOKIE_SECURE=true` and
`ALLOWED_ORIGINS` to the exact HTTPS browser origin. Configure proxy trust and
access controls as appropriate to that host. Never expose the database/cache.
With secure cookies enabled, sign in through HTTPS rather than the direct
HTTP container/LAN port. `/api/csrf` rejects that HTTP transport instead of
issuing a token for a session the browser cannot retain. If the deployment
sets an HTTPS `CANONICAL_ORIGIN`, a sign-in attempt navigates there without
forwarding credentials; no instance hostname is built into the application.
Both login portals refresh the session token before local/Microsoft sign-in,
retry only a pre-authentication CSRF rejection once, and confirm the browser
retained the authenticated session. Token-store failures and blocked cookies
are reported rather than presenting a successful login.
Infrastructure image tags in the generated Compose are explicit versions;
operators should review/pin infrastructure digests separately. App updates do
not upgrade PostgreSQL/Redis or run database-major upgrades.

## Explicit adoption of an existing deployment

The host updater accepts an explicitly reviewed `existing` deployment,
not an automatic adoption. Do not use the fresh-install configuration with a
shared/external PostgreSQL server.
Only an operator can prepare/review this configuration. The app still only
queues a signed version; it cannot choose driver settings or commands.

Keep the tools, `host.json`, `active-image.json`, `recovery/`, and private native
connection cache in a separate private operator root. Prepare `requests/` for the
app UID and `status/` as host-owned `0755`; status files/public key are `0644`.
Mount requests writable, status and release trust read-only. Adding those mounts
and trust environment to an existing deployment requires a controlled **installed-image-only
app recreate**, not a quiet code update. Review the actual resulting inventory
before enabling the executor. Keep the explicitly selected Compose paths
and its original project; never substitute the new root Compose topology.

The ordinary host configuration fields (`root`, `project`, `port`, `repository`,
`manifestUrl`, and `root/release-public.pem`) still apply. For this mode add:

Optional host-level `healthHost` selects the reviewed existing app's bind IP
without changing its port or topology, for example `"healthHost": "192.0.2.10"`.
It is used only for the fixed `/api/health` and `/api/version` probes. Omission
retains `127.0.0.1`, including managed installs. Only IPv4 loopback/RFC1918 and
IPv6 loopback/unique-local literals are accepted; no DNS names, public or
link-local addresses, wildcard binds, zones, URLs, credentials, paths or ports.
IPv6 is bracketed when constructing the HTTP origin. The operator must select
the actual local published bind address; a private IP is not automatic proof
that it belongs to this host. Configuration is host-owned, never request input.

The supported review is `existing.schemaVersion: 2`.

| `existing` field | Required private operator review |
| --- | --- |
| `service`, `appContainerId`, `applicationSha256` | Exact Compose service, initial full container ID, SHA-256 of `JSON.stringify(applicationInvariant(dockerInspectResult))` exported by `scripts/athena-existing-driver.js` |
| `projectDirectory`, `composeFiles` | Absolute original project directory and ordered absolute Compose paths; all Compose files must also appear in `files` |
| `files` | Array of `{path, sha256}` for every Compose/environment/configuration input, including transitively referenced env/config files; no automatic repinning |
| `database` | `{serviceKey, systemIdentifier, oid, name, user, owner, dedicatedApplicationDatabase: true}`; dedicated application database identity and app database user |
| `independentServices` | Unique `{key, selector: {name}}` entries binding reviewed roles to Compose services |
| `nativeGate` | `{serviceKey}` for the active native service; the authenticated native status PID is verified during each operation |
| `retainedContainers` | Optional stopped rollback inventory: `{containerId, imageId, startedAt, purpose: "rollback", cleanupProtected: true}`; disjoint from the app and running preserved services |
| `mounts` | Complete array of `{source, target, type, writable, policy, reason?}` matching actual Docker mounts; sources/targets are absolute |

For a database owned by a separate maintenance role, set the optional
host-only `restoreDatabaseUser` in `host.json` to that locally authenticated
PostgreSQL role. It must be able to drop and recreate the dedicated database
and restore its recorded ownership and permissions. This role is used only
for database replacement during checkpoint restore; `database.user` must
still match the application's `PG_USER` and remains in use for probes and
backups. Omitting the setting retains the previous behavior. Verify the role's
privileges and local authentication before a restore; a failed restore can
leave recovery necessary, and must not be retried blindly.

### Stable service review and migration

For independently owned service updates, use `existing.schemaVersion: 2`.
Preserve the app service/invariant, original
Compose paths, mount policies, dedicated database identity and all release trust.
Use `independentServices`: an array of `{key, selector: {name}}` for the existing inventory of selected
running independent DB/cache/native/worker/other service. Keys are unique
lowercase role names; names are exact operator-selected Docker container names
without `/`, not commands, regexes, discovery heuristics or request inputs.
Both keys and names must be unique. The app and stopped rollback containers
must not appear in this inventory.

Set `database.serviceKey` to its reviewed role;
keep `systemIdentifier`, `oid`, `name`, `user`, `owner` and the dedicated-database
declaration. Replace `nativeGate` with `{serviceKey}`; do not carry forward a
permanent container ID, PID or image pin. The native image/version remains
operator-owned and is **not** selected, downgraded or upgraded by Athena.

For version 2, the executor discovers non-app services from the canonical
`compose.yaml`. Reviewed selectors bind database and native roles to those
services. A reviewed name absent from Compose is skipped with a warning;
the database and native roles must still resolve for the operation to proceed.

No permanent independent-service configuration hash, Env/label policy or
critical/external classification is added. Independently owned service changes
before an operation do not require equivalence to a previous image or another
approval. Their actual identity/configuration is captured immediately before
the operation and compared afterward to verify Athena left them untouched.
Services outside the canonical Compose project are not included. The existing app mount/
configuration, database identity, native readiness and signed-release safeguards
still apply; this change does not create service-management authority.

Files remain byte-pinned by default. A version 2 Compose file in `composeFiles`
may explicitly declare `independentImages: ["reviewed-compose-service"]` in its
`files` entry. Its `sha256` then hashes
`JSON.stringify(composeInvariant(fileText, independentImages))` rather than raw
bytes. This YAML/JSON helper masks **only** those services' `image` values;
all other parsed configuration remains bound. Each exception must correspond
to a reviewed independent service in the selected Compose project; app image
exceptions, missing images, duplicate YAML keys and ambiguous aliases fail.
This does not exempt environment files, arbitrary image variables, commands,
mounts, ports or security options. Formatting/comments are not configuration
identity in this explicit semantic mode. Unmarked files keep their byte hashes.

Install the matching host tools/operator image through the existing installation
process; an app-image update or host file copy cannot change an immutable operator.
Replace the operator from outside its running supervisor PID context, then use
the normal updater helper in the replacement operator context. Operator
replacement is not an automatic app upgrade.
Qualify the matching host/driver pair against the version 2 review and a rejecting dedicated-database
control before replacement; do not weaken the database identity guard.
After replacement, require recurring successful helper ticks and advancing
`status/executor.json` readbacks with `ready: true`, not just a running container.
For existing-Compose preflight failures, the matching operator records a
bounded `preflightStage` alongside the failure code and command exit status;
the Updates panel displays it without command arguments or output. Older
operator images cannot emit this diagnostic merely because the app was updated.
If a newer release appears between an automatic discovery and prevalidation, the
stale request is rejected before services stop and a fresh signed discovery is
scheduled one minute later. Manually queued requests and failures after
installation begins are not retried this way.

Configure the service names in the existing host configuration while no operation
is active. Keep the app/data/database/release fields and operator capabilities
unchanged. Update only the existing runtime `reviewHash` to SHA-256 of
`JSON.stringify(existing)`, preserving its current app ID/database OID. The running
app's normal preflight refreshes the native credential cache. Use the existing
`backup` CLI to create a named checkpoint under that configuration before an app
update. Existing checkpoints keep their recorded review and must not be rewritten.
No vanished container ID is treated as a way to guess a replacement.

After full capability/data prevalidation and before the first app mutation,
the host persists `recovery/existing-operation.json` (`0600`) with the operation
UUID/review, exact service IDs/images/start times, configuration/network hashes,
raw file hashes and native process PID/start identity. Update, backup and
interrupted recovery reuse this same baseline. Every service must
remain unchanged **during** that operation; a process/container restart, image
replacement, endpoint change, file edit or lost/incomplete baseline blocks
recovery rather than accepting a new snapshot. Native observations are checked
before/after RPC and app-state reads. Only verified completion clears the
baseline. A later explicit restore of a compatible named checkpoint starts a
new operation against the current verified services; it never rewinds those
services to the checkpoint's recorded container IDs.

Managed installs also snapshot all selected non-app Compose services and the
dedicated database identity in private `recovery/managed-operation.json`, bound
to the Compose review and journal operation UUID. They reject transaction-time
drift across process restart and start the app with `--no-deps`. Recovery can
inspect its exact service baseline without requiring temporarily displaced app
environment files. Only the driver's verified dedicated-DB restore records its
new OID; cluster/system identity and independent services must remain unchanged.
An interrupted operation begun by older tooling without this baseline requires
the recovery workflow matching that tooling or explicit operator inspection, not an
automatically invented new baseline.

`applicationInvariant` hashes environment **values** without publishing them.
It pins the container name, command/user, host settings, full mount inventory,
network IDs and persistent network configuration. Equivalent ordering of
environment keys/bind specifications is normalized; duplicate environment keys
are rejected. Empty and null Docker DNS lists/options/search domains are equivalent
unconfigured metadata; nonempty DNS settings remain pinned. The operator must independently review the real inventory, not
blindly accept a generated hash. Do not print `docker inspect` environment or
private configuration into tickets/logs. The app's actual PG connection is also
checked against the separately observed server/database identity.

Every mount must be classified. Read-only mounts use `policy: "readonly"`.
Writable directory bind mounts use `"checkpoint"` or explicit `"external"`;
`/app/data` and `/app/public/uploads` **must** be checkpointed. All other
application-owned mutable persistent paths also need checkpoint coverage.
Unsupported overlapping paths and symlinked checkpoint sources are rejected.
Writable named volumes cannot silently be treated as directory checkpoints.
External operator resources require a meaningful `reason`: independently
written media/runner queues, for example, are neither checkpointed nor restored.
Their writers must not write the application DB/checkpointed paths during the
operation. Request-spool coordination is likewise not application state.
An exclusion is a declared rollback boundary, not a claim that its state is
transactionally recoverable.

The native gate reuses the trusted checkout's `scripts/openclaw-native-cli.cjs`
PG-backed credential bridge and `assertOwnerIdle`. It only calls
`sessions.list({limit:100,offset})` and `status({})`, with bounded RPCs and at most
50 pages. It requires complete coherent global pagination, unique session keys,
no active runs, all five zero active-work counters, empty write custody and no
degraded plugins for native maintenance. App-only replacement blocks confirmed
live native runs and unknown run links with recent or unavailable activity
timestamps. An unknown link with verified inactivity of at least 15 minutes is
reported in the host log with only its session or task ID, agent and age.
Tasks are eligible only after the app reports no worker ownership and the database
confirms neither the task nor its events have recent activity. Native Docker ID/start time are
checked before and after each observation and throughout the transaction;
the current authenticated process identity is also bound.
Missing credentials, missing bridge, incomplete status or active work disables
execution; HTTP health alone never establishes idle.

Before app shutdown the driver privately caches the authoritative native
connection in host-only `native-gate-secret.json` (`0600`), bound to the review.
Stopped-app/crash recovery can therefore use the same bridge without starting
the app merely to read its settings. The cache must be owned by the host worker,
never mounted into the app or published with status. Invalid permissions,
configuration binding, credentials, or native identity fail closed; credential
rotation during a stopped operation requires operator recovery. A running app
refreshes the cache from PostgreSQL. Credentials are streamed privately, not
included in host command arguments or error/status messages.

Updates select only a separate image override for the reviewed app service and
use `--no-deps`; they never restart/replace the external DB/cache/native/worker
services. Recovery stops only the exact reviewed app and any separately recorded
owned migration one-off, not all containers carrying inherited Compose labels.
Checkpoint manifests bind the deployment review, image and archive checksums.
Archives include the exact dedicated DB, checkpointed directories and private
configuration evidence. Full restore uses the host-created archive to recreate
**only that verified dedicated application DB**, including its definition/ACLs;
it never restores a cluster, drops roles, or touches unrelated databases.
Successful recreation records the new DB OID under the host lock. Displaced
directories are retained alongside their original sources under unique private
names, and displaced DB contents are retained in recovery.

The driver fails closed on external inventory/configuration drift. It does not
overwrite newly edited Compose/env files from a checkpoint. An interruption
between dropping/recreating the dedicated DB and recording its new OID can
require explicit operator identity inspection/review before retry; it must not
be bypassed by weakening identity checks. Interrupted app recreation and a
missing checkpoint directory during directory restoration have explicit
host-owned transition records. All failed rollback validation/stop/restore
phases remain `rollback_failed`, keeping unsafe HTTP writes blocked.

Before enabling updates on an existing deployment, require its actual reviewed
inventory, native readiness, a tested compatible checkpoint and a verified signed
release. Source tests and disposable fixtures do not qualify a production runtime.

Native cutovers retain the name inventory. Their existing maintenance plan still
pins exact original/candidate images, IDs, starts, PID and file state for that
cutover/recovery; these transaction identities must not be removed. Changed
native configuration cannot be automatically reconciled as an image-only change.
Stopped rollback IDs/images remain exact, cleanup-protected material; they are
not interchangeable active-service selectors.

Application fingerprints canonicalize Docker's unordered environment, bind
and typed-mount arrays without discarding mount options. Review matching also
accepts Docker's equivalent `null` and empty-array representations of `Dns`,
`DnsOptions` and `DnsSearch`; nonempty values and all other fields remain bound.
Review the running container after its networks are attached. Adopting changed
fingerprint logic requires an independently checked review rebind, not acceptance
of arbitrary configuration drift.

The containerized existing-install updater also requires an explicit
`existing.checkpointParents` array: exactly the unique parent directories of
mounts with `policy: "checkpoint"`. These are temporary helper mounts, not
additional long-lived supervisor access. Review their scope before adoption;
recovery needs parent-directory access to retain displaced state.

## Host worker and Admin UI

Run the host CLI from the separately maintained trusted checkout, not a
request-supplied location. `host.json` and `recovery/` are private host-owned
files. The worker checks a pinned SHA-256 of `compose.yaml` to prevent drift.
Changing that file requires explicit operator review and updating the hash
in `host.json`. Never automatically repin arbitrary edited configuration.
Do not make `status/` writable in the app's container.

The Admin UI advertises only strictly newer releases. The host worker also
permits an operator-queued, signed same-version image replacement for a hotfix,
but only when the pulled image ID differs from the installed image ID; it
verifies that exact image is running after restart. Downgrades and identical
image redeploys remain rejected. This does not expose same-version updates in
the app UI or bypass signature, compatibility, checkpoint, migration, or
rollback checks.

```sh
sudo node /opt/athena-tools/scripts/athena-host.js tick /srv/athena/host.json
```

Schedule this **same command every 30 seconds** with the host's service manager,
with no overlapping instances. For example, create an operator-reviewed
systemd oneshot service with the above `ExecStart`, and a timer with
`OnBootSec=30s`, `OnUnitInactiveSec=30s`, `Unit=athena-updater.service`.
Use a service timeout of at least 30 minutes and `UMask=0077`; enable the timer
only after manually running a successful idle tick. This documentation does
not claim that generating files has installed/enabled a host service.

The installer explicitly makes only the host-owned `status/` mount traversable
(`0755`) and release public key readable (`0644`) by the non-root app.
Atomic status records explicitly retain `0644` even with `UMask=0077`; private
records/secrets remain `0600` and private directories `0700`. Do not compensate
for an unreadable status mount by disabling the maintenance guard.

Each tick runs Docker/Compose/database prevalidation and publishes a readiness
heartbeat. Readiness older than **90 seconds** disables the web update action.
A separate exclusive host lock protects all operations; the app has no access
to it. The app uses a single durable request lock plus atomic, fsynced request
publication. Host status writes are also atomic/fsynced.

The host worker checks for signed releases hourly and applies a strictly newer
verified image automatically by default, at most once per check. Set
`"autoApply": false` in private `host.json` to retain discovery without applying;
restart the operator after changing its configuration. The host-owned
`status/automatic-check.json` records the latest check and next check time.
Before preflight, the host asks the app over its private Unix socket to
reconcile tasks started before the app process.
Tasks with active or uncertain native ownership remain open and uncertain
links are reported by ID. Preflight fails closed when the installed app lacks
the reconciliation socket, including during an existing-deployment bootstrap.

The primary Admin **Administration > Updates** panel displays installed/latest,
notes/date/migration/compatibility warnings, executor readiness and operation
phase/checkpoint/error. Every API call verifies an active persisted owner session
and its current account or Microsoft authorization, regardless of role. Eligible
globally authorized Microsoft sessions need not have an `admin_users` record.
All mutations also require the existing CSRF token.

| Route | Contract |
| --- | --- |
| `GET /api/admin/updates` | Private status; never performs a release check |
| `POST /api/admin/updates/check` | Bounded configured release check |
| `POST /api/admin/updates/preflight` | `{version}`; reports errors/ready |
| `POST /api/admin/updates/apply` | `{version}`; `202 queued`, **not completed** |

Markup: `data-panel="updates"`, `panel-updates`, `updates-*` controls.
Authorized update badges are inserted next to `navLogoBtn` and
`admin-brand-menu-button` and link to `/admin#updates`; no public endpoint
returns latest/release notes. Badges are removed on logout/auth failure.
Status polls do not perform outbound release checks.

## Update and named checkpoint recovery

For an explicitly reviewed existing Compose deployment using the separate
manual host procedure, see [manual full checkpoint and deployment](manual-checkpoint-deploy.md).
That format is independent of the managed host executor's checkpoint and restore
contract; do not exchange checkpoints between the two procedures.
The manual route checks for active database transactions, installs a verified
PostgreSQL HBA fence, gracefully stops app/operator/Kometa/Gateway, and waits
for every existing database client session to drain without force-disconnecting
networks or terminating backends. It keeps unlisted TCP writers blocked through
the complete checkpoint and deployment, allowing only exact reviewed Compose
writer-container addresses during migration and verification while preserving
the original PostgreSQL authentication rules. It includes the reviewed Compose
inputs, active image selection and operator-selected host files in its private
checkpoint. It has no automatic restore or rollback; failed migration/deploy
leaves the database fence closed and writers stopped for operator-directed
manual recovery.

Host operation order:

1. Validate configuration, running image/version, database, signed manifest and compatibility.
2. Pull the pinned image and verify its package version.
3. Stop the app; create a **named** image archive, PostgreSQL custom dump, and
   full persistent `state` archive (configuration/assets/secrets included).
4. Require nonempty artifacts, validate archive/dump readability, write SHA-256
   checksums and checkpoint manifest before any migration.
5. Select only the validated image. Run its fixed `migrate/platform.js` entrypoint
   when the manifest requires it; no request-specified SQL/path is executed.
6. Restart and verify exact running version, HTTP health and live database query.
7. Persist `succeeded/verified` or failure evidence.

Managed images pause unsafe HTTP requests while the host journal is running or
requires recovery. Keep external writers/workers quiesced during the maintenance
window: this workflow cannot freeze an unrelated integration connected directly
to the database. Successful health checks alone do not prove every optional AI
integration works. Optional AGE/pgvector extension installation is operator-owned;
the schema runner never silently installs those subsystems.

**These commands have effects.** Create a named baseline without changing the
app version (brief app downtime):

```sh
sudo node /opt/athena-tools/scripts/athena-host.js backup /srv/athena/host.json before-upgrade
```

Restore **that exact named checkpoint**, with checksum validation before stop.
This replaces application database/files with the checkpoint's contents:

```sh
sudo node /opt/athena-tools/scripts/athena-host.js restore /srv/athena/host.json before-upgrade
```

There is **no default restore target and no arbitrary-version downgrade**.
Rollback here is a **full point-in-time instance restore**, not a code-only
rollback against a potentially incompatible newer schema. It restores the
recorded image, matching database dump and complete persistent state, then
verifies the recorded version. State displaced during restore is retained under
`recovery/displaced-*`, never deleted. The current database is also dumped there
before replacement. Recovery uses the maintenance `postgres` connection to
drop/recreate **only the managed `athena` database**, then restores the checkpoint
transactionally into that empty database. This removes objects introduced by
newer migrations, which `pg_restore --clean` alone cannot do. Other databases
are not dropped or restored. Data written after a checkpoint is not
merged into its database snapshot. Retain/check external logs and failed-state
data before a manual later restore; perform recovery during an authorized
maintenance window. The worker does not prune checkpoints.

Update failures never automatically restore the database or persistent state.
After a stop has been attempted, the executor attempts to keep the app stopped
and records `recovery_required`, including any stop error. Failure details
contain only the step, a fixed reason code, command name and exit code; command
output and arguments are not recorded. Unknown failures use
`UNCLASSIFIED_<STEP>`. The last failure is retained across later operations and
shown on the Updates page. Unsafe HTTP writes
and further updates remain blocked until an operator resolves the failure. A
named full restore remains an explicit manual operation only. Power
loss/interruption never auto-replays a migration. A surviving
`running` journal becomes `recovery_required` on the next tick. Inspect the
recorded checkpoint/phase; stop the timer before recovery. A crashed process
may leave a host lock:

```sh
sudo node /opt/athena-tools/scripts/athena-host.js unlock /srv/athena/host.json
```

`unlock` refuses when the recorded PID still exists; it does not execute or
complete recovery. If interrupted **before migration**, and the checkpoint is
incomplete, `recover-original` may restart the journal's recorded original image
without changing database/state. It refuses this shortcut for migration/restart/
health phases. Otherwise use `restore` with a complete verified checkpoint.
Always inspect host errors; never infer rollback from a page still loading.
A checkpoint from another format/runbook is not interchangeable with the managed
manifest. Verify the image, schema, state and initialization compatibility
before choosing any recovery target.

### Safe retention

Retain the newest **verified, usable restore point for each component/service**.
Newest by date is not enough: Athena's app image, database dump, persistent
files/configuration, encryption keys and device identity must be a compatible
set. Preserve the actual encryption key source: `SESSION_SECRET` takes
precedence over `ENCRYPTION_KEY`; replacing it can make stored credentials
unreadable. A readable dump/checksum proves artifact integrity, not successful recovery;
qualify restoration in an isolated target with the matching image and confirm
database access, encrypted settings and representative files.

Native state and independent services are outside an app checkpoint's recovery
ownership. Their operators must keep their own compatible configuration/state,
required image references and recovery procedure, including PostgreSQL
major-version and extension compatibility. A completed independent service
upgrade does not authorize pruning its last usable recovery material.

Before deleting an older copy, verify the retained set exists, its checksums and
keys are available, its required image can be loaded or retrieved, and it remains
usable with the current recovery tooling. Respect `cleanupProtected` records and
active/interrupted operations. If verification is incomplete, retain the copy.
There is no automatic checkpoint pruning, blanket Docker prune, native chat purge
or new retention scheduler here. Chat/diagnostic retention is a separate explicit
policy described in the [setup guide](full-stack-setup.md#speech-and-local-models).

## Isolated lifecycle qualification

`npm run test:updates` is enrolled in `test:unit`: signature/source/digest/version
negative controls, response body/deadline errors, auth/role/CSRF, durable spool,
stale/unconfigured executor, host ordering/backup/migration/health/rollback
failures, checksum corruption, lock/interruption, clean artifacts and real
disposable PostgreSQL (PGlite) migrations/replay/rollback. Host Docker commands
in that suite use an injected driver and **are not Docker execution evidence**.

`sudo npm run test:updates:docker` is explicit opt-in Linux Docker acceptance.
It builds the actual app, creates unique disposable registry/Compose resources,
uses locally signed fixture manifests (not public releases), and exercises
clean schema/no personal content, real backup/update/full restore, failed
migration recovery and DB/config/upload/secret persistence. It requires the
PG-backed settings/identity implementation in the tested source/image, not just
the lifecycle scripts. It requires Linux root, Docker, sufficient build/storage
space and image-pull connectivity. It never reads a live `.env`.

Run the explicit isolated acceptance command on an appropriate non-production
Linux host before enabling the worker. It creates disposable resources and
performs updates/restores; it is not a passive status check and must never target
an existing installation. Offline test success does not establish Docker,
native/provider, Browser or production acceptance.
