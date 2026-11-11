"""Commit one reviewed output without overwriting an unpreserved concurrent writer."""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys


def checksum(directory, name):
    descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Acceptance requires regular files")
        result = hashlib.sha256()
        with os.fdopen(os.dup(descriptor), "rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                result.update(chunk)
        return result.hexdigest(), info
    finally:
        os.close(descriptor)


def commit(value):
    directory = value["directory"]
    names = [value[key] for key in ("source", "target", "temporary", "backup")]
    if str(Path(directory).resolve()) != directory or any(
            not name or Path(name).name != name or name in (".", "..") for name in names):
        raise ValueError("Acceptance path identity changed")
    parent = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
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
        os.rename(value["temporary"], "output", src_dir_fd=parent, dst_dir_fd=backup)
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
        if checksum(parent, value["source"])[0] != value["sourceSha256"]:
            raise ValueError("Original changed during acceptance")
        if target_info:
            # rename preserves whichever file is actually at this name, even if a writer raced.
            os.rename(value["target"], "original", src_dir_fd=parent, dst_dir_fd=backup)
            moved = True
            if checksum(backup, "original")[0] != value["targetSha256"]:
                raise ValueError("Destination changed during acceptance")
        # link is exclusive: a new concurrent destination is never overwritten.
        os.link("output", value["target"], src_dir_fd=backup, dst_dir_fd=parent, follow_symlinks=False)
        os.unlink("output", dir_fd=backup)
        os.fsync(parent)
        return {"applied": True, "backup": value["backup"] if target_info else None}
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
