'use strict';

// Inventory only. Trusted local executable and exclusive writers are required.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function bounded(executable, args, input, timeout, limit) {
  return new Promise((resolve, reject) => {
    const child = require('node:child_process').spawn(executable, args,
      { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    const buffers = [];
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
    const timer = setTimeout(() => finish(new Error('timeout')), timeout);
    child.on('error', () => finish(new Error('spawn')));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > limit) finish(new Error('output limit'));
      else buffers.push(chunk);
    });
    child.stderr.on('data', chunk => {
      size += chunk.length;
      if (size > limit) finish(new Error('output limit'));
    });
    child.stdin.on('error', () => finish(new Error('stdin')));
    child.on('close', code => code === 0
      ? finish(null, Buffer.concat(buffers).toString('utf8'))
      : finish(new Error('exit')));
    child.stdin.end(input);
  });
}

async function inventoryRunner(run) {
  const fail = () => { throw new Error('invalid inventory'); };
  const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : fail();
  const name = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(value) ? value : fail();
  const optionalName = value => value == null ? null : name(value);
  const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : fail();
  const input = [];
  for await (const chunk of process.stdin) {
    input.push(chunk);
    if (input.reduce((sum, item) => sum + item.length, 0) > 4096) fail();
  }
  const request = object(JSON.parse(Buffer.concat(input).toString('utf8')));
  if (typeof request.docker !== 'string' || !require('node:path').isAbsolute(request.docker)
      || request.docker.includes('\0')) fail();
  const docker = args => run(request.docker, args, '', 5000, 4 * 1024 * 1024);
  async function ids() {
    const text = await docker(['ps', '--all', '--quiet', '--no-trunc']);
    const result = text.trim() ? text.trim().split(/\r?\n/).map(id).sort() : [];
    if (!result.length || result.length > 256 || new Set(result).size !== result.length) fail();
    return result;
  }
  function project(raw) {
    const item = object(raw), state = object(item.State), config = object(item.Config);
    const labels = config.Labels == null ? {} : object(config.Labels);
    const networkSettings = object(item.NetworkSettings);
    const nets = networkSettings.Networks == null ? {} : object(networkSettings.Networks);
    const networks = Object.entries(nets).map(([key, value]) => {
      const aliases = object(value).Aliases;
      if (aliases != null && !Array.isArray(aliases)) fail();
      return { name: name(key), aliases: (aliases || []).map(name).sort() };
    }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    if (typeof item.Name !== 'string' || !item.Name.startsWith('/')) fail();
    const image = item.Image;
    if (typeof image !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(image)) fail();
    if (typeof state.Running !== 'boolean') fail();
    const health = state.Health == null ? null : object(state.Health).Status;
    if (health !== null && !['starting', 'healthy', 'unhealthy'].includes(health)) fail();
    const startedAt = state.StartedAt;
    if (typeof startedAt !== 'string'
        || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(startedAt)
        || Number.isNaN(Date.parse(startedAt))) fail();
    const icon = labels['net.unraid.docker.icon'] == null ? null : labels['net.unraid.docker.icon'];
    if (icon !== null && (typeof icon !== 'string'
        || !/^file:\/\/\/[A-Za-z0-9._/-]{1,2048}$/.test(icon))) fail();
    return { id: id(item.Id), name: name(item.Name.slice(1)), imageId: image,
      running: state.Running, health, startedAt,
      composeProject: optionalName(labels['com.docker.compose.project']),
      composeService: optionalName(labels['com.docker.compose.service']), icon, networks };
  }
  async function snapshot() {
    const before = await ids();
    const raw = before.length ? JSON.parse(await docker(['inspect', '--type', 'container', ...before])) : [];
    if (!Array.isArray(raw)) fail();
    const items = raw.map(project).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (JSON.stringify(items.map(item => item.id)) !== JSON.stringify(before)) fail();
    if (JSON.stringify(await ids()) !== JSON.stringify(before)) fail();
    return items;
  }
  const first = await snapshot();
  const second = await snapshot();
  if (JSON.stringify(first) !== JSON.stringify(second)) fail();
  process.stdout.write(JSON.stringify({ containers: first }));
}

const RUNNER = `(${inventoryRunner.toString()})(${bounded.toString()}).catch(() => { process.exitCode = 1; });`;
const RUNNER_HASH = crypto.createHash('sha256').update(RUNNER).digest('hex');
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
      || request.docker.includes('\0')) throw new Error('input');
  const root = request.root;
  const recovery = path.join(root, 'recovery'), requests = path.join(root, 'requests');
  if (!fs.lstatSync(recovery).isDirectory() || !fs.lstatSync(requests).isDirectory())
    throw new Error('directories');
  const lock = path.join(recovery, 'host.lock'), pending = path.join(requests, 'pending.lock');
  const pendingJson = path.join(requests, 'pending.json');
  const marker = path.join(recovery, 'native-inventory.json');
  const maintenance = path.join(recovery, 'native-maintenance.json');
  const stage = path.join(recovery, 'native-inventory-runner.js');
  const ownerFile = path.join(pending, 'owner.json');
  let host, mutex, markerOwner, stageOwner, pendingMade = false, succeeded = false;
  const check = () => {
    verify(lock, host);
    verifyPending(pending, mutex);
    verify(marker, markerOwner);
    if (exists(pendingJson) || exists(maintenance)) throw new Error('foreign marker');
  };
  try {
    host = create(lock, String(process.pid));
    if ([pending, pendingJson, marker, maintenance, stage].some(exists)) throw new Error('foreign marker');
    fs.mkdirSync(pending, { mode: 0o700 });
    pendingMade = true;
    const stat = fs.lstatSync(pending, { bigint: true });
    if (!stat.isDirectory()) throw new Error('pending');
    const token = create(ownerFile, JSON.stringify({ pid: process.pid, nonce: crypto.randomUUID() }));
    mutex = { dev: stat.dev, ino: stat.ino, token };
    verify(lock, host);
    verifyPending(pending, mutex);
    if ([pendingJson, marker, maintenance, stage].some(exists)) throw new Error('foreign marker');
    markerOwner = create(marker, JSON.stringify({ pid: process.pid, nonce: crypto.randomUUID() }));
    check();
    stageOwner = create(stage, RUNNER);
    check();
    verify(stage, stageOwner);
    const source = fs.readFileSync(stage, 'utf8');
    if (crypto.createHash('sha256').update(source).digest('hex') !== RUNNER_HASH) throw new Error('runner');
    const output = await bounded(process.execPath, ['-e', source],
      JSON.stringify({ docker: request.docker }), 40000, 4 * 1024 * 1024);
    check();
    verify(stage, stageOwner);
    JSON.parse(output);
    succeeded = true;
    remove(stage, stageOwner);
    remove(marker, markerOwner);
    verify(lock, host);
    verifyPending(pending, mutex);
    if ([pendingJson, marker, maintenance, stage].some(exists)) throw new Error('foreign marker');
    remove(ownerFile, mutex.token);
    fs.rmdirSync(pending);
    remove(lock, host);
    process.stdout.write(output + '\n');
  } catch (error) {
    // Before owning a pending directory, release only our host lock.
    // Any later failure leaves remaining custody for explicit inspection.
    if (host && !pendingMade && !succeeded) remove(lock, host);
    throw error;
  }
}
main().catch(() => { console.error('inventory refused; inspect custody'); process.exitCode = 1; });
