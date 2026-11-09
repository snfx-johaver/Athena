import asyncio
import gc
import io
import logging
import math
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import av
import ctranslate2
import numpy as np
from fastapi import FastAPI, File, Form, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, PlainTextResponse
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio
from huggingface_hub import snapshot_download
from starlette.websockets import WebSocketState

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger("athena-whisper")

SAMPLE_RATE = 16000
MAX_UPLOAD_BYTES = 100_000_000
MAX_STREAM_SECONDS = 120
STREAM_UPDATE_SECONDS = 0.75
DEFAULT_MODEL = "Systran/faster-whisper-large-v3"
MODEL_REVISIONS = {
    "Systran/faster-whisper-large-v3": "edaa852ec7e145841d8ffdb056a99866b5f0a478",
    "Systran/faster-whisper-small": "536b0662742c02347bc0e980a01041f333bce120",
}
MODEL_ALIASES = {
    "large-v3": "Systran/faster-whisper-large-v3",
    "systran/faster-whisper-large-v3": "Systran/faster-whisper-large-v3",
    "small": "Systran/faster-whisper-small",
    "systran/faster-whisper-small": "Systran/faster-whisper-small",
}

_model: WhisperModel | None = None
_model_name: str | None = None
_inference_lock = asyncio.Lock()
_model_activity = asyncio.Event()
_last_activity = 0.0
_model_users = 0
_model_ttl = 300
_model_snapshot_path: str | None = None


def _configured_ttl() -> int:
    value = os.getenv("WHISPER__TTL", "300").strip()
    try:
        ttl = int(value)
    except ValueError as error:
        raise RuntimeError("WHISPER__TTL must be an integer greater than or equal to -1") from error
    if ttl < -1:
        raise RuntimeError("WHISPER__TTL must be an integer greater than or equal to -1")
    return ttl


def _configured_model() -> str:
    configured = os.getenv("WHISPER__MODEL", DEFAULT_MODEL).strip().casefold()
    model_name = MODEL_ALIASES.get(configured)
    if model_name is None:
        raise RuntimeError("Configured Whisper model is not in the pinned model set")
    return model_name


def _model_runtime_config() -> tuple[str, str, str, int]:
    model_name = _configured_model()
    device = os.getenv(
        "WHISPER__DEVICE",
        os.getenv("WHISPER__INFERENCE_DEVICE", "cuda"),
    ).strip().lower()
    compute_type = os.getenv("WHISPER__COMPUTE_TYPE", "float16").strip()
    try:
        cpu_threads = int(os.getenv("WHISPER__CPU_THREADS", "4"))
    except ValueError as error:
        raise RuntimeError("WHISPER__CPU_THREADS must be an integer") from error
    if device not in {"cuda", "auto"}:
        raise RuntimeError("Whisper must use the configured CUDA device")
    if cpu_threads < 0 or cpu_threads > 128:
        raise RuntimeError("WHISPER__CPU_THREADS is outside the supported range")
    if ctranslate2.get_cuda_device_count() < 1:
        raise RuntimeError("No CUDA device is available to Whisper")
    return model_name, device, compute_type, cpu_threads


def _resolve_model_snapshot() -> str:
    model_name, _, _, _ = _model_runtime_config()
    cache_dir = Path(os.getenv("HF_HOME", "/home/whisper/.cache/huggingface"))
    revision = MODEL_REVISIONS[model_name]
    return snapshot_download(
        repo_id=model_name,
        revision=revision,
        cache_dir=str(cache_dir),
        local_files_only=True,
    )


def _load_model() -> tuple[WhisperModel, str]:
    model_name, device, compute_type, cpu_threads = _model_runtime_config()
    snapshot = _model_snapshot_path or _resolve_model_snapshot()
    model = WhisperModel(
        snapshot,
        device=device,
        compute_type=compute_type,
        cpu_threads=cpu_threads,
    )
    return model, model_name


