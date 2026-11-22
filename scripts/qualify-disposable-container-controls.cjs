#!/usr/bin/env node
'use strict';

// Infrastructure controls only. This does not restore or qualify a checkpoint.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const LABEL = 'org.athena.synthetic-control';
const IMAGE = /^sha256:[a-f0-9]{64}$/;
const ID = /^[a-f0-9]{64}$/;
const MEMORY = 96 * 1024 * 1024;
const PIDS = 20;
const SCRIPTS = {
  pids: `import errno, os, signal, time
assert open('/sys/fs/cgroup/pids.max').read().strip() == '20'
before = int(dict(line.split() for line in open('/sys/fs/cgroup/pids.events'))['max'])
children = []
try:
    for _ in range(40):
        try:
            pid = os.fork()
        except OSError as e:
            assert e.errno == errno.EAGAIN
            break
        if pid == 0:
            while True: time.sleep(1)
        children.append(pid)
    else:
        raise AssertionError('fork was not rejected')
    after = int(dict(line.split() for line in open('/sys/fs/cgroup/pids.events'))['max'])
    assert after > before and children
finally:
    for pid in children: os.kill(pid, signal.SIGKILL)
    for pid in children: os.waitpid(pid, 0)
print('PIDS_REJECTED')
`,
  memory: `import os
assert int(open('/sys/fs/cgroup/memory.max').read()) == 100663296
assert open('/sys/fs/cgroup/memory.swap.max').read().strip() == '0'
print('MEMORY_LIMIT_CONFIRMED', flush=True)
value = bytearray(256 * 1024 * 1024)
print(len(value))
`,
  storage: `import errno, os
assert os.statvfs('/').f_flag & os.ST_RDONLY
assert os.stat('/tmp').st_mode & 0o002
try:
    os.open('/tmp/must-not-be-writable', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
except OSError as e:
    assert e.errno == errno.EROFS
else:
    raise AssertionError('root filesystem writable')
with open('/scratch/data', 'xb', buffering=0) as f:
    block = bytes(1024 * 1024)
    f.write(block)
    try:
        for _ in range(16): f.write(block)
    except OSError as e:
        assert e.errno == errno.ENOSPC
    else:
        raise AssertionError('tmpfs did not reject full write')
print('STORAGE_REJECTED')
`,
  network: `import errno, os, socket
assert socket.if_nameindex() == [(1, 'lo')]
assert len(open('/proc/net/route').read().splitlines()) == 1
for line in open('/proc/net/ipv6_route'):
    fields = line.split()
    assert fields[-1] == 'lo'
    assert int(fields[8], 16) & 0x200 or (int(fields[0], 16) == 1 and int(fields[1], 16) == 128)
assert not os.path.exists('/run/docker.sock')
s = socket.socket()
s.bind(('127.0.0.1', 0))
s.listen(1)
c = socket.create_connection(s.getsockname(), timeout=1)
peer, _ = s.accept()
c.close()
peer.close()
s.close()
for family, address in [(socket.AF_INET, ('192.0.2.1', 9)), (socket.AF_INET6, ('2001:db8::1', 9))]:
    try:
        s = socket.socket(family)
    except OSError as e:
        assert family == socket.AF_INET6 and e.errno == errno.EAFNOSUPPORT
        continue
    try:
        s.settimeout(1)
        try: s.connect(address)
        except OSError as e: assert e.errno == errno.ENETUNREACH
        else: raise AssertionError('non-loopback connection succeeded')
    finally: s.close()
print('NETWORK_REJECTED')
`,
};

function fail(message) { throw new Error(message); }
function requireCondition(condition, message) { if (!condition) fail(message); }

function envGate(env) {
  requireCondition(env.ATHENA_DISPOSABLE_VM_ACK === 'fresh-github-hosted-ubuntu-24.04'
    && env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'
    && env.ImageOS === 'ubuntu24' && /^\d+$/.test(env.GITHUB_RUN_ID || '')
    && /^\d+$/.test(env.GITHUB_RUN_ATTEMPT || '') && IMAGE.test(env.ATHENA_PROBE_IMAGE_ID || ''),
  'Disposable VM, runner and audited image gates not satisfied');
}

function runnerGate(env, release, virtualization, socket, uid) {
  envGate(env);
  requireCondition(process.platform === 'linux' && uid === 0
    && release.ID === 'ubuntu' && release.VERSION_ID === '24.04'
    && virtualization && virtualization !== 'none'
    && socket.isSocket() && socket.uid === 0,
  'Disposable VM and local socket gates not satisfied');
}

function localDaemonGate(pid, exe, status, unix, fds) {
  const uid = status.match(/^Uid:\s+(\d+)/m)?.[1];
  const socketInodes = unix.split('\n').map(line => line.trim().split(/\s+/))
    .filter(fields => fields.length === 8 && fields[4] === '0001' && fields[5] === '01'
      && (parseInt(fields[3], 16) & 0x10000) !== 0
      && ['/run/docker.sock', '/var/run/docker.sock'].includes(fields[7]))
    .map(fields => fields[6]);
  requireCondition(/^[1-9]\d*$/.test(pid) && exe === '/usr/bin/dockerd' && uid === '0'
    && socketInodes.length === 1 && fds.includes(`socket:[${socketInodes[0]}]`),
  'Local root-owned systemd Docker daemon/socket identity not established');
}

