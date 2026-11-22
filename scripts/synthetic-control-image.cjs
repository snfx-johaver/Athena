'use strict';

// Only Ubuntu 24.04's fixed system Python files are copied; no app or host configuration.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const LABEL = 'org.athena.synthetic-image';
const HASH = /^[a-f0-9]{32}$/;
const PYTHON = '/usr/bin/python3.12';
const MODULES = [
  '_collections_abc.py', 'abc.py', 'codecs.py', 'collections/__init__.py', 'collections/abc.py',
  'copyreg.py', 'encodings/__init__.py', 'encodings/aliases.py', 'encodings/idna.py',
  'encodings/utf_8.py', 'enum.py', 'functools.py', 'genericpath.py',
  'importlib/_bootstrap_external.py', 'io.py', 'keyword.py', 'operator.py', 'os.py', 'posixpath.py',
  're/__init__.py', 're/_casefix.py', 're/_compiler.py', 're/_constants.py', 're/_parser.py',
  'reprlib.py', 'selectors.py', 'signal.py', 'socket.py', 'stat.py', 'stringprep.py',
  'types.py', 'zipimport.py',
];
const LIBRARIES = [
  ['libm.so.6', '/lib/x86_64-linux-gnu/libm.so.6'],
  ['libz.so.1', '/lib/x86_64-linux-gnu/libz.so.1'],
  ['libexpat.so.1', '/lib/x86_64-linux-gnu/libexpat.so.1'],
  ['libc.so.6', '/lib/x86_64-linux-gnu/libc.so.6'],
  ['ld-linux-x86-64.so.2', '/lib64/ld-linux-x86-64.so.2'],
];
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const md5 = value => crypto.createHash('md5').update(value).digest('hex');
function requireCondition(condition, message) { if (!condition) throw new Error(message); }

function stepOutput(file, result) {
  const step = path.basename(file);
  if (result.error) {
    const knownCodes = ['ENOENT', 'EACCES', 'ETIMEDOUT', 'ENOBUFS'];
    const code = knownCodes.includes(result.error.code) ? result.error.code : 'unknown';
    throw new Error(`Synthetic image step failed: ${step} (spawn error ${code})`);
  }
  if (result.signal) {
    const signal = /^SIG[A-Z0-9]+$/.test(result.signal) ? result.signal : 'unknown';
    throw new Error(`Synthetic image step failed: ${step} (signal ${signal})`);
  }
  if (result.status !== 0) {
    const status = Number.isInteger(result.status) && result.status >= 1 && result.status <= 255
      ? String(result.status) : 'unknown';
    const stderr = typeof result.stderr === 'string' ? result.stderr : '';
    const hints = ['Operation not permitted', 'Permission denied', 'No such file or directory']
      .filter(hint => stderr.includes(hint));
    throw new Error(`Synthetic image step failed: ${step} (exit ${status}${hints.length
      ? `; stderr contains ${hints.join(', ')}` : ''})`);
  }
  return result.stdout.trim();
}

function packageRecord(real, stat, bytes, ownerText, sums) {
  requireCondition(path.posix.isAbsolute(real) && stat.isFile() && stat.uid === 0
    && (stat.mode & 0o022) === 0 && stat.size > 0 && stat.size <= 32 * 1024 * 1024
    && bytes.length === stat.size, 'System image input is not a trusted regular file');
  const owners = ownerText.trim().split('\n');
  requireCondition(owners.length === 1 && owners[0].endsWith(`: ${real}`),
    'System image input package owner is ambiguous');
  const matches = sums.split('\n').filter(line => line.slice(34) === real.slice(1));
  requireCondition(matches.length === 1 && /^[a-f0-9]{32}  /.test(matches[0])
    && md5(bytes) === matches[0].slice(0, 32), 'System image input package checksum mismatch');
}

function descriptor(layer, token) {
  requireCondition(HASH.test(token), 'Invalid synthetic image owner');
  const layerHash = sha(layer);
  const config = { architecture: 'amd64', os: 'linux', config: { Labels: { [LABEL]: token } },
    rootfs: { type: 'layers', diff_ids: [`sha256:${layerHash}`] },
    history: [{ created_by: 'synthetic control fixture' }] };
  const bytes = Buffer.from(JSON.stringify(config));
  const id = `sha256:${sha(bytes)}`;
  const configName = `${id.slice(7)}.json`;
  const manifest = Buffer.from(JSON.stringify([{ Config: configName, RepoTags: null, Layers: ['layer.tar'] }]));
  return { id, configName, bytes, manifest };
}

