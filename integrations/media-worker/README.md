# Optional Media processing

The native Media tabs reuse Radarr, Sonarr and Bazarr. The shared bounded operator adds
explicit processing and durable, manually selected batches; it is not another
library manager or AI gateway.
It never changes Frost/OpenClaw configuration, models, grants or schedules.

## Supplied-package coverage

The supplied service's routes are integrated as native capabilities, not exposed
as a second app or a second set of provider queues.

| Original capability | Native equivalent and intentional limits |
| --- | --- |
| Inventory, facets, item, totals | Provider inventory plus opaque filesystem census; full filtered totals and advanced filters |
| Series/season groups | Exact Sonarr series drilldown/season filter; exact filesystem folder grouping without guessed provider identities |
| Incremental/full scan, progress, missing purge | Explicit isolated census; empty-mount control, cancel, failed-probe retry, bounded persisted scan history |
| Device direct-play matrix | Optional Admin-backed capability assumptions, reasons and aggregate charts; no invented physical devices or observed playback (original ADR-8 also deferred observation) |
| Manager recommendations and additional passes | Metadata HEVC/compatibility/DV candidates plus probe-backed cleanup and separately labelled additional cleanup; estimates remain assumptions |
| Manager preview, bulk queue, jobs | Source/sidecar/track-bound preview, paused durable one-operation batches, dedupe, explicit starts and current-job stop |
| Review stream, playlist, accept, decline | Authenticated HEAD/range download, expiring receipt-bound VLC playlist, hash-bound review and original backup |
| Subtitle media/groups/route | Exact-ID Bazarr coverage, shared route planner, source-language/stage filters and separate actual queue/job phases |
| Subtitle bulk/batches, pause/delete/retry | One tool across selected files; durable queue, cancel unstarted, fresh preview of unsuccessful items; never replay an uncertain submission |
| Subtitle history/delete | Filtered/paginated receipts; explicit Remove / Clear finished permanently remove settled history only, preserving every media, backup and retained file |
| Subtitle settings, cap, window, overrides | Database-backed Admin policy, manual and batch start budget, weekday/weekend windows, explicit two/eight-hour overrides |
| Text extraction, HI cleanup, translation, sync | Existing Bazarr sources first, then isolated local tools; installed translation pairs only, no Frost/API fallback |
| Transcription | Warned single-file CPU/int8 audio-to-English using preinstalled models; deliberately not batchable (original FR-S3) |
| External subtitle-provider search | Existing supported Bazarr actions for exact managed IDs; unmanaged disk files use verified local sidecars/embedded tracks, never title-guessed provider searches |

CPU processing includes SDR encoding up to 3840x2160/60, static HDR10/HLG
preservation and explicit HDR-to-SDR tone mapping. Dolby Vision profiles 5, 7
and 8 use decoded Dolby Vision metadata for the SDR path; a profile tag alone
is insufficient. This is **not Dolby-preserving re-encoding or full profile parity**:
profile 4 is refused and enhancement layers are not reconstructed.
No extra inference runtime, API translator,
Subarr/Subgen/Lingarr deployment or continuously running Byte node is added just
to duplicate capabilities already provided by the isolated local processor.

## Inventory and player assumptions

Provider inventory remains the default. **Filesystem census** is an explicit,
read-only alternative for files outside Radarr/Sonarr. It uses the same mounted
roots and isolated processor image: one networkless, GPU-free ffprobe at a time,
0.5 CPU, 256 MiB and 64 PIDs. Opening a tab or restarting the worker never starts
a scan. Incremental scans skip unchanged successful probes; failed probes retry.
File pins preserve full-width device/inode identities and nanosecond timestamps
as decimal strings, including NAS/FUSE values beyond JavaScript's safe integers.
Full scans re-probe. Empty or incomplete roots never mass-mark files missing.
Stop cancels only the scan; purge removes only previously missing inventory rows.
Neither changes media, starts processing or updates provider queues.

