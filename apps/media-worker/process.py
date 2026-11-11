"""One explicit media job. No server, scheduler, directory scanner or Frost client."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import threading
import time

SOURCE = Path("/input/source")
WORK = Path("/work")
MODELS = Path("/models")


def emit(phase, **values):
    print(json.dumps({"phase": phase, **values}), flush=True)


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def run(args, phase, duration=None):
    """Keep stderr private and bounded; progress contains no filenames."""
    emit(phase)
    with (WORK / "diagnostic.log").open("ab") as errors:
        process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        def drain_errors():
            saved = 0
            for line in process.stderr:
                data = line.encode("utf-8", errors="replace")
                if saved < 1024 * 1024:
                    value = data[:1024 * 1024 - saved]
                    errors.write(value)
                    saved += len(value)
            process.stderr.close()
        reader = threading.Thread(target=drain_errors)
        reader.start()
        try:
            for line in process.stdout:
                if duration and line.startswith("out_time_us="):
                    value = line.partition("=")[2].strip()
                    if value.isdigit():
                        emit(phase, percent=min(99, round(int(value) / 1000000 / duration * 100, 1)))
        finally:
            process.stdout.close()
        code = process.wait()
        reader.join()
        if code != 0:
            raise RuntimeError(f"{phase} failed; private worker diagnostic retained")


def probe(path):
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
        capture_output=True, timeout=60, check=True,
    )
    if len(result.stdout) > 1024 * 1024:
        raise ValueError("Probe exceeded its evidence limit")
    value = json.loads(result.stdout)
    if not isinstance(value.get("streams"), list) or not isinstance(value.get("format"), dict):
        raise ValueError("Probe did not return media evidence")
    return value


def duration_of(value):
    result = float(value["format"].get("duration", 0))
    if not 0 < result <= 24 * 3600:
        raise ValueError("Media duration unavailable or outside the supported bound")
    return result


def safe_sdr(video):
    """Never silently flatten HDR or discard Dolby Vision metadata."""
    if video.get("color_transfer") in ("smpte2084", "arib-std-b67"):
        return False
    for data in video.get("side_data_list", []):
        if any(term in str(data.get("side_data_type", "")).lower()
               for term in ("dovi", "dolby", "mastering", "content light", "hdr")):
            return False
    return video.get("pix_fmt") in ("yuv420p", "yuvj420p", "nv12")


def encode(operation, info, gpu):
    videos = [stream for stream in info["streams"] if stream.get("codec_type") == "video"]
    if len(videos) != 1:
        raise ValueError("This profile requires exactly one video stream; no implicit track removal")
    video = videos[0]
    formats = info["format"].get("format_name", "").split(",")
    if "matroska" in formats:
        output = WORK / "output.mkv"
    elif "mp4" in formats or "mov" in formats:
        output = WORK / "output.mp4"
    else:
        raise ValueError("This profile preserves Matroska or MP4 containers only")
    args = ["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-threads", "2",
            "-filter_threads", "1", "-readrate", "2", "-i", str(SOURCE),
            "-map", "0", "-map_metadata", "0", "-map_chapters", "0", "-c", "copy"]
    if operation == "remux":
        args += ["-c", "copy"]
    else:
        if not safe_sdr(video):
            raise ValueError("HDR, Dolby Vision and unknown pixel formats require a separately qualified profile")
        if gpu:
            if video.get("width", 0) > 1920 or video.get("height", 0) > 1080:
                raise ValueError("Only the admitted 1080p SDR NVENC profile is enabled")
            args += ["-c:v", "h264_nvenc" if operation == "compatibility" else "hevc_nvenc",
                     "-preset", "p4", "-cq", "23", "-surfaces", "4", "-bf", "0",
                     "-rc-lookahead", "0", "-spatial-aq", "0", "-temporal-aq", "0",
                     "-multipass", "disabled", "-refs", "1"]
        else:
            args += ["-c:v", "libx264" if operation == "compatibility" else "libx265",
                     "-preset", "medium", "-crf", "23"]
            if operation != "compatibility":
                args += ["-x265-params", "pools=2:frame-threads=1"]
        args += ["-c:a", "copy", "-c:s", "copy"]
    args += ["-progress", "pipe:1", "-nostats", "-n", str(output)]
    run(args, "encoding" if operation != "remux" else "remuxing", duration_of(info))
    result = probe(output)
    if abs(duration_of(result) - duration_of(info)) > 2:
        raise ValueError("Output duration differs from source; output not ready for acceptance")
    source_streams = [stream.get("codec_type") for stream in info["streams"]]
    output_streams = [stream.get("codec_type") for stream in result["streams"]]
    if source_streams != output_streams:
        raise ValueError("Output stream inventory changed; output not ready for acceptance")
    if operation == "remux":
        final_video = next(stream for stream in result["streams"] if stream.get("codec_type") == "video")
        for key in ("codec_name", "width", "height", "pix_fmt", "color_transfer", "color_primaries", "color_space"):
            if final_video.get(key) != video.get(key):
                raise ValueError("Remux changed video/HDR evidence; output refused")
        dovi = lambda stream: [{key: value for key, value in item.items() if key != "side_data_type"}
                               for item in stream.get("side_data_list", []) if "dv_profile" in item]
        if dovi(video) != dovi(final_video):
            raise ValueError("Remux changed Dolby Vision configuration; output refused")
    return output, {"durationSeconds": duration_of(result),
                    "codec": next(stream["codec_name"] for stream in result["streams"]
                                  if stream.get("codec_type") == "video")}


def vcl_signature(file):
    digest_value = hashlib.sha256()
    base_count = enhancement_count = 0
    pending = b""
    marker = re.compile(b"\x00\x00(?:\x00)?\x01")

    def consume(nal):
        nonlocal base_count, enhancement_count
        if len(nal) < 2:
            return
        kind = (nal[0] >> 1) & 63
        layer = ((nal[0] & 1) << 5) | (nal[1] >> 3)
        if kind == 63:
            enhancement_count += 1
        if kind <= 31:
            if layer == 0:
                digest_value.update(len(nal).to_bytes(8, "big"))
                digest_value.update(nal)
                base_count += 1
            else:
                enhancement_count += 1

    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(512 * 1024), b""):
            pending += chunk
            parts = marker.split(pending)
            for nal in parts[1:-1]:
                consume(nal)
            if len(parts) > 1:
                pending = b"\x00\x00\x00\x01" + parts[-1]
            if len(pending) > 32 * 1024 * 1024:
                raise ValueError("Video NAL exceeds the bounded metadata-remux profile")
    parts = marker.split(pending)
    if len(parts) > 1:
        consume(parts[-1])
    if not base_count:
        raise ValueError("No coded base-layer video was measured")
    return digest_value.hexdigest(), base_count, enhancement_count


def dv7_to_p8(info):
    videos = [item for item in info["streams"] if item.get("codec_type") == "video"]
    if len(videos) != 1 or videos[0].get("codec_name") != "hevc":
        raise ValueError("DV7 conversion requires one HEVC video track")
    source_record = next((item for item in videos[0].get("side_data_list", [])
                          if "dv_profile" in item), {})
    if source_record.get("dv_profile") != 7:
        raise ValueError("This operation accepts verified Dolby Vision profile 7 only")
    identified = subprocess.run(["mkvmerge", "-J", str(SOURCE)], capture_output=True, check=True, timeout=60)
    if len(identified.stdout) > 1024 * 1024:
        raise ValueError("Container identification exceeds its bound")
    container = json.loads(identified.stdout)
    if container.get("container", {}).get("type") != "Matroska":
        raise ValueError("The qualified Dolby Vision remux profile requires Matroska input")
    tracks = [item for item in container["tracks"] if item["type"] == "video"]
    if len(tracks) != 1:
        raise ValueError("Container video identity is ambiguous")
    timestamps = WORK / "timestamps.txt"
    raw = WORK / "dv7.hevc"
    converted = WORK / "dv81.hevc"
    output = WORK / "output.mkv"
    run(["mkvextract", str(SOURCE), "timestamps_v2", f"{tracks[0]['id']}:{timestamps}"],
        "preserving-timestamps")
    run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-i", str(SOURCE),
         "-map", "0:v:0", "-c:v", "copy", "-bsf:v", "hevc_mp4toannexb", "-f", "hevc",
         "-n", str(raw)], "extracting-dolby-vision")
    original = vcl_signature(raw)
    if not original[2]:
        raise ValueError("Profile 7 enhancement-layer video could not be verified")
    run(["dovi_tool", "-m", "2", "convert", "--discard", str(raw), "-o", str(converted)],
        "converting-dolby-vision")
    result = vcl_signature(converted)
    if original[:2] != result[:2] or result[2] != 0:
        raise ValueError("Base-layer coded video changed or enhancement layer remains; output refused")
    language = tracks[0].get("properties", {}).get("language", "und")
    name = tracks[0].get("properties", {}).get("track_name", "")
    run(["mkvmerge", "-o", str(output), "--timestamps", f"0:{timestamps}",
         "--language", f"0:{language}", "--track-name", f"0:{name}", str(converted),
         "--no-video", str(SOURCE)], "remuxing-dolby-vision")
    final = probe(output)
    final_video = next(item for item in final["streams"] if item.get("codec_type") == "video")
    record = next((item for item in final_video.get("side_data_list", []) if "dv_profile" in item), {})
    if record.get("dv_profile") != 8 or record.get("dv_bl_signal_compatibility_id") != 1:
        raise ValueError("Output does not report Dolby Vision profile 8.1")
    if abs(duration_of(final) - duration_of(info)) > 0.1:
        raise ValueError("Dolby Vision remux timing differs from input")
    if sorted(item.get("codec_type") for item in info["streams"]) != sorted(
            item.get("codec_type") for item in final["streams"]):
        raise ValueError("Dolby Vision remux changed the non-video stream inventory")
    return output, {"sourceProfile": 7, "outputProfile": "8.1", "baseLayerPreserved": True,
                    "enhancementLayerDiscarded": True, "baseLayerUnits": result[1],
                    "durationSeconds": duration_of(final), "codec": "hevc"}


def read_subtitles(path):
    import srt
    if path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("Subtitle input exceeds 8 MiB")
    text = path.read_text(encoding="utf-8-sig")
    cues = list(srt.parse(text, ignore_errors=False))
    if not cues or len(cues) > 20000:
        raise ValueError("Subtitle cue evidence empty or outside its bound")
    for cue in cues:
        if cue.start.total_seconds() < 0 or cue.end <= cue.start or len(cue.content) > 10000:
            raise ValueError("Invalid subtitle timing or cue length")
    return cues


def clean_hi(cues):
    """Conservative explicit HI cleanup; retain speaker dialogue after a colon."""
    for cue in cues:
        content = re.sub(r"\[[^\]\n]*\]|\([^()\n]*\)", "", cue.content)
        content = re.sub(r"(?m)^\s*[A-Z][A-Z '\-]{1,35}:\s*", "", content)
        content = re.sub(r"(?m)^\s*[♪♫].*[♪♫]\s*$", "", content)
        cue.content = "\n".join(line.strip() for line in content.splitlines() if line.strip())
    return [cue for cue in cues if cue.content]


def transcription_cues(words):
    """Keep actual word timings instead of turning a long model segment into one cue."""
    pending = []
    for word in words:
        if pending and (word.end - pending[0].start > 6
                        or len("".join(item.word for item in pending) + word.word) > 72):
            yield pending[0].start, pending[-1].end, "".join(item.word for item in pending).strip()
            pending = []
        pending.append(word)
        if re.search(r'[.!?]["\']?$', word.word.strip()):
            yield pending[0].start, pending[-1].end, "".join(item.word for item in pending).strip()
            pending = []
    if pending:
        yield pending[0].start, pending[-1].end, "".join(item.word for item in pending).strip()


def translate(cues, source_language, target_language):
    import ctranslate2
    import sentencepiece
    model = MODELS / f"{source_language}-{target_language}"
    if not (model / "model.bin").is_file() or not (model / "sentencepiece.model").is_file():
        raise ValueError("This translation pair is not installed; no Frost fallback")
    tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(model / "sentencepiece.model"))
    translator = ctranslate2.Translator(str(model), device="cpu", compute_type="int8",
                                       inter_threads=1, intra_threads=2)
    for offset in range(0, len(cues), 16):
        selected = cues[offset:offset + 16]
        inputs = [tokenizer.encode(cue.content.replace("\n", " "), out_type=str) for cue in selected]
        outputs = translator.translate_batch(inputs, beam_size=4, max_decoding_length=512, replace_unknowns=True)
        if len(outputs) != len(selected):
            raise ValueError("Translation did not return every cue")
        for cue, result in zip(selected, outputs):
            cue.content = "".join(result.hypotheses[0]).replace("\u2581", " ").strip()
            if not cue.content.strip():
                raise ValueError("Translation returned empty dialogue")
        emit("translating", percent=round(min(100, (offset + len(selected)) / len(cues) * 100), 1))
    return cues


def subtitles(operation, info, target):
    import srt
    initial = WORK / "initial.srt"
    source_language = target
    if Path("/input/subtitle.srt").is_file():
        initial.write_bytes(Path("/input/subtitle.srt").read_bytes())
        source_language = os.environ.get("MEDIA_SUBTITLE_SOURCE_LANGUAGE", "")
        if not re.fullmatch("[a-z]{2}", source_language):
            raise ValueError("Sidecar subtitle language is unknown")
    else:
        streams = [stream for stream in info["streams"] if stream.get("codec_type") == "subtitle"
                   and stream.get("codec_name") in ("subrip", "ass", "ssa", "webvtt", "mov_text", "text")
                   and not stream.get("disposition", {}).get("forced")]
        aliases = {"eng": "en", "nld": "nl", "dut": "nl", "deu": "de", "ger": "de",
                   "fra": "fr", "fre": "fr", "spa": "es"}
        candidates = [(aliases.get(stream.get("tags", {}).get("language"),
                                   stream.get("tags", {}).get("language")), stream) for stream in streams]
        selected = next(((language, stream) for language, stream in candidates if language == target), None)
        selected = selected or next(((language, stream) for language, stream in candidates if language == "en"), None)
        if selected:
            source_language, stream = selected
            run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-i", str(SOURCE),
                 "-map", f"0:{stream['index']}", "-c:s", "srt", "-n", str(initial)], "extracting")
        elif operation != "subtitle-pipeline":
            raise ValueError("No supported full text subtitle track; choose the complete pipeline for transcription")
        else:
            from faster_whisper import WhisperModel
            model_path = MODELS / "whisper"
            if not (model_path / "model.bin").is_file():
                raise ValueError("CPU transcription model is not installed; no Frost fallback")
            audio = WORK / "audio.wav"
            run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-threads", "2",
                 "-i", str(SOURCE), "-map", "0:a:0", "-ac", "1", "-ar", "16000",
                 "-n", str(audio)], "extracting-audio")
            emit("transcribing")
            model = WhisperModel(str(model_path), device="cpu", compute_type="int8",
                                 cpu_threads=2, num_workers=1, local_files_only=True)
            segments, details = model.transcribe(str(audio), beam_size=3, vad_filter=True, word_timestamps=True)
            source_language = details.language
            if source_language != target and not (MODELS / f"{source_language}-{target}" / "model.bin").is_file():
                raise ValueError("Translation pair is not installed for the detected language; no Frost fallback")
            cues = []
            from datetime import timedelta
            for segment in segments:
                if not segment.words:
                    raise ValueError("Transcription word timing is unavailable; no subtitle accepted")
                for start, end, text in transcription_cues(segment.words):
                    cues.append(srt.Subtitle(index=len(cues) + 1, start=timedelta(seconds=start),
                                            end=timedelta(seconds=end), content=text))
                if len(cues) > 20000:
                    raise ValueError("Transcription cue limit reached")
                emit("transcribing", percent=min(99, round(segment.end / duration_of(info) * 100, 1)))
            initial.write_text(srt.compose(cues), encoding="utf-8")
            del model
    cues = read_subtitles(initial)
    if operation != "extract":
        emit("cleaning-hi")
        cues = clean_hi(cues)
        if not cues:
            raise ValueError("Cleanup removed all cues; no output accepted")
    if source_language != target:
        if operation in ("clean", "extract", "sync"):
            raise ValueError("Selected track is not the target language; choose the complete subtitle pipeline")
        emit("translating")
        cues = translate(cues, source_language, target)
    prepared = WORK / "prepared.srt"
    prepared.write_text(srt.compose(cues, reindex=True), encoding="utf-8")
    output = WORK / "output.srt"
    if operation in ("subtitle-pipeline", "sync"):
        run(["ffsubsync", str(SOURCE), "-i", str(prepared), "-o", str(output)], "synchronizing")
    else:
        output.write_bytes(prepared.read_bytes())
    final = read_subtitles(output)
    if final[-1].end.total_seconds() > duration_of(info) + 60:
        raise ValueError("Subtitle timing extends beyond the source; manual inspection required")
    return output, {"cues": len(final), "language": target,
                    "synchronization": "algorithm-completed" if operation in ("subtitle-pipeline", "sync") else "unverified"}


def main():
    signal.alarm(8 * 3600)
    if len(sys.argv) != 4 or sys.argv[1] not in (
            "transcode", "compatibility", "remux", "dv7-to-p8", "subtitle-pipeline", "extract", "clean", "sync"):
        raise ValueError("Unsupported processing request")
    operation, target, gpu_mode = sys.argv[1:]
    if not re.fullmatch("[a-z]{2}", target) or gpu_mode not in ("cpu", "nvenc-1080-sdr"):
        raise ValueError("Invalid language or admitted processing profile")
    started = time.monotonic()
    emit("hashing-source")
    original_sha = digest(SOURCE)
    info = probe(SOURCE)
    duration_of(info)
    if operation == "dv7-to-p8":
        output, metrics = dv7_to_p8(info)
    elif operation in ("transcode", "compatibility", "remux"):
        output, metrics = encode(operation, info, gpu_mode == "nvenc-1080-sdr")
    else:
        output, metrics = subtitles(operation, info, target)
    emit("validating-output")
    if digest(SOURCE) != original_sha:
        raise ValueError("Original changed during processing; acceptance refused")
    result = {"sourceSha256": original_sha, "outputSha256": digest(output),
              "sourceBytes": SOURCE.stat().st_size, "outputBytes": output.stat().st_size,
              "output": output.name, "metrics": metrics,
              "elapsedSeconds": round(time.monotonic() - started, 1)}
    if result["outputBytes"] == 0:
        raise ValueError("Empty output")
    (WORK / "result.json").write_text(json.dumps(result), encoding="utf-8")
    emit("review", percent=100)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Worker diagnostics are private; the web response receives only a fixed failure state.
        print(f"{type(error).__name__}: {error}", file=sys.stderr, flush=True)
        emit("failed")
        sys.exit(1)
