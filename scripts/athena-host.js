#!/usr/bin/env node
'use strict';

// Host-only CLI. Never import this module into the web process.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isIP } = require('node:net');
const { spawnSync } = require('node:child_process');
const { atomicJson, readJson } = require('../lib/updateSpool');
const { SEMVER, REPOSITORY, compareVersions, fetchRelease, readBoundedJson } = require('../lib/platformRelease');

const CHECKPOINT = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
function healthOrigin(config) {
  const host = config.healthHost === undefined ? '127.0.0.1' : config.healthHost;
  const family = typeof host === 'string' ? isIP(host) : 0;
  let permitted = false;
  if (family === 4) {
    const [a, b] = host.split('.').map(Number);
    permitted = a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  } else if (family === 6 && !host.includes('%')) {
    const normalized = new URL(`http://[${host}]`).hostname;
    permitted = normalized === '[::1]' || /^\[f[cd][a-f0-9]{2}:/.test(normalized);
  }
  if (!permitted) throw new Error('Health host must be a private or loopback IP literal');
  return `http://${family === 6 ? `[${host}]` : host}:${config.port}`;
}
function digest(file) {
  const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function command(program, args, { outputFile, inputFile, input, env, timeout = 300000, capture = true } = {}) {
  const out = outputFile ? fs.openSync(outputFile, 'wx', 0o600) : null;
  const inputFd = inputFile ? fs.openSync(inputFile, 'r') : null;
  try {
    if (env !== undefined && (!env || typeof env !== 'object' || Array.isArray(env)
        || Object.keys(env).some(key => !['OPENCLAW_GATEWAY_URL', 'OPENCLAW_GATEWAY_PASSWORD'].includes(key))
        || Object.values(env).some(value => typeof value !== 'string'))) {
      throw new Error('Unsupported private command environment');
    }
    const result = spawnSync(program, args, {
      shell: false, timeout, maxBuffer: 1024 * 1024,
      stdio: [inputFd ?? (input !== undefined ? 'pipe' : 'ignore'), out ?? (capture ? 'pipe' : 'ignore'), 'pipe'],
      encoding: 'utf8', ...(input !== undefined ? { input } : {}),
      ...(env ? { env: { ...process.env, ...env } } : {}),
    });
    // Do not include stdout/stderr or args: database tools can echo credentials/content.
    if (result.error || result.status !== 0) throw new Error(`${program} failed (${result.error?.code || result.status})`);
    return result.stdout?.trim() || '';
  } finally {
    if (out !== null) { fs.fsyncSync(out); fs.closeSync(out); }
    if (inputFd !== null) fs.closeSync(inputFd);
  }
}

function loadConfig(file) {
  const config = readJson(file);
  if (!config || !path.isAbsolute(config.root) || !REPOSITORY.test(config.repository)
      || !/^[a-z][a-z0-9_-]{0,40}$/.test(config.project)
      || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535
      || ![undefined, 'existing-compose'].includes(config.driver)
      || (config.driver !== 'existing-compose' && !/^[a-f0-9]{64}$/.test(config.composeSha256))) throw new Error('Invalid host configuration');
  healthOrigin(config);
  const url = new URL(config.manifestUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid manifest URL');
  config.root = fs.realpathSync(config.root);
  config.publicKey = fs.readFileSync(path.join(config.root, 'release-public.pem'), 'utf8');
  config.url = url.href;
  if (config.githubTokenFile && (!path.isAbsolute(config.githubTokenFile)
      || !config.githubTokenFile.startsWith(config.root + path.sep))) {
    throw new Error('GitHub release credentials must remain inside the private lifecycle root');
  }
  if (config.driver === 'existing-compose') require('./athena-existing-driver').validateReview(config);
  return config;
}

async function waitForHealth(config, version, verifyDatabase, readHealthJson = readBoundedJson) {
  const base = healthOrigin(config);
  for (let i = 0; i < 30; i++) {
    try {
      const h = await readHealthJson(`${base}/api/health`, { timeoutMs: 2000 });
      const v = await readHealthJson(`${base}/api/version`, { timeoutMs: 2000 });
      if (h.status === 'ok' && v.version === version) { verifyDatabase(); return; }
    } catch {
      // Retry bounded readiness probes; final failure is surfaced to the journal.
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Health/version/database verification failed');
}

function createDockerDriver(config, run = command) {
  const root = config.root;
  const compose = (...args) => run('docker', ['compose', '--project-name', config.project, '--project-directory', root,
    '-f', path.join(root, 'compose.yaml'), '-f', path.join(root, 'active-image.json'), ...args]);
  function validateConfig(recovering = false) {
    if (digest(path.join(root, 'compose.yaml')) !== config.composeSha256) throw new Error('Compose changed: operator review and repin required');
    for (const name of ['state', 'requests', 'status', 'recovery']) {
      if (recovering && name === 'state' && !fs.existsSync(path.join(root, name))) continue;
      if (!fs.lstatSync(path.join(root, name)).isDirectory() || fs.lstatSync(path.join(root, name)).isSymbolicLink()) {
        throw new Error('Managed instance directories must not be symlinks');
      }
    }
    if (!recovering) compose('config', '--quiet');
  }
  function preflight() {
    validateConfig();
    compose('exec', '-T', 'db', 'pg_isready', '-U', 'athena', '-d', 'athena');
    const cid = compose('ps', '-q', 'app');
    if (!/^[a-f0-9]{12,64}$/.test(cid)) throw new Error('Exactly one running app container is required');
    const id = run('docker', ['inspect', '--format', '{{.Image}}', cid]);
    if (!IMAGE_ID.test(id)) throw new Error('Cannot identify installed image');
    const version = compose('exec', '-T', 'app', 'node', '-p', "require('/app/package.json').version");
    if (!SEMVER.test(version)) throw new Error('Cannot identify installed version');
    return { image: id, version };
  }
  function imageId(image) {
    const id = run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]);
    if (!IMAGE_ID.test(id)) throw new Error('Cannot identify candidate image');
    return id;
  }
  function select(image) {
    atomicJson(path.join(root, 'active-image.json'), { services: { app: { image } } });
  }
  async function health(version) {
    return waitForHealth(config, version, () => compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena',
      '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT 1'));
  }
  return {
    preflight, validateConfig, select, health, imageId,
    releaseImageId: release => require('../lib/platformReleaseArchive').releaseImageId(release, run),
    prepareRelease(release) {
      return release.schemaVersion === 2
        ? require('../lib/platformReleaseArchive').prepareReleaseImage(config, release, run)
        : this.pull(release.image);
    },
    stop(recovering = false) {
      if (!recovering) return compose('stop', 'app');
      const output = run('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${config.project}`,
        '--filter', 'label=com.docker.compose.service=app']);
      if (!output) return; // A failed restore may already have removed/stopped the app.
      const ids = output.split(/\r?\n/);
      if (ids.length > 8 || ids.some(id => !/^[a-f0-9]{12,64}$/.test(id))) throw new Error('Cannot isolate recovery app containers');
      // Include an orphaned schema-only one-off container if its Docker client was interrupted.
      run('docker', ['stop', ...ids]);
    },
    start: () => compose('up', '-d', '--no-build', '--force-recreate', 'app'),
    pull(image) {
      run('docker', ['pull', image]);
      const version = run('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node', image,
        '-p', "require('/app/package.json').version"]);
      return version;
    },
    backup(dir, installed) {
      run('docker', ['save', installed.image], { outputFile: path.join(dir, 'app-image.tar') });
      run('tar', ['-tf', path.join(dir, 'app-image.tar')], { capture: false });
      const cid = compose('ps', '-q', 'db');
      if (!/^[a-f0-9]{12,64}$/.test(cid)) throw new Error('Cannot identify database container');
      run('docker', ['exec', cid, 'pg_dump', '-U', 'athena', '-d', 'athena', '-Fc'],
        { outputFile: path.join(dir, 'database.dump') });
      run('docker', ['exec', '-i', cid, 'pg_restore', '--list'],
        { inputFile: path.join(dir, 'database.dump') });
    },
    snapshot(dir) {
      run('tar', ['-czf', path.join(dir, 'state.tar.gz'), '-C', root, 'state']);
      run('tar', ['-tzf', path.join(dir, 'state.tar.gz')], { capture: false });
    },
    migrate: () => compose('run', '--rm', '--no-deps', '--entrypoint', 'node', 'app', 'migrate/platform.js'),
    restore(dir, checkpoint) {
      run('docker', ['load', '--input', path.join(dir, 'app-image.tar')]);
      // Restore env/config first so recovery also works after an interruption between rename and extraction.
      if (fs.existsSync(path.join(root, 'state'))) {
        fs.renameSync(path.join(root, 'state'), path.join(root, 'recovery', `displaced-${crypto.randomUUID()}`));
      }
      run('tar', ['-xzf', path.join(dir, 'state.tar.gz'), '-C', root]);
      const cid = compose('ps', '-q', 'db');
      if (!/^[a-f0-9]{12,64}$/.test(cid)) throw new Error('Cannot identify database container');
      const exists = run('docker', ['exec', cid, 'psql', '-U', 'athena', '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-Atc', "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='athena')::text"]);
      if (exists === 'true') {
        const displaced = path.join(root, 'recovery', `displaced-${crypto.randomUUID()}.database.dump`);
        run('docker', ['exec', cid, 'pg_dump', '-U', 'athena', '-d', 'athena', '-Fc'], { outputFile: displaced });
        run('docker', ['exec', '-i', cid, 'pg_restore', '--list'], { inputFile: displaced, capture: false });
      } else if (exists !== 'false') throw new Error('Cannot determine managed database existence');
      // --clean only drops objects present in the old dump; a full restore must also remove newer objects.
      run('docker', ['exec', cid, 'psql', '-U', 'athena', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1',
        '-c', 'DROP DATABASE IF EXISTS athena WITH (FORCE)', '-c', 'CREATE DATABASE athena OWNER athena']);
      run('docker', ['exec', '-i', cid, 'pg_restore', '-U', 'athena', '-d', 'athena',
        '--exit-on-error', '--single-transaction'],
      { inputFile: path.join(dir, 'database.dump') });
      select(checkpoint.image);
    },
  };
}

