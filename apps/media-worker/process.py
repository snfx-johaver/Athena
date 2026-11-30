"""One explicit media job. No server, scheduler, directory scanner or Frost client."""
import hashlib
from contextlib import contextmanager
from itertools import zip_longest
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import threading
import time
from fractions import Fraction
import xml.etree.ElementTree as ET

SOURCE = Path("/input/source")
WORK = Path("/work")
MODELS = Path("/models")
PROGRESS_FILES = ("audio.wav", "initial.srt", "prepared.srt", "output.mkv", "output.mp4",
                  "output.srt", "dv7.hevc", "dv81.hevc", "timestamps.txt", "encoded.hevc",
                  "dolby.hevc", "source-rpu.bin", "output-rpu.bin", "output-timestamps.txt")
_progress = {"last": time.monotonic(), "marks": {}}


def advance(phase, processed=0):
    previous = _progress["marks"].get(phase)
    if previous is None or processed > previous:
        _progress["marks"][phase] = processed
        _progress["last"] = time.monotonic()


def emit(phase, **values):
    advance(phase, values.get("processed", values.get("percent", 0)))
    print(json.dumps({"phase": phase, **values}), flush=True)


def execution_limits():
    values = []
    for name, default, minimum, maximum in (
            ("MEDIA_MAX_RUNTIME_SECONDS", "0", 0, 168 * 3600),
            ("MEDIA_STALL_SECONDS", "3600", 1, 24 * 3600)):
        text = os.environ.get(name, default)
        if not re.fullmatch(r"[0-9]+", text) or not minimum <= int(text) <= maximum:
            raise ValueError("Invalid processor execution limits")
        values.append(int(text))
    return tuple(values)


def input_read_rate():
    value = os.environ.get("MEDIA_INPUT_READ_RATE", "2")
    if value not in ("2", "4"):
        raise ValueError("Choose bounded 2x or 4x processor input pacing")
    return value


@contextmanager
def progress_watchdog():
    runtime, stall = execution_limits()
    _progress.update(last=time.monotonic(), marks={})
    stopped = threading.Event()

    def expired(_signal, _frame):
        raise TimeoutError("Processor deadline or progress watchdog expired; original preserved")

    def observe():
        while not stopped.wait(2):
            try:
                for name in PROGRESS_FILES:
                    try:
                        info = (WORK / name).stat(follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    if not stat.S_ISREG(info.st_mode):
                        raise ValueError("Invalid scratch progress artifact")
                    advance("file:" + name, info.st_size)
                if time.monotonic() - _progress["last"] < stall:
                    continue
                print("Processor stalled without measurable progress", file=sys.stderr, flush=True)
            except Exception as error:
                print(f"Processor progress observation failed: {error}", file=sys.stderr, flush=True)
            os.kill(os.getpid(), signal.SIGALRM)
            return

    previous = signal.signal(signal.SIGALRM, expired)
    signal.alarm(runtime)
    monitor = threading.Thread(target=observe, daemon=True)
    monitor.start()
    try:
        yield
    finally:
        stopped.set()
        monitor.join()
        signal.alarm(0)
        signal.signal(signal.SIGALRM, previous)


def digest(path, phase=None):
    result = hashlib.sha256()
    processed, reported = 0, time.monotonic()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
            processed += len(chunk)
            if phase and time.monotonic() - reported >= 2:
                emit(phase, processed=processed)
                reported = time.monotonic()
    if phase:
        emit(phase, processed=processed)
    return result.hexdigest()


def drain_errors(stream, errors):
    saved = 0
    for line in stream:
        data = line.encode("utf-8", errors="replace") if isinstance(line, str) else line
        if saved < 1024 * 1024:
            value = data[:1024 * 1024 - saved]
            errors.write(value)
            saved += len(value)
    stream.close()


def run(args, phase, duration=None):
    """Keep stderr private and bounded; progress contains no filenames."""
    emit(phase)
    with (WORK / "diagnostic.log").open("ab") as errors:
        process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        reader = threading.Thread(target=drain_errors, args=(process.stderr, errors))
        reader.start()
        try:
            for line in process.stdout:
                if duration and line.startswith("out_time_us="):
                    value = line.partition("=")[2].strip()
                    if value.isdigit():
                        emit(phase, processed=int(value), percent=min(99, round(int(value) / 1000000 / duration * 100, 1)))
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


def safe_sdr(video, compatibility=False):
    """Never silently flatten HDR or discard Dolby Vision metadata."""
    if video.get("color_transfer") in ("smpte2084", "arib-std-b67"):
        return False
    for data in video.get("side_data_list", []):
        if any(term in str(data.get("side_data_type", "")).lower()
               for term in ("dovi", "dolby", "mastering", "content light", "hdr")):
            return False
    if video.get("pix_fmt") in ("yuv420p", "yuvj420p", "nv12"):
        return True
    return (compatibility and video.get("color_transfer") in ("bt709", "gamma22", "gamma28", "smpte170m", "smpte240m")
            and video.get("pix_fmt") in ("yuv420p10le", "yuv422p10le", "yuv444p10le", "yuv422p", "yuv444p"))


def cleanup_tracks(info, plan):
    proposed = plan.get("streams")
    streams = info.get("streams", [])
    if not isinstance(proposed, list) or len(proposed) != len(streams):
        raise ValueError("Track preview inventory changed")
    kept = []
    for source, choice in zip(streams, proposed):
        expected = (source.get("index"), source.get("codec_type"), source.get("codec_name"),
                    source.get("tags", {}).get("language", ""), source.get("tags", {}).get("title", ""))
        actual = (choice.get("index"), choice.get("type"), choice.get("codec"),
                  choice.get("rawLanguage"), choice.get("title"))
        if expected != actual or not isinstance(choice.get("keep"), bool) or not isinstance(choice.get("rename"), bool):
            raise ValueError("Track preview changed; no cleanup performed")
        if not choice["keep"] and source["codec_type"] not in ("audio", "subtitle"):
            raise ValueError("Track cleanup cannot remove video, attachment or data streams")
        if not choice["keep"] and source["codec_type"] == "audio" and source.get("disposition", {}).get("original") == 1:
            raise ValueError("Track cleanup cannot remove original audio")
        if choice["rename"] and source["codec_type"] not in ("audio", "subtitle"):
            raise ValueError("Track cleanup cannot rename video, attachment or data streams")
        if choice["keep"]:
            kept.append(source)
    if any(stream["codec_type"] == "audio" for stream in streams) and not any(
            stream["codec_type"] == "audio" for stream in kept):
        raise ValueError("Track cleanup must retain at least one audio stream")
    return kept


def hdr_kind(video):
    if any("dv_profile" in item for item in video.get("side_data_list", [])):
        return "Dolby Vision"
    return {"smpte2084": "HDR10", "arib-std-b67": "HLG"}.get(video.get("color_transfer"))


def frame_metadata(file):
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-threads", "2", "-select_streams", "v:0",
         "-read_intervals", "%+#1", "-show_frames", "-of", "json", str(file)],
        capture_output=True, timeout=60, check=True,
    )
    if len(result.stdout) > 1024 * 1024:
        raise ValueError("HDR frame evidence exceeded its bound")
    frames = json.loads(result.stdout).get("frames", [])
    if not frames:
        raise ValueError("HDR frame evidence unavailable")
    return frames[0].get("side_data_list", [])


