# Athena Whisper runtime

This is a clean, minimal HTTP/WebSocket service around the official
`SYSTRAN/faster-whisper` library. No executable files are copied from the
previous Whisper container.

## Pinned inputs

| Input | Pin |
|---|---|
| CUDA/cuDNN runtime | NVIDIA CUDA 12.2.2, cuDNN 8, Ubuntu 22.04, amd64 manifest `sha256:131e238d724ee145317f10d6c8eba0d301439c6c8764b02473510e7035756e81` |
| Python | 3.10.12, Ubuntu package `3.10.12-1~22.04.18` |
| Whisper library | `SYSTRAN/faster-whisper` v1.2.1, commit `65882eee9f5cdbeeb2d877f1131d48cf241b327d` |
| CTranslate2 / NumPy | 4.4.0 / 2.1.1, matching the versions in the existing runtime |
| Model snapshots | large-v3 `edaa852ec7e145841d8ffdb056a99866b5f0a478`; small `536b0662742c02347bc0e980a01041f333bce120` |
| Python dependencies | Exact versions and SHA-256 hashes in `requirements.lock` |

Model loading is local-only and accepts only the two pinned cached snapshots.
The deployment must mount the preserved Hugging Face cache at
`/home/whisper/.cache/huggingface`. CUDA is required; the process fails to start
rather than silently falling back to CPU.

## API contract

- `GET /health` reports readiness only after the configured model loads.
- `POST /v1/audio/transcriptions` accepts the existing multipart `file`,
  optional `model` and `language`, `response_format`, and `vad_filter` fields.
  `verbose_json` includes `language`, `text`, and per-segment
  `no_speech_prob`/`avg_logprob` evidence.
- `WS /v1/audio/transcriptions` accepts 16 kHz little-endian PCM16 binary frames
  and emits cumulative JSON `{text, language}` partials.
- Inference is serialized through one loaded model. Streaming is capped at
  120 seconds; batch uploads are capped at 100 MB. Invalid requests and
  inference errors return explicit failures without logging audio or transcripts.

## Build and qualification

From the repository root:

```sh
docker build --pull --tag snfx-whisper-clean:2026.11.09.1 integrations/whisper
```

The bounded `smoke_test.py` downloads only two pinned test fixtures at test
time: the English JFK sample distributed with the upstream Faster-Whisper test
suite, and a CC0 Dutch Common Voice-derived sample from `r-dh/dutch-vl-tts`.
The audio files are not included in this source tree or image. The test checks
fixture SHA-256 hashes, English transcription, Dutch autodetection and explicit
language, VAD silence handling, malformed-audio errors, health, and the
WebSocket PCM16 contract.