function daemonGate(info, containers, image) {
  requireCondition(info && typeof info.ID === 'string' && info.ID.length > 10
    && info.DockerRootDir === '/var/lib/docker' && String(info.CgroupVersion) === '2'
    && info.DefaultRuntime === 'runc'
    && Array.isArray(info.SecurityOptions)
    && info.SecurityOptions.some(value => /^name=seccomp,profile=(builtin|default)$/.test(value))
    && containers.trim() === '' && image && IMAGE.test(image.Id || '')
    && image.Os === 'linux' && image.Config
    && Object.keys(image.Config.Volumes || {}).length === 0,
  'Docker daemon or image context is not suitable for the synthetic probe');
}

function containerGate(value, id, label, name, image, script) {
  const c = value, h = c?.HostConfig, config = c?.Config;
  requireCondition(c?.Id === id && c.Name === `/${name}` && config?.Image === image
    && config.Labels?.[LABEL] === label && config.User === '65534:65534'
    && c.Path === '/usr/local/bin/python3'
    && JSON.stringify(c.Args) === JSON.stringify(['-u', '-c', script])
    && !c.State.Running && Array.isArray(c.Mounts) && c.Mounts.length === 0
    && h?.NetworkMode === 'none' && h.ReadonlyRootfs === true && h.Privileged === false
    && h.PidsLimit === PIDS && h.Memory === MEMORY && h.MemorySwap === MEMORY
    && h.ShmSize === 16 * 1024 * 1024 && h.CgroupnsMode === 'private'
    && h.NanoCpus === 1000000000 && h.LogConfig?.Type === 'none'
    && h.CapDrop?.includes('ALL') && h.SecurityOpt?.includes('no-new-privileges')
    && h.Tmpfs?.['/scratch'] === 'rw,noexec,nosuid,nodev,size=8m,mode=1777'
    && (!h.CapAdd || h.CapAdd.length === 0) && (!h.Binds || h.Binds.length === 0)
    && (!h.Devices || h.Devices.length === 0) && (!h.DeviceRequests || h.DeviceRequests.length === 0)
    && (!h.VolumesFrom || h.VolumesFrom.length === 0) && !h.PidMode && !h.UTSMode,
  'Created container does not match the confinement contract');
}

function outcomeGate(kind, result, state) {
  requireCondition(!result.error && !result.signal && state && state.Running === false,
    `${kind} control did not terminate normally`);
  if (kind === 'memory') {
    requireCondition(result.status === 137 && state.ExitCode === 137 && state.OOMKilled === true
      && result.stdout.includes('MEMORY_LIMIT_CONFIRMED')
      && !result.stdout.includes('268435456'), 'Memory rejecting control failed');
  } else {
    requireCondition(result.status === 0 && state.ExitCode === 0 && state.OOMKilled === false
      && result.stdout.trim() === `${kind.toUpperCase()}_REJECTED`,
    `${kind} rejecting control failed`);
  }
}

