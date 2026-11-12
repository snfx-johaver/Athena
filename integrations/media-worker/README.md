# Optional Media worker

The native Media tabs reuse Radarr, Sonarr and Bazarr. This separate worker adds
explicit, single-file processing; it is not another library manager or AI gateway.
It never changes Frost/OpenClaw configuration, models, grants or schedules.

## Private configuration

Build from the narrow, allowlisted context, then record the actual image IDs:

```sh
docker build --memory=3g --cpu-period=100000 --cpu-quota=200000 \
  -f apps/media-worker/Dockerfile -t athena-media-runner:qualified apps/media-worker
docker build --memory=3g --cpu-period=100000 --cpu-quota=200000 \
  -f apps/media-worker/processor.Dockerfile -t athena-media-processor:qualified apps/media-worker
docker image inspect --format '{{.Id}}' athena-media-runner:qualified
docker image inspect --format '{{.Id}}' athena-media-processor:qualified
```

Qualify those exact images before enabling a processing profile. An encoder name
in `ffmpeg -encoders` is not an execution test. Build resource flags above require
the classic Docker builder; use equivalent explicit limits with another builder.

Copy `worker.example.json` into private deployment storage. Set its processor
`image` to the verified immutable image ID/digest, never a floating tag. Map only
verified provider paths to their canonical host roots and the sidecar's two
library mounts. Scratch, model and receipt directories must be separate from
original media. Do not copy another installation's paths, credentials or devices.
Additional verified provider roots can use a private Compose override with another
explicit library mount and matching private `roots` entry.

Create a private 32-byte hexadecimal token, restrict configuration/state/scratch
permissions, and provide the required `MEDIA_*` variables in a private environment
file. `ATHENA_PRIVATE_NETWORK` is the application's existing private network.
The separate Compose file publishes no host port:

```sh
docker compose --env-file /private/media-worker.env \
  -f integrations/media-worker/compose.yaml up -d --no-build
```

Set the verified worker URL, token and target language in **Admin > Integrations >
Media**. The token uses the existing encrypted integration-settings store.
The application has no Docker socket. Only the authenticated private sidecar
accepts fixed operations, fixed argv and an operator-configured immutable image.
Caller-selected commands, environments, images, mounts and networks are refused.
All existing authenticated deployment operators retain shared inspect/stop/review
authority; attribution does not create per-user tenancy.
The sidecar retains only `CHOWN` to preserve an existing media file's UID/GID on
accepted replacement. Its configured filesystem identity still needs normal
read/write access to the selected directories. Disposable processors drop all
capabilities and never receive the original library mounts or Docker socket.

## Processing and review

Media Manager presents an **HEVC planning scenario**, not an encoder forecast:
20-40% reduction of the reported video bitrate times duration, with audio,
subtitles and other file bytes unchanged. Per-file and selection totals include
only H.264, reported 8-bit files up to 1920x1080 with consistent size, duration
and video-bitrate metadata. Missing dynamic-range metadata produces an explicitly
conditional **SDR unverified** scenario, counted separately in the selection;
known HDR and unsupported or incomplete inputs show a reason instead of a zero
saving. The worker must independently verify source eligibility. This calculation
starts no probe or sample encode and does not establish worker eligibility.
Quality-based encoding may produce a larger file; only the held output reports
measured savings.

- One explicit operation at a time; no queue continuation, startup enqueue,
  schedules, model downloads, background inference or media-directory scanner.
- Originals are opened without following symlinks and copied into isolated
  scratch. Processors mount that snapshot read-only, not a caller-controlled host
  media path. Source changes are rechecked before acceptance.
- Each processor has no network, a read-only root, two CPUs, 6 GiB RAM and 128 PIDs.
  At least 8 GiB available host RAM and scratch for input/output plus a reserve
  are required. Active memory/scratch reserve failures stop only that job.
  An independent eight-hour processor deadline also applies if its controller
  disconnects. Restarting the controller interrupts, rather than resumes, its jobs.
- `cpu` never receives a GPU. `nvenc-1080-sdr` adds only the fixed software-decode
  NVENC profile. It requires an idle encoder and at least 1280 MiB free VRAM;
  observation failure or free VRAM below 768 MiB stops only that job. These are
  admission/monitoring guards, **not** a GPU-memory partition or inference-priority
  guarantee. Active manual runs can affect other work temporarily.
- CPU DV7-to-P8.1 conversion copies the coded HDR10 base-layer payload and remuxes
  the metadata. It **discards the enhancement layer**, including FEL detail;
  do not call it lossless FEL conversion. Original timestamps and non-video track
  inventory are checked. DV5 Vulkan and 4K/HDR re-encoding are not enabled.
- Output remains held until download/inspection and hash-bound accept or decline.
  Accept rechecks source, destination and output. The helper opens every
  directory component without following symlinks, stages output through its
  pinned directory handles and rechecks directory identity before replacement.
  It moves the previous file into a private adjacent backup before exclusive installation;
  it never overwrites a concurrent new destination. A replacement can briefly
  leave that filename unavailable while the moved original is verified. Both
  competing files remain if a race or uncertain commit is detected; inspect the
  interrupted receipt rather than retrying. The filesystem must support hard
  links and directory fsync. No unsafe overwrite fallback is provided.
- Completion/cancel/failure removes the exact processor and anonymous volumes,
  plus transient input/audio/remux scratch. Models/GPU contexts die with it.
  Held review output and explicit original backups remain on disk. Accepted
  review copies are released. Cleanup uncertainty blocks another operation.

## CPU subtitle models

The complete pipeline first reuses exact-ID-matched Bazarr SRT sidecars, then
supported embedded text tracks. Multi-episode files never reuse a different
episode's sidecar. Only the complete pipeline may fall back to CPU transcription;
extract/cleanup/sync do not silently start transcription.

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
Other translation pairs require separately reviewed model
assets; an unavailable detected-language pair is refused before full transcription.
The model parent must support Linux exclusive directory rename (`renameat2` with
`RENAME_NOREPLACE`); unsupported virtual/share layers fail explicitly. Use a
verified underlying filesystem rather than an unsafe overwrite fallback.

The model mount is read-only and processors have no network. Missing models or
language pairs fail explicitly; there is no Frost/Ollama/voice-service fallback.
Cleanup is conservative, translation is CPU/int8, and synchronization is an
algorithmic result, not proof of dialogue timing or subjective translation quality.
Always review the held subtitle output before acceptance.
