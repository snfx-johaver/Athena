import argparse
import hashlib
import io
import json
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import wave
from pathlib import Path

import numpy as np
from faster_whisper.audio import decode_audio
from websockets.sync.client import connect

FIXTURES = {
    "english": (
        "https://raw.githubusercontent.com/SYSTRAN/faster-whisper/"
        "65882eee9f5cdbeeb2d877f1131d48cf241b327d/tests/data/jfk.flac",
        "63a4b1e4c1dc655ac70961ffbf518acd249df237e5a0152faae9a4a836949715",
    ),
    "dutch": (
        "https://raw.githubusercontent.com/r-dh/dutch-vl-tts/"
        "ddde8826adac6a0ce212a413c3153b5595c72c27/samples/vl00203.wav",
        "7f186285158239c47b24f25206190ab947bbc08acc6f2ade53d10949c80252f2",
    ),
}


def fetch_fixture(url: str, expected_hash: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "Athena-Whisper-qualification/1"})
    with urllib.request.urlopen(request, timeout=30) as response:
        payload = response.read(10_000_001)
    if len(payload) > 10_000_000:
        raise RuntimeError("qualification fixture exceeds the size bound")
    if hashlib.sha256(payload).hexdigest() != expected_hash:
        raise RuntimeError("qualification fixture SHA-256 did not match its pin")
    return payload


def multipart_request(
    base_url: str,
    audio: bytes,
    *,
    language: str | None,
    response_format: str = "verbose_json",
    vad_filter: bool = True,
) -> tuple[int, dict | str]:
    boundary = "----athena-whisper-qualification"
    fields = {
        "response_format": response_format,
        "vad_filter": "true" if vad_filter else "false",
    }
    if language is not None:
        fields["language"] = language
    parts = []
    for name, value in fields.items():
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n"
            f"{value}\r\n"
        )
    parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
        "filename=\"fixture.wav\"\r\nContent-Type: audio/wav\r\n\r\n"
    )
    body = "".join(parts).encode("ascii") + audio + f"\r\n--{boundary}--\r\n".encode("ascii")
    request = urllib.request.Request(
        f"{base_url.rstrip('/')}/v1/audio/transcriptions",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = response.read()
            content_type = response.headers.get("content-type", "")
            return response.status, payload.decode("utf-8") if "text/plain" in content_type else json.loads(payload)
    except urllib.error.HTTPError as error:
        payload = error.read()
        try:
            parsed = json.loads(payload)
        except json.JSONDecodeError:
            parsed = payload.decode("utf-8", errors="replace")
        return error.code, parsed


def silence_wav() -> bytes:
    output = io.BytesIO()
    with wave.open(output, "wb") as audio_file:
        audio_file.setnchannels(1)
        audio_file.setsampwidth(2)
        audio_file.setframerate(16000)
        audio_file.writeframes(b"\x00\x00" * 32000)
    return output.getvalue()


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    with urllib.request.urlopen(f"{base_url}/health", timeout=10) as response:
        health = json.loads(response.read())
        check(
            response.status == 200
            and health.get("status") == "ok"
            and isinstance(health.get("model_loaded"), bool),
            "health did not report model residency",
        )

    english = fetch_fixture(*FIXTURES["english"])
    status, result = multipart_request(base_url, english, language="en")
    check(status == 200 and isinstance(result, dict), "English batch transcription failed")
    check(result.get("language") == "en", "English fixture language was not verified")
    english_text = result.get("text", "").casefold()
    check("ask not what your country can do for you" in english_text, "English fixture transcript did not match")
    check(result.get("segments"), "English verbose_json response had no segments")
    for key in ("avg_logprob", "no_speech_prob"):
        check(key in result["segments"][0], f"verbose_json omitted {key}")

    dutch = fetch_fixture(*FIXTURES["dutch"])
    status, detected = multipart_request(base_url, dutch, language=None)
    check(status == 200 and detected.get("language") == "nl", "Dutch fixture was not autodetected")
    check(bool(detected.get("text")), "Dutch autodetection returned an empty transcript")
    status, explicit = multipart_request(base_url, dutch, language="nl")
    check(status == 200 and explicit.get("language") == "nl", "explicit Dutch transcription failed")
    check(bool(explicit.get("text")), "explicit Dutch transcription returned an empty transcript")

    status, silent = multipart_request(base_url, silence_wav(), language="en")
    check(status == 200 and silent.get("text") == "", "VAD did not suppress digital silence")

    status, invalid = multipart_request(base_url, b"not an audio stream", language="en")
    check(status == 400 and isinstance(invalid, dict) and "error" in invalid, "invalid audio did not fail explicitly")

    samples = decode_audio(io.BytesIO(dutch), sampling_rate=16000)
    pcm16 = np.clip(samples * 32768.0, -32768, 32767).astype("<i2").tobytes()
    websocket_url = base_url.replace("http://", "ws://", 1).replace("https://", "wss://", 1)
    query = urllib.parse.urlencode({"language": "nl", "response_format": "json"})
    with connect(
        f"{websocket_url}/v1/audio/transcriptions?{query}",
        open_timeout=10,
        close_timeout=2,
        max_size=1_000_000,
    ) as socket:
        socket.send(pcm16)
        streamed = json.loads(socket.recv(timeout=120))
    check(streamed.get("language") == "nl", "WebSocket response omitted detected language")
    check(bool(streamed.get("text")), "WebSocket response did not contain a cumulative transcript")
    print("Whisper qualification passed: health, English/Dutch, VAD, errors, acoustic evidence, and PCM16 WebSocket")


if __name__ == "__main__":
    main()