function run(program, args, env, timeout = 30000) {
  return spawnSync(program, args, { env, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'] });
}

function requireSuccess(result, description) {
  if (result.error || result.signal || result.status !== 0) {
    fail(`${description} failed (status ${result.status}, signal ${result.signal || 'none'})`);
  }
  return result.stdout.trim();
}

function readOsRelease() {
  return Object.fromEntries(fs.readFileSync('/etc/os-release', 'utf8').split('\n')
    .filter(line => /^[A-Z_]+=/.test(line))
    .map(line => {
      const i = line.indexOf('=');
      return [line.slice(0, i), line.slice(i + 1).replace(/^"|"$/g, '')];
    }));
}

function localDaemon(safeEnv) {
  const pid = requireSuccess(run('/usr/bin/systemctl', ['show', 'docker.service', '-p', 'MainPID', '--value'],
    safeEnv), 'daemon process inspection');
  requireCondition(/^[1-9]\d*$/.test(pid), 'Invalid daemon process identity');
  const base = `/proc/${pid}`;
  const stat = fs.readFileSync(`${base}/stat`, 'utf8');
  const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  const fds = fs.readdirSync(`${base}/fd`).map(fd => {
    try { return fs.readlinkSync(`${base}/fd/${fd}`); } catch (error) {
      if (error.code === 'ENOENT') return '';
      throw error;
    }
  });
  localDaemonGate(pid, fs.realpathSync(`${base}/exe`), fs.readFileSync(`${base}/status`, 'utf8'),
    fs.readFileSync('/proc/net/unix', 'utf8'), fds);
  requireCondition(/^\d+$/.test(start), 'Daemon process start identity missing');
  return `${pid}:${start}`;
}

function main() {
  const hostEnv = process.env;
  envGate(hostEnv);
  const safeEnv = { PATH: '/usr/bin:/bin', LANG: 'C' };
  const virt = requireSuccess(run('/usr/bin/systemd-detect-virt', ['--vm'], safeEnv), 'VM check');
  const socket = fs.lstatSync('/run/docker.sock');
  runnerGate(hostEnv, readOsRelease(), virt, socket, process.getuid());
  const daemonProcess = localDaemon(safeEnv);
  const tmp = fs.lstatSync('/tmp');
  requireCondition(tmp.isDirectory() && tmp.uid === 0 && (tmp.mode & 0o7777) === 0o1777
    && fs.realpathSync('/tmp') === '/tmp', 'Root-owned sticky temporary directory required');
  const work = fs.mkdtempSync('/tmp/athena-controls-');
  fs.chmodSync(work, 0o700);
  console.log(`Synthetic control journal directory: ${work}`);
  const runToken = crypto.randomBytes(16).toString('hex');
  const journal = path.join(work, 'journal.json');
  const dockerEnv = { ...safeEnv, HOME: work, DOCKER_CONFIG: work };
  const docker = args => run('/usr/bin/docker', ['--host', 'unix:///run/docker.sock', ...args], dockerEnv, 120000);
  const json = (args, what) => JSON.parse(requireSuccess(docker(args), what));
  const info = json(['info', '--format', '{{json .}}'], 'daemon inspection');
  const containers = requireSuccess(docker(['container', 'ls', '-aq', '--no-trunc']), 'container inventory');
  const images = json(['image', 'inspect', hostEnv.ATHENA_PROBE_IMAGE_ID], 'local image inspection');
  requireCondition(Array.isArray(images) && images.length === 1
    && images[0].Id === hostEnv.ATHENA_PROBE_IMAGE_ID, 'Pinned local image identity mismatch');
  daemonGate(info, containers, images[0]);
  const daemon = info.ID;
  const record = { scope: 'synthetic-controls-only', runToken, daemon, containers: [], complete: false };
  function persist() {
    const data = JSON.stringify(record, null, 2) + '\n';
    const temp = path.join(work, 'journal.next');
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, journal);
    const dir = fs.openSync(work, 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  }
  function daemonUnchanged() {
    requireCondition(localDaemon(safeEnv) === daemonProcess, 'Docker daemon process changed');
    const current = json(['info', '--format', '{{json .}}'], 'daemon reinspection');
    requireCondition(current.ID === daemon, 'Docker daemon identity changed');
  }
  requireCondition(localDaemon(safeEnv) === daemonProcess, 'Docker daemon process changed');
  function inspect(id) {
    const rows = json(['container', 'inspect', id], 'container inspection');
    requireCondition(Array.isArray(rows) && rows.length === 1, 'Container inspection ambiguous');
    return rows[0];
  }
  persist();
  for (const [kind, script] of Object.entries(SCRIPTS)) {
    const name = `athena-control-${runToken}-${kind}`;
    const entry = { kind, name, id: null, status: 'creating' };
    record.containers.push(entry);
    persist();
    daemonUnchanged();
    const created = docker(['create', '--name', name, '--label', `${LABEL}=${runToken}`,
      '--network', 'none', '--read-only', '--user', '65534:65534', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--pids-limit', String(PIDS),
      '--memory', '96m', '--memory-swap', '96m', '--cpus', '1', '--shm-size', '16m',
      '--cgroupns', 'private', '--log-driver', 'none', '--no-healthcheck',
      '--tmpfs', '/scratch:rw,noexec,nosuid,nodev,size=8m,mode=1777',
      '--entrypoint', '/usr/local/bin/python3', hostEnv.ATHENA_PROBE_IMAGE_ID, '-u', '-c', script]);
    const id = requireSuccess(created, 'container creation');
    requireCondition(ID.test(id), 'Container creation did not return an exact ID; inspect journal');
    entry.id = id;
    entry.status = 'created';
    persist();
    let controlError;
    try {
      daemonUnchanged();
      containerGate(inspect(id), id, runToken, name, hostEnv.ATHENA_PROBE_IMAGE_ID, script);
      entry.status = 'starting';
      persist();
      const result = docker(['start', '-a', id]);
      daemonUnchanged();
      const after = inspect(id);
      outcomeGate(kind, result, after.State);
      entry.status = 'passed';
      persist();
      console.log(`PASS ${kind} rejecting control`);
    } catch (error) {
      controlError = error;
    }
    daemonUnchanged();
    const owned = inspect(id);
    requireCondition(owned.Id === id && owned.Name === `/${name}` && owned.Config?.Labels?.[LABEL] === runToken,
      'Container ownership changed; retained for inspection');
    requireSuccess(docker(['container', 'rm', '-f', id]), 'owned container removal');
    entry.status = controlError ? 'failed-removed' : 'passed-removed';
    persist();
    if (controlError) throw controlError;
  }
  record.complete = true;
  persist();
  console.log(`PASS synthetic container controls only; journal: ${journal}`);
}

if (require.main === module) {
  try { main(); } catch (error) {
    console.error(`Synthetic controls refused: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { SCRIPTS, runnerGate, localDaemonGate, daemonGate, containerGate, outcomeGate };
