# ATHENA OS installation and updates

For a new deployment's service choices, full-stack prerequisites, OpenClaw
configuration and native workspace layout, start with the
[full-stack setup guide](full-stack-setup.md). This document owns the installer,
update and recovery lifecycle; optional services are not implicitly provisioned.

A main merge normally publishes a new signed release. When intentionally
merging source changes without releasing, include `[skip release]` in the final
merge commit message. This skips only the Release job, not CI or regression.
It does not change the installed app; delivery still requires a later signed
release and the normal update procedure.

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
Existing driver service/configuration reviews remain independently authoritative.
Changed data/security/topology requires deliberate review through the existing
installation's owner. Ordinary independent replacements can use the stable
selector review below; the module helper does not silently replace that review.

ATHENA OS means **AI Tool-enabled Human-centric Network Architecture OS**.
It is the platform, not the configured instance name. `package.json.version`
is the single authoritative semantic product version.
The existing release/tag/lockfile rules remain unchanged. The specification's
1.0.0 was an example, not permission to reset release history. `/api/version`
retains `version` and adds product metadata; installed/latest/update availability
are private administrator-only status, not public configuration.

Updates recognize both local administrator accounts and verified Microsoft
sessions. The configured primary Microsoft account or an email currently linked
to an administrator has update authority; linked non-admin accounts do not.
Current configuration and database roles are checked on every request, so
revocation applies to existing sessions too. A completed operation remains
visible as history but does not prevent a fresh preflight for the next release.
Expired sessions require sign-in rather than appearing as an administrator-role
failure.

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

The new lifecycle supports **Linux, Node >=24.20, Docker Compose v2, one app
container and a dedicated PostgreSQL database**. Fresh instances use the managed
driver. An existing deployment requires the explicit reviewed driver below;
having a compatible database is not itself permission to adopt it.
Use root for host installation/checkpoints; recovery files contain credentials.
Docker is exclusively host-owned. The app receives only a writable request
directory and a **read-only host status** directory, never a Docker socket,
host binary, arbitrary command, arbitrary image selector or release URL input.

The checked-in default `docker-compose.yml` is the portable ATHENA app +
PostgreSQL + Redis stack. The previous NAS-specific stack is preserved in
`docker-compose.legacy.yml`; the NAS deploy/rollback scripts explicitly select
that file and the existing `snfx-online` Compose project. Never invoke the new
default against an existing NAS installation. Live `.env`, package name,
database names, runtime names and `SNFX` aliases are not renamed. Existing
deployments keep their behavior and are **not automatically adopted**. Their
Updates panel can report releases, but execution is explicitly unavailable
without a provisioned compatible host executor. Do not mount their existing
database/data into the new installer or point a fresh install at production.

| Platform-owned | Instance-owned, not replaced by updates |
| --- | --- |
| Immutable app image, application code, migration entrypoint | `state/data` (including content/settings), `state/uploads`, `state/config`, `state/custom` |
| Built-in components/themes | Dedicated PostgreSQL volume under `database/` |
| Version/release validation | `state/secrets/runtime.env`, `state/secrets/database.env` |
| Host tooling in a separately maintained trusted checkout | Named private `recovery/` checkpoints, request/status directories |

The app's legacy `/app/data` and `/app/public/uploads` paths are retained as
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
FROST_MODEL=provider/model node scripts/athena-install.js \
  --local /srv/new-athena 9900 --generate-only --with-frost
