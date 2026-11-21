'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');
const RUNNER_HASH = '522b9142d8b178672702691d54f094f63bcaa9e9058df7c947de2f2305748e23';
const fdText = process.env.INVENTORY_PARENT_FD;
if (!/^[0-9]+$/.test(fdText || '')) throw new Error('parent channel required');
const watch = new net.Socket({ fd: Number(fdText), readable: true, writable: false });
watch.on('end', () => process.kill(process.pid, 'SIGKILL'));
watch.on('error', () => process.kill(process.pid, 'SIGKILL'));
watch.resume();
watch.unref();
function exists(file) {
  try { fs.lstatSync(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function snapshot(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile()) throw new Error('not a file');
  return { dev: stat.dev, ino: stat.ino, content: fs.readFileSync(file, 'utf8') };
}
function create(file, content) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    const stat = fs.fstatSync(fd, { bigint: true });
    return { dev: stat.dev, ino: stat.ino, content };
  } finally { fs.closeSync(fd); }
}
function verify(file, owned) {
  const now = snapshot(file);
  if (now.dev !== owned.dev || now.ino !== owned.ino || now.content !== owned.content)
    throw new Error('custody lost');
}
function remove(file, owned) {
  verify(file, owned);
  fs.unlinkSync(file);
}
function verifyPending(file, owned) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isDirectory() || stat.dev !== owned.dev || stat.ino !== owned.ino)
    throw new Error('pending custody lost');
  verify(path.join(file, 'owner.json'), owned.token);
  const entries = fs.readdirSync(file);
  if (entries.length !== 1 || entries[0] !== 'owner.json') throw new Error('pending contents');
}
function inventory(file, docker) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [], stderr = [];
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
    const timer = setTimeout(() => finish(new Error('timeout')), 40000);
    child.on('error', () => finish(new Error('spawn')));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) finish(new Error('output limit'));
      else chunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) finish(new Error('output limit'));
      else stderr.push(chunk);
    });
    child.stdin.on('error', () => finish(new Error('stdin')));
    child.on('close', (code, signal) => {
      if (code === 0) return finish(null, Buffer.concat(chunks).toString('utf8'));
      const error = new Error('exit');
      error.routine = !signal && code === 3 && Buffer.concat(stderr).toString('utf8') === 'ROUTINE_FAILURE\n';
      finish(error);
    });
    child.stdin.end(JSON.stringify({ docker }));
  });
}
async function main() {
  if (process.platform !== 'linux') throw new Error('Linux required');
  let input = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    input = Buffer.concat([input, chunk]);
    if (input.length > 4096) throw new Error('input limit');
  }
  const request = JSON.parse(input.toString('utf8'));
  if (!request || typeof request.root !== 'string' || !path.isAbsolute(request.root)
      || path.resolve(request.root) !== request.root || fs.realpathSync(request.root) !== request.root
      || typeof request.docker !== 'string' || !path.isAbsolute(request.docker)
      || typeof request.runner !== 'string' || !path.isAbsolute(request.runner)
      || request.docker.includes('\0') || request.runner.includes('\0')) throw new Error('input');
  const root = request.root;
  const recovery = path.join(root, 'recovery'), requests = path.join(root, 'requests');
  if (!fs.lstatSync(recovery).isDirectory() || !fs.lstatSync(requests).isDirectory())
    throw new Error('directories');
  const lock = path.join(recovery, 'host.lock'), pending = path.join(requests, 'pending.lock');
  const pendingJson = path.join(requests, 'pending.json');
  const marker = path.join(recovery, 'native-inventory.json');
  const maintenance = path.join(recovery, 'native-maintenance.json');
  const priorStage = path.join(recovery, 'native-inventory-runner.js');
  const ownerFile = path.join(pending, 'owner.json');
  let host, mutex, markerOwner, runnerOwner, pendingMade = false, succeeded = false;
  const check = () => {
    verify(lock, host);
    verifyPending(pending, mutex);
    verify(marker, markerOwner);
    if (exists(pendingJson) || exists(maintenance) || exists(priorStage)) throw new Error('foreign marker');
  };
  const verifyRunner = () => {
    verify(request.runner, runnerOwner);
    const stat = fs.lstatSync(request.runner, { bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.geteuid())
        || (stat.mode & 0o777n) !== 0o600n || stat.nlink !== 1n) throw new Error('runner custody');
  };
  const release = () => {
    check();
    verifyRunner();
    remove(marker, markerOwner);
    verify(lock, host);
    verifyPending(pending, mutex);
    verifyRunner();
    if ([pendingJson, marker, maintenance, priorStage].some(exists)) throw new Error('foreign marker');
    remove(ownerFile, mutex.token);
    verify(lock, host);
    const stat = fs.lstatSync(pending, { bigint: true });
    if (!stat.isDirectory() || stat.dev !== mutex.dev || stat.ino !== mutex.ino
        || fs.readdirSync(pending).length !== 0) throw new Error('pending custody');
    fs.rmdirSync(pending);
    remove(lock, host);
  };
  try {
    host = create(lock, String(process.pid));
    if ([pending, pendingJson, marker, maintenance, priorStage].some(exists)) throw new Error('foreign marker');
    fs.mkdirSync(pending, { mode: 0o700 });
    pendingMade = true;
    const stat = fs.lstatSync(pending, { bigint: true });
    if (!stat.isDirectory()) throw new Error('pending');
    const token = create(ownerFile, JSON.stringify({ pid: process.pid, nonce: crypto.randomUUID() }));
    mutex = { dev: stat.dev, ino: stat.ino, token };
    verify(lock, host);
    verifyPending(pending, mutex);
    if ([pendingJson, marker, maintenance, priorStage].some(exists)) throw new Error('foreign marker');
    markerOwner = create(marker, JSON.stringify({ pid: process.pid, nonce: crypto.randomUUID() }));
    check();
    const runnerStat = fs.lstatSync(request.runner, { bigint: true });
    if (!runnerStat.isFile() || runnerStat.uid !== BigInt(process.geteuid())
        || (runnerStat.mode & 0o777n) !== 0o600n || runnerStat.nlink !== 1n)
      throw new Error('runner custody');
    runnerOwner = snapshot(request.runner);
    if (crypto.createHash('sha256').update(runnerOwner.content).digest('hex') !== RUNNER_HASH)
      throw new Error('runner hash');
    check();
    const output = await inventory(request.runner, request.docker);
    check();
    verifyRunner();
    JSON.parse(output);
    succeeded = true;
    release();
    process.stdout.write(output + '\n');
  } catch (error) {
    if (host && !pendingMade && !succeeded) remove(lock, host);
    else if (!succeeded && error.routine && host && mutex && markerOwner && runnerOwner) release();
    throw error;
  }
}
main().catch(() => { console.error('inventory refused; inspect custody'); process.exitCode = 1; });