function createHostDriver(config) {
  const base = createDockerDriver(config);
  return config.driver === 'existing-compose'
    ? require('./athena-existing-driver').createExistingDriver(config, command, digest, base, waitForHealth) : base;
}

function withHostLock(root, fn) {
  const lock = path.join(root, 'recovery', 'host.lock');
  const fd = fs.openSync(lock, 'wx', 0o600);
  fs.writeFileSync(fd, String(process.pid)); fs.fsyncSync(fd); fs.closeSync(fd);
  return Promise.resolve().then(fn).finally(() => fs.unlinkSync(lock));
}

function createHostUpdater(config, driver = createHostDriver(config), getRelease = fetchRelease) {
  const root = config.root, statusDir = path.join(root, 'status'), requestDir = path.join(root, 'requests');
  const journalFile = path.join(statusDir, 'operation.json');
  let journal = readJson(journalFile);
  function record(patch) {
    journal = { ...journal, ...patch, changedAt: new Date().toISOString() };
    atomicJson(journalFile, journal, 0o644);
  }
  function heartbeat(ready) {
    atomicJson(path.join(statusDir, 'executor.json'), { ready, checkedAt: new Date().toISOString() }, 0o644);
  }
  function withLock(fn) {
    return withHostLock(root, fn);
  }
  function validateCheckpoint(name) {
    if (!CHECKPOINT.test(name)) throw new Error('Explicit valid checkpoint name required');
    const dir = path.join(root, 'recovery', name), manifest = readJson(path.join(dir, 'checkpoint.json'));
    if (!manifest || manifest.name !== name || !SEMVER.test(manifest.version) || !IMAGE_ID.test(manifest.image)) {
      throw new Error('Incomplete checkpoint');
    }
    for (const file of ['app-image.tar', 'database.dump', 'state.tar.gz']) {
      const full = path.join(dir, file), stat = fs.lstatSync(full);
      if (!stat.isFile() || stat.size === 0 || digest(full) !== manifest.sha256[file]) throw new Error('Checkpoint checksum mismatch');
    }
    return { dir, manifest };
  }
  function checkpoint(name, installed) {
    if (!CHECKPOINT.test(name)) throw new Error('Explicit valid checkpoint name required');
    const dir = path.join(root, 'recovery', name);
    fs.mkdirSync(dir, { mode: 0o700 });
    driver.backup(dir, installed);
    driver.snapshot(dir);
    const files = ['app-image.tar', 'database.dump', 'state.tar.gz'];
    for (const file of files) {
      const full = path.join(dir, file);
      if (!fs.statSync(full).size) throw new Error('Empty checkpoint artifact');
      const fd = fs.openSync(full, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    atomicJson(path.join(dir, 'checkpoint.json'), {
      schemaVersion: 1, name, ...installed, createdAt: new Date().toISOString(),
      sha256: Object.fromEntries(files.map(file => [file, digest(path.join(dir, file))])),
    });
    return name;
  }
  async function restore(name) {
    if (!CHECKPOINT.test(name)) throw new Error('Explicit valid checkpoint name required');
    record({ state: 'running', phase: 'rollback', checkpoint: name });
    try {
      const { dir, manifest } = validateCheckpoint(name);
      driver.validateConfig(true);
      driver.stop(true);
      driver.restore(dir, manifest);
      driver.start();
      await driver.health(manifest.version);
      record({ state: 'rolled_back', phase: 'verified', installedVersion: manifest.version });
    } catch (e) {
      record({ state: 'rollback_failed', phase: 'operator_recovery_required', error: e.message });
      throw e;
    }
  }
  function clearRequest() {
    fs.rmSync(path.join(requestDir, 'pending.json'), { force: true });
    if (fs.existsSync(path.join(requestDir, 'pending.lock'))) fs.rmdirSync(path.join(requestDir, 'pending.lock'));
  }
  async function tick() {
    return withLock(async () => {
      heartbeat(false);
      if (journal && ['running', 'recovery_required', 'rollback_failed'].includes(journal.state)) {
        record({ state: 'recovery_required', interruptedPhase: journal.interruptedPhase || journal.phase, phase: 'interrupted_operation' });
        throw new Error('Interrupted operation; explicit checkpoint recovery required');
      }
      const installed = driver.preflight();
      heartbeat(true);
      const request = readJson(path.join(requestDir, 'pending.json'));
      if (!request) return;
      heartbeat(false);
      const name = `update-${crypto.randomUUID()}`;
      record({ id: request.id, state: 'running', phase: 'prevalidation', checkpoint: null, error: null,
        originalVersion: installed.version, originalImage: installed.image, interruptedPhase: null });
      let stopped = false, completeCheckpoint = false;
      try {
        const release = await getRelease(config);
        const versionOrder = compareVersions(release.version, installed.version);
        if (!/^[a-f0-9-]{36}$/.test(request.id) || request.version !== release.version || request.image !== release.image
            || versionOrder < 0
            || compareVersions(installed.version, release.minimumVersion) < 0) throw new Error('Queued release is no longer valid or compatible');
        driver.validateRelease?.(release);
        const candidateVersion = driver.prepareRelease ? await driver.prepareRelease(release) : driver.pull(release.image);
        if (candidateVersion !== release.version) throw new Error('Image package version does not match signed release');
        const candidateImage = driver.releaseImageId ? driver.releaseImageId(release) : release.image;
        let sameVersionImageId = null;
        if (versionOrder === 0) {
          sameVersionImageId = driver.imageId(candidateImage);
          if (sameVersionImageId === installed.image) throw new Error('Same-version release must use a different image');
        }
        record({ phase: 'backup', checkpoint: name, targetVersion: release.version });
        driver.stop(); stopped = true;
        checkpoint(name, installed); completeCheckpoint = true;
        record({ phase: 'migration' });
        driver.select(candidateImage);
        if (release.migrationRequired) driver.migrate();
        record({ phase: 'restart' });
        driver.start();
        record({ phase: 'health' });
        await driver.health(release.version);
        if (sameVersionImageId) {
          const running = driver.preflight();
          if (running.version !== release.version || running.image !== sameVersionImageId) {
            throw new Error('Same-version deployment image verification failed');
          }
        }
        record({ state: 'succeeded', phase: 'verified', installedVersion: release.version });
      } catch (e) {
        record({ state: 'failed', error: e.message, reasonCode: e.code });
        if (completeCheckpoint) await restore(name);
        else if (stopped) {
          try { driver.start(); await driver.health(installed.version); record({ phase: 'original_verified' }); }
          catch (recoveryError) {
            record({ state: 'recovery_required', phase: 'original_restart_failed', error: recoveryError.message });
            throw recoveryError;
          }
        }
        throw e;
      } finally {
        if (!['running', 'recovery_required', 'rollback_failed'].includes(journal.state)) clearRequest();
      }
    });
  }
  return {
    tick, validateCheckpoint,
    backup: name => withLock(async () => {
      heartbeat(false);
      if (!CHECKPOINT.test(name) || fs.existsSync(path.join(root, 'recovery', name))) {
        throw new Error('A new explicit checkpoint name is required');
      }
      const installed = driver.preflight();
      record({ state: 'running', phase: 'backup', checkpoint: name, originalVersion: installed.version,
        originalImage: installed.image, interruptedPhase: null, error: null });
      driver.stop();
      try {
        checkpoint(name, installed);
        driver.start(); await driver.health(installed.version);
        record({ state: 'checkpoint_created', phase: 'verified', installedVersion: installed.version });
        return name;
      } catch (e) {
        record({ state: 'recovery_required', phase: 'backup', error: e.message });
        throw e;
      }
    }),
    restore: name => withLock(async () => {
      heartbeat(false);
      await restore(name);
      clearRequest();
    }),
    recoverOriginal: () => withLock(async () => {
      heartbeat(false);
      const phase = journal?.interruptedPhase || journal?.phase;
      if (!['prevalidation', 'backup'].includes(phase) || !IMAGE_ID.test(journal?.originalImage)
          || !SEMVER.test(journal?.originalVersion)) throw new Error('Original restart is only safe before migration; restore a verified checkpoint');
      driver.validateConfig();
      driver.select(journal.originalImage);
      driver.start(); await driver.health(journal.originalVersion);
      record({ state: 'failed', phase: 'original_verified' });
      clearRequest();
    }),
  };
}

async function main() {
  const [action, configFile, name] = process.argv.slice(2);
  if (process.platform !== 'linux') throw new Error('Host updater supports Linux Docker Compose only');
  if (!['tick', 'backup', 'restore', 'unlock', 'recover-original'].includes(action) || !configFile) throw new Error('Usage: athena-host.js tick|backup|restore|unlock|recover-original host.json [checkpoint-name]');
  const config = loadConfig(configFile);
  if (action === 'unlock') {
    const file = path.join(config.root, 'recovery', 'host.lock');
    const pid = Number(fs.readFileSync(file, 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('Invalid lock PID; operator inspection required');
    try { process.kill(pid, 0); } catch (e) {
      if (e.code !== 'ESRCH') throw e;
      fs.unlinkSync(file); return;
    }
    throw new Error('Updater PID still exists; refusing to unlock');
  }
  const updater = createHostUpdater(config);
  await (action === 'tick' ? updater.tick() : action === 'recover-original' ? updater.recoverOriginal() : updater[action](name));
  console.log(`Host ${action} completed`);
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { command, digest, loadConfig, healthOrigin, createDockerDriver, createHostDriver, createHostUpdater, withHostLock, waitForHealth, CHECKPOINT };