async def _unload_if_idle(ttl: int, now: float | None = None) -> bool:
    async with _inference_lock:
        current_time = time.monotonic() if now is None else now
        if (
            ttl <= 0
            or _model is None
            or _model_users > 0
            or current_time - _last_activity < ttl
        ):
            return False
        _unload_model_locked()
        return True


def _unload_model_locked() -> bool:
    global _model, _model_name
    if _model is None:
        return False
    _model = None
    _model_name = None
    gc.collect()
    logger.info("Whisper model unloaded")
    return True


async def _unload_idle_model(ttl: int) -> None:
    while True:
        async with _inference_lock:
            _model_activity.clear()
            deadline = (
                _last_activity + ttl
                if _model is not None and _model_users == 0
                else None
            )
        if deadline is None:
            await _model_activity.wait()
            continue

        delay = deadline - time.monotonic()
        if delay > 0:
            try:
                await asyncio.wait_for(_model_activity.wait(), timeout=delay)
                continue
            except asyncio.TimeoutError:
                pass
        await _unload_if_idle(ttl)


@asynccontextmanager
async def _model_lease():
    global _model, _model_name, _model_users, _last_activity
    async with _inference_lock:
        if _model is None:
            _model, _model_name = await asyncio.to_thread(_load_model)
            logger.info("Whisper model loaded on CUDA")
        _model_users += 1
        _model_activity.set()
    try:
        yield
    finally:
        async with _inference_lock:
            _model_users -= 1
            _last_activity = time.monotonic()
            _model_activity.set()
            if _model_ttl == 0 and _model_users == 0:
                _unload_model_locked()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _model, _model_name, _last_activity, _model_users, _model_ttl, _model_snapshot_path
    ttl = _configured_ttl()
    _model_ttl = ttl
    _model_users = 0
    _model = None
    _model_name = None
    _model_snapshot_path = await asyncio.to_thread(_resolve_model_snapshot)
    _last_activity = time.monotonic()
    logger.info("Whisper runtime validated for CUDA with a local model snapshot")
    unloader = asyncio.create_task(_unload_idle_model(ttl)) if ttl > 0 else None
    try:
        yield
    finally:
        if unloader is not None:
            unloader.cancel()
            try:
                await unloader
            except asyncio.CancelledError:
                pass
        async with _inference_lock:
            _unload_model_locked()
            _model_users = 0
            _model_snapshot_path = None
            _model_activity.set()


app = FastAPI(title="Athena Whisper", lifespan=lifespan)


def _error(status_code: int, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"error": {"message": message, "type": "invalid_request_error"}},
    )


def _language(value: str | None) -> str | None:
    if value is None or value.strip().lower() in {"", "auto"}:
        return None
    normalized = value.strip().lower()
    if re.fullmatch(r"[a-z]{2,3}", normalized) is None:
        raise ValueError("language must be a two- or three-letter code, or auto")
    return normalized


def _check_model(value: str | None) -> None:
    if not value:
        return
    requested = MODEL_ALIASES.get(value.strip().casefold())
    if requested is None or requested != _configured_model():
        raise ValueError("requested model is not the configured pinned model")