```

Replace `provider/model` with an explicit model supported by your native
installation. Missing/invalid `FROST_MODEL` fails before creating state.
`--generate-only` starts nothing. `--start` instead builds both images, checks
native configuration, and waits for database, Redis, Gateway and app health.
The host prerequisites remain Linux, Node >=24.20, Docker Compose v2 and the
permissions required for Docker and bind-mount ownership. Image construction
requires access to the pinned upstream image and its package/browser downloads.
This option is source-only; signed app updates do not upgrade the Gateway.

The installer stages an explicit source allowlist into `native/build`,
reuses the complete digest-pinned `integrations/openclaw/upgrade-runtime.Dockerfile`
including native patches, and adds immutable `/opt/athena/guidance` and
`/opt/athena/extensions`. Board Publisher uses its existing standalone packager;
the media, To Do, Navigator, UniFi, Portainer, Keeper-native and market-data plugin sources
retain their sibling dependency layout. `native/build-manifest.json`
records each build input's full byte count and SHA-256. No installed container,
volume, raw host configuration, OAuth token or live guidance is read.
The recipe pins OpenClaw 2026.11.3 and explicitly stages both its profile and
the retained 2026.11.2 compatibility profile, the version-specific authority
bridge, and the checksum-verified browser installer. The staged patcher is
actually imported offline to catch missing transitive source dependencies.
Building the default `runtime` target is not browser-sandbox acceptance:
the separate `browser-validation` target requires a compatible builder, or the
resulting image must pass the mandatory standalone sandbox-required qualifier
before activation. See [runtime qualification](frost-rebuild.md#openclaw-2026113-source-and-disposable-runtime-qualification).
The staged build context has its own generated file-exact `.dockerignore`;
unlisted files remain excluded even if accidentally placed beside the sources.

Only a fresh `native/state/workspace` receives the eight generic guidance files,
byte-for-byte. The native bootstrap remains AGENTS/SOUL/IDENTITY/USER; FROST and
the three method files remain lazy. There is no projection generator, per-turn
loader, new approval step, persona router or second policy authority. The new
native configuration uses the existing candidate helper's full tools profile,
tools-mode discovery and autonomous workshop. Existing native files are never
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
plugins and action-consumer credentials remain opt-in. The pinned image build
checks actual native authority callbacks, not just plugin declarations.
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
plugin does not enable it or grant tools; add its `/opt/athena/extensions/<id>`
load path and native configuration only for integrations you use. Keep identity,
preferences, endpoints, credentials, channels and provider settings in private
state/Admin, never edit generic source templates to encode an installation.
Select OpenClaw in ATHENA Administration after first-login credential rotation.
Gateway health/config validation is **not** proof of model authentication,
tool access, Chromium sandbox readiness or successful reasoning. Missing
provider/optional service prerequisites must be resolved at their native owner.

To build previously generated artifacts without launching them:

```sh
cd /srv/new-athena
docker compose -f compose.yaml -f active-image.json build
```

Use the installer's `--start` on a fresh target for its ownership, database
migration and health sequence; `build` alone does not perform those steps.
Do not rerun the installer on generated state or infer readiness from a build.
The existing Keeper PostgreSQL17/AGE/vector recipe remains under
`integrations/keeper-postgres/Dockerfile`; it is not silently substituted for
the app's PostgreSQL16 database. Keeper-native, model servers, speech services
and home/LAN integrations are optional separately configured capabilities, not
permission to bundle or start every service in an existing household.

Offline coverage: `node tests/frost-install.js` exercises fresh/default and CLI
generation, exact policy/plugin/build hashes, independent credentials,
existing-private-state preservation, required-source/model failures and a
planted private-file exclusion. `npm run test:docker` checks policy files
survive the app build context. These are source/install controls, not a real
native image or provider qualification; Docker was unavailable on the Windows
implementation host.

The app dependency stage also skips `ytdlp-nodejs`'s redundant unverified
latest-executable install hook. It explicitly rebuilds the two required native
dependencies (`bcrypt`, `msgpackr-extract`) and runs the root prepare script.
TubeQR's Docker wrapper and download path use the system yt-dlp version already
pinned in the image. Existing non-Docker wrapper defaults are unchanged.
`tests/dockerfile-prepare-script.js` checks the complete production hook
inventory and executes the actual install/rebuild/prepare command sequence
against offline synthetic packages, including a rejecting downloader control.

## Release trust, not an invented release feed

The main release workflow publishes signed app and operator Docker archives
alongside the changelog in GitHub Releases. It requires the publisher's existing
Ed25519 private key in the `ATHENA_RELEASE_SIGNING_KEY` Actions secret. It builds
the exact release-tag tree, verifies image package versions, signs image IDs,
archive SHA-256 and exact compressed byte counts, uploads all assets to a draft,
and only then publishes the release. Failed packaging does not publish an
incomplete "latest" release. Keep the signing key away from the app and instance.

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
image build requirements with those service owners. An existing installation's
legacy ID-based safety review must be deliberately migrated or refreshed after
an independent replacement. Version 2 reviews allow replacements/restarts with
the same reviewed service/data/security configuration before an app transaction,
but never accept changed data identity or rebaseline drift during an operation.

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
and verify the actual signed GitHub assets before retiring the old publisher.
Fresh signed installs accept the same GitHub API URL/repository arguments.

Existing schema-version 1 external signed feeds/registries remain supported:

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

Prerequisites: Linux with Node >=24.20 and Docker Compose v2, available build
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
downloads, NAS mounts or GPU dependencies of the core application. Configure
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
version and database access. No legacy `settings.json` is generated: its presence
would select the existing-instance import path. Fresh settings, identity, design
and music are initialized in PostgreSQL by the app.

Read the generated initial password locally in
`/srv/athena/state/secrets/runtime.env`; **do not paste it into logs/chat**.
Sign in as `admin`, change the password, then remove the initial password value
from runtime configuration. Configure identity, AI and integrations yourself.
The installer supplies no personal endpoints, relationships, Council/Board rows,
blog posts, example publisher, or external credentials.
`ATHENA_INSTANCE_MODE=clean` deliberately suppresses legacy seed behavior at
every boot. Missing/invalid clean content is fatal rather than silently
restoring someone else's example content. Do not apply this mode to an existing
deployment. The original schema and legacy mode are preserved.

PostgreSQL `instance_settings` is authoritative for settings/presentation and
encrypted integrations. A legacy `data/settings.json`, if present on an existing
instance, is an import source only when `system/settings` is absent; it is not an
ongoing persistence target. Database checkpoints include these rows as well as
Boards and content. Generated runtime secrets remain separate private files.

The app binds host **127.0.0.1:9900**, database/cache are not published.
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

`driver: "existing-compose"` selects a **host-only driver of the same updater**,
not another update API, installer, release mechanism, or automatic adoption.
Do not use the managed driver with a shared/external PostgreSQL server.
Only an operator can prepare/review this configuration. The app still only
queues a signed version; it cannot choose driver settings or commands.

Keep the tools, `host.json`, `active-image.json`, `recovery/`, and private native
connection cache in a separate private operator root. Prepare `requests/` for the
app UID and `status/` as host-owned `0755`; status files/public key are `0644`.
Mount requests writable, status and release trust read-only. Adding those mounts
and trust environment to an old deployment requires a controlled **old-image-only
app recreate**, not a quiet code update. Review the actual resulting inventory
before enabling the executor. Keep the explicitly selected legacy Compose path
and its original project; never substitute the new root Compose topology.

The ordinary host configuration fields (`root`, `project`, `port`, `repository`,
`manifestUrl`, and `root/release-public.pem`) still apply. For this mode add:

Optional host-level `healthHost` selects the reviewed existing app's bind IP
without changing its port or topology, for example `"healthHost": "192.168.1.5"`.
It is used only for the fixed `/api/health` and `/api/version` probes. Omission
retains `127.0.0.1`, including managed installs. Only IPv4 loopback/RFC1918 and
IPv6 loopback/unique-local literals are accepted; no DNS names, public or
link-local addresses, wildcard binds, zones, URLs, credentials, paths or ports.
IPv6 is bracketed when constructing the HTTP origin. The operator must select
the actual local published bind address; a private IP is not automatic proof
that it belongs to this host. Configuration is host-owned, never request input.

The following is the retained **legacy review** (`schemaVersion` omitted or `1`).
It remains strict; installing new tools does not reinterpret vanished IDs.

| `existing` field | Required private operator review |
| --- | --- |
| `service`, `appContainerId`, `applicationSha256` | Exact Compose service, initial full container ID, SHA-256 of `JSON.stringify(applicationInvariant(dockerInspectResult))` exported by `scripts/athena-existing-driver.js` |
| `projectDirectory`, `composeFiles` | Absolute original project directory and ordered absolute Compose paths; all Compose files must also appear in `files` |
| `files` | Array of `{path, sha256}` for every Compose/environment/configuration input, including transitively referenced env/config files; no automatic repinning |
| `database` | `{containerId, systemIdentifier, oid, name, user, owner, dedicatedApplicationDatabase: true}`; full external DB container ID, server system identifier, exact dedicated application DB OID/name/owner and locally usable maintenance role |
| `preservedContainers`, `preservedStartedAt` | Full IDs of all independent DB/cache/native/worker containers, and an object mapping each ID to its exact Docker `State.StartedAt`; they must remain running and unchanged |
| `nativeGate` | `{containerId, pid}`; the existing native owner must be included in the preserved inventory. Qualify `pid` from authenticated native `status` and its gateway process inside that container, not the host-coordinate Docker `State.Pid`. |
| `nativeGate.imageId` | Optional exact active native image ID; when pinned, its Docker health must remain `healthy` |
| `retainedContainers` | Optional stopped rollback inventory: `{containerId, imageId, startedAt, purpose: "rollback", cleanupProtected: true}`; disjoint from the app and running preserved services |
| `mounts` | Complete array of `{source, target, type, writable, policy, reason?}` matching actual Docker mounts; sources/targets are absolute |

### Stable service review and migration

For ordinary independently owned service updates, explicitly migrate to
`existing.schemaVersion: 2`. Preserve the app service/invariant, original
Compose paths, mount policies, dedicated database identity and all release trust.
Replace `preservedContainers`/`preservedStartedAt` with `independentServices`:
an array of `{key, selector: {name}, configurationSha256}` for **every** selected
running independent DB/cache/native/worker/other service. Keys are unique
lowercase role names; names are exact operator-selected Docker container names
without `/`, not commands, regexes, discovery heuristics or request inputs.
Both keys and names must be unique. The app and stopped rollback containers
must not appear in this inventory.

Set `database.serviceKey` to its reviewed role and remove `database.containerId`;
keep `systemIdentifier`, `oid`, `name`, `user`, `owner` and the dedicated-database
declaration. Replace `nativeGate` with `{serviceKey}`; do not carry forward a
permanent container ID, PID or image pin. The native image/version remains
operator-owned and is **not** selected, downgraded or upgraded by Athena.

Compute each configuration hash as SHA-256 of
`JSON.stringify(independentInvariant(actualDockerInspect))`, exported by
`scripts/athena-existing-driver.js`. Review the actual current inventory first.
This invariant preserves environment values, execution/security configuration,
host options, complete persistent mounts, network identities and configured
aliases/IPAM/links/options. It omits the independently selected image,
Docker-generated hostname/ID aliases and Compose image-derived image/config-hash/version
labels, standard OCI/label-schema descriptive image-version/build metadata and
the image maintainer label. Unknown labels, including operator ownership and
security labels, remain bound. Runtime endpoint IDs and assigned addresses are
not permanent policy. Exact-name independent roles do not require Compose
labels; removing ownership labels still requires explicit current-state review.
The fixed informational `NODE_VERSION`/`YARN_VERSION` image metadata variables
may change between valid three-component release versions without repinning.
When present, `NODE_VERSION` must match a read-only query of the selected image's
actual Node executable; that query clears `NODE_OPTIONS`/`NODE_PATH` and cannot
use the annotation as proof of runtime identity. This is not a generic
`*_VERSION` or image-default environment exemption. `NODE_ENV`, `NODE_OPTIONS`,
credentials, unknown environment values, startup commands and actual
security/data/network changes still require review; an image update is not
authority to accept arbitrary new config.
Never print private inspect/environment values into shared diagnostics.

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
identity in this explicit semantic mode. Unmarked files keep their old hashes.

Use the supported Linux/root host-only
`scripts/athena-existing-migration.cjs` entrypoint, not an app request or a manual
rewrite of review hashes. Its exported `prepare`, `dispatch`, `apply`, `recover`,
`recoverCheckpoint`, `inspectReceipt` and `cleanup` APIs support source/fixture
qualification. An old operator always runs helpers from its own immutable image:
copying new scripts to the host or updating the app alone does not replace it.
The bootstrap separately qualifies and replaces **only the reviewed operator**.
It never upgrades the database, cache, native gateway or other independent roles.

Before preparing, hold overlapping write admission through existing maintenance
controls, confirm no active transaction/unresolved recovery, and keep the app
running for native-cache qualification. Preserve the trusted old tool bundle and
all old checkpoints. Preserve the original selected operator capabilities/configuration;
the migration receipt and shared lock block new module execution, rather than
requiring a permanent lane-disable setting. Select every replacement name from operator-owned
configuration and review actual current security/data/network identity. A
vanished ID or unavailable historical image cannot establish its replacement.
Unknown mappings and changed data/security identities require operator review.

Place a private `0600` migration review inside the lifecycle root containing
exactly these fields:

| Field | Required operator selection |
| --- | --- |
| `host` | Complete candidate `host.json` with the v2 review above; host/release authority, app/mount boundaries, original file inventory and retained rollback material stay unchanged |
| `roles` | `{oldContainerId, serviceKey}` for **every** legacy preserved ID, including vanished ones; database/native mappings must match their respective role keys |
| `operator` | `{name, image, composeFile, configFile}`: actual running Compose operator name, separately trusted local immutable `sha256:` image ID containing the complete new tool closure/parser, existing operator Compose input to change, and actual private configuration file resolved from its persistent mount |
| `checkpoint` | New explicit checkpoint name; bootstrap stops/restarts the original app to create it, without applying an app release |

If the operator Compose input is also an app review input, explicitly review its
operator image exception as described above. Do not add overrides or new topology
paths. Every input must be canonical, host-owned, private, and already accessible
through the existing reviewed helper root/checkpoint-parent mount grants.
Source preparation requires the matching Node/tool bundle and YAML dependency;
the separately built operator image installs its locked parser itself.

```sh
sudo node /opt/athena-tools/scripts/athena-existing-migration.cjs \
  prepare /srv/athena/lifecycle/host.json /srv/athena/lifecycle/migration-review.json
