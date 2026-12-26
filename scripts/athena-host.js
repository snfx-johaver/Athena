#!/usr/bin/env node
'use strict';

// Host-only CLI. Never import this module into the web process.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isIP } = require('node:net');
const { spawnSync } = require('node:child_process');
const { atomicJson, readJson, enqueue } = require('../lib/updateSpool');
const { SEMVER, REPOSITORY, ReleaseError, compareVersions, fetchRelease, readBoundedJson } = require('../lib/platformRelease');

const CHECKPOINT = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const FAILURE_REASONS = Object.freeze([
  'COMMAND_FAILED', 'RELEASE_CHECK_FAILED', 'RELEASE_SIGNATURE_INVALID', 'RELEASE_MANIFEST_INVALID',
  'RELEASE_ARCHIVE_INVALID', 'INVALID_UPDATE_SCHEDULE', 'INVALID_UPDATE_REQUEST', 'RELEASE_CHANGED',
  'DOWNGRADE_REFUSED', 'UPGRADE_UNSUPPORTED', 'RELEASE_VERSION_MISMATCH', 'RELEASE_IMAGE_INVALID',
  'SAME_VERSION_IMAGE_UNCHANGED', 'CHECKPOINT_INVALID', 'CHECKPOINT_INCOMPLETE', 'CHECKPOINT_INTEGRITY_FAILED',
  'DEPLOYMENT_IDENTITY_MISMATCH', 'INTERRUPTED_OPERATION',
  'APP_STATE_UNVERIFIABLE', 'NATIVE_INVENTORY_UNVERIFIABLE', 'PRESERVED_SERVICE_DRIFT',
  'APP_TASK_IN_FLIGHT', 'NATIVE_RUN_IN_FLIGHT', 'NATIVE_RUN_LINK_UNKNOWN', 'APP_EFFECT_IN_FLIGHT',
  'APPROVAL_TRANSITION_IN_FLIGHT', 'NATIVE_TASK_UNCORRELATED', 'TASK_RUN_STATE_INCONSISTENT',
  'NATIVE_MAINTENANCE_UNVERIFIABLE', 'NATIVE_MAINTENANCE_BUSY',
]);
const failureReasonSet = new Set(FAILURE_REASONS);
const PREFLIGHT_STAGES = new Set(['configuration', 'application', 'readiness', 'installed-version',
  'database-connection', 'database-identity', 'independent-services']);
function reasonError(reasonCode, message) {
  return Object.assign(new Error(message), { reasonCode });
}
function failureDetails(error, step) {
  const visited = new Set();
  let cause = error, reasonCode, commandName, preflightStage, exitCode = null;
  while (cause && !visited.has(cause)) {
    visited.add(cause);
    if (!reasonCode && failureReasonSet.has(cause.reasonCode)) reasonCode = cause.reasonCode;
    if (!reasonCode && failureReasonSet.has(cause.code)) reasonCode = cause.code;
    if (!reasonCode && cause instanceof ReleaseError) reasonCode = 'RELEASE_CHECK_FAILED';
    if (!preflightStage && step === 'preflight' && PREFLIGHT_STAGES.has(cause.preflightStage)) {
      preflightStage = cause.preflightStage;
    }
    if (!commandName && typeof cause.commandName === 'string' && /^[a-zA-Z0-9._-]+$/.test(cause.commandName)) {
      commandName = cause.commandName;
      exitCode = Number.isInteger(cause.exitCode) ? cause.exitCode : null;
    }
    cause = cause.cause;
  }
  const suffix = /^[a-z][a-z0-9-]{0,47}$/.test(step) ? step.toUpperCase().replaceAll('-', '_') : 'UNKNOWN';
  return { step, reasonCode: reasonCode || (commandName ? 'COMMAND_FAILED' : `UNCLASSIFIED_${suffix}`),
    command: commandName || null, exitCode, ...(preflightStage ? { preflightStage } : {}) };
}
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

