#!/bin/sh
exec python3 -c '
import base64, hashlib, json, os, selectors, stat, subprocess, sys, tempfile, time

BOOT = "798a246416600ac35119fdf4d2835338a1d12e1cb3f9108a6ea3adc0e76534d3"
RUNNER = "522b9142d8b178672702691d54f094f63bcaa9e9058df7c947de2f2305748e23"
def fail():
    raise RuntimeError("refused")
def identity(a, b):
    return a.st_dev == b.st_dev and a.st_ino == b.st_ino
def decode(value, expected):
    if not isinstance(value, str):
        fail()
    data = base64.b64decode(value, validate=True)
    if base64.b64encode(data).decode("ascii") != value or hashlib.sha256(data).hexdigest() != expected:
        fail()
    return data
def main():
    if sys.platform != "linux":
        fail()
    raw = sys.stdin.buffer.read(131073)
    if len(raw) > 131072:
        fail()
    request = json.loads(raw)
    if not isinstance(request, dict):
        fail()
    base, root, docker, node = (request.get(k) for k in ("tempBase", "root", "docker", "node"))
    if any(not isinstance(x, str) or not os.path.isabs(x) for x in (base, root, docker, node)):
        fail()
    if os.path.realpath(base) != base or os.path.normpath(base) != base:
        fail()
    payloads = {
        "bootstrap.js": decode(request.get("bootstrapBase64"), BOOT),
        "runner.js": decode(request.get("runnerBase64"), RUNNER),
    }
    uid = os.geteuid()
    parent = os.lstat(base)
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != uid or parent.st_mode & 0o077:
        fail()
    os.umask(0o077)
    directory = tempfile.mkdtemp(prefix="inventory-", dir=base)
    dfd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    files = {}
    def check_dir():
        held, current = os.fstat(dfd), os.lstat(directory)
        if not stat.S_ISDIR(current.st_mode) or not identity(held, original_dir) or not identity(current, original_dir):
            fail()
        if held.st_uid != uid or stat.S_IMODE(held.st_mode) != 0o700:
            fail()
    def check_file(name):
        fd, original = files[name]
        held, current = os.fstat(fd), os.stat(name, dir_fd=dfd, follow_symlinks=False)
        if not stat.S_ISREG(current.st_mode) or not identity(held, original) or not identity(current, original):
            fail()
        if held.st_uid != uid or stat.S_IMODE(held.st_mode) != 0o600 or held.st_nlink != 1:
            fail()
        data = payloads[name]
        if held.st_size != len(data) or os.pread(fd, len(data), 0) != data:
            fail()
    try:
        original_dir = os.fstat(dfd)
        check_dir()
        for name, data in payloads.items():
            fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=dfd)
            files[name] = (fd, os.fstat(fd))
            offset = 0
            while offset < len(data):
                n = os.write(fd, data[offset:])
                if n <= 0:
                    fail()
                offset += n
            os.fsync(fd)
            check_dir()
            check_file(name)
        check_dir()
        for name in payloads:
            check_file(name)
        read_fd, write_fd = os.pipe()
        env = os.environ.copy()
        env["INVENTORY_PARENT_FD"] = str(read_fd)
        try:
            process = subprocess.Popen([node, os.path.join(directory, "bootstrap.js")],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env=env, pass_fds=(read_fd,))
            os.close(read_fd)
            read_fd = -1
            process.stdin.write(json.dumps({"root": root, "docker": docker,
                "runner": os.path.join(directory, "runner.js")}).encode("utf-8"))
            process.stdin.close()
            selector = selectors.DefaultSelector()
            selector.register(process.stdout, selectors.EVENT_READ, True)
            selector.register(process.stderr, selectors.EVENT_READ, False)
            output, total, deadline = bytearray(), 0, time.monotonic() + 50
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    fail()
                for key, unused in selector.select(remaining):
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    total += len(chunk)
                    if total > 4 * 1024 * 1024:
                        fail()
                    if key.data:
                        output.extend(chunk)
            if process.wait(timeout=max(0.001, deadline - time.monotonic())) != 0:
                fail()
            json.loads(output)
        except BaseException:
            if "process" in locals() and process.poll() is None:
                process.kill()
                process.wait()
            raise
        finally:
            if read_fd >= 0:
                os.close(read_fd)
            os.close(write_fd)
        check_dir()
        for name in payloads:
            check_file(name)
        for name in payloads:
            check_dir()
            check_file(name)
            os.unlink(name, dir_fd=dfd)
        check_dir()
        if os.listdir(dfd):
            fail()
        check_dir()
        os.rmdir(directory)
    finally:
        for fd, unused in files.values():
            os.close(fd)
        os.close(dfd)
    sys.stdout.buffer.write(output)
try:
    main()
except Exception:
    print("transfer refused; inspect temporary and custody state", file=sys.stderr)
    sys.exit(1)
'
