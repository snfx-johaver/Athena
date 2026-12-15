# Athena full-stack build and setup guide

**Start here for a new deployment, including AI-assisted setup.** Athena is the
application; OpenClaw is the native AI runtime. A working application container
alone does not provide models, voice, search, memory or access to your services.
This guide maps those dependencies so you can choose only what you need, with
your own accounts, infrastructure and private guidance.

The commands below target the supported **Linux deployment host**, run from a
trusted source checkout unless a different directory is stated. They are not
Windows PowerShell commands. For installation, updates and recovery details,
use [the lifecycle guide](athena-lifecycle.md).

## 1. Choose the installation before running anything

An AI helping with deployment must establish:

- Is this a new, empty installation or an existing deployment? Never apply the
  fresh installer to existing state, attach an existing database, or replace a
  running Gateway to make setup easier.
- Which optional services does the operator want, and which already exist?
  Connect existing authorized services rather than duplicating them.
- Which model/provider, host resources, storage roots and public HTTPS origin
  will this instance use? Ask for missing choices; never infer private values
  from fixtures, alternate deployment templates or another installation.

Choose **Core + selected modules**, optionally adding **Native AI** and selected
platform capabilities. TubeQR, Social, Media and Architecture run their backends
in the app; installing a website module does not require AI or a module container.
Module installation/enabled state is authoritative in Admin and PostgreSQL.
The source installer resolves supported selected dependencies through fixed
recipes; it has no all-services flag or arbitrary package/command input.

| Selection | Required services / infrastructure | Provisioning and configuration owner |
| --- | --- | --- |
| Core (always) | Athena app, dedicated PostgreSQL 16, Redis | Source installer includes all three; no external DB/cache required |
| Native AI (recommended for the AI interface) | OpenClaw Gateway, persistent native state, authenticated model provider or separately hosted model server | `--with-frost` includes the pinned Gateway; operator supplies provider authentication/model |
| Voice input | Transcription service, microphone, HTTPS or browser localhost secure context | Optional Whisper recipe below, or your compatible service; endpoint in Athena Admin |
| Voice output | XTTS and/or compatible TTS service such as Kokoro/LocalAI, installed voices/models | Separately deploy chosen upstream runtime; endpoint/voice in Admin |
| Telephone calls | Official OpenClaw Voice Call plugin, Twilio voice number, compatible realtime provider and secure webhook | Opt-in inside the existing Gateway; [Calls setup](frost-calls.md), no extra container or implicit real call |
| Web search | SearXNG with JSON search; official OpenClaw SearXNG plugin | Separately deploy SearXNG; configure native plugin and, if used, Athena's direct search |
| Native Browser / GitHub tools | Supported native browser connection/executable and GitHub integration, private provider/account authorization | Verify capabilities of the selected stock image; use supported external Browser/account integrations when binaries are absent, never silently patch the runtime |
| Knowledge / semantic retrieval | Keeper schema, compatible PostgreSQL extensions, embedding provider | Explicit staged qualification/migrations; **not** part of the default database bootstrap |
| Home Automation / infrastructure widgets | Your Home Assistant with optional ATHENA Companion, UniFi Protect, Portainer or other supported services | Pair/reconfigure Companion in Home Automation; native HA MCP and Protect authorization remain independent. [Integration and module guide](home-assistant-integration.md) |
| Music / tasks | Spotify/Sonos/Cast or Microsoft To Do accounts, native plugins and optional CLIs | Private account authorization; no new model server required |
| Personal Communication office | Selected Google/Microsoft personal or iCloud services; provider OAuth apps or Apple app-specific password | Athena encrypted Admin account hub and deterministic domain services; Frost widgets/tools use the same services through OpenClaw. [Account setup](communication-accounts.md); reconnect explicitly, no automatic native credential migration |
| Contextual travel / Navigator | Existing native Gateway; authorized Google Maps JavaScript, Routes and Places (New) APIs | Opt-in `snfx-navigator` plugin and separate restricted browser/server keys; see [Navigator prerequisites and acceptance status](navigator.md) |
| Media module | Existing selected Radarr/Sonarr/Bazarr/SABnzbd first; optional shared operator and ephemeral processor, explicit library/scratch mounts | Selected module recipes and private operator configuration; only selected dependencies are provisioned |
| Isolated browser tasks (alternative path) | Separate browser-worker and planner model | Not needed for native Browser; existing isolated-worker deployment contract only |
| Host metrics / Kometa | Optional shared bounded operator, explicit host paths and an existing Kometa runtime | Selected deterministic operator capabilities, not standalone collectors/runners |
| Observability / remote access / updates | Optional Loki/Grafana/Alloy, operator-owned DNS/TLS reverse proxy, backups; signed release source and host executor for managed updates | External infrastructure; not automatically deployed by Athena |

