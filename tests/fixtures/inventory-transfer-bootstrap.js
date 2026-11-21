'use strict';

// Linux fixture-qualified transfer of the pinned inventory source; no migration.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const EXPECTED = 'f674e593a8b02e46a8522ba1f221cdaba79223ca2bd380af6e56830798552acb';
const WATCH = "process.on('disconnect',()=>process.kill(process.pid,'SIGKILL'));"
  + "if(!process.connected)process.kill(process.pid,'SIGKILL');"
  + "process.channel.unref();require('node:vm').runInThisContext(process.argv[1]);";
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;

function run(source, request) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', WATCH, source],
      { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    const chunks = [];
    let size = 0, settled = false;
    const finish = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill('SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
        reject(error);
      } else resolve(output);
    };
    const timer = setTimeout(() => finish(new Error('timeout')), 50000);
    child.on('error', () => finish(new Error('spawn')));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) finish(new Error('output limit'));
      else chunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) finish(new Error('output limit'));
    });
    child.stdin.on('error', () => finish(new Error('stdin')));
    child.on('close', code => code === 0
      ? finish(null, Buffer.concat(chunks).toString('utf8'))
      : finish(new Error('child failure')));
    child.stdin.end(JSON.stringify(request));
  });
}

async function main() {
  if (process.platform !== 'linux') throw new Error('Linux required');
  let input = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    input = Buffer.concat([input, chunk]);
    if (input.length > 32768) throw new Error('input limit');
  }
  const request = JSON.parse(input.toString('utf8'));
  if (!request || typeof request.sourceBase64 !== 'string'
      || typeof request.tempBase !== 'string' || typeof request.root !== 'string'
      || typeof request.docker !== 'string' || !path.isAbsolute(request.tempBase)
      || path.resolve(request.tempBase) !== request.tempBase
      || fs.realpathSync(request.tempBase) !== request.tempBase
      || !path.isAbsolute(request.root) || !path.isAbsolute(request.docker))
    throw new Error('input');
  const source = Buffer.from(request.sourceBase64, 'base64');
  if (source.toString('base64') !== request.sourceBase64 || digest(source) !== EXPECTED)
    throw new Error('source mismatch');
  const uid = BigInt(process.geteuid());
  const base = fs.lstatSync(request.tempBase, { bigint: true });
  if (!base.isDirectory() || base.uid !== uid || (base.mode & 0o077n) !== 0n)
    throw new Error('untrusted temporary parent');
  const dir = fs.mkdtempSync(path.join(request.tempBase, 'inventory-'));
  const flags = fs.constants;
  const dirFd = fs.openSync(dir, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
  let fileFd, output;
  try {
    const dirStat = fs.fstatSync(dirFd, { bigint: true });
    const checkDir = () => {
      const current = fs.lstatSync(dir, { bigint: true });
      const held = fs.fstatSync(dirFd, { bigint: true });
      if (!current.isDirectory() || !same(current, dirStat) || !same(held, dirStat)
          || held.uid !== uid || (held.mode & 0o777n) !== 0o700n)
        throw new Error('directory custody');
    };
    checkDir();
    const anchoredDir = `/proc/self/fd/${dirFd}`;
    const stage = path.join(anchoredDir, 'inventory-runner.js');
    fileFd = fs.openSync(stage, flags.O_CREAT | flags.O_EXCL | flags.O_RDWR | flags.O_NOFOLLOW, 0o600);
    fs.writeFileSync(fileFd, source);
    fs.fsyncSync(fileFd);
    const fileStat = fs.fstatSync(fileFd, { bigint: true });
    const checkFile = () => {
      checkDir();
      const current = fs.lstatSync(stage, { bigint: true });
      const held = fs.fstatSync(fileFd, { bigint: true });
      if (!current.isFile() || !same(current, fileStat) || !same(held, fileStat)
          || held.uid !== uid || (held.mode & 0o777n) !== 0o600n
          || held.nlink !== 1n || held.size !== BigInt(source.length))
        throw new Error('file custody');
      const bytes = Buffer.alloc(source.length);
      if (fs.readSync(fileFd, bytes, 0, bytes.length, 0) !== bytes.length
          || !bytes.equals(source) || digest(bytes) !== EXPECTED) throw new Error('staged source');
    };
    checkFile();
    output = await run(source.toString('utf8'), { root: request.root, docker: request.docker });
    JSON.parse(output);
    checkFile();
    fs.unlinkSync(stage);
    checkDir();
    if (fs.readdirSync(anchoredDir).length !== 0) throw new Error('directory contents');
    checkDir();
    fs.rmdirSync(dir);
  } finally {
    if (fileFd !== undefined) fs.closeSync(fileFd);
    fs.closeSync(dirFd);
  }
  process.stdout.write(output);
}
main().catch(() => { console.error('transfer refused; inspect temporary and custody state'); process.exitCode = 1; });
