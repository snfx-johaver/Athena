"""Explicit, CPU-only provisioning of pinned offline subtitle model files."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import tempfile
import time
import urllib.request
import zipfile

WHISPER_REVISION = "536b0662742c02347bc0e980a01041f333bce120"
WHISPER_FILES = {
    "config.json": (2370, "git", "e5047537059bd8f182d9ca64c470201585015187"),
    "model.bin": (483546902, "sha256", "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671"),
    "tokenizer.json": (2203239, "git", "7818adb6de9fa3064d3ff81226fdd675be1f6344"),
    "vocabulary.txt": (459861, "git", "c9074644d9d1205686f16d411564729461324b75"),
    "README.md": (1998, "git", "16511f6106ead2fbc3a1480957a217c2661a5a98"),
}
TRANSLATION_URL = "https://argos-net.com/v1/translate-en_nl-1_8.argosmodel"
TRANSLATION_BYTES = 71504559
TRANSLATION_SHA256 = "91406f040619fb519e16af9c304709e9f3195297e626eec6924d62c7c981a33b"
TRANSLATION_FILES = (
    "model/model.bin", "model/config.json", "model/shared_vocabulary.json",
    "sentencepiece.model", "metadata.json", "README.md",
)


def expired(_signal, _frame):
    raise TimeoutError("CPU model provisioning exceeded its fifteen-minute deadline")


def publish(source, destination):
    libc = ctypes.CDLL(None, use_errno=True)
    rename = libc.renameat2
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(-100, os.fsencode(source), -100, os.fsencode(destination), 1) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def fingerprint(file, kind="sha256"):
    result = hashlib.sha1() if kind == "git" else hashlib.sha256()
    if kind == "git":
        result.update(f"blob {file.stat().st_size}\0".encode("ascii"))
    with file.open("rb") as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(data)
    return result.hexdigest()


def verify(file, size, kind, expected):
    if file.stat().st_size != size or fingerprint(file, kind) != expected:
        raise ValueError(f"Model integrity check failed: {file.name}")


def download(url, file, size, kind, expected):
    started = time.monotonic()
    count = 0
    with urllib.request.urlopen(url, timeout=30) as response, file.open("xb") as output:
        if response.status != 200 or not response.url.startswith("https://"):
            raise ValueError("Model download did not return authenticated HTTPS content")
        for data in iter(lambda: response.read(1024 * 1024), b""):
            count += len(data)
            if count > size or time.monotonic() - started > 600:
                raise ValueError("Model download exceeded its byte/time bound")
            output.write(data)
            time.sleep(max(0, count / (8 * 1024 * 1024) - (time.monotonic() - started)))
    verify(file, size, kind, expected)


def translation(archive, destination):
    verify(archive, TRANSLATION_BYTES, "sha256", TRANSLATION_SHA256)
    with zipfile.ZipFile(archive) as package:
        entries = package.infolist()
        names = [entry.filename for entry in entries]
        if len(names) != len(set(names)):
            raise ValueError("Duplicate translation package members")
        metadata = json.loads(package.read("translate-en_nl-1_8/metadata.json"))
        if metadata.get("from_code") != "en" or metadata.get("to_code") != "nl":
            raise ValueError("Translation package language evidence does not match")
        destination.mkdir()
        for relative in TRANSLATION_FILES:
            member = package.getinfo("translate-en_nl-1_8/" + relative)
            if not 0 < member.file_size <= 1024 * 1024 * 1024:
                raise ValueError("Translation model member exceeds its bound")
            target = destination / Path(relative).name
            with package.open(member) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output, length=1024 * 1024)


def main():
    signal.signal(signal.SIGALRM, expired)
    signal.alarm(900)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=["nl"])
    parser.add_argument("--destination", required=True, type=Path)
    parser.add_argument("--translation-archive", type=Path)
    args = parser.parse_args()
    destination = args.destination.absolute()
    if destination.exists() or destination.is_symlink() or destination.parent.resolve() != destination.parent:
        raise ValueError("Destination must be new, below an existing canonical model directory")
    temporary = Path(tempfile.mkdtemp(prefix=".media-models-", dir=destination.parent))
    try:
        whisper = temporary / "whisper"
        whisper.mkdir()
        for name, (size, kind, expected) in WHISPER_FILES.items():
            download(f"https://huggingface.co/Systran/faster-whisper-small/resolve/{WHISPER_REVISION}/{name}",
                     whisper / name, size, kind, expected)
        archive = args.translation_archive
        if archive is None:
            archive = temporary / "translation.argosmodel"
            download(TRANSLATION_URL, archive, TRANSLATION_BYTES, "sha256", TRANSLATION_SHA256)
        translation(archive, temporary / "en-nl")
        if args.translation_archive is None:
            archive.unlink()
        files = {str(file.relative_to(temporary)): fingerprint(file)
                 for file in temporary.rglob("*") if file.is_file()}
        (temporary / "manifest.json").write_text(json.dumps({
            "whisper": {"repository": "Systran/faster-whisper-small", "revision": WHISPER_REVISION},
            "translation": {"pair": "en-nl", "url": TRANSLATION_URL, "sha256": TRANSLATION_SHA256},
            "files": files,
        }, indent=2), encoding="utf-8")
        publish(temporary, destination)
    except BaseException:
        shutil.rmtree(temporary)
        raise
    print("Pinned CPU subtitle models provisioned and hash-verified; no model loaded.")


if __name__ == "__main__":
    main()