Managed releases use signed archives in GitHub Releases, checked hourly; no
local release feed or registry containers are needed. Private repositories use
authorized GitHub read access; public repositories need no token. See
[release trust and publishing](athena-lifecycle.md#release-trust-not-an-invented-release-feed).

Omitted capabilities must remain disabled or visibly unconfigured. Bundled
plugin code, an enabled widget, or a configured URL does not provision its
service or authorize an account. Do not start schedules, imports, playback,
publishing, device actions or media processing merely to demonstrate setup.

## Local inference: stock llama-server

The local provider ID is `llama`, using stock `llama-server` with
`api: "openai-completions"` and a private `baseUrl` ending in `/v1`.
Configure explicit served model IDs; do not infer GGUF paths, aliases,
context, batch size or memory capacity from retired backend settings.
llama-server owns model loading, context and concurrency. Athena does not
download, alias, delete, load or unload models through a native management API.
Native private-memory search uses the stock `openai` embedding adapter and
an explicitly selected served embedding model at the same compatible endpoint.

Local admission requires a resolved `models.providers.llama` record with a
unique matching model, the OpenAI-compatible API, and an endpoint resolving
entirely to loopback/RFC1918 addresses. An exact match to the operator's
canonical Admin `llamaUrl` or `LLAMA_BASE_URL` never exempts that locality check
(origin and optional trailing `/v1` are equivalent). Admin settings take precedence over environment.
Provider names, single-label DNS names and model names alone prove nothing.
Redirects, embedded credentials, query strings and alternate paths are rejected.
Keep API keys in private configuration; never put them in a URL.
Direct app chat, catalogues, writing, browser planning and embeddings use the
same locality check before every request, including compatibility retries.
The stock Undici connector pins each request to its admitted addresses, without
a second DNS lookup. The original authority is retained for HTTP Host and normal
HTTPS SNI/certificate verification; redirects remain disabled.
Browser planning sends only its dedicated `BROWSER_LLM_API_KEY`; it never
inherits another service's credential.
`LLAMA_API_KEY` and saved `llamaKey` are endpoint-bound. The old `localaiUrl`,
`localaiKey`, `LOCALAI_BASE_URL` and `LOCALAI_API_KEY` names are migration aliases,
not independent backends. Before migration, they can supply the one compatible
endpoint. After the migration marker is saved, a canonical endpoint is required
and any retained URL aliases must match it exactly; conflicting aliases fail.
Changing an endpoint never forwards the previous endpoint's credential.
STT and TTS retain their explicit speech services, without the inference key.
Realtime uses only `REALTIME_BASE_URL` / `REALTIME_API_KEY`; it never falls back
to llama-server. The voice chat turn itself uses `/v1/chat/completions`.

The startup warmer retains its pre-existing cached `operator.admin` grant with
`requireExistingScopes: true`, reads only `config.get`, and does not change
pairing/grants. Explorer and task admission retain `operator.read`; if the
stock projection omits the endpoint/model mapping, they report unavailable or
reject rather than widening scope or inferring locality. This is a deliberate
fail-closed limitation, not evidence that the service is down.

The bounded warmer reads `/health`, `/slots` and `/v1/models` before a
one-token `/v1/chat/completions` request. Busy/unavailable slots prevent the
request. Catalogue presence and successful inference never claim model
residency or a permanent lifetime. Periodic attempts use the same checks.
Optional private `ATHENA_LLAMA_WARMER_BASE_URL` and
`ATHENA_LLAMA_WARMER_API_KEY` may supply redacted credentials only for
the exact same configured endpoint; no redirect or provider fallback is used.

### Existing private settings migration

Do not run an apply against production state merely to install source.
Keep all exports, plans, candidates and backups private and outside the checkout.
The source bundle is `{openclaw, databaseRows, cron: {jobs: [...]}}`, with resolved
OpenClaw configuration, exported `instance_settings` rows
(`scope`, `setting_key`, parsed JSON `value`) and the native cron store. Include
the single `system/settings` row and, when present, `secrets/integrations`.
Never decrypt or print exported credentials.

Run `node integrations/openclaw/migrate-llama-settings.cjs --preview SOURCE PLAN`
first. It writes nothing and reports the source SHA-256 and a value-free diff
summary of native records, settings fields, memory, credential rows and cron jobs,
not configuration values. The private plan contains `legacyEndpoint`, optional
explicit `configuredEndpoint` (which never exempts locality validation), and
`targetProvider: {baseUrl, api: "openai-completions", models: [...]}`.
The source provider is selected only by an exact normalized endpoint match.
There must be exactly one source match (or an already-identical llama target).
For renamed models, provide `modelMap: {"previous-provider/old-id": "served-id"}`;
every target must exist in the explicit served catalogue. Unchanged IDs may map
identically. Missing mappings, ambiguity, unresolved includes, conflicting
aliases and reference-key collisions fail closed, never guess aliases.
Native agent/subagent/fallback refs, model-settings and provider-policy keys,
Athena chat/pipeline settings, memory-search endpoint/model and cron model fields
are migrated. Memory retains the stock `openai` API selector; a separate explicit
`embeddingModel` may select a served embedding ID. Endpoint changes require
`clearApplicationCredential: true` and/or `clearMemoryCredential: true` when old
credentials exist; only those old credentials are removed from the candidate.
Unrelated state, prose, permissions, schedules and enabled flags are preserved.

`--candidate SOURCE PLAN NEW_OUTPUT --expect-source SHA256` writes only a new
mode-0600 candidate, refuses existing files and rejects source drift. Review the
candidate and validate it with the installed stock OpenClaw before activation.
Repeating the transformation on its output is a no-op.

The deployment owner may explicitly use
`--apply SOURCE PLAN PRIVATE_TARGETS --expect-source SHA256`. It always prints
the preview before attempting writes. `PRIVATE_TARGETS` must contain absolute
`openclawPath`, `cronPath`, a **new** `backupDirectory`, and `servicesStopped: true`.
This is the owner's maintenance attestation, not an automatic quiescence check:
stop Athena and OpenClaw writers and verify custody separately first. The command
does not stop/restart services, change pairing/scopes, deploy llama-server or
execute cron. It requires explicit private `PG_HOST`, `PG_PORT`, `PG_DATABASE`
and `PG_USER` configuration; credentials remain in the existing private PG setup.
It locks its target files, checks current file contents and locked DB rows against
the source, writes private backups, updates only the two supported settings rows
in a serializable transaction, atomically replaces each file and verifies readback
before committing, then reads committed DB values and file bytes back before
printing a persistence receipt (`persistenceApplied`, `runtimeActivated: false`).
This is not a service-health or activation receipt. A detected pre-commit failure rolls
back DB changes and restores only files still matching this operation's candidate;
external changes are not overwritten. Cross-resource application is not globally
atomic: a process/host crash or uncertain commit requires private backup inspection
and owner-led reconciliation, not a blind retry. Automatic rollback failures
also preserve backups and fail explicitly. No production apply is implied by
source tests or candidate generation.
### Optional Frost v4 model runtime

Select this runtime explicitly; the core installer does not provision it.
`integrations/llama-server` builds a pinned, unmodified llama.cpp with CUDA
12.8.1 and Blackwell SM 120 support. One `frost-models` GPU container runs three
stock `llama-server` processes under Supervisor, restarts crashed processes,
and uses Docker's `unless-stopped` restart policy. No Ollama service or model
warmer is used. Whisper and XTTS remain independently managed on the same GPU.

| Port | OpenAI-compatible model ID | Runtime contract |
| --- | --- | --- |
| 8081 | `qwen3.8-27b` | Qwen3.8-27B 4-bit GGUF, no vision projector; `-np 2 --kv-unified -c 65536 -fa on --metrics --cache-type-k f16 --cache-type-v q8_0 -ub 256` |
| 8082 | `qwen3-4b-instruct-2507` (default), or explicitly selected `qwen3-8b` | Actual selected 4-bit voice GGUF, thinking off; `-np 2 --no-kv-unified -c 8192 -fa on` (two 4k slots) |
| 8083 | `nomic-embed` | Nomic embedding GGUF; `--embedding --pooling mean`, 8192-token context matching the provider; batch/microbatch remain 2048 |

Set `FROST_MODELS_PATH` privately to the **existing** model share (for example
your Unraid model share), and set the three `FROST_*_GGUF` relative filenames.
Mounts are read-only and missing shares/files fail rather than being created
or downloaded. Verify the GGUF metadata and upstream checksum: an alias does
not turn a base/thinking 4B into Instruct-2507. Never rename an incompatible
model to satisfy a filename. Keep model weights outside source/build contexts.

The recovery configuration is `FROST_VOICE_MODEL_ID=qwen3-4b-instruct-2507`,
using the actual `FROST_4B_GGUF`: **not 8B**. Reusable explicit 8B selection
remains available, but is not selected or qualified by this recovery.
Only the selected voice model is loaded. The wrapper rejects unsupported IDs;
it never serves 8B under the 4B alias. The smoke asserts the selected model ID,
not whichever alias happens to answer. Qualify the final selected model in the
same guarded GPU switch window; a 4B smoke does not qualify an 8B deployment.

From the source checkout, with private Compose interpolation values available:

```sh
docker compose --profile frost-models build frost-models
docker compose --profile frost-models up -d --no-deps frost-models
docker compose exec frost-models python3 /opt/frost/smoke.py
docker compose logs frost-models
docker compose exec frost-models grep llama_kv_cache /tmp/frost-27b.log /tmp/frost-voice.log
nvidia-smi --query-gpu=memory.total,memory.used,memory.free --format=csv
```

The service is optional and does not change the app, database, Redis or Gateway.
Its three host listeners bind only to loopback; a Gateway on the private
application network uses `http://frost-models:8081/v1`, `:8082/v1` and `:8083/v1`.
An existing separately managed Gateway needs an explicitly reviewed private
network connection or local tunnel, not public unauthenticated model ports.
ATHENA never selects these models or calls their endpoints directly.

Each process exposes `GET /health`; container health requires all three to
return `{"status":"ok"}`. Startup logs must show the actual `llama_kv_cache`
allocation for both chat models.
Per-process stderr is retained in `/tmp/frost-27b.log`, `/tmp/frost-voice.log`
and `/tmp/frost-embed.log` with 5 MiB rotation and one backup apiece.
The bounded smoke checks exact served IDs,
nonempty completions and embeddings, then sends the same long system prefix
twice to 27B and requires cached tokens plus a greater-than-20% latency reduction.
Run that comparison without concurrent inference. Record actual timings and
GPU memory with **all** models plus Whisper and XTTS loaded. VRAM is reported,
not a release gate: the final architecture accepts the measured 2513 MiB free.
A healthy process alone does not prove capacity or prompt caching.
Both chat processes use stock `-lv 4`: this pinned llama.cpp revision maps
native INFO allocation messages to trace level 4, suppressing the required
`llama_kv_cache` startup lines at the default level 3. Missing allocation logs
must still fail the smoke; health and successful inference do not replace them.

The current owner-authorized recovery uses `FROST_27B_CACHE_TYPE_V=q8_0` and
`FROST_27B_UBATCH_SIZE=256` only: **no additional 128 retry is authorized**.
Reusable launcher support for 128 is not permission to start another candidate.
K remains f16, V remains q8_0, the shared 64k pool and parallel slots do not
change, and automatic fitting stays off.

The normal Supervisor crash-restart defaults are preserved. Recovery containers
set `FROST_27B_AUTORESTART=false` and `FROST_27B_START_RETRIES=0`, preventing
automatic repeats from consuming an attempt or hiding its exit. The controller
can run `python3 /opt/frost/smoke.py --wait-27b-startup 90` inside each candidate:
exit 0 means 27B health is ok; 42 means its own stderr contains
`cudaMalloc failed: out of memory` **and** its process has exited; 43 means
another logged model-loading failure with process exit; 44 means the bounded
startup deadline expired. These codes diagnose startup, not retry permission. A generic CUDA
message from voice/embeddings, a connection refusal or a timeout is not OOM
evidence. This detector does no inference and does not replace the full smoke.

The exhaustive host collector is `integrations/llama-server/acceptance.mjs`
(Node 24.20+). Its sibling `acceptance.py` is supplied over stdin to the
candidate, importing that image's existing HTTP helpers without modifying it.
This permits an exactly pinned runtime image and separately pinned harness
revision; record both, rather than relabelling an old image as new source.
Run `node integrations/llama-server/acceptance.mjs --list-checks` for the
fixed 33-check manifest. A private plan supplies `containerId`, `imageId`,
`runtimeSourceRevision`, `harnessSourceRevision`, `whisperContainer`,
`xttsContainer`, approved private-IP `whisperUrl`/`xttsUrl`, and the configured
XTTS `speaker`. Invoke it with the plan path and a new private report filename:

```sh
node integrations/llama-server/acceptance.mjs /private/acceptance-plan.json /private/new-report.json
```

Each check emits a JSON pass/fail record; failure does not stop later checks.
Unavailable endpoints, dependencies, subprocess timeouts and missing results
produce explicit failed records, never synthetic passes. The final schema-v1
report contains `expectedChecks`, all `checks`, `complete`, counts,
`collectorErrors`, `allPassed`, timings and raw `loadSamples`.
Exit zero requires every expected check to pass and no collector errors.
The collector has a 240-second internal budget (85 seconds for model checks);
the controller must still run it after a failed startup detector and allow up
to 270 seconds for completion/reporting, within its absolute S1 work cutoff.

Prefix timing runs before concurrent inference. Capacity then uses synthetic
XTTS speech and a 30-second derived Whisper fixture, concurrent bounded
27B/4B/embedding calls, and repeated native `nvidia-smi` observations.
Residency is matched to actual host PIDs for all five model processes.
The historical collector's headroom assertion requires an observed active
27B/Whisper/XTTS overlap, all five processes resident on the same GPU, positive
GPU utilization and at least 2560 MiB free in every qualifying sample.
That historical threshold is superseded by the owner's final architecture:
VRAM is reported only. Do not rerun this qualification collector or treat its
headroom assertion as an S7 release gate. Missing overlap or telemetry is not
evidence of measured capacity.
Returned audio stays in memory; no device is played and nothing is published.

The window controller owns all GPU starts/stops and the restoration deadline:
on S1 failure restore the original runtime within 600 seconds, checking actual
readiness with bounded retries rather than one premature model-list call.
After a full S1 pass, run S6's bounded smoke in the same model window.
Startup/smoke time budgets are limits, not measured success or a second window.
Other GPUs require a rebuild with their actual `FROST_CUDA_ARCHITECTURES`.

For an existing deployment, back up private runtime configuration and inspect
current GPU occupancy before applying anything. Do not unload production
models to make an alongside-production smoke pass. If coexistence lacks memory,
prepare the candidate without loading it and record the missing acceptance;
the coordinated cutover owns stopping the old runtime. At cutover, stop the old
Ollama and warmer containers, retain Ollama for 48 hours for rollback, and
change only the Gateway's model providers. Never attach model storage writable,
replace the running Gateway, or change Whisper/XTTS to qualify this runtime.

For Home Automation, install/configure ATHENA Companion through the HA
environment's own guarded update process. Select its Home, Lights, Energy,
Vehicles, Security and Environment exposure with native HA selectors, verify
electrical roles/boundaries, then pair using its short-lived administrator code
in **Admin > Integrations > Home Automation**. This does not replace native
OpenClaw MCP or the existing Protect video path. Existing installations retain
legacy mappings and personal layouts for reversible cutover; no new HA service
or all-entities exposure is provisioned implicitly.

In **Site Content > Pages & Order**, each row's picture button (before Order)
selects, uploads or removes the image shown before its desktop/mobile menu label.
Save **Layout & Content** to publish. The shared library is `/images/agents/`;
built-ins are shipped there and new images use the existing durable uploads
mount's `agents/` directory, served under the same public path. PNG, JPEG and
WebP uploads are limited to 5 MB. No image is written into the disposable app
container. Media, Grid, Home and Social default to Curator, Grid, Hearth and
Envoy respectively; an explicitly removed image stays removed.

## 2. Host and storage prerequisites

Use Linux, **Node.js >=24.20.0**, Docker Engine and **Docker Compose v2**.
The installer needs root/appropriate host permissions for Docker and bind-mount
ownership. Image builds need internet access to their pinned base images and
package/browser downloads. Reserve disk for images, PostgreSQL, uploads, native
state and any selected model caches; size RAM/CPU/VRAM for the actual models
and concurrency. There is no single verified minimum for every optional stack.
The core and a cloud-backed Gateway require no GPU.

Use an empty installation directory **outside the checkout**, for example
`/srv/athena`. Keep private runtime files, model caches, account credentials and
backups outside source/build contexts. Use the installer-generated topology for
a fresh installation; an existing deployment's topology is not a portable
new-install template.

## 3. Install core and, optionally, the native Gateway

From the trusted checkout, choose **one** command. Core only:

```sh
sudo node scripts/athena-install.js --local /srv/athena 9900 --start
```

Core + native AI: replace `provider/model` with the exact native provider/model
you intend to authorize:

```sh
sudo env FROST_MODEL='provider/model' node scripts/athena-install.js \
  --local /srv/athena 9900 --start --with-frost
```

The installer generates distinct private database/session/admin credentials,
prepares persistent storage ownership, builds the app image, pulls the stock native image when selected, applies the app schema
and checks service health. The native option also generates a private Gateway
password, native configuration and generic workspace guidance. It does **not**
authenticate your model, activate optional plugins or provision unselected
dependencies. Selected module recipes control their supported dependencies.
The native option is source-only; signed app updates do not upgrade the
Gateway. An existing independently managed Gateway should stay with its owner;
install core only and connect that Gateway in Admin instead.

**Already installed?** Use the lifecycle guide's
[stable service review and migration](athena-lifecycle.md#stable-service-review-and-migration).
Independent DB/cache/native/worker replacements remain operator-owned. The
reviewed app updater captures their current identities for each operation;
it does not upgrade or restore those services.

Use `--generate-only` instead of `--start` only for artifact review. It builds
and starts nothing, and is **not resumable by rerunning the installer**: a
nonempty target is rejected. Manual completion then requires the ownership,
config validation, schema and health sequence in `scripts/athena-install.js`;
bare `compose up` is not a substitute. Prefer `--start` for a normal bootstrap.
On failure, preserve the generated private state and diagnose the actual error;
do not delete data or choose another target just to bypass the failure.

The generated layout is:

```text
/srv/athena/
  compose.yaml                   generated service topology
  compose-base.json              reviewed Core/native/browser topology
  module-deployment.json         private fixed dependency-recipe inputs
  active-image.json              app image selection overlay
  host.json                      host lifecycle metadata
  database/                      dedicated app PostgreSQL data
  state/
    data/                        content, device pairing and app runtime files
    uploads/                     persistent user uploads
    config/                      instance configuration files
    custom/                      instance custom resources
    secrets/
      runtime.env                private app/bootstrap/Gateway environment
      database.env               private PostgreSQL bootstrap environment
      native.env                 publisher token only, with --with-frost
  requests/                      app-to-host update requests
  status/                        host-owned, read-only to the app
  recovery/                      private app checkpoints
  branding/athena-fox.png         verified reusable local container icon
  deployment/                    private operator/worker config and derived inventory
  native/                        only with --with-frost
    bundle/                      allowlisted plugins and read-only qualification tools
    bundle-manifest.json         stock image digest, plugin/tool byte counts and hashes
    state/                       private native sessions/config/credentials
      openclaw.json
      workspace/                 guidance files described below
```

The native state mount is `/home/node/.openclaw` inside `gateway`; the workspace
is `/home/node/.openclaw/workspace`. The app never mounts that state. Back it up
separately: the app lifecycle's `state/` checkpoints do not include `native/`.

### Module selection and dependency recipes

Supply `--instance home` for Compose project `athena-home`; otherwise the
installer derives a stable instance ID from the private root. Container names
are instance-scoped (`athena-home-app-1`, `-db-1`, `-redis-1`, `-openclaw-1`,
`-operator-1`), never globally fixed names. The OpenClaw container has an explicit
instance-scoped name; its internal Compose service/DNS remains `gateway` so
existing native endpoint and lifecycle contracts do not change.

`--modules-file /private/modules.json` takes the same versioned state as Admin:

```json
{"version":1,"modules":{"tubeqr":{"installed":true,"enabled":false},"media":{"installed":true,"enabled":false}}}
```

Omitted modules are uninstalled/disabled, except `home-automation`, which defaults
to installed/enabled to preserve existing Home behavior. Explicit
`{"installed":true,"enabled":false}` keeps it off. Home Automation runs in the app
and provisions no additional service. The installer seeds the single
`instance_settings` row (`modules`, `selection`) with `setIfAbsent` after schema
creation and before app boot; a seed never replaces existing state. The seed
file is not a second runtime flag. Other modules are disabled by default; enable
them only after configuring prerequisites. Social reuses Core DB/cache; TubeQR uses
the image's pinned shared yt-dlp/FFmpeg tools; neither adds a container.

`--deployment-file /private/recipes.json` contains private `media`, `operator`
and `images` inputs. For example, provider-only Media can provision **just**
Radarr using this shape (replace the placeholder with a qualified digest):

```json
{
  "media": {"provision": ["radarr"], "roots": [{"host": "/srv/media/movies", "target": "/library/movies"}]},
  "images": {"radarr": "lscr.io/linuxserver/radarr@sha256:<64-lowercase-hex-digest>"}
}
```

The supported stock repositories are `lscr.io/linuxserver/radarr`, `sonarr`,
`bazarr` and `sabnzbd`; only explicitly selected `media.provision` entries are
created. Existing configured providers need no entry and remain independently
owned. Configure provider URLs/authentication in Admin; generation does not
manufacture subscriptions, installed models, provider credentials or readiness.
`media.downloads` is an explicit host directory mounted only into selected
download/manager services. Library roots are mounted only into selected consumers.

`media.processing` and `media.kometa` resolve the shared operator, not a standalone
media/Kometa controller. Set `operator.config` to the versioned private
[operator configuration](../apps/operator/README.md), and `images.operator` to
its qualified immutable image ID/digest. Processing also requires
`images["media-processor"]`, the exact `worker.json` image, selected roots and
private worker state/scratch/models. An initial `operator.workerConfig` object
may provide that worker JSON inline; alternatively `operator.config.media.config`
names its private source file. Fresh generation copies it into
`deployment/worker.json`, adds the project/icon identity and preserves the
original private input. Model caches are not image inputs. CPU is the portable
default; NVIDIA utility/device reservations are added only for an explicitly
qualified `nvenc-1080-sdr` worker profile.

Generated operators with Media use a 256-PID limit; other operators default to
128. The private recipe accepts `operator.pidsLimit` from 128 to 512. Review an
existing deployment's process/thread headroom and explicitly update its private
Compose limit when needed; replacing an image does not change that limit.

For Admin-driven provisioning, select operator capability `moduleDeployment`
and `provisioning.config: "/srv/athena/module-deployment.json"`. The operator
launches the fixed, named one-shot from its own pinned image; this survives an
operator recreation when module mounts change. Requests contain only module ID
and lifecycle action, never commands/images/paths. Installed/enabled state stays
in PostgreSQL; `deployment/manifest.json` is a derived sanitized inventory.
Failed/interrupted receipts remain explicit; uncertain work is not replayed.
Uninstall withdraws active services but preserves dependency directories and data.

On app startup only, an enabled Media module waits up to 30 seconds for the
configured worker's authenticated, bounded read-only job inventory before
sending its single lifecycle enable request. Only read transport failures are
retried; invalid evidence, authentication failures and unconfirmed lifecycle
writes still fail closed and disable the module. This confirms worker transport,
not provider connections or processing acceptance; it does not resume jobs.
The existing worker API is used, without requiring an operator image upgrade.

Every generated service/provisioner uses the verified bundled
`public/images/athena-fox.png`. The installer copies and reads it back at
`branding/athena-fox.png` before creating containers. On Unraid, select a durable
local destination such as
`--icon-path /boot/config/plugins/dockerMan/images/athena-fox.png`.
The `net.unraid.docker.icon` label uses that local `file://` PNG; no authenticated
repository download or private host path is needed.
Other Docker UIs need not support Unraid labels.

### First sign-in and remote access

Open **http://localhost:9900** on the deployment host (use your selected port).
Read the generated admin credential **locally**
from `state/secrets/runtime.env`; do not paste it into AI chat, logs or an issue.
First sign-in requires changing **both username and password**. Remove the initial
bootstrap password from runtime configuration after setup; changing it does not
reset an existing account.

### Starter content and branding

Fresh source and signed-release installs receive an editable hero, an About
introduction and a Getting started section in the same content format used by
the Site Content editor. The copy is explicitly sample content, not published
posts or personal information. A blank Contact section starts hidden; supply
your own contact details before showing it. Pages & Order can hide, reorder or
delete the sample Getting started section. Existing content, including an
intentionally empty section list, is never replaced on startup or update.

Administration > Identity owns the instance name, assistant name, display name
and greetings. New installations default to **Athena** / **Frost**; updates keep
existing saved identities. Interface labels and transcript-name detection follow
the assistant display name. The bundled `frost.onnx` model still recognizes
Frost; selecting a different trained model is separate from changing a display
name. Installed voices and native telephone-call identity are not renamed.
Layout & Theme owns the initial Frost/dark design; music starts
off. Site Content separately owns hero/About copy, SEO and the public site URL.
Changing the product name does not rewrite that content or your configured
domain. Optional services and modules still require explicit configuration;
starter content does not create accounts, service endpoints or credentials.

Athena is the product name. Some `SNFX` identifiers remain compatibility
contracts: existing cookies, browser storage/events, plugin IDs and RPC methods,
environment keys, database defaults for existing launchers, receipt markers and
persisted ontology identifiers. They are not branding settings or a requirement
to use any particular domain. Do not globally replace these names in an existing
installation: doing so can lose sessions/preferences or disconnect stored state
and native integrations. Fresh managed installs already use instance-scoped
Athena containers and the `athena` database/role.

### Remote access

In the private runtime environment, set `ALLOWED_ORIGINS` to every exact browser
origin you actually use (scheme, host and port; no path or trailing slash).
The installer initially permits `http://localhost:9900`; using
`http://127.0.0.1:9900` also requires that distinct origin. For remote use, provide
your own DNS/TLS reverse proxy, preserve WebSocket upgrades and streaming, and
set `SESSION_COOKIE_SECURE=true` once serving HTTPS. Keep app access behind the
trusted proxy; the server trusts one proxy hop. Do not expose DB, Redis, Gateway,
model or worker ports publicly. A containerized proxy needs an explicitly
configured private network route; its loopback is not the Docker host's.

Admin's Sound & Music panel manages website background audio separately from native
Spotify/Sonos/Cast integrations. Upload audio to add a track, or remove any
catalogue entry, including a built-in track. Built-in removals are stored in
PostgreSQL and survive app updates; uploaded-track removal also deletes its
stored audio file. Use Add beside a removed built-in track to restore it if
its audio is still bundled. Removing the selected default switches playback to Off.
Uploads remain in the durable instance uploads mount, not the app image.

Sound & Music also owns **Wake Experience**. Its visual cards pair speech-confirmed
wake phrases with editable response variants, selected by local device time and
optional important-update conditions. Add or remove cards, phrases and replies;
an empty reply card opens the assistant without speaking. Replies at the same
priority vary randomly. `{assistant}` follows Identity; reply templates also
support `{name}`, `{timeOfDay}` and `{hours}`. The GitHub condition adds
`{issueCount}` and `{repositories}`. Preview uses explicitly simulated GitHub data.

Model mode runs **one active classifier**, with one selected reply card. Upload
your own trained, self-contained openWakeWord-compatible `.onnx` classifier
(maximum 16 MB, float32 `[1,16,96]` input, one probability output), enter the phrase
it was trained to hear, then select **Wake word model** and save. Athena checks
the container on upload and runs a real browser inference probe before upload
and activation; it does not train models or establish recognition accuracy.
External weight files, nested graphs and model-local functions are unsupported.
Test real speech and room noise before relying on your model. The built-in Frost
model remains available; save another selection before deleting an active custom
model. Reload other open assistant tabs after changing wake settings.

The optional GitHub briefing reads up to five configured repositories, or Admin
Widgets' default repository. Add repositories individually using `owner/repository`
or a GitHub repository URL; existing saved lists remain supported. Public
repositories work without a token (with lower GitHub rate limits). Private
repositories reuse Admin Widgets' encrypted token: select every briefing
repository and grant read-only Issues, Pull requests and Metadata permissions, including
organization approval where required. **Check GitHub access** checks the current
form without saving it, verifies every repository and reports actionable
authentication, repository-access, network or rate-limit failures. Save the wake
experience after a successful check.
It counts issues created within the selected 1–168-hour window that are still
open and excludes pull requests. The default wake also reads the private NEXUS
Daily Brief headline, marking stale or unknown freshness, and reports open pull
requests, pull requests with failing commit status, requested reviews and assigned
items in the configured repositories. Assigned issues and pull requests are
queried separately and summed so fine-grained GitHub tokens receive explicitly
typed searches. A separate bounded read checks the latest
CI rollup for up to 50 open pull requests per repository; missing rollups,
truncation or permission failures are reported as partial rather than healthy.
Commit status is not a complete audit of all CI checks. Review and assignment
counts require an authenticated GitHub user; otherwise they are explicitly unavailable. Source failures are reported
as unavailable rather than zero.
This is not an unread/since-last-visit count. Apart from the explicit Admin check,
checks occur only when a matching wake card needs them, with a short cache; they
never interrupt an idle assistant or write to GitHub. All wake configuration stays in PostgreSQL and uploaded
models stay in the durable uploads mount.

Admin separates personal MFA/passkeys/recovery from **system access tokens**.
Any currently authorized deployment administrator, including Microsoft
administrators, can list, create and revoke system tokens. Local administrators
confirm their password and enabled second factor; Microsoft administrators
must authenticate with Microsoft within five minutes (use **Sign in again with
Microsoft** in the token panel). An absent or stale signed `auth_time` cannot
authorize token changes.

System tokens are stored as hashes in PostgreSQL, revealed only on creation,
limited to selected board/knowledge HTTP and MCP scopes, and expire after
1-365 days. They never grant Admin or browser sign-in. Creator/revoker identity
is audit attribution, not ownership; other authorized administrators can manage
the same tokens. Personal credential changes or account removal do not revoke
system tokens: revoke them explicitly in Admin when retiring an integration.
Existing personal tokens retain their original credential-bound semantics;
they are not automatically converted to system tokens.

**Configuration change, not a passive check:** after editing runtime environment
files, recreate only the app (a restart alone does not reload Compose `env_file`
values). From the installation directory:

```sh
sudo docker compose -f compose.yaml -f active-image.json up -d --no-deps --wait app
```

## 4. Critical OpenClaw configuration

Use the **official digest-pinned image/configuration**, not a random latest
image or a copied household config. `scripts/frost-install.cjs` selects stock
OpenClaw 2026.11.8's official `-browser` variant; the installer does not build,
patch or upgrade its core.
Repository plugins are mounted read-only at `/app/athena-plugins`, beneath the
runtime's existing dependency tree. Private state remains a separate writable
mount. Keep the runtime image unchanged; plugin configuration is not permission
to build a custom native runtime.

The official Browser variant supplies upstream's browser runtime; verify native
discovery and the host sandbox before enabling it. GitHub CLI is not supplied
by Athena: configure a supported native GitHub integration or operator-owned
executable/account setup. A missing executable is an unmet prerequisite, not
permission to install packages into a running Gateway, relax its sandbox or
replace its official image.

The generated configuration deliberately uses these native contracts:

| Setting | Fresh native value / requirement |
| --- | --- |
| `gateway.mode`, `bind`, `port` | `local`, `lan`, `18789`; reachable on the private Compose application network, no published host port |
| `gateway.auth` | Password mode with a generated private password, shared only with app runtime configuration |
| `agents.ownership` / `agents.entries.main` | `explicit` / native primary agent; use `agents.entries`, not `agents.list` |
| `agents.defaults.workspace` | `/home/node/.openclaw/workspace` |
| `agents.defaults.model.primary` | Your explicit `FROST_MODEL`; credentials are configured separately through native onboarding |
| `tools.profile` | `full`; native restrictions and approvals remain authoritative |
| `tools.toolSearch` | `{ "enabled": true, "mode": "tools" }`; discover deferred tools, inspect schema, invoke exact returned IDs |
| `skills.workshop.autonomous.mode` | `off` on fresh installs of the pinned stock 11.8 image; operator-selected learning policy |
| Presentation transport | Bundled `browser` and `snfx-board-publisher` selected; publisher in native-primary mode at private `http://app:3000/api/frost/boards`; no automatic specialist publishing |
| Optional tools | `browser` and source-generated `pulse_boards_refresh` selected; current-invocation permission checks remain required |
| Other plugins | Not enabled by bundling; add selected load paths, enable entries, and grant selected optional tools through native policy |

For this pinned stock image, Workshop uses `skills.workshop` and starts **off**.
Keep any change operator-selected and validate it with the installed runtime.
If you independently select a different stock release, use that release's
supported schema; an app update does not migrate native learning policy.

From the installation directory, use the installed CLI, not an unrelated host
version. These are read-only configuration/model/health checks, not provider
login or acceptance; they do not print the full credential-bearing config:

```sh
sudo docker compose -f compose.yaml -f active-image.json exec gateway \
  node /app/openclaw.mjs config validate
sudo docker compose -f compose.yaml -f active-image.json exec gateway \
  node /app/openclaw.mjs models status
sudo docker compose -f compose.yaml -f active-image.json exec gateway \
  node /app/openclaw.mjs health --json
```

Configure provider authentication using that runtime's supported onboarding/auth
workflow; inspect its `--help` for provider-specific options. A subscription
login, API key and local model endpoint are different setups. Keep credentials
under persistent native state or its supported secret provider, never in the
image, guidance or model-visible arguments. Local model servers need their
actual installed model and a URL reachable **from the Gateway**; app-side model
settings alone do not configure OpenClaw. `localhost` inside either container
does not name the host or another service.
If the selected provider requires a native plugin, include its exact ID through
that supported onboarding workflow while preserving the explicit Browser and
publisher allowlist entries. Do not remove the allowlist or enable unrelated
providers to silence an unavailable-tool error.

In Athena Admin, configure/enable the OpenClaw integration and select OpenClaw as
the conversation provider. The generated private app environment already has
`OPENCLAW_GATEWAY_URL=ws://gateway:18789/` and its matching
`OPENCLAW_GATEWAY_PASSWORD`. For a separate Gateway use its authorized
`ws://`/`wss://` address and password, not `/v1/chat/completions` or a token
substituted for a password. Saved Admin values take precedence over environment
fallbacks; check both when diagnosing a mismatch.

Trigger the app's native connection, then review and approve **that exact app
device** through native pairing. Password authentication alone is not device
pairing. Agent execution requires `operator.read`, `operator.write` and
`operator.approvals`; account/configuration editors additionally require
`operator.admin`. Grant only the intended device/features through native policy,
not anonymous access. Preserve the app's private
`state/data/openclaw-device.json` and `openclaw-device-auth.json` across rebuilds.
Never replace device identity files to bypass a pairing/scope error.

Fresh `--with-frost` installations set `SNFX_NATIVE_AGENT_MODE_ENABLED=true`
for the native conversations, Markdown editor and Browser surfaces. Separate
or older installations must set it in the **app's** private environment and
recreate the app after qualifying the connection. This also exposes optional
Keeper routes, but does not create their schema/extensions; unconfigured Keeper
is not ready.

The fresh installer generates a dedicated private presentation token:
`FROST_INGEST_TOKEN` in the app's `state/secrets/runtime.env` matches
`SNFX_FROST_INGEST_TOKEN` in `state/secrets/native.env`. Only the latter file is
passed to the native container; database, bootstrap-admin and session secrets
are not. Tokens never enter image build inputs. Preserve this binding when
rotating/restoring credentials; recreate the corresponding services to reload
their environments. The internal HTTP endpoint is confined to the private
application network, not an instruction to expose an unauthenticated public API.
External action execution requires separate action credentials and native
approval/policy setup; no action consumer credential is provisioned here.

Selected bundled plugins live at `/app/athena-plugins/<plugin-id>`:
`snfx-board-publisher`, `snfx-media`, `snfx-todo`, `snfx-navigator`, `snfx-unifi`,
`snfx-portainer`, `snfx-keeper-native`, and `snfx-market-data`.
Use `plugins.load.paths`, include selected IDs in an explicit `plugins.allow`
list if present, set `plugins.entries.<id>.enabled`, configure required private
settings, and grant the relevant optional tools. Preserve unrelated policy.
See [native integration setup](../integrations/openclaw/README.md) for individual
prerequisites. Additional integrations are not implied by this bundle.
Apply changes through the native configuration/lifecycle owner, validate them,
and verify runtime registration; do not hot-edit its internal databases.

### Source and version ownership

| Component | Reproducible source/version | Owner and private inputs |
| --- | --- | --- |
| Athena app | Repository revision and `package.json`; signed app release/image | App lifecycle; Admin/database settings and private bootstrap environment |
| Stock OpenClaw | Official image/digest in `scripts/frost-install.cjs`; copied to the private bundle manifest | Native operator; provider accounts, runtime state and approvals |
| Athena native plugins | Allowlisted repository files plus Board Publisher's standalone packager; exact installed hashes in `native/bundle-manifest.json` | Native operator; optional plugin settings and credentials remain private |
| Existing MCP services and custom bridges | Their own source repository/revision and image digest, recorded by their operator | Not recreated by an app restore; repository auth adapters are not complete service source |
| Database, cache, voice, search and monitoring | Selected upstream image digests and external service configuration | Independent operator; no implicit upgrade or all-services deployment |

For an existing runtime-only service, record its actual source location,
revision/build recipe, image digest, configuration paths and consumers privately.
If source/version is unknown, leave it explicitly unqualified; do not invent a
generic recipe from another installation or commit its local files.

### Connection monitoring

Admin-selected MCP monitoring endpoints must be reachable **from the Athena
app**, not just from the native Gateway or an independent MCP hub. Use the
selected stock service's Streamable HTTP endpoint; an SSE subscription URL is
not a JSON-RPC POST endpoint. Private URLs, DNS/ingress configuration and
URL-bound MCP bearer credentials remain with Admin/the service operator.
Monitoring does not join networks, publish ports, rewrite endpoints or grant
chat-tool access.

**Authenticated hub (explicit opt-in):** in Admin's Platform connection
monitoring, select `hub`, select its existing enabled MCP server ID, and enter
exact upstream **names** from that hub's `/healthz` response. Cluster labels are
not upstream identities. The source must be the origin's
`/mcp` endpoint, without query/fragment or URL credentials. Its bearer credential
must already be saved through MCP settings, bound to that exact endpoint URL.
Monitoring neither creates credentials nor changes provider tool-delivery flags.
Absent source selection retains `direct` behavior; there is no automatic fallback.

Qualify all selected upstream names before changing the collection's source mode;
direct and hub modes do not mix within one collection. Preserve unrelated
settings, including `groupIds`, `enabled`, `intervalMs`, `host`, `signalEnabled`
and `whatsappMultiplexed`. Changing group selection or enabling a monitor is a
separate operator choice, not a save-time default.

WhatsApp reads only one verified read-only, non-destructive, empty-input status
tool: `get_connection_status` in confirmed direct multiplexed mode, or
`whatsapp__get_connection_status` in hub mode. Missing/contradictory connection
markers fail explicitly; no message/history reads occur. Signal registration
uses its separately configured `/v1/accounts` read when `signalEnabled` is true.
Preserve that selection when changing monitoring sources; when disabled,
registration remains unknown even if the hub is ready.

Hub health must identify each requested upstream exactly once, with valid
`ready`, `connecting` or `failed` evidence and an integer tool count from 0 to
1000. Failed/connecting observations have unknown route counts, not fabricated
zeros. Requests are bounded to 10 seconds/1 MiB, reject redirects and support
cancellation; cleanup has a separate 3-second deadline. Health requires an HTTP
`Date` at most 30 seconds old and no future date or positive/invalid `Age`.
These freshness checks do not prove cryptographic replay resistance or upstream
application liveness. `observed_at` is the local observation time;
`connected_at` is the source's valid `lastConnectedAt`, which may be much earlier.

Read saved settings back privately and verify the app's ordinary per-group
`MCPOSTAT` and WhatsApp `LINKSTAT` observations. Failures use bounded reason
codes, not private URLs/tokens/account data; unknown evidence stays unknown.
Use inert fixtures for failure/cancellation controls, not live configuration
changes. A temporary probe or healthy catalogue is not deployed acceptance,
Signal registration, personal-history authority, send permission or delivery.

### Board automations and AI Browser acceptance

The canonical product catalogue is `public/js/frost/boardProducts.js`.
Reusable native job definitions are in
`integrations/openclaw/frost-core/automations.cjs`; they contain generic prompts
and exact product identities, not somebody else's schedules or source data.
Keeper and PULSE construct their factual publications in code rather than
asking a model to reconstruct source records. Other producers still require
individual source/factual acceptance; publication alone proves storage.

From the trusted checkout, inspect the available private products and prepare
only the personas you selected:

```sh
node scripts/frost-onboarding.cjs list
node scripts/frost-onboarding.cjs boards \
  --personas grid,forge,pulse --cron '0 8 * * *' --time-zone UTC
```

The second command is a JSON dry run and changes nothing. Cadence and time
zone are required; the helper accepts five-field **numeric** cron, including
ranges, lists and steps. For a different cadence, prepare another explicit
selection. Work-only HUB/ATLAS and standalone CURATOR are rejected: work stays
with Scout, and Media is maintained in its existing section.

First configure the selected sources privately in Admin/native settings and
qualify their read tools. GRID uses configured infrastructure evidence; FORGE
uses the Admin-configured repository and app-held credential. PULSE's bounded
environment adapter is not wearable/health/history/goal coverage.
Keeper additionally requires its separately provisioned schema/extensions,
HTTPS native endpoint, distinct private read/write credentials, and selected
`keeper_board_snapshot`/`keeper_board_publish` tools; see
[native Keeper setup](../integrations/openclaw/README.md).
Missing sources must remain explicit unavailable/partial coverage.

Once the Gateway, provider authentication, pairing and selected tools are ready,
create the selected **disabled** jobs in the separate fresh installation:

```sh
sudo node scripts/frost-onboarding.cjs boards --root /srv/athena \
  --personas grid,forge,pulse --cron '0 8 * * *' --time-zone UTC --apply
```

This uses the installed native CLI, isolated `main` sessions and no channel
delivery. It shares the updater's exclusive `recovery/host.lock`, refuses
pending maintenance/requests, and refuses reviewed existing-deployment drivers.
The lock is removed on normal completion, not bypassed if already present.
Per-job private `native/*.onboarding.json` receipts prevent automatic replay
after a confirmed or uncertain creation. On failure inspect the receipt and
actual native jobs with the lifecycle owner before any manual recovery; jobs
confirmed before a later failure remain disabled. This is not a migration or
an updater for existing job definitions.

Preparation is not acceptance and does not enable a schedule. Review each
returned native ID, run one explicitly chosen bounded acceptance through the
native CLI/UI, check exact source-backed publication receipts and both executive
and Markdown rendering, then enable only the accepted IDs with the installed
`cron enable <id>` command. That changes scheduling and authorizes future runs.
Do not copy another installation's schedules, native databases, grants, boards
or private workspace.

For Browser, check the actual installed native executable and render under
the container's intended sandbox settings:

```sh
sudo node scripts/frost-onboarding.cjs browser --root /srv/athena
```

This reuses the native executable qualifier with `--require-sandbox`, a unique
render witness and a missing-executable rejecting control. It does not change
seccomp, capabilities, device grants or `browser.noSandbox`. Docker's default
sandbox can fail on some hosts; treat that as a blocked prerequisite and use
the separately reviewed [sandbox provisioning guidance](frost-rebuild.md),
never an automatic `--no-sandbox` fallback. Qualify the actual selected stock
image, not a different build.

Qualify each selected plugin against the installed upstream SDK and its native
current-invocation/permission callbacks. Merely declaring plugins or
`tools.alsoAllow` does not supply authority or prove Gateway/model transport.
The installer does not patch native authority modules or SQLite contracts.

Finally, in an authenticated Athena native conversation, ask the agent to
discover **Browser** with `tool_search`, inspect the returned schema and invoke
that exact tool ID through `tool_call`. Open an operator-approved harmless page;
verify its current content and the actual Browser widget in Athena. Desktop
`computer` pairing is independent. A successful binary check, HTTP 200 or
presentation-tool return does not prove this authenticated AI-to-widget path;
the helper deliberately reports `agentWidget: "not-verified"`.

## 5. FROST.md and the workspace file structure

Use `integrations/openclaw/native-guidance/` as the **fresh-install template**.
The installer copies these eight files byte-for-byte into the private workspace:

| File (case-sensitive on Linux) | Canonical purpose |
| --- | --- |
| `AGENTS.md` | Minimal runtime invariants, evidence, authority and deferred-tool invocation |
| `IDENTITY.md` | Assistant name, role and avatar metadata |
| `SOUL.md` | Local personality, voice and language style |
| `USER.md` | This installation's working preferences; never another owner's profile |
| `FROST.md` | Architecture and navigation map, not a second policy engine |
| `frost-writing.md` | Writing and attribution methods |
| `frost-toolsuse.md` | Tool schemas, Browser and execution/presentation methods |
| `frost-memory-strategy.md` | Selective recall, Keeper, grounding and learning |

The filename is **`FROST.md`**, not `frost.md`. Do not create a
lowercase duplicate. Native bootstrap reads `AGENTS.md`, `SOUL.md`,
`IDENTITY.md` and `USER.md`; `FROST.md` and the three method files are on-demand
detail. A link does not load a file. Confirm installed loader/hooks and worker
filters before moving required guidance out of bootstrap.

Athena owns authentication, transport, UX and presentation. OpenClaw owns
reasoning, sessions, tools, skills, memory, delegation and execution. Markdown
does not grant permissions. Keep each rule in its canonical owner rather than
adding routers, persona boundaries or copies in every file.

Personalize only the private workspace through supported native file APIs,
preserving revisions and readback. Do not edit committed generic templates to
encode a deployment. Existing private identity/personality/preferences must not
be overwritten. The private native workspace is the live guidance owner.
File edits do not replace guidance already injected into an
active turn; verify a fresh session's loaded guidance.

## 6. Complete the selected optional services

Deploy these privately, with persistent state/model storage where required.
Use upstream deployment instructions for services without a portable production
recipe here; do not invent an image, download URL, shared credential or claim
that a configuration key deploys a container. Additional services on this
Compose project's application network can use service DNS. Independently managed
services need explicit private routing/TLS and authentication. Never attach a
new service to the internal database network just to give it internet access.

### Speech and local models

The optional [Whisper recipe](../integrations/whisper/README.md) builds from the
narrow `integrations/whisper` context. It requires NVIDIA CUDA/container GPU
support and the pinned model snapshots in a Hugging Face cache mounted at
`/home/whisper/.cache/huggingface`, readable by UID/GID 10001. A fresh empty
cache is insufficient: this service loads local-only and deliberately has no
CPU fallback. Its container port is 8000, health path `/health`, and batch/WS
transcription path `/v1/audio/transcriptions`. Provision the documented snapshots
before startup, not by copying another installation's private cache wholesale.
Without that GPU/cache, choose another supported transcription service or omit
voice input.

Configure transcription, TTS, voice and optional writing/embedding models in
Admin's AI/voice/integration settings. XTTS uses the configured `coquiTtsUrl`
(or private `COQUI_TTS_URL` fallback); the health probe is `/speakers`, **not**
`/health`. Supply your own licensed voice resources. Kokoro fallback needs its own
`KOKORO_TTS_URL` and an actually installed `TTS_FALLBACK_VOICE`.
`FROST_ENABLED` controls custom XTTS routing, not whether the native Gateway is
enabled. Inspect the reported TTS provider/fallback rather than treating any
audio as proof that the selected engine ran. Writing and embeddings are
separate capabilities, not automatically supplied by a chat model.

**ElevenLabs (optional cloud speech):** in Admin → Integrations → Voice & Listening,
enter an API key, your account's voice ID and the speech/transcription model.
An existing custom voice is supported; voice creation or cloning is managed in
ElevenLabs, not by Athena. The key is encrypted in instance settings; leaving it
blank preserves it, and explicit removal also disables any private
`ELEVENLABS_API_KEY` fallback. Saving credentials keeps your current TTS/STT
providers selected. Choose ElevenLabs explicitly for either capability when
ready. Self-hosted speech remains the default.

**Check key & voice access** reads access only: it neither saves settings nor
proves synthesis/transcription works. Qualify the account with a known spoken
sample and verify the selected account voice before relying on it. Text and
recorded audio go to ElevenLabs under the account's permissions, quota, billing
and retention policy. Scribe transcribes completed recordings; local live
transcription is disabled while a cloud STT provider is selected, without
erasing the saved local-streaming preference. Cloud failures are reported,
never silently routed to a different provider. Containers stay unchanged.

Admin's **System Logs → Voice text retention** controls diagnostic transcript
excerpts: 90 days by default, configurable from 1 to 3,650 whole days. The setting
is persisted in the instance database as `voiceTextRetentionDays`. Expired text
is removed at application startup, when the setting is saved, and during the
six-hour cleanup; Admin log reads also hide expired excerpts between cleanups.
Acoustic measurements retain their existing separate row cap. New console and
fallback-file logs omit transcript text. This policy does not erase existing
Docker/Loki copies or govern native conversation and memory retention.

Saved conversations are separate from those diagnostic excerpts. Athena's
Direct chat store has no automatic age-based deletion; clearing chats is an
explicit user action. For an instance choosing indefinite native chat history,
use stock OpenClaw's private configuration: `session.maintenance.mode: "warn"`,
`maxDiskBytes: false`, `resetArchiveRetention: false` and
`archiveDashboardAfter: false` under that maintenance object, plus
`cron.sessionRetention: false` to retain automation conversations. These settings
disable automatic history eviction, not manual deletion or context compaction.
Storage grows with retained history; previously deleted history is not restored.

### Search and external integrations

Deploy SearXNG with JSON in `search.formats` and `server.method: "GET"`.
Follow [the official-plugin configuration guide](openclaw-searxng-plugin.md):
provide `SEARXNG_BASE_URL` to the **Gateway** and install/configure the official
`searxng` plugin. The repository helper changes native configuration and may
change an existing search route; review its steps before using it on a Gateway.
Athena's optional direct search also needs its own configured endpoint.
Neither SearXNG nor the Gateway implies an MCP hub: deploy/configure MCP servers
only for integrations you actually select.

For Athena's retained direct-provider MCP transport and endpoint probes, configure
per-server bearer tokens in Admin's **Architecture discovery and probes → MCP hub
discovery endpoints** section. Tokens are encrypted with other integration secrets
in the instance database and are not returned by the Admin API. Blank keeps a saved
token; **Remove saved token** clears it. Changing an endpoint requires entering its
token again. Connection tests use the matching saved token or the unsaved value
without saving it. The MCP server must enforce authentication independently; these
client settings do not secure an anonymous server or change native OpenClaw tools.
Use HTTPS outside a trusted private network; authenticated requests do not follow
HTTP redirects.

Use each selected stock MCP service's supported private authentication and
deployment configuration; do not patch its image to complete onboarding.
For an independently maintained custom service, its owner can consult the
[MCP authentication source](../integrations/mcp-service-auth/);
that adapter is not a complete service or an instruction to modify OpenClaw.
Keep secrets out of source/build contexts and protect health probes too.
Configure persistent private routing and all active callers before withdrawing
published ports. Networking is not authentication. Unauthenticated proxies must
remain on a trusted, unpublished backend network.

Keep OpenClaw's direct MCP server IDs, enabled states and tool filters unchanged.
Use stock native configuration for private endpoints and bearer headers;
do not redirect native tools through Athena's monitoring hub. Persist network
memberships in the actual deployment manager. Qualify authenticated status and
a real nonempty catalogue without triggering watchdog alerts or real actions.

Home Assistant needs your authorized native/MCP integration and explicit Admin
widget entity mapping. UniFi/Portainer need their own endpoints, certificate
trust and private credentials; no LAN discovery from another instance is
inherited. Microsoft To Do requires its own Entra public-client/device-code
authorization, not the website login or a client secret. Music requires the
documented CLI/account/device setup. Use the per-plugin instructions in
[the native integration reference](../integrations/openclaw/README.md) and
[UniFi guide](unifi-direct-integration.md), then enable selected widgets in Admin.
GitHub Copilot provider login and GitHub CLI repository access are also separate
authorizations; qualify the one you selected.

### Keeper and vector/graph storage

Do **not** swap the core PostgreSQL 16 image for the Keeper PostgreSQL 17 image
against its existing data directory. Major-version database changes require an
explicit migration/restore plan. The
[Keeper image](../integrations/keeper-postgres/README.md) is a **qualification
recipe, not a production replacement instruction**.

[Structured Keeper setup](keeper-structured-knowledge.md) requires explicit
core Keeper migrations, approved compatible AGE/pgvector installation and the
extensions migration against the intended disposable/staging pool. The normal
app schema bootstrap does not apply these. The integrated routes use the app
pool; a second unused PostgreSQL container alone does not wire Keeper into the
app. Qualify an approved compatible database topology before a production
cutover; do not silently repoint the whole app or use superuser credentials.

Use a non-superuser application login with only the demonstrated privileges in
its application database. Keep extension installation and cluster administration
operator-owned, with their credentials outside application mounts/environment.
For AGE 1.7, an administrator can configure standard PostgreSQL session preloading
without restarting PostgreSQL:

```sql
ALTER ROLE athena_app IN DATABASE athena SET session_preload_libraries = 'age';
```

Use the actual reviewed role/database names, not these example names. Qualify
startup and real Keeper graph/vector operations with synthetic data first.
Athena detects AGE's registered setting and skips privileged `LOAD` for an
initialized session; a missing preload still fails explicitly rather than
reporting usable graph support. Existing privileged sessions can still load AGE
normally. Retain necessary application-object ownership/schema privileges while
startup performs schema evolution; do not blindly grant only row-read/write
permissions or transfer extension/cluster ownership to the application.

Configure the exact embedding provider/model/dimensions, selected
`snfx-keeper-native` plugin HTTPS endpoint, and distinct native knowledge
read/write credentials as described in
[native Keeper integration](keeper-native-integration.md). Verify schema,
graph and semantic capabilities separately. No automatic private knowledge
import, source scan or background schedule is authorized by selecting Keeper.
[Site RAG](site-rag.md) is a separate opt-in retrieval path and also needs
compatible vector storage and embeddings.

### Workers and operator infrastructure

Use the [media processing guide](../integrations/media-worker/README.md) and
the module generator for the optional shared operator/ephemeral processor. Configure an
immutable processor image, dedicated token, persistent receipts/catalogue,
scratch storage and exact media roots. Only that explicitly selected host-owned
operator has the documented Docker access; never mount the Docker socket into
Athena or OpenClaw. Provider/library access and processing start remain explicit.

Native Browser is the default native capability, not a reason to deploy the
separate `browser-worker`. That alternative requires a planner model, dedicated
token and the existing network-isolation contract, plus app
`FROST_BROWSER_WORKER_CUTOVER_ENABLED=true`. For an explicitly retained alternative,
`browserWorker` in the private deployment input takes `baseUrl`, `model`, a
dedicated 64-hex `token` and optional `apiKey` for an **existing** model endpoint.
The installer reuses the repository's isolated Browser recipe and private env
file, not another planner service. Do not remove a live cutover-enabled worker
until its native replacement's actual UI path is accepted. Do not start
unselected collectors, controllers or other services from alternate templates.

Monitoring backends, home automation, media managers, reverse proxies and
release publishing are operator infrastructure, not hidden core dependencies.
Keep them optional and independently maintained. Managed app updates require a
real signed release source and provisioned host executor; there is no default
release feed and the app must never acquire Docker control.

## 7. Acceptance, persistence and safe handoff

From the installation directory, inspect selected service health:

```sh
sudo docker compose -f compose.yaml -f active-image.json ps
curl --fail --silent --show-error http://localhost:9900/api/health
```

Check command exit codes and the response body (`status: "ok"`), not only HTTP
200. Do not share full `docker compose config`, container inspection, native
configuration dumps or environment output: they can contain resolved secrets.

Before calling a selected capability ready, verify its actual outcome:

| Capability | Required evidence |
| --- | --- |
| Core | Healthy app/DB/Redis, completed first-login rotation; saved setting/upload survives app recreation |
| Native AI | Config validates, authenticated/paired handshake has required scopes, selected model returns a harmless reply and saved conversation reopens |
| Guidance | Eight files present in native workspace with matching intended content; fresh session loads bootstrap correctly |
| Native tools | Selected plugin registered, exact tool discoverable/invocable within policy; harmless read succeeds; missing permission fails explicitly |
| Browser | Native sandbox starts and a harmless public page can be inspected; do not solve startup by disabling the sandbox |
| Voice | Authorized microphone in secure context, known sample transcribed, selected TTS provider/voice confirmed; not merely a green health indicator |
| Search | A deliberate public query yields source results through the chosen route |
| Keeper / RAG | Actual schema/extension capability checks and bounded fixture read/index/retrieval, not plugin presence or keyword fallback |
| Optional services | Authorized read-only status from the selected account/source, with omitted sources visibly unavailable; no fabricated zero/healthy values |

The commands above inspect status; they do not run models, create backups or
prove persistence. Any acceptance run or container recreation is a separate,
operator-approved action affecting only the selected capability.

Recheck persistence after recreating only the intended containers. Back up
PostgreSQL and app files/secrets together, retain encryption keys and device
pairing, and separately back up native state, selected worker state and any
non-reproducible model/voice resources. Qualify restoration in an isolated target.
Keep the newest **verified, usable restore point for each component/service**,
not simply the newest file. Athena's recorded image, database, files and keys
must remain a compatible set. Independent database/extension, native and other
service owners must retain their own compatible state, configuration and image
references. Verify required artifacts, checksums, key availability and actual
restore usability before deleting older copies. Do not delete the last usable
restore point or its required image; no blanket prune or automatic chat purge
is part of onboarding. See [safe retention](athena-lifecycle.md#safe-retention).
Never use `down --volumes`, delete state, or restore over live services as a
normal update or acceptance test.

Keep all reusable examples generic. Store ordinary instance settings in Admin
(persisted by the application), and deployment secrets/endpoints/native policy
in private local configuration with restricted permissions. Do not reuse tokens
between services, publish OAuth caches, include private workspace files in build
contexts, or paste credentials into AI prompts. `.env.example` is a variable
reference, **not** a ready-to-load full-stack config. Do not bulk-copy it over
generated runtime configuration.

Before sharing changes, inspect the actual diff and run `npm run scan:secrets`
after dependencies are available. The scan is an offline credential check, not
a guarantee that prose contains no personal information; manually review names,
addresses, account identifiers, LAN topology and screenshots too. This guide
does not certify or erase private information in Git commits.
Hand off a **redacted** service inventory showing selected, omitted and blocked
capabilities, image/version identifiers, configuration ownership, backup
locations without credentials, and the actual acceptance outcomes. Never
describe health-only or unconfigured integrations as a complete working stack.