The private SQLite catalogue uses WAL/full synchronization and a versioned,
root-mapping-bound schema. A changed mapping or newer schema refuses startup.
Preserve the database before an explicitly coordinated inventory rebuild; do not
silently reuse file identities against different roots. Catalogue capacity is
20,000 files; the latest 100 scan receipts are retained. Filters, totals and charts cover the complete filtered population,
not just the visible page. Physical paths remain private; the browser selects
opaque catalogue identities.

Optional **Admin > Integrations > Media > Player capability assumptions** accepts
up to 12 bounded profiles. Empty `[]` is intentionally unconfigured: no device
capability is inferred from another installation or a client name. For example,
this is a generic planning target, **not** a claim about an installed player:

```json
[{
  "name": "Generic 1080p SDR planning target",
  "containers": ["mkv", "mp4"],
  "videoCodecs": ["h264"],
  "audioCodecs": ["aac"],
  "dynamicRanges": ["SDR"],
  "dvProfiles": [],
  "maxWidth": 1920,
  "maxHeight": 1080,
  "maxBitDepth": 8,
  "maxChannels": 2,
  "maxFps": 60,
  "maxBitrate": null,
  "bitmapSubtitles": false
}]
```

Predictions distinguish direct candidates, remux, audio/video conversion and
unknown evidence. Required conversions do not establish worker eligibility.
Missing metadata is not direct play; average bitrate is not network peak
bandwidth; bitmap-subtitle selection is a separate condition. Actual selected
tracks and observed playback are not measured. Profiles never alter player,
Plex, provider or transcoder configuration.

## Private configuration

Build from the narrow, allowlisted context, then record the actual image IDs:

```sh
docker build --memory=3g --cpu-period=100000 --cpu-quota=200000 \
  -f apps/operator/Dockerfile -t athena-operator:qualified .
docker build --memory=3g --cpu-period=100000 --cpu-quota=200000 \
  -f apps/media-worker/processor.Dockerfile -t athena-media-processor:qualified apps/media-worker
docker image inspect --format '{{.Id}}' athena-operator:qualified
docker image inspect --format '{{.Id}}' athena-media-processor:qualified
```

Qualify those exact images before enabling a processing profile. An encoder name
in `ffmpeg -encoders` is not an execution test. Build resource flags above require
the classic Docker builder; use equivalent explicit limits with another builder.

Provide private `worker.json` (or fresh installer `operator.workerConfig`) using
the existing worker contract. Replace the image placeholder with its qualified
immutable ID/digest, never a floating tag:

```json
{
  "image": "sha256:<64-lowercase-hex-digest>",
  "profile": "cpu",
  "roots": [{"provider": "/media/movies", "local": "/library/movies", "host": "/srv/media/movies"}],
  "state": "/srv/athena/media-state",
  "scratch": "/scratch",
  "hostScratch": "/srv/athena/media-scratch",
  "models": "/models",
  "hostModels": "/srv/athena/media-models",
  "project": "athena-home",
  "icon": "/srv/athena/branding/athena-fox.png"
}
```

Map only verified provider paths to their canonical host roots and selected
library mount targets. Scratch, model and receipt directories must be separate
from original media. Do not copy another installation's paths, credentials or
devices. The generator accepts only matching explicit `media.roots` entries;
it does not assume movie and series roots are both selected. The project/icon
fields scope all ephemeral processors and inspection containers too.