def static_hdr_metadata(metadata, allow_dolby=False):
    fields = ("red_x", "red_y", "green_x", "green_y", "blue_x", "blue_y",
              "white_point_x", "white_point_y", "max_luminance", "min_luminance")
    result = {}
    for item in metadata:
        if item.get("side_data_type") == "Mastering display metadata":
            result["mastering"] = tuple(Fraction(str(item[key])) for key in fields)
        elif item.get("side_data_type") == "Content light level metadata":
            values = tuple(item[key] for key in ("max_content", "max_average"))
            if any(type(value) is not int or not 0 <= value <= 65535 for value in values):
                raise ValueError("Invalid HDR content-light evidence")
            result["light"] = values
        elif allow_dolby and any(term in item.get("side_data_type", "").lower() for term in ("dolby", "dovi")):
            continue
        elif any(term in item.get("side_data_type", "").lower() for term in ("2094", "hdr", "dolby", "dovi", "ambient")):
            raise ValueError("Dynamic HDR requires the explicit HDR-to-SDR operation; never silently discard it")
    return result


def hdr_parameters(metadata):
    params = []
    if "mastering" in metadata:
        values = [value * (50000 if index < 8 else 10000)
                  for index, value in enumerate(metadata["mastering"])]
        if any(value.denominator != 1 or value < 0 for value in values):
            raise ValueError("HDR mastering evidence cannot be represented exactly")
        values = [int(value) for value in values]
        if any(value > 50000 for value in values[:8]) or not 0 <= values[9] < values[8] <= 100000000:
            raise ValueError("HDR mastering evidence is outside its supported range")
        r_x, r_y, g_x, g_y, b_x, b_y, w_x, w_y, maximum, minimum = values
        params.append(f"master-display=G({g_x},{g_y})B({b_x},{b_y})R({r_x},{r_y})WP({w_x},{w_y})L({maximum},{minimum})")
    if "light" in metadata:
        params.append("max-cll=" + ",".join(str(value) for value in metadata["light"]))
    return params


