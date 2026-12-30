# Athena Whisper runtime

This is a clean, minimal HTTP/WebSocket service around the official
`SYSTRAN/faster-whisper` library. No executable files are copied from the
previous Whisper container.

## Pinned inputs

| Input | Pin |
|---|---|
| CUDA/cuDNN runtime | NVIDIA CUDA 12.2.2, cuDNN 8, Ubuntu 22.04, amd64 manifest `sha256:131e238d724ee145317f10d6c8eba0d301439c6c8764b02473510e7035756e81` |
| Python | 3.10.12, Ubuntu package `3.10.12-1~22.04.18` from the 2026-09-10 Jammy archive snapshot |
| Whisper library | `SYSTRAN/faster-whisper` v1.2.1, commit `65882eee9f5cdbeeb2d877f1131d48cf241b327d` |
| CTranslate2 / NumPy | 4.4.0 / 2.1.1, matching the versions in the existing runtime |
| Model snapshots | large-v3 `edaa852ec7e145841d8ffdb056a99866b5f0a478`; small `536b0662742c02347bc0e980a01041f333bce120` |
| Python dependencies | Exact versions and SHA-256 hashes in `requirements.lock` |

`python-multipart` is pinned to 0.0.31 for the multipart parsing security fixes
while retaining Python 3.10 compatibility. The separate `filelock` 4.2.1 fix
requires Python 3.11 or later; upgrading that dependency requires a qualified
Python/CUDA runtime migration rather than ignoring its Python requirement.

Model loading is local-only and accepts only the two pinned cached snapshots.
The deployment must mount the preserved Hugging Face cache at
`/home/whisper/.cache/huggingface`. Startup validates the CUDA device and local
snapshot; model weights load on the first transcription. CUDA is required; the
process fails to start rather than silently falling back to CPU.
`WHISPER__TTL` preserves the deployed model-residency behavior. It defaults to
300 seconds; `-1` keeps the model loaded, `0` unloads it after the active
request/session finishes, and a positive integer unloads it after that many
idle seconds. WebSocket sessions hold the model for the full connection, and
the next transcription reloads an unloaded model. The health endpoint remains
healthy while the model is idle-unloaded and reports its current residency in
`model_loaded`.

## API contract

- `GET /health` reports service health and the current `model_loaded` state.
- `POST /v1/audio/transcriptions` accepts the existing multipart `file`,
  optional `model` and `language`, `response_format`, and `vad_filter` fields.
  `verbose_json` includes `language`, `text`, and per-segment
  `no_speech_prob`/`avg_logprob` evidence.
- `WS /v1/audio/transcriptions` accepts 16 kHz little-endian PCM16 binary frames
  and emits cumulative JSON `{text, language}` partials.
- Inference is serialized through one shared model. Streaming is capped at
  120 seconds; batch uploads are capped at 100 MB. Invalid requests and
  inference errors return explicit failures without logging audio or transcripts.

Athena's batch route uses the requested model when supplied; otherwise it uses
the Admin-configured Whisper model, falling back to large-v3 when unset.

## Build and qualification

From the repository root:

```sh
docker build --pull --tag snfx-whisper-clean:2026.11.09.1 integrations/whisper
```

The image build runs offline lifecycle controls for TTL parsing, expiry, and
reload behavior. The bounded `smoke_test.py` downloads only two pinned test
fixtures at test time: the English JFK sample distributed with the upstream
Faster-Whisper test suite, and a CC0 Dutch Common Voice-derived sample from
`r-dh/dutch-vl-tts`.
The audio files are not included in this source tree or image. The test checks
fixture SHA-256 hashes, English transcription, Dutch autodetection and explicit
language, VAD silence handling, malformed-audio errors, health, and the
WebSocket PCM16 contract.