Create a private 32-byte hexadecimal token, restrict configuration/state/scratch
permissions. Use the
[module deployment inputs](../../docs/full-stack-setup.md#module-selection-and-dependency-recipes):
`media.processing: true`, `images.operator`, `images["media-processor"]`,
`operator.config.media.config` and `operator.config.media.token`. The
[operator](../../apps/operator/README.md) alone owns Docker access and its private
port 9084. The old standalone `integrations/media-worker/compose.yaml` is retired;
do not start a second controller, Kometa runner or collector.

```sh
node scripts/athena-install.js --local /srv/athena 9900 --start \
  --instance home --modules-file /private/modules.json \
  --deployment-file /private/recipes.json
```

This command is for a fresh empty root only. Existing-instance migration maps
the retained configuration, receipts/catalogue and roots explicitly; never run
the fresh installer over them. The shared operator configuration is generated
with media admission disabled when the module is disabled/uninstalled.
The app's module lifecycle handshake enables selected admission, not a startup
scan or processing run. CPU provisioning adds no NVIDIA device/reservation;
select the GPU profile only with explicit host toolkit/capacity prerequisites.

Set the verified URL `http://operator:9084`, token and target language in **Admin > Integrations >
Media**. The token uses the existing encrypted integration-settings store.
The application has no Docker socket. Only the authenticated private sidecar
accepts fixed operations, fixed argv and an operator-configured immutable image.
Caller-selected commands, environments, images, mounts and networks are refused.
All existing authenticated deployment operators retain shared inspect/stop/review
authority; attribution does not create per-user tenancy.
The media controller retains only `CHOWN` to preserve an existing media file's UID/GID on
accepted replacement. Its configured filesystem identity still needs normal
read/write access to the selected directories. Disposable processors drop all
capabilities and never receive the original library mounts or Docker socket.

## Processing and review

Media Manager presents an **HEVC planning scenario**, not an encoder forecast:
20-40% reduction of the reported video bitrate times duration, with audio,
subtitles and other file bytes unchanged. Per-file and selection totals include
only H.264, reported 8-bit files up to 3840x2160 with consistent size, duration
and video-bitrate metadata. Missing dynamic-range metadata produces an explicitly
conditional **SDR unverified** scenario, counted separately in the selection;
known HDR and unsupported or incomplete inputs show a reason instead of a zero
saving. The worker must independently verify source eligibility. This calculation
starts no probe or sample encode and does not establish worker eligibility.
Quality-based encoding may produce a larger file; only the held output reports
measured savings.

- One processor at a time. Bulk selections are limited to 500 physical files,
  deduplicated against unfinished work and bound to a ten-minute source-stamp
  preview. Queueing alone never starts a processor: explicitly start or arm the
  paused batch. Every output remains held for its own reviewed acceptance.
- Media Index, Media Manager and Subtitle Manager share Queue / History /
  Review / Policy controls. Index inventory stays read-only: transfer its
  selection to a manager before creating a new batch. The visible sequence is
  **Preview selected batch**, **Queue paused**, then **Start batch** (manual)
  or **Arm scheduled batch** in Queue. Pause uses a two-bar icon and pauses
  before the next item; the square Stop control stops the current processor.
  Cancel affects only unstarted items, not held outputs. Directional arrows
  paginate; download and history-removal icons do not imply external navigation.
  Unknown batch mutations block further mutations across tab remounts until
  page reload; inspect the durable queue/history first, never blindly retry.
  Started queue items use their exact current worker receipt for phase and
  measured progress; queued items say not started, unknown percentages remain
  indeterminate, and completed processing is distinct from reviewed acceptance.
  Existing bounded active/admission refresh discovers batch-started jobs without
  permanent idle polling. Settled receipt reads recheck durable state rather
  than indefinitely replaying a cached pre-reconciliation status; active work
  retains its worker-owned admission state.
- Queue, history and policy live beside the private worker receipts. Reloading
  the page does not lose them. Restart interrupts running/uncertain submissions
  rather than replaying them; unstarted work remains persisted. Pause/cancel
  never implicitly stop a running processor. Use its separate stop control.
  Complete batches are paginated one at a time to keep evidence below transport
  limits; the separate receipt history retains full job messages.
  A persistence fault stops scheduling. Explicit recovery reconciles receipts,
  verifies durable readback, clears temporary overrides and leaves every batch
  paused. It never replays an uncertain submission or removes its receipt.
- **Remove** clears one settled job receipt; **Clear finished** clears all
  removable settled receipts across every page and filter, not just the visible
  list. Both require explicit browser confirmation and authenticated CSRF-bound
  actions. There is no automatic retention purge. Movies, subtitle files,
  original backups, private diagnostics and scratch/review files are untouched.
  Terminal batch summaries remain, with removed job history labelled instead of
  linking to a missing receipt. **Clear finished batch summaries** is a separate
  confirmed action that retains every job receipt and file.
  Running work, pending reviews, interrupted/unconfirmed acceptance, unresolved
  batch dependencies and current cleanup/persistence faults stay protected with
  reasons. Removal shares the scheduler's serialization and worker admission
  lock, checks fresh receipt revisions and durable batch state, and requires
  read-only container evidence that no processor remains for each removed job.
  An old failed/canceled receipt is not permanently barred by its message alone:
  after separately settling execution, current worker/container/dependency
  evidence must confirm that it is safe to remove. Cleanup never stops a
  container, clears a lock, recovers scheduling or retries failed output.
  Changed evidence refuses removal; an unknown or partial response requires
  inspection, never an automatic retry. Disabled-but-installed Media retains
  history cleanup without admitting new processing.
  **Clear finished** also asks **Yes / No** whether to purge eligible original
  backups first; Cancel makes no changes. **Purge all**, beside it, selects
  eligible originals across every page and filter, including ownership retained
  after history removal. Neither choice deletes protected backups. Long-running
  legacy verification leaves history untouched until the operator inspects it.
  **Remove stale** only removes settled history whose referenced media/output/
  backup files are all absent, with configured roots still accessible and
  nonempty (an unavailable/empty mount cannot prove deletion). It is
  not a filesystem scan or a file-deletion action.
  **Overwrite clean** requires an explicit warning that backup removal could
  not be verified. It removes only an otherwise-settled history card, leaving
  every remaining file and the uncertain backup ownership/facts unchanged in
  Backups. It cannot bypass active work, held review, unconfirmed acceptance,
  retained processors or unresolved batch dependencies.
- **Backups** is shared by Media Manager, Subtitle Manager and Index. Each
  accepted output and batch reports measured original-backup size, location and
  current protection. Backups arise on acceptance, not on encoding completion;
  newly created subtitle sidecars have no previous-file backup. **Purge backup**
  and **Purge this batch's eligible backups** are separate, irreversible,
  authenticated and CSRF-bound confirmations. There is no automatic purge.
  Purging removes only the verified original file; empty private backup
  directories remain. Current movies/subtitles and held outputs are untouched.
  Removing history first saves only minimal backup ownership, hashes and file
  identities, not a hidden job-history archive. Retained originals remain
  manageable in Backups; confirmed-purged metadata is pruned only after both
  receipt and batch references disappear and no backup contents remain.
  Purge acknowledges durable **checking**, not deletion. It reserves existing
  worker admission while bounded Python checks pin directories and verify
  durable receipt/batch/ownership dependencies.
  New acceptance verifies and returns exact post-installation original/current
  identities with their hashes; only unchanged, durably captured verified stamps
  permit metadata-only purge, avoiding movie-sized reads. Older ownership
  records without that proof still require hashing; near-instant completion
  cannot be promised for those or for slow filesystem durability operations.
  Linux `renameat2(RENAME_NOREPLACE)` exclusively quarantines the exact original
  before rechecking and unlinking only that file. When NFS rejects that flag
  (`EINVAL`, `ENOSYS` or `EOPNOTSUPP`), an exclusively created private directory
  and pinned directory handle provide an empty quarantine destination for
  ordinary rename; no competing destination is overwritten. Symlinks,
  unexpected contents, retained processor containers, changed files
  and unresolved processing/review/acceptance protect backups. Competing files
  are preserved on refusal. Restart or unconfirmed persistence leaves a visible
  unconfirmed state; nothing is replayed. Batch purge stops at the first uncertain
  item. Remaining unattempted backups stay retained. Queued work waits for the
  reservation instead of starting or being falsely marked failed.
  Card-level purge controls, cleanup toolbars and status rendering are shared by
  Index, Media Manager and Subtitle Manager. Status icons accompany readable
  labels, animate by state and remain static under reduced-motion preferences.
- Admin's database-backed batch policy defaults to automatic scheduling off,
  one processor, no daily cap, no fixed runtime deadline and a 60-minute
  no-progress watchdog. Daily allowance and runtime are operating preferences,
  not measured safety thresholds. Existing saved daily caps are retained;
  new execution fields are explicitly filled when older policies are loaded.
  Admin accepts a blank daily allowance (stored as `null`) for no daily cap,
  or 0-500 starts per local day. Runtime is 0-168 hours; zero disables the
  absolute deadline. The mandatory stall interval is 1-1440 minutes.
  **FFmpeg input pacing** permits only 2x (generic default) or 4x; older policies
  retain 2x. Save in Admin, then explicitly apply the saved policy. Each future
  job pins the selected ceiling into its receipt and isolated processor
  environment. Existing jobs are unchanged. A ceiling is not a measured speed:
  encoder quality, copied audio/subtitle tracks, CPU/GPU guards and one-processor
  admission are unchanged.
  Explicitly apply a saved policy
  from the Media policy view. Weekday/weekend windows support midnight crossing;
  equal endpoints mean all day. Two/eight-hour overrides expire and never bypass
  the daily cap, a paused batch or resource admission. Zero cap stops new starts.
  Scheduled mode processes only explicitly selected and armed work, not new
  library discoveries. Manual mode permits starts outside the window. Single-file
  starts, including warned transcription, share the same durably reserved daily
  budget. Only definite pre-start refusals refund a reservation; unconfirmed
  outcomes retain it. Unresolved receipts prevent duplicate file/operation starts.
- No startup enqueue, unattended output acceptance, automatic model downloads,
  background inference or automatic media-directory scan is enabled.
- Originals are opened without following symlinks and copied into isolated
  scratch. Processors mount that snapshot read-only, not a caller-controlled host
  media path. Source changes are rechecked before acceptance.
- Each processor has no network, a read-only root, two CPUs, 6 GiB RAM and 128 PIDs.
  The shared operator is a different cgroup: generated Media deployments reserve
  256 PIDs, with an explicit private `operator.pidsLimit` override restricted to
  integers from 128 to 512. Operators without Media retain the 128-PID default.
  Existing deployments must review and explicitly change their private Compose
  limit; updating an image alone cannot increase it. Both controller images use
  stock `GOMAXPROCS=2` to bound Docker CLI CPU scheduling, not to promise a fixed
  total thread count. Keep the memory, processor and GPU limits unchanged.
  At least 8 GiB available host RAM and scratch for input/output plus a reserve
  are required. Active memory/scratch reserve failures stop only that job.
  Execution limits are pinned in each job receipt. A configured absolute
  deadline is enforced by both controller and processor. Independent progress
  watchdogs remain active even without that deadline or a connected controller:
  actual copied/hashed bytes, advancing encoded timestamps, verified frames and
  growing private output files count; repeating a percentage, phase or diagnostic
  heartbeat does not. Restart interrupts, rather than resumes, running jobs.
- Controller resource observations and execution timers end at attached process
  exit, without waiting for diagnostic pipes to close;
  observations already in flight cannot cancel subsequent output validation.
  Review becomes available only after successful exit, verified output checksum
  and byte count, and confirmed processor/scratch cleanup. Stop and final cleanup
  share removal of that job's processor. Cleanup or persistence failures retain
  a failed receipt and block new work; they never promote retained output.
  A definite Docker cleanup spawn `EAGAIN` is retried once after 250 ms, for that
  exact container only. A failed stop attempt does not permanently latch admission
  when final container removal and receipt/scratch persistence are confirmed.
  Unconfirmed final removal remains blocked; no processing, acceptance or purge
  is replayed. Previously latched live receipts require operator-led inspection
  and idle-state recovery, not deleting history or accepting unverified files.
- `cpu` never receives a GPU. HDR operations always use CPU, even if the
  configured SDR profile is NVENC. Mesa Lavapipe supplies software Vulkan;
  its fixed ICD and two-thread limit do not expose a physical GPU.
  `nvenc-1080-sdr` adds only the fixed software-decode
  NVENC profile. It requires an idle encoder and at least 1280 MiB free VRAM;
  observation failure or free VRAM below 768 MiB stops only that job. These are
  admission/monitoring guards, **not** a GPU-memory partition or inference-priority
  guarantee. Active manual runs can affect other work temporarily.
- CPU DV7-to-P8.1 conversion copies the coded HDR10 base-layer payload and remuxes
  the metadata. It **discards the enhancement layer**, including FEL detail;
  do not call it lossless FEL conversion. Original timestamps and non-video track
  inventory are checked.
- **HEVC HDR** preserves BT.2020 10-bit HDR10/HLG color and exact static
  mastering/content-light metadata. Every source frame is checked before
  encoding: dynamic or changing HDR metadata is refused rather than silently
  discarded. This verification is explicit job work, not an idle background scan.
  The same action supports single-layer Dolby Vision **P5 and P8.1 in Matroska**:
  re-encode the base video without color conversion, then inject the original RPU
  rather than regenerating its metadata. Every frame must have a matching RPU;
  original frame timestamps, profile, color evidence and exact extracted RPU hash
  must survive. Audio/subtitles are copied. Video compression is still lossy;
  synthetic picture/metadata controls do not establish device certification or
  subjective quality. Review before acceptance.
  Full P4/P7 enhancement-layer encoding is **not supported** by this toolchain;
  P8.2/P8.4 encoding is not qualified. Those are format-support restrictions, not
  resource safety caps. Ordinary remux preserves existing Dolby configuration.
  P7-to-P8.1 remains a separately labeled, enhancement-discarding operation.
- **HDR to SDR** intentionally tone-maps through libplacebo/BT.2390 to
  8-bit BT.709. Dolby Vision metadata is applied before incompatible HDR metadata
  is removed; enhancement layers are not retained. The selected operation and
  review receipt disclose that loss. Both single-file and batch actions require
  confirmation; the original is unchanged until reviewed acceptance.
  HDR and sources above 1080p require a measured frame rate of at most 60 fps.
  Output dimensions, color evidence, durations and stream inventory are checked.
  CPU 4K can be slow; resource reserves and the saved execution policy remain
  in force, with no inference-priority guarantee during an active run.
- Compatibility conversion can move legacy containers into Matroska. Explicitly
  tagged SDR Hi10P/chroma inputs can become H.264 High/yuv420p; unknown high-bit
  dynamic range, HDR and Dolby Vision remain refused, never silently flattened.
- Track/name cleanup has a probe-backed exact removal/rename preview, pinned
  again before execution. Original and unknown-language audio always stays.
  When neither original-track disposition nor verified provider original-language
  codes identify original audio, every audio track stays. Empty retention policy
  keeps every track. Ordinary Unicode titles are not advertising names. Copied
  stream inventories/codecs/languages and HDR/Dolby Vision metadata are checked;
  video, attachments and data are never removed. Removed-audio size is estimated
  only from known stream bitrates and duration.
  Filesystem recommendations reuse that conservative policy against cached probe
  evidence, including separately labelled additional cleanup passes. Exact batch
  preview still re-probes and pins execution. Provider-only rows do not invent
  stream inventories or cleanup savings.
- Output remains held until download/inspection and hash-bound accept or decline.
  Accept first persists an **accepting** receipt and acknowledges the request,
  not completion. The browser polls that receipt while source/output checks and
  installation run; it does not hold a 30-second HTTP request open for a
  potentially hour-long install. Other starts, decisions and history removal
  remain blocked during acceptance. A definite pre-installation refusal returns
  to held review with an explicit reason; an uncertain installation remains
  interrupted and is never replayed or treated as accepted.
  Accept rechecks source, destination and output. The helper opens every
  directory component without following symlinks, stages output through its
  pinned directory handles and rechecks directory identity before replacement.
  It moves the previous file into a private adjacent backup before exclusive installation;
  it never overwrites a concurrent new destination. A replacement can briefly
  leave that filename unavailable while the moved original is verified. Both
  competing files remain if a race or uncertain commit is detected; inspect the
  interrupted receipt rather than retrying. The filesystem must support hard
  links and directory fsync. Staging flushes and fsyncs at most 16 MiB of writes
  at a time and advises eviction of synced output/read windows using Linux
  `posix_fadvise`; checksums likewise release read windows. Failures stop the
  operation explicitly. This bounds unsynced staging writes and makes cached
  pages reclaimable instead of accumulating a movie's dirty data in the shared
  operator cgroup. It does not prove a particular NAS or cgroup's peak memory;
  host qualification still needs its actual storage and memory-pressure evidence.
  No unsafe overwrite fallback or automatic interrupted-acceptance recovery is
  provided.
  Acceptance remains publicly **accepting** until backup ownership and the final
  receipt are durable and held-output release has completed; persistence failure
  preserves the held output and remains interrupted rather than reporting success.
- Review supports authenticated download, HEAD and byte ranges. VLC playlists
  export a 15-minute, receipt-pinned read capability, never the operator's login
  session or worker token. A configured canonical origin is required. Treat the
  playlist as a temporary private link; expiration prevents new requests, not
  completion of a stream already authorized. Acceptance/decline prevents new
  review requests, and worker-token rotation invalidates outstanding grants.
- Completion/cancel/failure removes the exact processor and anonymous volumes,
  plus transient input/audio/remux scratch. Models/GPU contexts die with it.
  Held review output and explicit original backups remain on disk. Accepted
  review copies are released. Cleanup uncertainty blocks another operation.

## CPU subtitle models

The complete pipeline first reuses exact-ID-matched Bazarr SRT sidecars, then
supported embedded text tracks. Multi-episode files never reuse a different
episode's sidecar. Only the selected single-file pipeline or the separately warned Audio to English
action may start CPU transcription; extraction, cleanup, translation and sync do
not silently start it. A subtitle batch runs one tool only, never transcription.
Select the source language explicitly when extracting/cleaning English before
translation. The per-file pipeline honors its selected stages; disabling a
necessary stage fails instead of secretly running it. Translation may use an
installed direct pair or two installed pairs through English.

Provision reviewed model assets on disk before enabling transcription/translation:

- `/models/whisper/`: local faster-whisper/CTranslate2 model, including
  `model.bin`, tokenizer and vocabulary files.
- `/models/<source>-<target>/`: reviewed CTranslate2 translation pair, including
  `model.bin`, vocabulary files and `sentencepiece.model`.

The included explicit provisioning command installs checksum-pinned Whisper small
and Argos English-to-Dutch 1.8 models. It never loads them, replaces an existing
directory, calls Frost or enables a schedule. Run it in the qualified processor
image without GPU access; give this installation step network access and a private
parent directory mounted at `/provision`:

```sh
docker run --name media-model-provision --network bridge --read-only \
  --cap-drop ALL --security-opt no-new-privileges --cpus 2 --memory 512m \
  --pids-limit 32 --entrypoint python \
  --mount type=bind,src=/private/model-parent,dst=/provision \
  --mount type=bind,src=/path/to/provision-models.py,dst=/provision-models.py,readonly \
  "$MEDIA_PROCESSOR_IMAGE" /provision-models.py --target nl \
  --destination /provision/models
docker rm -v media-model-provision
```

Set the worker's model root to that new directory. Its manifest records every
installed SHA-256. If the public translation endpoint refuses the download, mount
an already downloaded archive read-only and add
`--translation-archive /path/in/container/translate-en_nl-1_8.argosmodel`.
The same pinned size and SHA-256 are required; verification is never disabled.
Other translation pairs require separately reviewed model assets. Audio
transcription produces English using the local model's translation task; any
required English-to-target pair and enabled translation stage are checked before
audio extraction or model loading.
The model parent must support Linux exclusive directory rename (`renameat2` with
`RENAME_NOREPLACE`); unsupported virtual/share layers fail explicitly. Use a
verified underlying filesystem rather than an unsafe overwrite fallback.

The model mount is read-only and processors have no network. Missing models or
language pairs fail explicitly; there is no Frost/Ollama/voice-service fallback.
Cleanup is conservative, translation is CPU/int8, and synchronization is an
algorithmic result, not proof of dialogue timing or subjective translation quality.
Always review the held subtitle output before acceptance.

## Qualification

`node tests/media-processing.js` is the pure, offline fast-CI subset.
`node tests/media-processing.js --integration` also exercises real loopback
HEAD/range/VLC authorization and 32 offline Python processor controls; it is
enrolled in the full unit suite. Those controls are not substitutes for exact
image execution with synthetic media, Browser acceptance, resource qualification
or lifecycle admission. Advanced HDR/DV conversion must not be enabled merely
because the supplied package offered it on different hardware.

### Bounded 2x versus 4x input-pacing qualification

Run only after separately confirming global Media idleness, no acceptance/purge
or inventory inspection, and paused unstarted batches. Use an operator-owned
synthetic SDR clip of at most 120 seconds, not a current library movie. Confirm
at least 1280 MiB free GPU memory and an idle encoder using the same current
`nvidia-smi` evidence as worker admission. Abort if resources are unconfirmed;
do not evict or pause Frost models. Reserve the usual scratch safety margin.

Use the exact pinned processor image and two new, private, empty output
directories. Run sequentially, never concurrently. On the Linux Docker host,
the fixed processor invocation is:

```sh
# Set IMAGE to the installed processor digest, INPUT to the synthetic clip,
# and WORK to a new absolute private output directory for this one run.
# Use RATE=2 first; repeat with RATE=4 and a different empty WORK.
docker run --rm --pull never --network none --read-only \
  --cap-drop ALL --security-opt no-new-privileges \
  --cpus 2 --memory 6g --pids-limit 128 \
  --tmpfs /tmp:size=256m,noexec,nosuid \
  --gpus device=0 -e NVIDIA_DRIVER_CAPABILITIES=compute,video,utility \
  --mount "type=bind,src=$INPUT,dst=/input/source,readonly" \
  --mount "type=bind,src=$WORK,dst=/work" \
  -e MEDIA_INPUT_READ_RATE="$RATE" \
  -e MEDIA_MAX_RUNTIME_SECONDS=600 -e MEDIA_STALL_SECONDS=120 \
  "$IMAGE" transcode en nvenc-1080-sdr
```

This manual qualification is not scheduler admission: its operator must perform
the idleness and GPU checks above. The fixed runtime/stall controls remain in
the processor. Only a read-only synthetic input and disposable output directory
are mounted: there is no current-library write mount or acceptance step.
Do not invoke `accept.py`, purge backups, start a real batch, or change encoder
quality/audio settings for the comparison.

Record both exit codes, wall time, actual encoding progress/speed and measured
CPU/GPU/memory observations. Compare complete output receipts, durations, video
dimensions, copied audio/subtitle payloads and subjective video quality. Report
sampled maxima as samples, not kernel peak measurements. A lower ceiling or
incomplete output is not a successful comparison. Keep the generic 2x policy
unless the complete 4x result and resource evidence justify an explicit private
Admin setting. This comparison does not qualify NAS acceptance I/O or the
operator cgroup's peak memory; those require separate disposable installation
tests on the actual storage and resource configuration.