function checkpointBytes(dir) {
  const seen = new Set();
  let bytes = 0n;
  function visit(file) {
    const stat = fs.lstatSync(file, { bigint: true });
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(path.join(file, name));
    } else if (stat.isFile()) {
      if (stat.nlink > 1n) {
        if (stat.ino === 0n) throw reasonError('CHECKPOINT_INCOMPLETE', 'Cannot identify checkpoint hard link');
        const key = `${stat.dev}:${stat.ino}`;
        if (seen.has(key)) return;
        seen.add(key);
      }
      bytes += stat.size;
      if (bytes > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw reasonError('CHECKPOINT_INCOMPLETE', 'Checkpoint size exceeds safe integer range');
      }
    } else {
      throw reasonError('CHECKPOINT_INCOMPLETE', 'Checkpoint contains a symlink or unsupported entry');
    }
  }
  visit(dir);
  return Number(bytes);
}

function command(program, args, { outputFile, inputFile, input, env, timeout = 300000, capture = true } = {}) {
  let out = null, inputFd = null, succeeded = false;
  try {
    out = outputFile ? fs.openSync(outputFile, 'wx', 0o600) : null;
    inputFd = inputFile ? fs.openSync(inputFile, 'r') : null;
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
    if (result.error || result.status !== 0) {
      const name = path.basename(program);
      const commandName = /^[a-zA-Z0-9._-]+$/.test(name) ? name : 'command';
      throw Object.assign(new Error(`${commandName} failed (${result.error?.code || result.status})`),
        { commandName, exitCode: Number.isInteger(result.status) ? result.status : null });
    }
    if (out !== null) fs.fsyncSync(out);
    succeeded = true;
    return result.stdout?.trim() || '';
  } finally {
    if (out !== null) {
      fs.closeSync(out);
      if (!succeeded) fs.unlinkSync(outputFile);
    }
    if (inputFd !== null) fs.closeSync(inputFd);
  }
}

function loadConfig(file) {
  const config = readJson(file);
  if (!config || !path.isAbsolute(config.root) || !REPOSITORY.test(config.repository)
      || !/^[a-z][a-z0-9_-]{0,40}$/.test(config.project)
      || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535
      || (config.autoApply !== undefined && typeof config.autoApply !== 'boolean')
      || (config.restoreDatabaseUser !== undefined && !config.existing)
      || (!config.existing && !/^[a-f0-9]{64}$/.test(config.composeSha256))) throw new Error('Invalid host configuration');
  delete config.driver;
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
  if (config.existing) require('./athena-existing-driver').validateReview(config);
  return config;
}

