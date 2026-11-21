'use strict';

// Synthetic Linux qualification only. No Docker commands or external endpoints.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const RUNNER = `'use strict';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const request = JSON.parse(input);
  if (request.action !== 'inventory') throw new Error('Unsupported request');
  process.stdout.write(JSON.stringify({
    synthetic: true,
    containers: [
      { name: 'athena-db', service: 'postgresql' },
      { name: 'athena-redis', service: 'redis' },
      { name: 'athena-worker', service: 'worker' },
      { name: 'athena-release', service: 'release' },
      { name: 'frost-helper', service: 'helper' },
      { name: 'openclaw', service: 'unmanaged' },
      { name: 'ollama', service: 'unmanaged' }
    ]
  }));
});
`;
const RUNNER_HASH = crypto.createHash('sha256').update(RUNNER).digest('hex');
const MARKERS = ['recovery/native-inventory.json', 'recovery/native-maintenance.json',
  'requests/pending.json', 'requests/pending.lock'];

function exists(file) {
  try { fs.lstatSync(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function snapshot(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error(`Not a regular file: ${file}`);
  return { dev: stat.dev, ino: stat.ino, content: fs.readFileSync(file, 'utf8') };
}
function same(file, owned) {
  try {
    const now = snapshot(file);
    return now.dev === owned.dev && now.ino === owned.ino && now.content === owned.content;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
function createOwned(file, text) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
    const stat = fs.fstatSync(fd);
    return { dev: stat.dev, ino: stat.ino, content: text };
  } finally { fs.closeSync(fd); }
}
function removeOwned(file, owned) {
  if (!owned || !same(file, owned)) return false;
  // This check and unlink are not atomic against an uncooperative path replacer.
  fs.unlinkSync(file);
  return true;
}
function ensureOwned(file, owned) {
  if (!same(file, owned)) throw new Error(`Ownership lost: ${file}`);
}
function refuseMarkers(root, ownMarker) {
  for (const relative of MARKERS) {
    const file = path.join(root, relative);
    if (relative === MARKERS[0] && ownMarker) {
      ensureOwned(file, ownMarker);
    } else if (exists(file)) {
      throw new Error(`Foreign marker: ${relative}`);
    }
  }
}
function pause(label, enabled) {
  if (label !== enabled) return Promise.resolve();
  return new Promise(resolve => {
    process.send({ event: label });
    process.once('message', resolve);
  });
}
function readInput() {
  return new Promise((resolve, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { text += chunk; });
    process.stdin.on('end', () => {
      try { resolve(JSON.parse(text)); } catch (error) { reject(error); }
    });
    process.stdin.on('error', reject);
  });
}
function runRunner(source) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', source], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', error = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(JSON.parse(output)) :
      reject(new Error(`Inventory runner failed (${code}): ${error}`)));
    child.stdin.end(JSON.stringify({ action: 'inventory' }));
  });
}
async function guard(request) {
  const root = request.root;
  const lock = path.join(root, 'recovery/host.lock');
  const marker = path.join(root, MARKERS[0]);
  const staged = path.join(root, 'recovery/fixture-inventory-runner.js');
  let ownedLock, ownedMarker, ownedStage;
  try {
    ownedLock = createOwned(lock, String(process.pid));
    refuseMarkers(root);
    ownedMarker = createOwned(marker, JSON.stringify({ fixture: true, pid: process.pid }));
    await pause('locked', request.pause);
    ensureOwned(lock, ownedLock);
    refuseMarkers(root, ownedMarker);
    ownedStage = createOwned(staged, RUNNER);
    await pause('staged', request.pause);
    ensureOwned(lock, ownedLock);
    refuseMarkers(root, ownedMarker);
    ensureOwned(staged, ownedStage);
    const source = fs.readFileSync(staged, 'utf8');
    if (crypto.createHash('sha256').update(source).digest('hex') !== RUNNER_HASH)
      throw new Error('Staged runner checksum mismatch');
    const result = await runRunner(source);
    ensureOwned(lock, ownedLock);
    refuseMarkers(root, ownedMarker);
    ensureOwned(staged, ownedStage);
    return result;
  } finally {
    // Foreign replacements are retained. Even own state is retained if lock custody was lost.
    if (ownedLock && same(lock, ownedLock)) {
      if (ownedStage) removeOwned(staged, ownedStage);
      if (ownedMarker) removeOwned(marker, ownedMarker);
      removeOwned(lock, ownedLock);
    }
  }
}
async function updater(root, repo) {
  const { withHostLock } = require(path.join(repo, 'scripts/athena-host.js'));
  await withHostLock(root, async () => {
    process.send({ event: 'updater-locked' });
    await new Promise(resolve => process.once('message', resolve));
  });
}
function child(mode, input, repo) {
  const args = [__filename, mode];
  if (repo) args.push(repo);
  const proc = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  let stdout = '', stderr = '';
  proc.stdout.on('data', chunk => { stdout += chunk; });
  proc.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  proc.stdin.end(JSON.stringify(input));
  return { proc, done };
}
function event(proc, name) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out awaiting ${name}`)), 5000);
    proc.once('message', message => {
      clearTimeout(timeout);
      if (message.event !== name) reject(new Error(`Unexpected event: ${JSON.stringify(message)}`));
      else resolve();
    });
    proc.once('exit', () => { clearTimeout(timeout); reject(new Error(`Exited before ${name}`)); });
  });
}
function rootFixture(base) {
  const root = fs.mkdtempSync(path.join(base, 'fixture-'));
  fs.mkdirSync(path.join(root, 'recovery'));
  fs.mkdirSync(path.join(root, 'requests'));
  return root;
}
function requireFailure(result, text) {
  assert.notEqual(result.code, 0, 'expected failure');
  assert.match(result.stderr, text);
}
async function qualify() {
  if (process.platform !== 'linux') throw new Error('Linux required');
  const base = fs.mkdtempSync(path.join(__dirname, 'qualification-'));
  const report = [];
  const ok = text => { report.push(text); console.log(`PASS ${text}`); };
  const guardChild = (root, pause) => child('guard', { root, pause });
  try {
    let root = rootFixture(base);
    let result = await guardChild(root).done;
    assert.equal(result.code, 0, result.stderr);
    const inventory = JSON.parse(result.stdout);
    assert.equal(inventory.synthetic, true);
    assert.deepEqual(inventory.containers.map(item => item.service),
      ['postgresql', 'redis', 'worker', 'release', 'helper', 'unmanaged', 'unmanaged']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'recovery')), []);
    ok('synthetic inventory; clean release of owned lock, marker, and staged runner');

    root = rootFixture(base);
    let holder = guardChild(root, 'locked');
    await event(holder.proc, 'locked');
    assert.equal(fs.readFileSync(path.join(root, 'recovery/host.lock'), 'utf8'), String(holder.proc.pid));
    requireFailure(await guardChild(root).done, /EEXIST/);
    let actual = child('updater', { root }, process.cwd());
    requireFailure(await actual.done, /EEXIST/);
    holder.proc.send('continue');
    assert.equal((await holder.done).code, 0);
    actual = child('updater', { root }, process.cwd());
    await event(actual.proc, 'updater-locked');
    requireFailure(await guardChild(root).done, /EEXIST/);
    actual.proc.send('continue');
    assert.equal((await actual.done).code, 0);
    ok('exclusive contention in both directions with actual updater PID lock');

    root = rootFixture(base);
    holder = guardChild(root, 'locked');
    await event(holder.proc, 'locked');
    const lock = path.join(root, 'recovery/host.lock');
    fs.renameSync(lock, `${lock}.displaced`);
    fs.writeFileSync(lock, '999999');
    holder.proc.send('continue');
    requireFailure(await holder.done, /Ownership lost/);
    assert.equal(fs.readFileSync(lock, 'utf8'), '999999');
    assert.equal(exists(path.join(root, MARKERS[0])), true);
    ok('foreign lock replacement retained; custody loss leaves recovery evidence');

    root = rootFixture(base);
    holder = guardChild(root, 'locked');
    await event(holder.proc, 'locked');
    const changedLock = path.join(root, 'recovery/host.lock');
    const beforeChange = fs.statSync(changedLock);
    fs.writeFileSync(changedLock, '888888');
    assert.equal(fs.statSync(changedLock).ino, beforeChange.ino);
    holder.proc.send('continue');
    requireFailure(await holder.done, /Ownership lost/);
    assert.equal(fs.readFileSync(changedLock, 'utf8'), '888888');
    ok('in-place lock content modification is detected and retained');

    root = rootFixture(base);
    holder = guardChild(root, 'locked');
    await event(holder.proc, 'locked');
    const deadPid = holder.proc.pid;
    holder.proc.kill('SIGKILL');
    assert.equal((await holder.done).signal, 'SIGKILL');
    requireFailure(await guardChild(root).done, /EEXIST/);
    assert.throws(() => process.kill(deadPid, 0), error => error.code === 'ESRCH');
    const staleLock = path.join(root, 'recovery/host.lock');
    const staleMarker = path.join(root, MARKERS[0]);
    const inspectedLock = snapshot(staleLock), inspectedMarker = snapshot(staleMarker);
    assert.equal(inspectedLock.content, String(deadPid));
    assert.equal(JSON.parse(inspectedMarker.content).pid, deadPid);
    assert.equal(removeOwned(staleMarker, inspectedMarker), true);
    assert.equal(removeOwned(staleLock, inspectedLock), true);
    assert.equal((await guardChild(root).done).code, 0);
    ok('SIGKILL retains evidence and blocks until explicit inspection and fixture settlement');

    for (const relative of MARKERS) {
      root = rootFixture(base);
      const marker = path.join(root, relative);
      if (relative.endsWith('.lock')) fs.mkdirSync(marker);
      else fs.writeFileSync(marker, 'foreign');
      requireFailure(await guardChild(root).done, /Foreign marker/);
      assert.equal(exists(marker), true);
      assert.equal(exists(path.join(root, 'recovery/host.lock')), false);
    }
    ok('all four foreign markers block, remain intact, and do not strand our host lock');

    root = rootFixture(base);
    holder = guardChild(root, 'staged');
    await event(holder.proc, 'staged');
    const stage = path.join(root, 'recovery/fixture-inventory-runner.js');
    fs.renameSync(stage, `${stage}.displaced`);
    fs.writeFileSync(stage, 'throw new Error("untrusted");');
    holder.proc.send('continue');
    requireFailure(await holder.done, /Ownership lost/);
    assert.equal(fs.readFileSync(stage, 'utf8'), 'throw new Error("untrusted");');
    ok('staged runner replacement is rejected and foreign file retained');

    root = rootFixture(base);
    holder = guardChild(root, 'staged');
    await event(holder.proc, 'staged');
    const changedStage = path.join(root, 'recovery/fixture-inventory-runner.js');
    const stageInode = fs.statSync(changedStage).ino;
    fs.writeFileSync(changedStage, 'throw new Error("tampered");');
    assert.equal(fs.statSync(changedStage).ino, stageInode);
    holder.proc.send('continue');
    requireFailure(await holder.done, /Ownership lost/);
    assert.equal(fs.readFileSync(changedStage, 'utf8'), 'throw new Error("tampered");');
    ok('in-place runner tampering is rejected and retained');

    root = rootFixture(base);
    holder = guardChild(root, 'locked');
    await event(holder.proc, 'locked');
    const pending = path.join(root, 'requests/pending.lock');
    const { enqueue } = require(path.join(process.cwd(), 'lib/updateSpool.js'));
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(root, 'requests') },
      { version: '0.0.0', image: 'synthetic-image' });
    holder.proc.send('continue');
    requireFailure(await holder.done, /Foreign marker/);
    assert.equal(exists(pending), true);
    assert.equal(exists(path.join(root, 'requests/pending.json')), true);
    ok('real enqueue ignores host.lock; detected on recheck and both request markers retained');
    console.log(`RESULT ${report.length} scenarios passed; fixture only, not production authorization`);
  } finally {
    fs.rmSync(base, { recursive: true });
  }
}

(async () => {
  const mode = process.argv[2];
  if (mode === 'guard') console.log(JSON.stringify(await guard(await readInput())));
  else if (mode === 'updater') await updater((await readInput()).root, process.argv[3]);
  else if (!mode) await qualify();
  else throw new Error('Unknown mode');
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