def _finite(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _transcribe(waveform: np.ndarray, language: str | None, vad_filter: bool) -> dict[str, Any]:
    if _model is None:
        raise RuntimeError("Whisper model is not loaded")
    segments_iter, info = _model.transcribe(
        waveform,
        language=language,
        vad_filter=vad_filter,
    )
    segments = list(segments_iter)
    serialized_segments = [
        {
            "id": index,
            "start": _finite(segment.start),
            "end": _finite(segment.end),
            "text": segment.text,
            "avg_logprob": _finite(segment.avg_logprob),
            "no_speech_prob": _finite(segment.no_speech_prob),
        }
        for index, segment in enumerate(segments)
    ]
    return {
        "task": "transcribe",
        "language": info.language,
        "language_probability": _finite(info.language_probability),
        "duration": _finite(info.duration),
        "text": "".join(segment.text for segment in segments).strip(),
        "segments": serialized_segments,
    }


async def _run_transcription(
    waveform: np.ndarray,
    language: str | None,
    vad_filter: bool,
) -> dict[str, Any]:
    global _model, _model_name, _last_activity
    async with _inference_lock:
        try:
            if _model is None:
                _model, _model_name = await asyncio.to_thread(_load_model)
                logger.info("Whisper model reloaded on CUDA")
            return await asyncio.to_thread(_transcribe, waveform, language, vad_filter)
        finally:
            _model_activity.set()


async def _decode_upload(payload: bytes) -> np.ndarray:
    try:
        return await asyncio.to_thread(
            decode_audio,
            io.BytesIO(payload),
            SAMPLE_RATE,
        )
    except (av.error.FFmpegError, OSError, ValueError) as error:
        raise ValueError("audio upload could not be decoded") from error


@app.get("/health")
async def health() -> dict[str, str | bool]:
    return {"status": "ok", "model_loaded": _model is not None}


@app.post("/v1/audio/transcriptions")
async def audio_transcriptions(
    file: UploadFile = File(...),
    model: str | None = Form(None),
    language: str | None = Form(None),
    response_format: str = Form("json"),
    vad_filter: bool = Form(False),
):
    try:
        _check_model(model)
        requested_language = _language(language)
    except ValueError as error:
        return _error(400, str(error))

    if response_format not in {"json", "verbose_json", "text"}:
        return _error(400, "response_format must be json, verbose_json, or text")
    payload = await file.read(MAX_UPLOAD_BYTES + 1)
    if not payload:
        return _error(400, "audio file is empty")
    if len(payload) > MAX_UPLOAD_BYTES:
        return _error(413, "audio upload exceeds the size limit")
    try:
        waveform = await _decode_upload(payload)
    except ValueError as error:
        return _error(400, str(error))

    try:
        async with _model_lease():
            result = await _run_transcription(waveform, requested_language, vad_filter)
    except Exception:
        logger.exception("Batch transcription inference failed")
        return _error(503, "transcription inference failed")
    if response_format == "text":
        return PlainTextResponse(result["text"])
    if response_format == "json":
        return {"text": result["text"], "language": result["language"]}
    return result


@app.websocket("/v1/audio/transcriptions")
async def audio_transcription_stream(websocket: WebSocket) -> None:
    await websocket.accept()
    try:
        _check_model(websocket.query_params.get("model"))
        language = _language(websocket.query_params.get("language"))
    except ValueError:
        await websocket.close(code=1008, reason="Invalid model or language")
        return
    response_format = websocket.query_params.get("response_format", "json")
    if response_format not in {"json", "text"}:
        await websocket.close(code=1008, reason="Unsupported response format")
        return

    audio = bytearray()
    last_result: tuple[str, str | None] | None = None
    next_update_bytes = int(SAMPLE_RATE * STREAM_UPDATE_SECONDS * 2)
    max_stream_bytes = SAMPLE_RATE * MAX_STREAM_SECONDS * 2
    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                return
            frame = message.get("bytes")
            if frame is None:
                await websocket.close(code=1003, reason="Binary PCM16 audio is required")
                return
            if len(frame) % 2:
                await websocket.close(code=1003, reason="PCM16 frames must have an even byte length")
                return
            audio.extend(frame)
            if len(audio) > max_stream_bytes:
                await websocket.close(code=1009, reason="Stream exceeds the duration limit")
                return
            if len(audio) < next_update_bytes:
                continue

            samples = np.frombuffer(bytes(audio), dtype="<i2").astype(np.float32) / 32768.0
            async with _model_lease():
                result = await _run_transcription(samples, language, True)
            current = (result["text"], result["language"])
            next_update_bytes = len(audio) + int(SAMPLE_RATE * STREAM_UPDATE_SECONDS * 2)
            if current == last_result or not current[0]:
                continue
            last_result = current
            if websocket.client_state != WebSocketState.CONNECTED:
                return
            if response_format == "text":
                await websocket.send_text(current[0])
            else:
                await websocket.send_json({"text": current[0], "language": current[1]})
    except WebSocketDisconnect:
        return
    except Exception:
        logger.exception("Streaming transcription inference failed")
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.close(code=1011, reason="transcription inference failed")