```

`prepare` accepts the old review without trying to resolve vanished IDs. It
validates the explicit v2 roles against current capability/database identity,
qualifies the complete target-image helper closure, checks resolved Compose is
image-only, and returns a private plan path and SHA-256. Inspect that local plan;
it contains private deployment information and must not be shared. Approval
expires after 30 minutes. Then use the exact returned path/hash:

```sh
sudo node /opt/athena-tools/scripts/athena-existing-migration.cjs dispatch PLAN_JSON SHA256
sudo node /opt/athena-tools/scripts/athena-existing-migration.cjs status PLAN_JSON SHA256
```

Dispatch is asynchronous: `queued` is not success. The fixed temporary PID anchor
has no host mounts, Docker socket, network, capabilities or host PID exposure;
it is limited to 128 MiB/32 processes and a 90-minute hard lifetime. The bounded
qualified writer joins that namespace, not the operator/app namespace, so both
operator replacement and app-stop backup leave its receipt writer alive. It
reuses only the existing helper filesystem/control grants, has a one-hour
command deadline and retains a host-owned `recovery/review-migration.json`.
Ordinary update/module/native-maintenance mutations and normal unlock refuse an
unfinished receipt. Before changing anything it privately preserves original
configuration/cache/runtime and app/operator image archives. Under the shared
host lock it rechecks exact transaction identities, replaces only the operator
image with `--no-deps`, verifies unrelated services, publishes the v2 review/runtime
binding and fresh authenticated cache, then creates/verifies the new v2 checkpoint
and original running app. `status` requires both its `ready` receipt and exact
writer exit 0/checkpoint readback; an expired/killed/incomplete writer is not ready.

For an interrupted **published-review checkpoint** only, after the exact writer
has exited, use `recover PLAN_JSON SHA256`. This verifies the exact anchor/image
and stopped writer; any stale lock must contain that recorded writer's PID.
It proves the writer dead via Docker, never interprets its PID in another
namespace. Recovery reuses/restarts the qualified anchor explicitly, performs
the existing original-image recovery, preserves an incomplete checkpoint under
the private plan directory, and creates a new verified checkpoint. Missing or
changed anchor context, concurrent writers, other lock ownership and uncertain
replacement/publication effects fail closed for explicit operator inspection.
Never delete a receipt/baseline or use ordinary `unlock` to bypass this.

After `status` reports ready, run `cleanup PLAN_JSON SHA256` to remove only its
exact completed writer/anchor. Retained original inputs, images, receipts and
checkpoints are not deleted. Release the external maintenance hold separately;
selected operator capabilities remain unchanged.
Old checkpoints remain bound to their old review; never rewrite their manifests
to claim v2 compatibility. If independently replaced services already invalidate
old v1 rollback, it is not a recovery-ready checkpoint. After any mutable-state
change recovery requires the newly verified v2 checkpoint.

After full capability/data prevalidation and before the first app mutation,
the host persists `recovery/existing-operation.json` (`0600`) with the operation
UUID/review, exact service IDs/images/start times, configuration/network hashes,
raw file hashes and native process PID/start identity. Update, backup, automatic
rollback and interrupted recovery reuse this same baseline. Every service must
remain unchanged **during** that operation; a process/container restart, image
replacement, endpoint change, file edit or lost/incomplete baseline blocks
recovery rather than accepting a new snapshot. Native observations are checked
before/after RPC and app-state reads. Only verified completion clears the
baseline. A later explicit restore of a compatible named checkpoint starts a
new operation against the current verified services; it never rewinds those
services to the checkpoint's historical container IDs.

Managed installs also snapshot all selected non-app Compose services and the
dedicated database identity in private `recovery/managed-operation.json`, bound
to the Compose review and journal operation UUID. They reject transaction-time
drift across process restart and start the app with `--no-deps`. Recovery can
inspect its exact service baseline without requiring temporarily displaced app
environment files. Only the driver's verified dedicated-DB restore records its
new OID; cluster/system identity and independent services must remain unchanged.
An interrupted operation begun by older tooling without this baseline requires
the matching old recovery workflow or explicit operator inspection, not an
automatically invented new baseline.

`applicationInvariant` hashes environment **values** without publishing them.
It pins the container name, command/user, host settings, full mount inventory,
network IDs and persistent network configuration. Equivalent ordering of
environment keys/bind specifications is normalized; duplicate environment keys
are rejected. The operator must independently review the real inventory, not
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
degraded plugins for native maintenance. App-only replacement retains its existing
correlated-native-work readiness contract. Native Docker ID/start time are
checked before and after each observation and throughout the transaction;
version 2 additionally binds the current authenticated process identity.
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

Disposable qualification uses actual Docker, application, external PostgreSQL,
authenticated Admin requests, signed synthetic manifests and a synthetic
two-page native CLI owner. It proves image update/version readback, named full
rollback, destructive migration failure/automatic rollback, unchanged independent
container IDs/start times, unrelated DB preservation, encrypted settings/upload
preservation and excluded operator-resource preservation. This is **not** proof
of a particular production native runtime, scene assets, or an actually
published release. Production adoption still requires the operator's real
inventory/native-idle check, tested checkpoint and reviewed release.

For legacy reviews, after an independently completed native cutover, a separately authorized,
exact identity reconciliation can replace only the old native entry in the
running inventory and `nativeGate`. Record the original stopped container in
`retainedContainers`; it is rollback material, not an unhealthy active service.
Normal app validation checks that retained material still exists with the
reviewed image/start identity and remains stopped. App update/recovery never
starts or removes it. Cleanup tooling must honor `cleanupProtected`; no Docker
prune or retirement is authorized by reconciliation. Preserve every unrelated
service, file pin, mount policy, application invariant and reviewed environment
transition. Rebind the runtime review and native credential cache under the
exclusive host lock; do not silently repin an unrelated mismatch.
Version 2 native cutovers retain the stable role review when its data/security
configuration is unchanged. Their separately authorized maintenance plan still
pins exact original/candidate images, IDs, starts, PID and file state for that
cutover/recovery; these transaction identities must not be removed. Changed
native configuration cannot be automatically reconciled as an image-only change.
Stopped rollback IDs/images remain exact, cleanup-protected material in either
format; they are not interchangeable active-service selectors.

Application fingerprints canonicalize Docker's unordered environment, bind
and typed-mount arrays without discarding mount options. Review the running
container after its networks are attached. Adopting changed fingerprint logic
requires an independently checked review rebind, not acceptance of arbitrary
configuration drift.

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

The primary Admin **Administration > Updates** panel displays installed/latest,
notes/date/migration/compatibility warnings, executor readiness and operation
phase/checkpoint/error. Database `admin` role is checked on every API call;
authentication alone is insufficient. Existing OAuth accounts without an
`admin_users` username/role record are not implicitly granted update permission.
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
7. Persist `succeeded/verified` or failure/rollback evidence.

Managed images pause unsafe HTTP requests while the host journal is running or
requires recovery. Keep external writers/workers quiesced during the maintenance
window: this workflow cannot freeze an unrelated integration connected directly
to the database. Successful health checks alone do not prove every optional AI
integration works. Optional AGE/pgvector extension installation is operator-owned;
the schema runner never silently installs those subsystems.

Create a named baseline without changing the app version (brief downtime):

```sh
sudo node /opt/athena-tools/scripts/athena-host.js backup /srv/athena/host.json before-upgrade
```

Restore **that exact named checkpoint**, with checksum validation before stop:

```sh
sudo node /opt/athena-tools/scripts/athena-host.js restore /srv/athena/host.json before-upgrade
```

There is **no default historical target and no arbitrary-version downgrade**.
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

Migration/health failures attempt this matching full restore and record
`rolled_back`; failure of recovery is `rollback_failed` and blocks further
updates. Power loss/interruption never auto-replays a migration. A surviving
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
Always inspect host errors; never infer rollback from the old page still loading.

The old `deploy-snfx-5.0.sh` is NAS-specific and has historical backup-warning
paths; it is not this generic executor. `rollback-snfx-5.0.sh` defaults to the
**pre-5.0 4.24.3 image**, not the currently deployed 5.x image. Neither script is
used here, and their historical behavior is not represented as current recovery.
Historical images can also replay personal Council/Board seeds on startup.
Do not substitute one into a clean managed installation: compatibility must be
verified for both the image and the checkpoint's schema/state.
The parent's pre-ATHENA production checkpoint is a separate operator-owned
format/runbook, not automatically interchangeable with this managed manifest.

## Evidence and limitations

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
the lifecycle scripts. The runner seeds distinctive actual settings/identity
rows and a credential canary encrypted by the app's real crypto module.
Only a SHA-256 of ordered row JSON leaves the app container; exact value
equality and successful canary decryption are checked after update, full restore
and failing migration recovery. A post-checkpoint row mutation must change that
digest before restore. The failing migration must commit a settings mutation
and exit 41, not merely fail to connect. A conflicting legacy JSON file is left
unchanged across restarts to verify that PG remains authoritative. It never reads a
live `.env` or targets an existing deployment. It requires available Docker,
Linux root, substantial image-build time/space and image-pull connectivity.
No network-dependent container test is silently skipped as successful.
The runner prints fixed lifecycle stage labels before Docker/build/install and
recovery operations, and repeats the failed stage without subprocess arguments
or output. Its local registry must answer the actual `/v2/` readiness request
with the Docker registry protocol header within 30 seconds before builds/pushes.

The Windows implementation environment has no Docker executable; consequently
real Docker acceptance is **not verified there**. Run the explicit isolated
acceptance command on an appropriate non-production Linux host before enabling
the worker. No production deployment/access or GitHub release publication is
performed by this workstream.
