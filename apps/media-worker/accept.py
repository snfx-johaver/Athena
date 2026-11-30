"""Commit one reviewed output without overwriting an unpreserved concurrent writer."""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

CHUNK_BYTES = 1024 * 1024
IO_WINDOW_BYTES = 16 * CHUNK_BYTES


def stamp(info, directory=False):
    values = {"dev": info.st_dev, "ino": info.st_ino, "mode": info.st_mode,
              "uid": info.st_uid, "gid": info.st_gid}
    if not directory:
        values.update(size=info.st_size, mtimeNs=info.st_mtime_ns, ctimeNs=info.st_ctime_ns,
                      nlink=info.st_nlink)
    return {key: str(value) for key, value in values.items()}


def release_pages(descriptor, offset, length):
    os.posix_fadvise(descriptor, offset, length, os.POSIX_FADV_DONTNEED)


def checksum(directory, name):
    descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Acceptance requires regular files")
        result = hashlib.sha256()
        offset, pending = 0, 0
        with os.fdopen(os.dup(descriptor), "rb", buffering=0) as stream:
            for chunk in iter(lambda: stream.read(CHUNK_BYTES), b""):
                result.update(chunk)
                pending += len(chunk)
                if pending >= IO_WINDOW_BYTES:
                    release_pages(descriptor, offset, pending)
                    offset += pending
                    pending = 0
            if pending:
                release_pages(descriptor, offset, pending)
        if stamp(info) != stamp(os.fstat(descriptor)):
            raise ValueError("File changed during checksum")
        return result.hexdigest(), info
    finally:
        os.close(descriptor)


def open_directory(directory):
    if not Path(directory).is_absolute() or str(Path(directory)) != directory:
        raise ValueError("Invalid acceptance directory")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    descriptor = os.open("/", flags)
    try:
        for component in Path(directory).parts[1:]:
            child = os.open(component, flags, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        return descriptor
    except Exception:
        os.close(descriptor)
        raise


def stage_output(directory, file):
    descriptor = os.open(file, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise ValueError("Reviewed output must be a regular file")
        destination = os.open("output", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                              0o600, dir_fd=directory)
        offset, pending = 0, 0
        with os.fdopen(destination, "wb") as target, os.fdopen(os.dup(descriptor), "rb", buffering=0) as source:
            for chunk in iter(lambda: source.read(CHUNK_BYTES), b""):
                target.write(chunk)
                pending += len(chunk)
                if pending >= IO_WINDOW_BYTES:
                    target.flush()
                    os.fsync(target.fileno())
                    release_pages(target.fileno(), offset, pending)
                    release_pages(descriptor, offset, pending)
                    offset += pending
                    pending = 0
            target.flush()
            os.fsync(target.fileno())
            if pending:
                release_pages(target.fileno(), offset, pending)
                release_pages(descriptor, offset, pending)
    finally:
        os.close(descriptor)


def verify_directory(directory, descriptor):
    current = open_directory(directory)
    try:
        expected, actual = os.fstat(descriptor), os.fstat(current)
        if (expected.st_dev, expected.st_ino) != (actual.st_dev, actual.st_ino):
            raise ValueError("Acceptance directory changed")
    finally:
        os.close(current)


def commit(value):
    directory = value["directory"]
    names = [value[key] for key in ("source", "target", "backup")]
    if str(Path(directory).resolve()) != directory or any(
            not name or Path(name).name != name or name in (".", "..") for name in names):
        raise ValueError("Acceptance path identity changed")
    parent = open_directory(directory)
    backup = None
    moved = False
    try:
        original, original_info = checksum(parent, value["source"])
        if original != value["sourceSha256"]:
            raise ValueError("Original changed before acceptance")
        try:
            actual, target_info = checksum(parent, value["target"])
        except FileNotFoundError:
            actual, target_info = None, None
        if actual != value["targetSha256"]:
            raise ValueError("Destination changed before acceptance")
        os.mkdir(value["backup"], mode=0o700, dir_fd=parent)
        backup = os.open(value["backup"], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        stage_output(backup, value["output"])
        output, output_info = checksum(backup, "output")
        if output != value["outputSha256"]:
            raise ValueError("Staged output changed before acceptance")
        desired = target_info or original_info
        descriptor = os.open("output", os.O_RDONLY | os.O_NOFOLLOW, dir_fd=backup)
        try:
            os.fchmod(descriptor, stat.S_IMODE(desired.st_mode))
            if (output_info.st_uid, output_info.st_gid) != (desired.st_uid, desired.st_gid):
                os.fchown(descriptor, desired.st_uid, desired.st_gid)
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        verify_directory(directory, parent)
        if checksum(parent, value["source"])[0] != value["sourceSha256"]:
            raise ValueError("Original changed during acceptance")
        if target_info:
            # rename preserves whichever file is actually at this name, even if a writer raced.
            os.rename(value["target"], "original", src_dir_fd=parent, dst_dir_fd=backup)
            moved = True
            original_hash, original_info = checksum(backup, "original")
            if original_hash != value["targetSha256"]:
                raise ValueError("Destination changed during acceptance")
        verify_directory(directory, parent)
        # link is exclusive: a new concurrent destination is never overwritten.
        os.link("output", value["target"], src_dir_fd=backup, dst_dir_fd=parent, follow_symlinks=False)
        os.unlink("output", dir_fd=backup)
        os.fsync(backup)
        os.fsync(parent)
        installed_hash, installed_info = checksum(parent, value["target"])
        if installed_hash != value["outputSha256"]:
            raise ValueError("Installed output changed during acceptance")
        verified = None
        if target_info:
            if stamp(os.stat("original", dir_fd=backup, follow_symlinks=False)) != stamp(original_info):
                raise ValueError("Original backup changed during acceptance")
            verified = {"parent": stamp(os.fstat(parent), True), "backup": stamp(os.fstat(backup), True),
                        "original": stamp(original_info), "target": stamp(installed_info)}
        return {"applied": True, "backup": value["backup"] if target_info else None,
                "verifiedStamps": verified}
    except Exception:
        if moved:
            try:
                os.link("original", value["target"], src_dir_fd=backup, dst_dir_fd=parent,
                        follow_symlinks=False)
            except FileExistsError:
                pass  # Both competing files remain; never overwrite the new writer.
        raise
    finally:
        if backup is not None:
            os.close(backup)
        os.close(parent)


if __name__ == "__main__":
    print(json.dumps(commit(json.loads(sys.argv[1]))))