def verify_static_hdr(expected, allow_dolby=False):
    """A first-frame sample cannot exclude later dynamic or changing HDR metadata."""
    fields = ("side_data_type,red_x,red_y,green_x,green_y,blue_x,blue_y,"
              "white_point_x,white_point_y,max_luminance,min_luminance,max_content,max_average")
    emit("verifying-hdr")
    reported = time.monotonic()
    with (WORK / "diagnostic.log").open("ab") as errors:
        process = subprocess.Popen(
            ["ffprobe", "-v", "error", "-threads", "2", "-select_streams", "v:0", "-show_frames",
             "-show_entries", "frame=media_type:frame_side_data=" + fields, "-of", "xml", str(SOURCE)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        reader = threading.Thread(target=drain_errors, args=(process.stderr, errors))
        reader.start()
        try:
            count, frames = 0, None
            for event, node in ET.iterparse(process.stdout, events=("start", "end")):
                if event == "start" and node.tag == "frames":
                    frames = node
                if event != "end" or node.tag != "frame":
                    continue
                count += 1
                if time.monotonic() - reported >= 2:
                    emit("verifying-hdr", processed=count)
                    reported = time.monotonic()
                metadata = [dict(item.attrib) for item in node.findall("./side_data_list/side_data")]
                for item in metadata:
                    if item.get("side_data_type") == "Content light level metadata":
                        for key in ("max_content", "max_average"):
                            item[key] = int(item[key])
                actual = static_hdr_metadata(metadata, allow_dolby)
                if any(expected.get(key) != value for key, value in actual.items()):
                    raise ValueError("HDR metadata changes within the source; static HDR encoding would discard evidence")
                if frames is not None:
                    frames.clear()
            if process.wait(timeout=60) != 0 or count == 0:
                raise ValueError("Complete HDR frame evidence unavailable; private diagnostic retained")
            emit("verifying-hdr", processed=count)
        finally:
            process.stdout.close()
            if process.poll() is None:
                process.kill()
                process.wait(timeout=10)
            reader.join()
    return count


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
    elif operation == "compatibility":
        output = WORK / "output.mkv"
    else:
        raise ValueError("This profile preserves Matroska or MP4 containers only")
    hdr_operation = operation in ("hdr-transcode", "hdr-to-sdr")
    source_hdr = hdr_kind(video)
    if hdr_operation and gpu:
        raise ValueError("HDR processing requires the isolated CPU profile, not Frost's GPU")
    if operation == "hdr-transcode" and source_hdr == "Dolby Vision":
        return dolby_transcode(info)
    if hdr_operation and not source_hdr:
        raise ValueError("HDR processing requires verified HDR or Dolby Vision evidence")
    if operation == "hdr-to-sdr":
        if source_hdr == "Dolby Vision":
            record = next(item for item in video["side_data_list"] if "dv_profile" in item)
            if record["dv_profile"] not in (5, 7, 8):
                raise ValueError("HDR-to-SDR supports verified Dolby Vision profiles 5, 7 and 8 only")
            if not any(any(term in item.get("side_data_type", "").lower() for term in ("dolby", "dovi"))
                       for item in frame_metadata(SOURCE)):
                raise ValueError("Decoded Dolby Vision metadata unavailable; a profile tag alone is insufficient")
        elif (video.get("color_primaries") != "bt2020" or video.get("color_space") != "bt2020nc"
              or video.get("pix_fmt") != "yuv420p10le" or video.get("color_range") not in ("tv", "pc")):
            raise ValueError("HDR-to-SDR requires explicit BT.2020 10-bit color evidence")
    args = ["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-threads", "2", "-filter_threads", "1"]
    if operation == "hdr-to-sdr":
        args += ["-init_hw_device", "vulkan=media:0", "-filter_hw_device", "media"]
    args += ["-readrate", input_read_rate(), "-i", str(SOURCE),
            "-map", "0", "-map_metadata", "0", "-map_chapters", "0", "-c", "copy"]
    cleanup_plan = None
    hdr_metadata = None
    expected_streams = info["streams"]
    if operation == "remuxclean":
        cleanup_plan = json.loads((WORK / "track-plan.json").read_text(encoding="utf-8"))
        expected_streams = cleanup_tracks(info, cleanup_plan)
        for choice in cleanup_plan["streams"]:
            if not choice["keep"]:
                args += ["-map", f"-0:{choice['index']}"]
        for index, choice in enumerate(choice for choice in cleanup_plan["streams"] if choice["keep"]):
            if choice["rename"]:
                args += [f"-metadata:s:{index}", "title="]
    if operation in ("remux", "remuxclean"):
        args += ["-c", "copy"]
    else:
        if not hdr_operation and not safe_sdr(video, compatibility=operation == "compatibility" or not gpu):
            raise ValueError("Choose explicit HDR preservation or HDR-to-SDR; unknown dynamic range is never flattened")
        maximum_width, maximum_height = (1920, 1080) if gpu else (3840, 2160)
        if not (0 < video.get("width", 0) <= maximum_width and 0 < video.get("height", 0) <= maximum_height):
            raise ValueError("Encoding exceeds the qualified GPU 1080p / CPU 4K bounds")
        if hdr_operation or video.get("width", 0) > 1920 or video.get("height", 0) > 1080:
            rate = Fraction(video.get("avg_frame_rate") or video.get("r_frame_rate") or "0")
            if not 0 < rate <= 60:
                raise ValueError("4K/HDR encoding requires a measured frame rate of at most 60 fps")
        if gpu:
            args += ["-c:v", "h264_nvenc" if operation == "compatibility" else "hevc_nvenc",
                     "-preset", "p4", "-cq", "23", "-surfaces", "4", "-bf", "0",
                     "-rc-lookahead", "0", "-spatial-aq", "0", "-temporal-aq", "0",
                     "-multipass", "disabled", "-refs", "1"]
        else:
            args += ["-c:v", "libx264" if operation == "compatibility" else "libx265",
                     "-preset", "veryfast" if hdr_operation or video.get("width", 0) > 1920 else "medium", "-crf", "23"]
            if operation != "compatibility":
                params = ["pools=2", "frame-threads=1", "lookahead-threads=1", "rc-lookahead=8", "ref=2"]
                if operation == "hdr-transcode":
                    if source_hdr == "Dolby Vision":
                        raise ValueError("Use HDR-to-SDR or the DV7 bitstream conversion; Dolby Vision is not silently stripped")
                    if (video.get("color_primaries") != "bt2020" or video.get("color_space") != "bt2020nc"
                            or video.get("pix_fmt") != "yuv420p10le" or video.get("color_range") not in ("tv", "pc")):
                        raise ValueError("HDR preservation requires explicit BT.2020 10-bit color evidence")
                    hdr_metadata = static_hdr_metadata(frame_metadata(SOURCE))
                    verify_static_hdr(hdr_metadata)
                    params += ["colorprim=bt2020", "transfer=" + video["color_transfer"], "colormatrix=bt2020nc",
                               "range=" + ("full" if video["color_range"] == "pc" else "limited")]
                    params += hdr_parameters(hdr_metadata)
                    args += ["-pix_fmt", "yuv420p10le", "-color_primaries", "bt2020",
                             "-color_trc", video["color_transfer"], "-colorspace", "bt2020nc",
                             "-color_range", video["color_range"]]
                args += ["-x265-params", ":".join(params)]
        if operation == "hdr-to-sdr":
            # Lavapipe planar readback corrupts chroma; read packed RGB and convert explicitly on CPU.
            args += ["-vf", "format=yuv420p10le,hwupload,libplacebo=apply_dolbyvision=true:"
                     "color_primaries=bt709:color_trc=bt709:colorspace=gbr:range=full:"
                     "format=rgba:tonemapping=bt.2390,hwdownload,format=rgba,"
                     "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,"
                     + ",".join("sidedata=mode=delete:type=" + kind for kind in (
                         "MASTERING_DISPLAY_METADATA", "CONTENT_LIGHT_LEVEL", "DYNAMIC_HDR_PLUS",
                         "DOVI_RPU_BUFFER", "DOVI_METADATA", "DYNAMIC_HDR_VIVID", "AMBIENT_VIEWING_ENVIRONMENT")),
                     "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709",
                     "-colorspace", "bt709", "-color_range", "tv"]
        if operation == "compatibility":
            args += ["-pix_fmt", "yuv420p", "-profile:v", "high"]
        if not hdr_operation:
            for key, option in (("color_primaries", "-color_primaries"), ("color_transfer", "-color_trc"),
                                ("color_space", "-colorspace"), ("color_range", "-color_range")):
                if video.get(key) and video[key] not in ("unknown", "unspecified"):
                    args += [option, video[key]]
        args += ["-threads:v", "2", "-c:a", "copy", "-c:s", "copy"]
    args += ["-progress", "pipe:1", "-nostats", "-n", str(output)]
    run(args, "remuxing" if operation in ("remux", "remuxclean") else "encoding", duration_of(info))
    result = probe(output)
    if abs(duration_of(result) - duration_of(info)) > 2:
        raise ValueError("Output duration differs from source; output not ready for acceptance")
    source_streams = [stream.get("codec_type") for stream in expected_streams]
    output_streams = [stream.get("codec_type") for stream in result["streams"]]
    if source_streams != output_streams:
        raise ValueError("Output stream inventory changed; output not ready for acceptance")
    final_video = next(stream for stream in result["streams"] if stream.get("codec_type") == "video")
    if operation not in ("remux", "remuxclean"):
        if (final_video.get("width"), final_video.get("height")) != (video.get("width"), video.get("height")):
            raise ValueError("Encoding changed the source dimensions")
        if not hdr_operation:
            for key in ("color_primaries", "color_transfer", "color_space", "color_range"):
                if video.get(key) and video[key] not in ("unknown", "unspecified") and final_video.get(key) != video[key]:
                    raise ValueError("Encoding changed explicit SDR color evidence")
    if hdr_metadata is not None:
        for key in ("pix_fmt", "color_transfer", "color_primaries", "color_space", "color_range"):
            if final_video.get(key) != video.get(key):
                raise ValueError("Output changed HDR color evidence")
        if static_hdr_metadata(frame_metadata(output)) != hdr_metadata:
            raise ValueError("Output changed HDR mastering or content-light evidence")
        if hdr_kind(final_video) != source_hdr:
            raise ValueError("Output dynamic range differs from the selected HDR preservation")
    if operation == "hdr-to-sdr":
        if hdr_kind(final_video) or final_video.get("pix_fmt") != "yuv420p":
            raise ValueError("Tone-mapped output did not become SDR")
        if any(final_video.get(key) != "bt709" for key in ("color_transfer", "color_primaries", "color_space")):
            raise ValueError("Tone-mapped output is not explicitly BT.709")
        if static_hdr_metadata(frame_metadata(output)):
            raise ValueError("Tone-mapped output retained incompatible HDR metadata")
    if operation in ("remux", "remuxclean"):
        final_video = next(stream for stream in result["streams"] if stream.get("codec_type") == "video")
        for key in ("codec_name", "width", "height", "pix_fmt", "color_transfer", "color_primaries", "color_space"):
            if final_video.get(key) != video.get(key):
                raise ValueError("Remux changed video/HDR evidence; output refused")
        dovi = lambda stream: [{key: value for key, value in item.items() if key != "side_data_type"}
                               for item in stream.get("side_data_list", []) if "dv_profile" in item]
        if dovi(video) != dovi(final_video):
            raise ValueError("Remux changed Dolby Vision configuration; output refused")
        for source, final in zip(expected_streams, result["streams"]):
            if source.get("codec_name") != final.get("codec_name"):
                raise ValueError("Remux changed a copied stream codec")
        if cleanup_plan:
            choices = [choice for choice in cleanup_plan["streams"] if choice["keep"]]
            for choice, final in zip(choices, result["streams"]):
                final_tags = final.get("tags", {})
                if choice["rawLanguage"] != final_tags.get("language", ""):
                    raise ValueError("Cleanup changed a retained stream language")
                if final_tags.get("title", "") != ("" if choice["rename"] else choice["title"]):
                    raise ValueError("Cleanup changed an unplanned stream name")
    return output, {"durationSeconds": duration_of(result),
                    **({"sourceDynamicRange": source_hdr, "outputDynamicRange": "SDR" if operation == "hdr-to-sdr" else source_hdr,
                        "colorTreatment": "CPU tone-mapped BT.709 SDR; HDR/Dolby Vision metadata and enhancement layers are not retained"
                        if operation == "hdr-to-sdr" else "BT.2020 10-bit HDR and static mastering metadata preserved"} if hdr_operation else {}),
                    **({"trackPlanSha256": cleanup_plan["sha256"],
                        "droppedTracks": len(cleanup_plan["drop"]), "renamedTracks": len(cleanup_plan["rename"])} if cleanup_plan else {}),
                    "codec": next(stream["codec_name"] for stream in result["streams"]
                                  if stream.get("codec_type") == "video")}


def nal_units(file):
    pending = b""
    marker = re.compile(b"\x00\x00(?:\x00)?\x01")
    processed, reported = _progress["marks"].get("verifying-bitstream", 0), time.monotonic()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(512 * 1024), b""):
            pending += chunk
            processed += len(chunk)
            if time.monotonic() - reported >= 2:
                emit("verifying-bitstream", processed=processed)
                reported = time.monotonic()
            parts = marker.split(pending)
            yield from parts[1:-1]
            if len(parts) > 1:
                pending = b"\x00\x00\x00\x01" + parts[-1]
            if len(pending) > 32 * 1024 * 1024:
                raise ValueError("Video NAL exceeds the bounded metadata-remux profile")
    parts = marker.split(pending)
    if len(parts) > 1:
        yield parts[-1]
    emit("verifying-bitstream", processed=processed)


def vcl_signature(file):
    digest_value = hashlib.sha256()
    base_count = enhancement_count = 0
    for nal in nal_units(file):
        if len(nal) < 2:
            continue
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

    if not base_count:
        raise ValueError("No coded base-layer video was measured")
    return digest_value.hexdigest(), base_count, enhancement_count


def dolby_container(info, profiles):
    videos = [item for item in info["streams"] if item.get("codec_type") == "video"]
    if len(videos) != 1 or videos[0].get("codec_name") != "hevc":
        raise ValueError("Dolby processing requires one HEVC video track")
    source_record = next((item for item in videos[0].get("side_data_list", [])
                          if "dv_profile" in item), {})
    if source_record.get("dv_profile") not in profiles:
        raise ValueError("Unsupported Dolby Vision profile for this operation")
    identified = subprocess.run(["mkvmerge", "-J", str(SOURCE)], capture_output=True, check=True, timeout=60)
    if len(identified.stdout) > 1024 * 1024:
        raise ValueError("Container identification exceeds its bound")
    container = json.loads(identified.stdout)
    if container.get("container", {}).get("type") != "Matroska":
        raise ValueError("The qualified Dolby Vision remux profile requires Matroska input")
    tracks = [item for item in container["tracks"] if item["type"] == "video"]
    if len(tracks) != 1:
        raise ValueError("Container video identity is ambiguous")
    return videos[0], source_record, tracks[0]


def timestamp_count(file):
    count, previous = 0, -1
    with file.open(encoding="utf-8") as stream:
        for line in stream:
            if line.startswith("#"):
                continue
            value = float(line.strip())
            if not 0 <= value <= 24 * 3600 * 1000 or value < previous:
                raise ValueError("Invalid source frame timestamps")
            count += 1
            previous = value
            if count > 24 * 3600 * 60:
                raise ValueError("Frame inventory exceeds the qualified bound")
    if not count:
        raise ValueError("No source frame timestamps")
    return count


def verify_timestamps(source, output, frames):
    with source.open(encoding="utf-8") as before, output.open(encoding="utf-8") as after:
        values = lambda stream: (float(line.strip()) for line in stream if not line.startswith("#"))
        for index, (left, right) in enumerate(zip_longest(values(before), values(after))):
            # The optional final duration boundary may round by one Matroska millisecond.
            if left is None or right is None or (left != right if index < frames else abs(left - right) > 1):
                raise ValueError("Dolby encoding changed frame alignment")


def dolby_transcode(info):
    video, record, track = dolby_container(info, (5, 8))
    if (record.get("rpu_present_flag") != 1 or record.get("bl_present_flag") != 1
            or record.get("el_present_flag") != 0
            or (record["dv_profile"], record.get("dv_bl_signal_compatibility_id")) not in ((5, 0), (8, 1))):
        raise ValueError("Dolby encoding supports single-layer profiles 5 and 8.1 only; enhancement layers are never silently dropped")
    if (video.get("pix_fmt") != "yuv420p10le"
            or not 0 < video.get("width", 0) <= 3840 or not 0 < video.get("height", 0) <= 2160
            or not 0 < Fraction(video.get("avg_frame_rate") or "0") <= 60
            or video.get("field_order") not in (None, "unknown", "progressive")):
        raise ValueError("Dolby encoding requires measured 10-bit 4K/60-or-lower video")
    metadata = frame_metadata(SOURCE)
    if not any(any(term in item.get("side_data_type", "").lower() for term in ("dolby", "dovi")) for item in metadata):
        raise ValueError("Decoded Dolby Vision metadata unavailable; a profile tag alone is insufficient")
    static = static_hdr_metadata(metadata, allow_dolby=True)
    frames = verify_static_hdr(static, allow_dolby=True)
    timestamps, final_timestamps = WORK / "timestamps.txt", WORK / "output-timestamps.txt"
    rpu, final_rpu = WORK / "source-rpu.bin", WORK / "output-rpu.bin"
    raw, injected, output = WORK / "encoded.hevc", WORK / "dolby.hevc", WORK / "output.mkv"
    run(["mkvextract", str(SOURCE), "timestamps_v2", f"{track['id']}:{timestamps}"], "preserving-timestamps")
    # mkvextract may append the end timestamp; decoded frames, not line count, are authoritative.
    timestamp_entries = timestamp_count(timestamps)
    if timestamp_entries not in (frames, frames + 1):
        raise ValueError("Frame timestamps do not match complete decoded video")
    run(["dovi_tool", "-m", "0", "extract-rpu", str(SOURCE), "-o", str(rpu)], "extracting-dolby-vision")
    units = 0
    for nal in nal_units(rpu):
        if not nal or nal[0] != 0x19:
            raise ValueError("Invalid extracted Dolby RPU framing")
        units += 1
    if units != frames:
        raise ValueError("Dolby metadata does not match the complete frame inventory")
    params = ["pools=2", "frame-threads=1", "lookahead-threads=1", "rc-lookahead=8", "ref=2"]
    params += hdr_parameters(static)
    args = ["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-threads", "2", "-filter_threads", "1",
            "-readrate", input_read_rate(), "-i", str(SOURCE), "-map", "0:v:0", "-c:v", "libx265",
            "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p10le", "-dolbyvision", "0",
            "-x265-params", ":".join(params), "-fps_mode:v", "passthrough", "-threads:v", "2"]
    for key, option in (("color_primaries", "-color_primaries"), ("color_transfer", "-color_trc"),
                        ("color_space", "-colorspace"), ("color_range", "-color_range")):
        if video.get(key) and video[key] not in ("unknown", "unspecified"):
            args += [option, video[key]]
    run(args + ["-progress", "pipe:1", "-nostats", "-f", "hevc", "-n", str(raw)], "encoding", duration_of(info))
    run(["dovi_tool", "inject-rpu", "-i", str(raw), "--rpu-in", str(rpu), "-o", str(injected)],
        "preserving-dolby-metadata")
    properties = track.get("properties", {})
    remux = ["mkvmerge", "-o", str(output), "--timestamps", f"0:{timestamps}",
             "--language", "0:" + properties.get("language_ietf", properties.get("language", "und")),
             "--track-name", "0:" + properties.get("track_name", "")]
    for key, option in (("default_track", "--default-track-flag"), ("forced_track", "--forced-display-flag"),
                        ("enabled_track", "--track-enabled-flag")):
        if key in properties:
            remux += [option, "0:" + ("1" if properties[key] else "0")]
    run(remux + [str(injected), "--no-video", str(SOURCE)], "remuxing-dolby-vision")
    run(["dovi_tool", "-m", "0", "extract-rpu", str(output), "-o", str(final_rpu)], "validating-dolby-metadata")
    if digest(rpu, "hashing-source-rpu") != digest(final_rpu, "hashing-output-rpu"):
        raise ValueError("Dolby metadata changed; output refused")
    final = probe(output)
    final_video = next(item for item in final["streams"] if item.get("codec_type") == "video")
    final_record = next((item for item in final_video.get("side_data_list", []) if "dv_profile" in item), {})
    for key in ("dv_profile", "dv_bl_signal_compatibility_id", "rpu_present_flag", "bl_present_flag", "el_present_flag"):
        if final_record.get(key) != record.get(key):
            raise ValueError("Dolby profile or layer evidence changed")
    for key in ("width", "height", "pix_fmt", "sample_aspect_ratio", "color_transfer", "color_primaries", "color_space", "color_range"):
        if final_video.get(key) != video.get(key):
            raise ValueError("Dolby encoding changed dimensions or color evidence")
    if static_hdr_metadata(frame_metadata(output), allow_dolby=True) != static:
        raise ValueError("Dolby encoding changed static HDR evidence")
    if abs(duration_of(final) - duration_of(info)) > 0.1:
        raise ValueError("Dolby encoding changed duration")
    if sorted((item["codec_type"], item.get("codec_name")) for item in info["streams"] if item["codec_type"] != "video") != sorted(
            (item["codec_type"], item.get("codec_name")) for item in final["streams"] if item["codec_type"] != "video"):
        raise ValueError("Dolby encoding changed non-video track inventory")
    # mkvmerge writes the replacement video first, independently of its source track ID.
    run(["mkvextract", str(output), "timestamps_v2", f"0:{final_timestamps}"], "validating-timestamps")
    if timestamp_count(final_timestamps) != timestamp_entries:
        raise ValueError("Dolby encoding changed frame alignment")
    verify_timestamps(timestamps, final_timestamps, frames)
    return output, {"codec": "hevc", "sourceProfile": record["dv_profile"],
                    "outputProfile": record["dv_profile"], "rpuSha256": digest(rpu),
                    "metadataPreserved": True, "frames": frames, "durationSeconds": duration_of(final),
                    "colorTreatment": "Lossy CPU HEVC; original single-layer Dolby Vision RPU, color and frame timing preserved"}


def dv7_to_p8(info):
    _video, _record, track = dolby_container(info, (7,))
    timestamps = WORK / "timestamps.txt"
    raw = WORK / "dv7.hevc"
    converted = WORK / "dv81.hevc"
    output = WORK / "output.mkv"
    run(["mkvextract", str(SOURCE), "timestamps_v2", f"{track['id']}:{timestamps}"],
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
    language = track.get("properties", {}).get("language", "und")
    name = track.get("properties", {}).get("track_name", "")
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


def translation_pairs(source_language, target_language):
    def installed(pair):
        return all((MODELS / pair / name).is_file() for name in ("model.bin", "sentencepiece.model"))
    direct = f"{source_language}-{target_language}"
    if installed(direct):
        return [direct]
    pivot = [f"{source_language}-en", f"en-{target_language}"]
    if source_language != "en" and target_language != "en" and all(installed(pair) for pair in pivot):
        return pivot
    raise ValueError("This translation pair is not installed; no Frost fallback")


def translate(cues, source_language, target_language):
    pairs = translation_pairs(source_language, target_language)
    model = MODELS / f"{source_language}-{target_language}"
    if len(pairs) == 2:
        return translate(translate(cues, source_language, "en"), "en", target_language)
    import ctranslate2
    import sentencepiece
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
    allowed = {"extract", "transcribe", "clean", "translate", "sync"}
    stages = set(json.loads(os.environ.get("MEDIA_SUBTITLE_STAGES", json.dumps(sorted(allowed)))))
    if not stages or not stages.issubset(allowed):
        raise ValueError("Unsupported subtitle pipeline stages")
    requested_source = os.environ.get("MEDIA_SUBTITLE_SOURCE_LANGUAGE", "")
    if requested_source and not re.fullmatch("[a-z]{2}", requested_source):
        raise ValueError("Unsupported source language")
    enabled = lambda stage: stage in stages if operation == "subtitle-pipeline" else operation == stage
    source_language = target
    if operation != "transcribe" and Path("/input/subtitle.srt").is_file():
        initial.write_bytes(Path("/input/subtitle.srt").read_bytes())
        source_language = requested_source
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
        priority = [requested_source] if requested_source else [target, "en"] + [
            language for language, _stream in candidates if language not in (target, "en")]
        selected = next(((language, stream) for preferred in priority for language, stream in candidates
                         if language == preferred and re.fullmatch("[a-z]{2}", language or "")), None)
        if operation == "transcribe":
            selected = None
        if selected:
            if operation == "subtitle-pipeline" and not enabled("extract"):
                raise ValueError("An embedded subtitle needs the selected extract stage")
            if operation not in ("subtitle-pipeline", "extract"):
                raise ValueError("Extract embedded text first; this tool does not silently run another stage")
            source_language, stream = selected
            run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-i", str(SOURCE),
                 "-map", f"0:{stream['index']}", "-c:s", "srt", "-n", str(initial)], "extracting")
        elif not enabled("transcribe"):
            raise ValueError("No supported full text subtitle source; transcription was not selected")
        else:
            if target != "en":
                if not enabled("translate"):
                    raise ValueError("Source and output languages differ; select translation before transcription")
                translation_pairs("en", target)
            from faster_whisper import WhisperModel
            model_path = MODELS / "whisper"
            if not (model_path / "model.bin").is_file():
                raise ValueError("CPU transcription model is not installed; no Frost fallback")
            audio = WORK / "audio.wav"
            audio_tracks = [stream for stream in info["streams"] if stream.get("codec_type") == "audio"]
            audio_source = requested_source or "en"
            selected_audio = next((stream for stream in audio_tracks
                                   if stream.get("tags", {}).get("language") in (audio_source, {"en": "eng", "nl": "nld"}.get(audio_source))), None)
            if requested_source and not selected_audio:
                raise ValueError("Requested audio language is not verified in the file")
            selected_audio = selected_audio or next(iter(audio_tracks), None)
            if selected_audio is None:
                raise ValueError("No audio source is available")
            run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "warning", "-threads", "2",
                 "-i", str(SOURCE), "-map", f"0:{selected_audio['index']}", "-ac", "1", "-ar", "16000",
                 "-n", str(audio)], "extracting-audio")
            emit("transcribing")
            model = WhisperModel(str(model_path), device="cpu", compute_type="int8",
                                 cpu_threads=2, num_workers=1, local_files_only=True)
            segments, _details = model.transcribe(str(audio), task="translate", beam_size=3,
                                                 vad_filter=True, word_timestamps=True)
            source_language = "en"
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
    if enabled("clean"):
        emit("cleaning-hi")
        cues = clean_hi(cues)
        if not cues:
            raise ValueError("Cleanup removed all cues; no output accepted")
    if source_language != target:
        if not enabled("translate"):
            raise ValueError("Source and output languages differ; select translation or the matching source/output language")
        emit("translating")
        cues = translate(cues, source_language, target)
    prepared = WORK / "prepared.srt"
    prepared.write_text(srt.compose(cues, reindex=True), encoding="utf-8")
    output = WORK / "output.srt"
    if enabled("sync"):
        run(["ffsubsync", str(SOURCE), "-i", str(prepared), "-o", str(output)], "synchronizing")
    else:
        output.write_bytes(prepared.read_bytes())
    final = read_subtitles(output)
    if final[-1].end.total_seconds() > duration_of(info) + 60:
        raise ValueError("Subtitle timing extends beyond the source; manual inspection required")
    return output, {"cues": len(final), "language": target,
                    "stages": sorted(stages) if operation == "subtitle-pipeline" else [operation],
                    "synchronization": "algorithm-completed" if enabled("sync") else "unverified"}