async function waitForHealth(config, version, verifyDatabase, readHealthJson = readBoundedJson) {
  const base = healthOrigin(config);
  let lastError;
  for (let i = 0; i < 30; i++) {
    try {
      const h = await readHealthJson(`${base}/api/health`, { timeoutMs: 2000 });
      const v = await readHealthJson(`${base}/api/version`, { timeoutMs: 2000 });
      if (h.status === 'ok' && v.version === version) { verifyDatabase(); return; }
    } catch (error) {
      lastError = error;
      // Retry bounded readiness probes; final failure is surfaced to the journal.
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Health/version/database verification failed', { cause: lastError });
}

function createDockerDriver(config, run = command) {
  const root = config.root;
  const operationFile = path.join(root, 'recovery', 'managed-operation.json');
  const compose = (...args) => run('docker', ['compose', '--project-name', config.project, '--project-directory', root,
    '-f', path.join(root, 'compose.yaml'), '-f', path.join(root, 'active-image.json'), ...args]);
  function databaseIdentity(id) {
    const identity = JSON.parse(run('docker', ['exec', id, 'psql', '-X', '-U', 'athena', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-Atc',
      "SELECT json_build_object('systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'oid',oid::text,'name',datname,'owner',pg_get_userbyid(datdba)) FROM pg_database WHERE datname='athena'"]));
    if (!identity || !/^\d+$/.test(identity.systemIdentifier) || !/^\d+$/.test(identity.oid)
        || identity.name !== 'athena' || identity.owner !== 'athena') throw new Error('Managed database identity unavailable');
    return identity;
  }
  function servicesSnapshot(knownServices) {
    const names = knownServices ? knownServices.map(value => value.name)
      : Object.keys(JSON.parse(compose('config', '--format', 'json')).services || {})
        .filter(name => name !== 'app').sort();
    if (!names.includes('db') || names.length > 64) throw new Error('Invalid managed independent inventory');
    const services = names.map(name => {
      const id = run('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${config.project}`,
        '--filter', `label=com.docker.compose.service=${name}`]);
      if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('Exactly one managed independent service required');
      const values = JSON.parse(run('docker', ['inspect', id]));
      const info = values[0];
      if (values.length !== 1 || !/^[a-f0-9]{64}$/.test(info?.Id) || !info.Id.startsWith(id)
          || !IMAGE_ID.test(info.Image) || info.State?.Running !== true
          || !Number.isFinite(Date.parse(info.State.StartedAt))
          || info.Config?.Labels?.['com.docker.compose.project'] !== config.project
          || info.Config.Labels['com.docker.compose.service'] !== name) throw new Error('Managed independent identity drift');
      return { name, id: info.Id, image: info.Image, startedAt: info.State.StartedAt,
        configurationSha256: crypto.createHash('sha256')
          .update(JSON.stringify(require('./athena-existing-driver').independentInvariant(info))).digest('hex'),
        networksSha256: crypto.createHash('sha256').update(JSON.stringify(info.NetworkSettings.Networks)).digest('hex') };
    });
    return { services, database: databaseIdentity(services.find(service => service.name === 'db').id) };
  }
  function operationBaseline() {
    if (fs.existsSync(operationFile)) {
      const stat = fs.lstatSync(operationFile);
      if (!stat.isFile() || stat.isSymbolicLink()
          || (process.platform === 'linux' && ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid()))) {
        throw new Error('Managed operation baseline must remain host-owned and private');
      }
    }
    const value = readJson(operationFile);
    if (value && (value.reviewHash !== config.composeSha256 || !/^[a-f0-9-]{36}$/.test(value.id)
        || !Array.isArray(value.services) || !value.services.length || !value.database)) {
      throw new Error('Invalid managed operation baseline');
    }
    return value;
  }
  function verifyOperation() {
    const saved = operationBaseline();
    if (saved) {
      if (digest(path.join(root, 'compose.yaml')) !== config.composeSha256) {
        throw new Error('Managed Compose changed during operation');
      }
      const { isDeepStrictEqual } = require('node:util');
      const current = servicesSnapshot(saved.services);
      if (!isDeepStrictEqual(current.services, saved.services) || !isDeepStrictEqual(current.database, saved.database)) {
        throw new Error('Managed independent service/database changed during operation');
      }
    }
  }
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
    const installed = observeInstalled();
    const app = compose('ps', '-q', 'app');
    require('./athena-existing-driver').reconcileBeforePreflight(run, root, app, installed.version);
    return installed;
  }
  function observeInstalled() {
    const cid = compose('ps', '-q', 'app');
    if (!/^[a-f0-9]{12,64}$/.test(cid)) throw new Error('Exactly one running app container is required');
    const id = run('docker', ['inspect', '--format', '{{.Image}}', cid]);
    if (!IMAGE_ID.test(id)) throw new Error('Cannot identify installed image');
    const version = compose('exec', '-T', 'app', 'node', '-p', "require('/app/package.json').version");
    if (!SEMVER.test(version)) throw new Error('Cannot identify installed version');
    const labels = JSON.parse(run('docker', ['inspect', '--format', '{{json .Config.Labels}}', cid]));
    const revision = labels?.['org.opencontainers.image.revision'];
    return { image: id, version, sourceRevision: /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision || '') ? revision : null };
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
  const driver = {
    preflight, observeInstalled, validateConfig, select, health, imageId,
    validateCheckpoint(checkpoint) {
      if (checkpoint.existingReviewSha256 !== undefined) throw new Error('Checkpoint belongs to an existing deployment driver');
    },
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
    start: () => compose('up', '-d', '--no-deps', '--no-build', '--force-recreate', 'app'),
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
      const saved = operationBaseline();
      if (saved) {
        const restored = databaseIdentity(cid);
        if (restored.systemIdentifier !== saved.database.systemIdentifier) throw new Error('Managed database system identity drift');
        atomicJson(operationFile, { ...saved, database: restored });
      }
      select(checkpoint.image);
    },
    beginOperation(id, recovering = false) {
      if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid managed operation identity');
      const saved = operationBaseline();
      if (saved) {
        if (!recovering || saved.id !== id) throw new Error('Managed operation requires explicit matching recovery');
        validateConfig(true); verifyOperation();
        return;
      }
      if (recovering) throw new Error('Missing managed operation baseline; explicit operator recovery required');
      validateConfig();
      atomicJson(operationFile, { id, reviewHash: config.composeSha256, ...servicesSnapshot() });
      verifyOperation();
    },
    endOperation(id, { admissionFailed = false } = {}) {
      const saved = operationBaseline();
      if (!saved && admissionFailed) return;
      if (saved?.id !== id) throw new Error('Managed operation baseline identity mismatch');
      validateConfig();
      verifyOperation();
      fs.unlinkSync(operationFile);
    },
  };
  for (const name of ['preflight', 'validateConfig', 'select', 'stop', 'start', 'backup', 'snapshot', 'migrate', 'restore', 'health']) {
    const method = driver[name];
    driver[name] = function (...args) {
      verifyOperation();
      const result = method.apply(this, args);
      if (result && typeof result.then === 'function') return result.then(value => { verifyOperation(); return value; });
      verifyOperation();
      return result;
    };
  }
  return driver;
}

