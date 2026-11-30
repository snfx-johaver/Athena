"""Purge only one verified acceptance-owned original, never current or held output."""
import ctypes
import errno
import json
import os
import stat
import sys

from accept import checksum, open_directory, stamp, verify_directory


def rename_exclusive(directory, source, target):
    libc = ctypes.CDLL(None, use_errno=True)
    rename = getattr(libc, "renameat2", None)
    if rename is None:
        raise OSError(errno.ENOSYS, "Exclusive backup quarantine is unavailable")
    if rename(directory, os.fsencode(source), directory, os.fsencode(target), 1):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def checked(directory, name, expected_hash, expected_stamp):
    digest, info = checksum(directory, name)
    current = os.stat(name, dir_fd=directory, follow_symlinks=False)
    if not stat.S_ISREG(current.st_mode) or stamp(info) != stamp(current) or digest != expected_hash:
        raise ValueError("Backup or current target checksum changed")
    if expected_stamp is not None and stamp(current) != expected_stamp:
        raise ValueError("Backup or current target identity changed")
    return current


def identity(directory, name, expected):
    current = os.stat(name, dir_fd=directory, follow_symlinks=False)
    if not stat.S_ISREG(current.st_mode) or stamp(current) != expected:
        raise ValueError("Backup or current target identity changed")
    return current


def guards(values):
    for value in values:
        parent = open_directory(os.path.dirname(value["file"]))
        try:
            checked(parent, os.path.basename(value["file"]), value["sha256"], None)
        finally:
            os.close(parent)


def purge(value):
    backup_name, target, quarantine = value["backupName"], value["targetName"], value["quarantineName"]
    if any(not name or os.path.basename(name) != name or name in (".", "..")
           for name in (backup_name, target, quarantine)):
        raise ValueError("Backup purge path identity is invalid")
    parent = open_directory(value["directory"])
    backup = None
    holding = None
    held_name = quarantine
    moved = False
    try:
        if stamp(os.fstat(parent), True) != value["stamps"]["parent"]:
            raise ValueError("Backup parent identity changed")
        backup = os.open(backup_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        if stamp(os.fstat(backup), True) != value["stamps"]["backup"] or sorted(os.listdir(backup)) != ["original"]:
            raise ValueError("Backup directory identity or contents changed")
        guards(value["guards"])
        verified = value.get("verifiedStamps") == value["stamps"]
        original = identity(backup, "original", value["stamps"]["original"]) if verified else checked(
            backup, "original", value["originalSha256"], value["stamps"]["original"])
        current = identity(parent, target, value["stamps"]["target"]) if verified else checked(
            parent, target, value["targetSha256"], value["stamps"]["target"])
        if (original.st_dev, original.st_ino) == (current.st_dev, current.st_ino):
            raise ValueError("Backup is linked to the current target")
        verify_directory(value["directory"], parent)
        try:
            rename_exclusive(backup, "original", quarantine)
        except OSError as error:
            if error.errno not in (errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP):
                raise
            # NFS may reject RENAME_NOREPLACE. Reserve an empty private directory
            # instead; ordinary rename into its pinned descriptor overwrites nothing.
            os.mkdir(quarantine, mode=0o700, dir_fd=backup)
            holding = os.open(quarantine, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=backup)
            held_name = "original"
            os.rename("original", held_name, src_dir_fd=backup, dst_dir_fd=holding)
        moved = True
        held = holding if holding is not None else backup
        quarantined = os.stat(held_name, dir_fd=held, follow_symlinks=False) if verified else checked(
            held, held_name, value["originalSha256"], None)
        stable = ("dev", "ino", "size", "mtimeNs", "mode", "uid", "gid", "nlink")
        if any(stamp(quarantined)[key] != value["stamps"]["original"][key] for key in stable):
            raise ValueError("A concurrent backup writer was quarantined; no deletion")
        if sorted(os.listdir(backup)) != [quarantine]:
            raise ValueError("Unexpected files appeared in the private backup")
        if holding is not None and sorted(os.listdir(holding)) != ["original"]:
            raise ValueError("Unexpected files appeared in the private quarantine")
        guards(value["guards"])
        verify_directory(value["directory"], parent)
        if stamp(os.stat(backup_name, dir_fd=parent, follow_symlinks=False), True) != value["stamps"]["backup"]:
            raise ValueError("Backup directory moved or changed during purge")
        if stamp(os.stat(target, dir_fd=parent, follow_symlinks=False)) != value["stamps"]["target"]:
            raise ValueError("Current installed file changed during purge")
        if holding is not None and stamp(os.stat(quarantine, dir_fd=backup, follow_symlinks=False), True) != stamp(os.fstat(holding), True):
            raise ValueError("Backup quarantine directory changed during purge")
        if stamp(os.stat(held_name, dir_fd=held, follow_symlinks=False)) != stamp(quarantined):
            raise ValueError("Quarantined original changed during purge")
        os.unlink(held_name, dir_fd=held)
        moved = False
        if holding is not None:
            os.fsync(holding)
            os.rmdir(quarantine, dir_fd=backup)
        os.fsync(backup)
        return {"purged": True, "bytes": original.st_size, "currentFilesPreserved": True,
                "heldOutputsPreserved": True}
    except Exception:
        if moved:
            try:
                if holding is None:
                    rename_exclusive(backup, quarantine, "original")
                else:
                    os.link(held_name, "original", src_dir_fd=holding, dst_dir_fd=backup, follow_symlinks=False)
                    os.unlink(held_name, dir_fd=holding)
                    os.rmdir(quarantine, dir_fd=backup)
            except OSError as error:
                if error.errno != errno.EEXIST:
                    raise
        raise
    finally:
        if holding is not None:
            os.close(holding)
        if backup is not None:
            os.close(backup)
        os.close(parent)


if __name__ == "__main__":
    print(json.dumps(purge(json.loads(sys.argv[1]))))