def main():
    if len(sys.argv) != 4 or sys.argv[1] not in (
            "transcode", "compatibility", "hdr-transcode", "hdr-to-sdr", "remux", "remuxclean", "dv7-to-p8", "subtitle-pipeline", "extract", "transcribe", "clean", "translate", "sync"):
        raise ValueError("Unsupported processing request")
    operation, target, gpu_mode = sys.argv[1:]
    if not re.fullmatch("[a-z]{2}", target) or gpu_mode not in ("cpu", "nvenc-1080-sdr"):
        raise ValueError("Invalid language or admitted processing profile")
    with progress_watchdog():
        process_request(operation, target, gpu_mode)


def process_request(operation, target, gpu_mode):
    started = time.monotonic()
    emit("hashing-source")
    original_sha = digest(SOURCE, "hashing-source")
    info = probe(SOURCE)
    duration_of(info)
    if operation == "dv7-to-p8":
        output, metrics = dv7_to_p8(info)
    elif operation in ("transcode", "compatibility", "hdr-transcode", "hdr-to-sdr", "remux", "remuxclean"):
        output, metrics = encode(operation, info, gpu_mode == "nvenc-1080-sdr")
    else:
        output, metrics = subtitles(operation, info, target)
    emit("validating-output")
    if digest(SOURCE, "validating-source") != original_sha:
        raise ValueError("Original changed during processing; acceptance refused")
    result = {"sourceSha256": original_sha, "outputSha256": digest(output, "hashing-output"),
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