function createHostDriver(config) {
  const base = createDockerDriver(config);
  return config.existing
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
  let journal = null, lastFailure = null;
  function record(patch, fresh = false) {
    if (patch.failure) lastFailure = patch.failure;
    journal = { ...(fresh ? {} : journal), ...patch, ...(lastFailure ? { lastFailure } : {}),
      changedAt: new Date().toISOString() };
    atomicJson(journalFile, journal, 0o644);
  }
  function heartbeat(ready, installed = null) {
    atomicJson(path.join(statusDir, 'executor.json'), { ready, installed: installed && {
      version: installed.version, image: installed.image, sourceRevision: installed.sourceRevision || null,
    }, checkedAt: new Date().toISOString() }, 0o644);
  }
  function verified(version, image) {
    const running = driver.observeInstalled ? driver.observeInstalled() : driver.preflight();
    if (running.version !== version || running.image !== image) {
      throw reasonError('DEPLOYMENT_IDENTITY_MISMATCH', 'Deployment image verification failed');
    }
    return { installedVersion: running.version, installedImage: running.image,
      sourceRevision: running.sourceRevision || null };
  }
  function withLock(fn) {
    return withHostLock(root, () => {
      journal = readJson(journalFile);
      lastFailure = journal?.lastFailure || (journal?.failure?.reasonCode ? journal.failure : null);
      return fn();
    });
  }
  function validateCheckpoint(name) {
    if (!CHECKPOINT.test(name)) throw reasonError('CHECKPOINT_INVALID', 'Explicit valid checkpoint name required');
    const dir = path.join(root, 'recovery', name), manifest = readJson(path.join(dir, 'checkpoint.json'));
    if (!manifest || manifest.name !== name || !SEMVER.test(manifest.version) || !IMAGE_ID.test(manifest.image)) {
      throw reasonError('CHECKPOINT_INCOMPLETE', 'Incomplete checkpoint');
    }
    for (const file of ['app-image.tar', 'database.dump', 'state.tar.gz']) {
      const full = path.join(dir, file), stat = fs.lstatSync(full);
      if (!stat.isFile() || stat.size === 0 || digest(full) !== manifest.sha256[file]) {
        throw reasonError('CHECKPOINT_INTEGRITY_FAILED', 'Checkpoint checksum mismatch');
      }
    }
    return { dir, manifest };
  }
  function checkpoint(name, installed) {
    if (!CHECKPOINT.test(name)) throw reasonError('CHECKPOINT_INVALID', 'Explicit valid checkpoint name required');
    const started = process.hrtime.bigint();
    const dir = path.join(root, 'recovery', name);
    fs.mkdirSync(dir, { mode: 0o700 });
    driver.backup(dir, installed);
    driver.snapshot(dir);
    const files = ['app-image.tar', 'database.dump', 'state.tar.gz'];
    for (const file of files) {
      const full = path.join(dir, file);
      if (!fs.statSync(full).size) throw reasonError('CHECKPOINT_INCOMPLETE', 'Empty checkpoint artifact');
      const fd = fs.openSync(full, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    atomicJson(path.join(dir, 'checkpoint.json'), {
      schemaVersion: 1, name, ...installed, createdAt: new Date().toISOString(),
      sha256: Object.fromEntries(files.map(file => [file, digest(path.join(dir, file))])),
    });
    const size = checkpointBytes(dir);
    return { checkpointBytes: size, checkpointDurationMs: Number(process.hrtime.bigint() - started) / 1e6 };
  }
  async function restore(name) {
    if (!CHECKPOINT.test(name)) throw reasonError('CHECKPOINT_INVALID', 'Explicit valid checkpoint name required');
    record({ state: 'running', phase: 'rollback', checkpoint: name });
    let step = 'restore-prevalidation';
    try {
      const { dir, manifest } = validateCheckpoint(name);
      driver.validateCheckpoint?.(manifest);
      driver.validateConfig(true);
      step = 'stop';
      driver.stop(true);
      step = 'restore';
      driver.restore(dir, manifest);
      step = 'start';
      driver.start();
      step = 'health';
      await driver.health(manifest.version);
      step = 'verify';
      const identity = verified(manifest.version, manifest.image);
      step = 'end-operation';
      driver.endOperation?.(journal.operationId);
      record({ state: 'rolled_back', phase: 'verified', ...identity });
    } catch (e) {
      record({ state: 'rollback_failed', phase: 'operator_recovery_required', failure: failureDetails(e, step) });
      throw e;
    }
  }
  function clearRequest() {
    fs.rmSync(path.join(requestDir, 'pending.json'), { force: true });
    if (fs.existsSync(path.join(requestDir, 'pending.lock'))) fs.rmdirSync(path.join(requestDir, 'pending.lock'));
  }
  async function tick({ scheduled = false } = {}) {
    return withLock(async () => {
      heartbeat(false);
      if (journal && ['running', 'recovery_required', 'rollback_failed'].includes(journal.state)) {
        const error = reasonError('INTERRUPTED_OPERATION', 'Interrupted operation; explicit checkpoint recovery required');
        record({ state: 'recovery_required', interruptedPhase: journal.interruptedPhase || journal.phase,
          phase: 'interrupted_operation', ...(!journal.failure ? { failure: failureDetails(error, 'interrupted-operation') } : {}) });
        throw error;
      }
      let installed;
      try { installed = driver.preflight(); }
      catch (e) {
        record({ state: 'failed', phase: 'preflight', failure: failureDetails(e, 'preflight') }, true);
        throw e;
      }
      heartbeat(true, installed);
      let request, automaticRequest = false;
      try { request = readJson(path.join(requestDir, 'pending.json')); }
      catch (e) {
        record({ state: 'failed', phase: 'read-request', failure: failureDetails(e, 'read-request') }, true);
        throw e;
      }
      if (!request && scheduled) {
        let step = 'check-schedule';
        try {
          const checkFile = path.join(statusDir, 'automatic-check.json');
          const previous = readJson(checkFile);
          const due = previous?.nextCheckAt ? Date.parse(previous.nextCheckAt) : 0;
          if (!Number.isFinite(due)) throw reasonError('INVALID_UPDATE_SCHEDULE', 'Invalid automatic update schedule');
          if (Date.now() >= due) {
            const checkedAt = Date.now();
            const nextCheckAt = new Date(checkedAt + 3600000).toISOString();
            atomicJson(checkFile, { checkedAt: new Date(checkedAt).toISOString(), nextCheckAt }, 0o644);
            step = 'check-release';
            const release = await getRelease(config);
            const available = compareVersions(release.version, installed.version) > 0;
            atomicJson(checkFile, { checkedAt: new Date(checkedAt).toISOString(), nextCheckAt,
              latestVersion: release.version, available, autoApply: config.autoApply !== false }, 0o644);
            if (available && config.autoApply !== false) {
              if (compareVersions(installed.version, release.minimumVersion) < 0) {
                throw reasonError('UPGRADE_UNSUPPORTED', 'Installed version is below the supported upgrade floor');
              }
              step = 'prepare-release';
              const candidateVersion = driver.prepareRelease ? await driver.prepareRelease(release) : driver.pull(release.image);
              if (candidateVersion !== release.version) {
                throw reasonError('RELEASE_VERSION_MISMATCH', 'Image package version does not match signed release');
              }
              step = 'identify-image';
              const image = driver.releaseImageId ? driver.releaseImageId(release) : release.image;
              if (!IMAGE_ID.test(driver.imageId(image))) throw reasonError('RELEASE_IMAGE_INVALID', 'Cannot identify candidate image');
              step = 'enqueue';
              request = enqueue({ ATHENA_UPDATE_REQUEST_DIR: requestDir }, release);
              automaticRequest = true;
            }
          }
        } catch (e) {
          record({ state: 'failed', phase: step, failure: failureDetails(e, step) }, true);
          throw e;
        }
      }
      if (!request) return;
      heartbeat(false);
      const name = `update-${crypto.randomUUID()}`;
      record({ id: request.id, state: 'running', phase: 'prevalidation', checkpoint: null,
        originalVersion: installed.version, originalImage: installed.image, interruptedPhase: null,
        operationId: crypto.randomUUID() }, true);
      let stopped = false, bound = false, bindingAttempted = false;
      let step = 'prevalidation';
      try {
        const release = await getRelease(config);
        const versionOrder = compareVersions(release.version, installed.version);
        if (!/^[a-f0-9-]{36}$/.test(request.id)) {
          throw reasonError('INVALID_UPDATE_REQUEST', 'Queued release is no longer valid or compatible');
        }
        if (request.version !== release.version || request.image !== release.image) {
          throw reasonError('RELEASE_CHANGED', 'Queued release is no longer valid or compatible');
        }
        if (versionOrder < 0) throw reasonError('DOWNGRADE_REFUSED', 'Queued release is no longer valid or compatible');
        if (compareVersions(installed.version, release.minimumVersion) < 0) {
          throw reasonError('UPGRADE_UNSUPPORTED', 'Queued release is no longer valid or compatible');
        }
        step = 'validate-release';
        driver.validateRelease?.(release);
        step = 'prepare-release';
        const candidateVersion = driver.prepareRelease ? await driver.prepareRelease(release) : driver.pull(release.image);
        if (candidateVersion !== release.version) {
          throw reasonError('RELEASE_VERSION_MISMATCH', 'Image package version does not match signed release');
        }
        const candidateImage = driver.releaseImageId ? driver.releaseImageId(release) : release.image;
        step = 'identify-image';
        const candidateImageId = driver.imageId(candidateImage);
        if (!IMAGE_ID.test(candidateImageId)) throw reasonError('RELEASE_IMAGE_INVALID', 'Cannot identify candidate image');
        if (versionOrder === 0) {
          if (candidateImageId === installed.image) {
            throw reasonError('SAME_VERSION_IMAGE_UNCHANGED', 'Same-version release must use a different image');
          }
        }
        bindingAttempted = true;
        step = 'begin-operation';
        driver.beginOperation?.(journal.operationId);
        bound = true;
        record({ phase: 'backup', checkpoint: name, targetVersion: release.version,
          releaseImage: release.image, archiveImage: release.schemaVersion === 2 ? release.archive.image : null,
          targetImage: candidateImageId, sourceDeployment: false });
        stopped = true;
        step = 'stop';
        driver.stop();
        step = 'checkpoint';
        const metrics = checkpoint(name, installed);
        record({ phase: 'migration', ...metrics });
        step = 'select-image';
        driver.select(candidateImage);
        step = 'migration';
        if (release.migrationRequired) driver.migrate();
        record({ phase: 'restart' });
        step = 'start';
        driver.start();
        record({ phase: 'health' });
        step = 'health';
        await driver.health(release.version);
        step = 'verify';
        const identity = verified(release.version, candidateImageId);
        step = 'end-operation';
        driver.endOperation?.(journal.operationId);
        bound = false;
        record({ state: 'succeeded', phase: 'verified', ...identity });
      } catch (e) {
        record({ state: 'failed', failure: failureDetails(e, step) });
        if (automaticRequest && step === 'prevalidation' && e.reasonCode === 'RELEASE_CHANGED') {
          try {
            const checkFile = path.join(statusDir, 'automatic-check.json');
            const previous = readJson(checkFile);
            atomicJson(checkFile, { ...previous, nextCheckAt: new Date(Date.now() + 60000).toISOString() }, 0o644);
          } catch (scheduleError) {
            record({ rescheduleFailure: failureDetails(scheduleError, 'reschedule') });
            throw scheduleError;
          }
        }
        if (stopped) {
          record({ state: 'recovery_required', interruptedPhase: journal.phase, phase: 'manual_forward_recovery_required' });
          try {
            driver.stop(true);
          } catch (stopError) {
            record({ phase: 'stop_failed', stopFailure: failureDetails(stopError, 'stop') });
          }
        } else if (bindingAttempted) {
          try { driver.endOperation?.(journal.operationId, { admissionFailed: !bound }); }
          catch (baselineError) {
            record({ state: 'recovery_required', phase: 'operation_baseline_drift',
              cleanupFailure: failureDetails(baselineError, 'end-operation') });
            throw baselineError;
          }
        }
        throw e;
      } finally {
        if (!['running', 'recovery_required', 'rollback_failed'].includes(journal.state)) {
          try { clearRequest(); }
          catch (e) {
            const details = failureDetails(e, 'clear-request');
            record(journal.failure ? { cleanupFailure: details }
              : { state: 'failed', phase: 'clear-request', failure: details });
            throw e;
          }
        }
      }
    });
  }
  return {
    tick, validateCheckpoint,
    backup: name => withLock(async () => {
      if (journal && ['running', 'recovery_required', 'rollback_failed'].includes(journal.state)) {
        throw reasonError('INTERRUPTED_OPERATION', 'Interrupted operation; explicit checkpoint recovery required');
      }
      heartbeat(false);
      if (!CHECKPOINT.test(name) || fs.existsSync(path.join(root, 'recovery', name))) {
        const error = reasonError('CHECKPOINT_INVALID', 'A new explicit checkpoint name is required');
        record({ state: 'failed', phase: 'prevalidation', failure: failureDetails(error, 'prevalidation') }, true);
        throw error;
      }
      let installed;
      try { installed = driver.preflight(); }
      catch (e) {
        record({ state: 'failed', phase: 'preflight', failure: failureDetails(e, 'preflight') }, true);
        throw e;
      }
      record({ state: 'running', phase: 'backup', checkpoint: name, originalVersion: installed.version,
        originalImage: installed.image, interruptedPhase: null, operationId: crypto.randomUUID() }, true);
      let bound = false, step = 'begin-operation';
      try {
        driver.beginOperation?.(journal.operationId);
        bound = true;
        step = 'stop';
        driver.stop();
        step = 'checkpoint';
        const metrics = checkpoint(name, installed);
        record(metrics);
        step = 'start';
        driver.start();
        step = 'health';
        await driver.health(installed.version);
        step = 'verify';
        const identity = verified(installed.version, installed.image);
        step = 'end-operation';
        driver.endOperation?.(journal.operationId);
        record({ state: 'checkpoint_created', phase: 'verified', ...identity });
        return name;
      } catch (e) {
        if (!bound) {
          try { driver.endOperation?.(journal.operationId, { admissionFailed: true }); }
          catch (baselineError) {
            record({ state: 'recovery_required', phase: 'operation_baseline_drift',
              failure: failureDetails(e, 'begin-operation'),
              cleanupFailure: failureDetails(baselineError, 'end-operation') });
            throw baselineError;
          }
          record({ state: 'failed', phase: 'prevalidation', failure: failureDetails(e, 'begin-operation') });
          throw e;
        }
        record({ state: 'recovery_required', phase: 'backup', failure: failureDetails(e, step) });
        throw e;
      }
    }),
    restore: name => withLock(async () => {
      heartbeat(false);
      const interrupted = journal && ['running', 'recovery_required', 'rollback_failed'].includes(journal.state);
      const operationId = interrupted ? journal.operationId : crypto.randomUUID();
      try {
        const { manifest } = validateCheckpoint(name);
        driver.validateCheckpoint?.(manifest);
        driver.beginOperation?.(operationId, Boolean(interrupted));
      } catch (e) {
        record({ state: interrupted ? journal.state : 'failed', phase: interrupted ? journal.phase : 'prevalidation',
          failure: failureDetails(e, 'restore-prevalidation') }, !interrupted);
        throw e;
      }
      record({ operationId }, !interrupted);
      await restore(name);
      clearRequest();
    }),
    recoverOriginal: () => withLock(async () => {
      heartbeat(false);
      const phase = journal?.interruptedPhase || journal?.phase;
      try {
        if (!['prevalidation', 'backup'].includes(phase) || !IMAGE_ID.test(journal?.originalImage)
            || !SEMVER.test(journal?.originalVersion)) throw new Error('Original restart is only safe before migration; restore a verified checkpoint');
        driver.beginOperation?.(journal.operationId, true);
        driver.validateConfig();
        driver.select(journal.originalImage);
        driver.start(); await driver.health(journal.originalVersion);
        const identity = verified(journal.originalVersion, journal.originalImage);
        driver.endOperation?.(journal.operationId);
        record({ state: 'failed', phase: 'original_verified', ...identity });
        clearRequest();
      } catch (e) {
        record({ state: journal?.state || 'failed', phase: journal?.phase || 'recover-original',
          failure: failureDetails(e, 'recover-original') });
        throw e;
      }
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
  await (action === 'tick' ? updater.tick({ scheduled: true }) : action === 'recover-original' ? updater.recoverOriginal() : updater[action](name));
  console.log(`Host ${action} completed`);
}
if (require.main === module) main().catch(() => { console.error('Host updater failed'); process.exitCode = 1; });
module.exports = { command, digest, loadConfig, healthOrigin, createDockerDriver, createHostDriver, createHostUpdater, withHostLock, waitForHealth, CHECKPOINT };