function buildSyntheticImage(work, token, scripts) {
  requireCondition(process.platform === 'linux' && process.arch === 'x64'
    && process.getuid() === 0 && HASH.test(token), 'Synthetic image build requires Linux amd64 root');
  const workStat = fs.lstatSync(work);
  requireCondition(path.isAbsolute(work) && fs.realpathSync(work) === work && workStat.isDirectory()
    && workStat.uid === 0 && (workStat.mode & 0o077) === 0, 'Private image workspace required');
  const env = { PATH: '/usr/bin:/bin', LANG: 'C' };
  function run(file, args, timeout = 30000) {
    const result = spawnSync(file, args, { env, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'] });
    return stepOutput(file, result);
  }
  function verified(source) {
    const real = fs.realpathSync(source);
    requireCondition(real.startsWith('/usr/bin/') || real.startsWith('/usr/lib/'),
      'Unexpected system image input path');
    const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      requireCondition(stat.isFile() && stat.size > 0 && stat.size <= 32 * 1024 * 1024,
        'Invalid system image input size');
      const bytes = fs.readFileSync(fd);
      const ownerText = run('/usr/bin/dpkg-query', ['-S', real]);
      const owners = ownerText.split('\n');
      requireCondition(owners.length === 1 && owners[0].endsWith(`: ${real}`),
        'System image input package owner is ambiguous');
      const packageName = owners[0].slice(0, -(`: ${real}`.length));
      const sums = fs.realpathSync(run('/usr/bin/dpkg-query', ['--control-path', packageName, 'md5sums']));
      requireCondition(sums.startsWith('/var/lib/dpkg/info/'), 'Unexpected system package manifest');
      const sumStat = fs.lstatSync(sums);
      requireCondition(sumStat.isFile() && sumStat.uid === 0 && (sumStat.mode & 0o022) === 0,
        'Untrusted system package manifest');
      packageRecord(real, stat, bytes, ownerText, fs.readFileSync(sums, 'utf8'));
      const after = fs.fstatSync(fd);
      requireCondition(stat.dev === after.dev && stat.ino === after.ino && stat.size === after.size
        && stat.mtimeMs === after.mtimeMs && stat.ctimeMs === after.ctimeMs,
      'System image input changed during inspection');
      return { bytes, mode: stat.mode & 0o111 ? 0o755 : 0o644 };
    } finally { fs.closeSync(fd); }
  }
  const root = path.join(work, 'image-root');
  fs.mkdirSync(root, { mode: 0o755 });
  const entries = [
    [PYTHON, '/usr/local/bin/python3'],
    ...MODULES.map(file => [`/usr/lib/python3.12/${file}`, `/usr/lib/python3.12/${file}`]),
    ...LIBRARIES.map(([source, destination]) => [`/usr/lib/x86_64-linux-gnu/${source}`, destination]),
  ];
  for (const [source, destination] of entries) {
    const input = verified(source);
    const target = path.join(root, destination);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    fs.writeFileSync(target, input.bytes, { flag: 'wx', mode: input.mode });
    fs.chmodSync(target, input.mode);
  }
  for (const directory of ['tmp', 'scratch', 'proc', 'dev']) {
    fs.mkdirSync(path.join(root, directory), { mode: directory === 'tmp' ? 0o1777 : 0o755 });
  }
  fs.chmodSync(path.join(root, 'tmp'), 0o1777);
  const smoke = `import errno, os, signal, time, socket, encodings.idna
assert socket.if_nameindex() == [(1, 'lo')]
assert len(open('/proc/net/route').read().splitlines()) == 1
s = socket.socket(); s.bind(('127.0.0.1', 0)); s.listen(1)
c = socket.create_connection(s.getsockname(), timeout=1)
p, _ = s.accept(); p.close(); c.close(); s.close()
${Object.entries(scripts).map(([name, code]) => `compile(${JSON.stringify(code)}, ${JSON.stringify(name)}, 'exec')`).join('\n')}
print('SYNTHETIC_RUNTIME_OK')
`;
  const output = run('/usr/bin/bwrap', ['--unshare-all', '--new-session', '--die-with-parent',
    '--uid', '65534', '--gid', '65534', '--clearenv', '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'LANG', 'C', '--ro-bind', root, '/', '--proc', '/proc', '--dev', '/dev', '--',
    '/usr/local/bin/python3', '-I', '-S', '-c', smoke]);
  requireCondition(output === 'SYNTHETIC_RUNTIME_OK', 'Synthetic runtime smoke check failed');
  const layerPath = path.join(work, 'layer.tar');
  run('/usr/bin/tar', ['--format=ustar', '--numeric-owner', '--owner=0', '--group=0',
    '-cf', layerPath, '-C', root, '.']);
  const layer = fs.readFileSync(layerPath);
  requireCondition(layer.length > 0 && layer.length <= 64 * 1024 * 1024, 'Invalid synthetic image layer size');
  const image = descriptor(layer, token);
  fs.writeFileSync(path.join(work, image.configName), image.bytes, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(work, 'manifest.json'), image.manifest, { flag: 'wx', mode: 0o600 });
  const archive = path.join(work, 'image.tar');
  run('/usr/bin/tar', ['--format=ustar', '-cf', archive, '-C', work, 'manifest.json',
    image.configName, 'layer.tar']);
  const archiveBytes = fs.readFileSync(archive);
  requireCondition(archiveBytes.length > 0 && archiveBytes.length <= 65 * 1024 * 1024,
    'Invalid synthetic image archive size');
  return { id: image.id, archive, archiveSha256: sha(archiveBytes) };
}

module.exports = { LABEL, packageRecord, descriptor, stepOutput, buildSyntheticImage };
