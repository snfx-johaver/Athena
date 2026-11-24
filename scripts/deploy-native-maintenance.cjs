'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { seal, read, replacementReview, imageOverride, onlyImageChanged, nativeInvariant: sealNativeInvariant,
  waitNativeHealthy, control } = require('./native-maintenance-operator.cjs');
const { assertOwnerIdle } = require('../integrations/openclaw/guidance-sync.cjs');
const { FILES } = require('../integrations/openclaw/maintenance-config.cjs');
const { assertMigrationReady } = require('../lib/updateSpool');

function run(program, args, timeout = 120000, privateFailureLog) {
  try { return execFileSync(program, args, { encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (error) {
    if (privateFailureLog) {
      fs.writeFileSync(privateFailureLog, JSON.stringify({ status: error.status, signal: error.signal,
        code: error.code, stdout: error.stdout?.toString(), stderr: error.stderr?.toString() }, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 });
    }
    throw new Error(`${program} operation failed (status=${error.status ?? 'unknown'}, signal=${error.signal ?? 'none'}); private diagnostics/intent retained where applicable`);
  }
}

function pin(file) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && !stat.isSymbolicLink() && fs.realpathSync(file) === file);
  const hash = createHash('sha256'), buffer = Buffer.alloc(1024 * 1024), fd = fs.openSync(file, 'r');
  try {
    let length;
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, length));
  } finally { fs.closeSync(fd); }
  return { sha256: hash.digest('hex'), uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o777 };
}

function cas(file, expected, bytes) {
  assert.deepEqual(pin(file), expected, 'Owner file changed after review');
  const temporary = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temporary, 'wx', expected.mode);
  try {
    fs.fchmodSync(fd, expected.mode);
    fs.fchownSync(fd, expected.uid, expected.gid);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  assert.deepEqual(pin(file), expected, 'Owner file changed before publication');
  fs.renameSync(temporary, file);
  const dir = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  return pin(file);
}

const inspect = id => JSON.parse(run('docker', ['inspect', id]))[0];
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');

function backupImage(image, file) {
  assert(/^sha256:[a-f0-9]{64}$/.test(image) && !fs.existsSync(file));
  run('docker', ['save', '--output', file, image], 600000);
  fs.chmodSync(file, 0o600);
  const manifest = JSON.parse(run('tar', ['-xOf', file, 'manifest.json'], 600000));
  assert.equal(manifest.length, 1);
  assert(/^(?:blobs\/sha256\/)?[a-f0-9]{64}(?:\.json)?$/.test(manifest[0].Config));
  const config = execFileSync('tar', ['-xOf', file, manifest[0].Config], { timeout: 600000, maxBuffer: 4 * 1024 * 1024 });
  assert.equal('sha256:' + createHash('sha256').update(config).digest('hex'), image);
  run('tar', ['-tf', file], 600000);
  return { image, file, sha256: pin(file).sha256, configDigestVerified: true, archiveListed: true };
}

function environment(plan) {
  const updater = require(plan.updater);
  const { applicationInvariant } = require(path.join(path.dirname(plan.updater), 'athena-existing-driver.js'));
  const { atomicJson } = require(path.join(path.dirname(plan.updater), '../lib/updateSpool.js'));
  const compose = (...args) => run('docker', ['compose', '--project-name', plan.project,
    '--project-directory', plan.projectDirectory, ...plan.composeFiles.flatMap(file => ['-f', file]), ...args]);
  const nativeModuleHashes = (image, names, running) => {
    const source = `const fs=require('fs'),crypto=require('crypto');console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync('/app/dist/'+n)).digest('hex')]))));`;
    return JSON.parse(run('docker', running ? ['exec', image, 'node', '-e', source] :
      ['run', '--rm', '--network', 'none', '--read-only', '--entrypoint', 'node', image, '-e', source]));
  };
  function stableServices() {
    for (const saved of plan.preserved) {
      const actual = inspect(saved.id);
      assert(actual.State.Running && actual.State.StartedAt === saved.startedAt && actual.Image === saved.image,
        'App or unrelated service changed; no native operation is authorized');
    }
  }
  function nativeInvariant(id, image, running) {
    const actual = inspect(id);
    assert.equal(actual.Image, image);
    assert.equal(actual.State.Running, running);
    assert.equal(sealNativeInvariant(actual, applicationInvariant,
      name => JSON.parse(run('docker', ['network', 'inspect', name]))[0].Id), plan.nativeInvariant);
    assert.equal(actual.Config.Labels['com.docker.compose.service'], plan.service);
    assert.equal(actual.Config.Labels['com.docker.compose.project'], plan.project);
    return actual;
  }
  function connect(id) { return control(id, plan.passwordFile, assertOwnerIdle); }
  return { updater, applicationInvariant, atomicJson, compose, stableServices, nativeInvariant, nativeModuleHashes, connect };
}

function prepare(options) {
  const { root, updater, baseImage, targetImage, appImage } = options;
  assert(/^sha256:[a-f0-9]{64}$/.test(baseImage) && /^sha256:[a-f0-9]{64}$/.test(targetImage) && baseImage !== targetImage);
  assert(/^sha256:[a-f0-9]{64}$/.test(appImage));
  assert.equal(fs.realpathSync(root), root);
  assert.equal(fs.statSync(root).mode & 0o077, 0);
  assert(!fs.existsSync(path.join(root, 'recovery/host.lock')), 'An owner transaction is active');
  assertMigrationReady(root);
  assert(!fs.existsSync(path.join(root, 'recovery/existing-operation.json')), 'Recover the previous app transaction first');
  assert(!fs.existsSync(path.join(root, 'recovery/native-maintenance.json')), 'Recover the previous native transaction first');
  const hostFile = path.join(root, 'host.json'), runtimeFile = path.join(root, 'existing-runtime.json');
  const host = read(hostFile), runtime = read(runtimeFile);
  assert.equal(runtime.reviewHash, seal(host.existing));
  const hostDriver = require(updater).createHostDriver(host);
  hostDriver.validateConfig();
  const nativeBinding = host.existing.schemaVersion === 2 ? hostDriver.nativeIdentity() : host.existing.nativeGate;
  const native = inspect(nativeBinding.containerId), app = inspect(runtime.appContainerId);
  const preservedIds = host.existing.schemaVersion === 2
    ? hostDriver.reviewedServices().map(value => value.id) : host.existing.preservedContainers;
  assert(native.State.Running && native.Image === baseImage && app.State.Running && app.Image === appImage);
  const labels = native.Config.Labels;
  const composeFiles = labels['com.docker.compose.project.config_files'].split(',');
  assert(composeFiles.length >= 2 && new Set(composeFiles).size === composeFiles.length);
  const overrideFile = composeFiles.at(-1);
  assert(overrideFile.startsWith(root + path.sep) && overrideFile.endsWith('.json'));
  const override = read(overrideFile), service = labels['com.docker.compose.service'];
  assert(override.services[service]?.image);
  const passwordAt = native.Config.Cmd.indexOf('--password-file');
  assert(passwordAt >= 0 && passwordAt === native.Config.Cmd.lastIndexOf('--password-file'));
  const plan = {
    id: randomUUID(), root, updater, baseImage, targetImage, appImage, hostFile, runtimeFile,
    project: labels['com.docker.compose.project'], projectDirectory: labels['com.docker.compose.project.working_dir'],
    composeFiles, overrideFile, service, nativeId: native.Id, nativeStartedAt: native.State.StartedAt,
    nativePid: nativeBinding.pid,
    passwordFile: native.Config.Cmd[passwordAt + 1], before: {},
    preserved: [runtime.appContainerId, ...preservedIds.filter(id => id !== native.Id)].map(id => {
      const value = inspect(id);
      assert(value.State.Running);
      return { id, image: value.Image, startedAt: value.State.StartedAt };
    }),
  };
  const env = environment(plan);
  env.updater.createHostDriver(host).validateConfig();
  plan.nativeInvariant = seal(env.applicationInvariant(native));
  plan.sourcePins = Object.fromEntries([__filename, require.resolve('./native-maintenance-operator.cjs'),
    require.resolve('../integrations/openclaw/guidance-sync.cjs'),
    require.resolve('../integrations/openclaw/maintenance-config.cjs'), updater,
    path.join(path.dirname(updater), 'athena-existing-driver.js')].map(file => [file, pin(file)]));
  assert.deepEqual(env.nativeModuleHashes(native.Id, Object.keys(FILES), true), FILES);
  plan.targetModules = env.nativeModuleHashes(targetImage, [...Object.keys(FILES), 'snfx-maintenance-config.mjs'], false);
  assert.equal(run('docker', ['image', 'inspect', '--format', '{{.Id}}', targetImage]), targetImage);
  const originalCompose = JSON.parse(env.compose('config', '--format', 'json'));
  const directory = path.join(root, `native-maintenance-${plan.id}`);
  fs.mkdirSync(directory, { mode: 0o700 });
  plan.directory = directory;
  for (const file of [...composeFiles, hostFile, runtimeFile, path.join(root, 'active-image.json')]) {
    plan.before[file] = pin(file);
  }
  const candidateFile = path.join(directory, 'candidate-image.json');
  env.atomicJson(candidateFile, { services: { [service]: { image: targetImage } } });
  const candidateCompose = JSON.parse(env.compose('-f', candidateFile, 'config', '--format', 'json'));
  onlyImageChanged(originalCompose, candidateCompose, service, targetImage);
  plan.composeHash = seal(originalCompose);
  for (const [name, file] of [['host', hostFile], ['runtime', runtimeFile], ['override', overrideFile]]) {
    fs.copyFileSync(file, path.join(directory, `${name}.before.private.json`), fs.constants.COPYFILE_EXCL);
    fs.chmodSync(path.join(directory, `${name}.before.private.json`), 0o600);
  }
  const planFile = path.join(directory, 'plan.private.json');
  env.atomicJson(planFile, plan);
  return { planFile, sha256: pin(planFile).sha256, baseImage, targetImage, appImage, preservedCount: plan.preserved.length };
}

function backupExecution(id, temporary) {
  assert(/^[a-f0-9]{64}$/.test(id));
  assert(/^\/tmp\/native-maintenance-backup-[a-zA-Z0-9]+$/.test(temporary));
  return ['exec', '--user', '0', '--env', 'OPENCLAW_STATE_DIR=/home/node/.openclaw',
    '--env', 'OPENCLAW_CONFIG_PATH=/home/node/.openclaw/openclaw.json',
    '--env', `HOME=${temporary}`, '--env', `TMPDIR=${temporary}`,
    '--env', `XDG_CACHE_HOME=${temporary}/.cache`, id];
}

function copyBackupArchive(execution, archive, target, privateFailureLog) {
  const hashSource = `const fs=require('fs'),crypto=require('crypto');
    const hash=crypto.createHash('sha256');
    require('stream/promises').pipeline(fs.createReadStream(${JSON.stringify(archive)}),hash)
      .then(()=>console.log(hash.digest('hex'))).catch(error=>{console.error(error.message);process.exitCode=1;});`;
  const expected = run('docker', [...execution, 'node', '-e', hashSource], 600000, privateFailureLog);
  assert(/^[a-f0-9]{64}$/.test(expected));
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    const transfer = `require('stream/promises').pipeline(require('fs').createReadStream(${JSON.stringify(archive)}),
      process.stdout).catch(error=>{console.error(error.message);process.exitCode=1;});`;
    const result = spawnSync('docker', [...execution, 'node', '-e', transfer], {
      timeout: 600000, stdio: ['ignore', fd, 'pipe'],
    });
    if (result.status !== 0 || result.error || result.signal) {
      fs.writeFileSync(privateFailureLog, JSON.stringify({ status: result.status, signal: result.signal,
        code: result.error?.code, stderr: result.stderr?.toString() }), { flag: 'wx', mode: 0o600 });
      throw new Error('Private backup archive transfer failed; no interruption authorized');
    }
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  assert.equal(pin(target).sha256, expected, 'Private backup archive transfer hash mismatch');
  assert.equal(run('docker', [...execution, 'node', '-e', hashSource], 600000, privateFailureLog), expected,
    'Native archive changed during transfer');
}

function verifyRestoredBackup(target, configPath, expectedHash, full) {
  const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
  const assert = require('node:assert/strict');
  const roots = fs.readdirSync(target);
  assert.equal(roots.length, 1);
  const manifest = JSON.parse(fs.readFileSync(path.join(target, roots[0], 'manifest.json')));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.archiveRoot, roots[0]);
  assert.equal(manifest.paths.configPath, configPath);
  function recovered(source) {
    const assets = manifest.assets.filter(asset => {
      const relative = path.relative(asset.sourcePath, source);
      return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
    });
    assert.equal(assets.length, 1, 'Recovery source has no unique native asset mapping');
    const asset = assets[0];
    assert(!path.isAbsolute(asset.archivePath));
    const archiveBase = path.resolve(target, manifest.archiveRoot);
    const destination = path.resolve(target, asset.archivePath, path.relative(asset.sourcePath, source));
    assert(destination.startsWith(archiveBase + path.sep), 'Recovery path escapes native archive root');
    assert(fs.lstatSync(destination).isFile() && fs.realpathSync(destination) === destination);
    return destination;
  }
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(recovered(configPath))).digest('hex'), expectedHash,
    'Exact native config recovery mismatch');
  if (full) {
    const { DatabaseSync } = require('node:sqlite');
    assert(Array.isArray(manifest.sqliteSnapshots) && manifest.sqliteSnapshots.length > 0, 'No recovered native database');
    for (const snapshot of manifest.sqliteSnapshots) {
      const db = new DatabaseSync(recovered(snapshot.sourcePath), { readOnly: true });
      try {
        const rows = db.prepare('PRAGMA integrity_check').all();
        assert(rows.length === 1 && rows[0].integrity_check === 'ok', 'Integrity failure');
      } finally { db.close(); }
    }
  }
}

async function backup(plan, env, client, snapshot) {
  assert.equal(snapshot.configPath, '/home/node/.openclaw/openclaw.json');
  const temporary = run('docker', ['exec', '--user', '0', plan.nativeId, 'node', '-e',
    "const f=require('fs');process.umask(0o077);const s=f.statfsSync('/tmp');if(s.bavail*s.bsize<8*1024**3)throw Error('Insufficient staging space');console.log(f.mkdtempSync('/tmp/native-maintenance-backup-'));"],
  120000, path.join(plan.directory, 'staging-failure.private.json'));
  const execution = backupExecution(plan.nativeId, temporary);
  env.atomicJson(path.join(plan.directory, 'backup-attempt.private.json'), { temporary, stage: 'create' });
  const receipts = [];
  for (const [name, extra] of [['full', []], ['config', ['--only-config']]]) {
    const archive = `${temporary}/${name}.tar.gz`;
    const created = JSON.parse(run('docker', [...execution, 'openclaw', 'backup', 'create',
      ...extra, '--verify', '--json', '--output', archive], 600000,
    path.join(plan.directory, `${name}-create-failure.private.json`)));
    assert.equal(created.verified, true);
    run('docker', [...execution, 'openclaw', 'backup', 'verify', archive, '--json'], 600000,
      path.join(plan.directory, `${name}-verify-failure.private.json`));
    run('docker', [...execution, 'openclaw', 'backup', 'restore', archive,
      '--target', `${temporary}/${name}-restore`, '--json'], 600000,
    path.join(plan.directory, `${name}-restore-failure.private.json`));
    const verifySource = `(${verifyRestoredBackup.toString()})(${JSON.stringify(`${temporary}/${name}-restore`)},
      ${JSON.stringify(snapshot.configPath)},${JSON.stringify(snapshot.rawHash)},${name === 'full'});`;
    run('docker', [...execution, 'node', '-e', verifySource], 600000,
      path.join(plan.directory, `${name}-recovery-failure.private.json`));
    const target = path.join(plan.directory, `${name}.tar.gz`);
    copyBackupArchive(execution, archive, target, path.join(plan.directory, `${name}-copy-failure.private.json`));
    receipts.push({ kind: name, sha256: pin(target).sha256, file: target, verified: true, stagingRestored: true });
    await client.request('lease-status');
  }
  env.atomicJson(path.join(plan.directory, 'backup.private.json'), { temporary, receipts });
  return receipts;
}

async function transaction(io) {
  let stopped = false, stopAttempted = false, pointerChanged = false, patchAttempted = false, patched = false;
  try {
    await io.gate();
    await io.backup();
    await io.fence();
    pointerChanged = true;
    await io.select();
    stopAttempted = true;
    await io.stop();
    stopped = true;
    await io.replace();
    await io.qualify();
    patchAttempted = true;
    await io.patch();
    patched = true;
    await io.readback();
    await io.adopt();
    await io.health();
    await io.resume();
    await io.finish();
  } catch (error) {
    if (patchAttempted && !patched) {
      await io.uncertain('publication');
    } else if (stopped) {
      if (patched) await io.reverse();
      await io.rollback();
    } else if (stopAttempted) {
      await io.uncertain('stop');
    } else {
      if (pointerChanged) await io.restorePointer();
      await io.abort();
    }
    throw error;
  }
}

async function execute(planFile, expectedHash) {
  assert.equal(pin(planFile).sha256, expectedHash, 'Plan changed after review');
  const plan = read(planFile), env = environment(plan);
  assertMigrationReady(plan.root);
  for (const [file, expected] of Object.entries({ ...plan.sourcePins, ...plan.before })) assert.deepEqual(pin(file), expected);
  const lockFile = path.join(plan.root, 'recovery/host.lock');
  const intentFile = path.join(plan.root, 'recovery/native-maintenance.json');
  assert(!fs.existsSync(intentFile), 'A native transaction requires explicit recovery');
  const fd = fs.openSync(lockFile, 'wx', 0o600);
  fs.writeFileSync(fd, jsonBytes({ kind: 'native-maintenance', id: plan.id, planFile }));
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  const state = { id: plan.id, planFile, planHash: expectedHash, phase: 'locked' };
  const journal = phase => { state.phase = phase; env.atomicJson(intentFile, state); };
  let client, snapshot, candidate, currentHostPin = plan.before[plan.hostFile],
    currentRuntimePin = plan.before[plan.runtimeFile], overridePin = plan.before[plan.overrideFile], leased = false,
    cachePin, connectionHash;
  const cacheFile = path.join(plan.root, 'native-gate-secret.json');
  const cacheReviewHashes = new Set([seal(read(plan.hostFile).existing)]);
  const beforeOverride = fs.readFileSync(path.join(plan.directory, 'override.before.private.json'));
  const beforeHost = read(path.join(plan.directory, 'host.before.private.json'));
  const beforeRuntime = read(path.join(plan.directory, 'runtime.before.private.json'));
  function adopt(info, pid) {
    const replacement = replacementReview(beforeHost, beforeRuntime, { Id: plan.nativeId }, info, pid);
    journal('adopting-owner-review');
    currentHostPin = cas(plan.hostFile, currentHostPin, jsonBytes(replacement.host));
    currentRuntimePin = cas(plan.runtimeFile, currentRuntimePin, jsonBytes(replacement.runtime));
    const cached = read(cacheFile);
    assert(cacheReviewHashes.has(cached.reviewHash) && seal(cached.connection) === connectionHash);
    cached.reviewHash = seal(replacement.host.existing);
    cacheReviewHashes.add(cached.reviewHash);
    cachePin = cas(cacheFile, cachePin, jsonBytes(cached));
  }
  async function idle(id) {
    await waitNativeHealthy(inspect, id);
    const next = env.connect(id);
    try {
      const inventory = await next.request('inventory');
      assert.equal(inventory.imminent, 0, 'A cron job is imminent or overdue');
      await next.request('prepare');
      return { next, inventory };
    } catch (error) {
      next.detach();
      throw error;
    }
  }
  function releaseLock() {
    assert.equal(read(lockFile).id, plan.id);
    fs.unlinkSync(lockFile);
    assert.equal(read(intentFile).id, plan.id);
    fs.unlinkSync(intentFile);
  }
  try {
    await transaction({
      async gate() {
        journal('preflight');
        const preflight = env.updater.createHostDriver(read(plan.hostFile)).preflight();
        assert.equal(preflight.image, plan.appImage);
        const cached = read(cacheFile);
        cachePin = pin(cacheFile);
        assert.equal(cachePin.mode & 0o077, 0);
        assert.equal(cached.reviewHash, seal(beforeHost.existing));
        connectionHash = seal(cached.connection);
        env.stableServices();
        assert.equal(env.nativeInvariant(plan.nativeId, plan.baseImage, true).State.StartedAt,
          plan.nativeStartedAt, 'Native restarted after proposal review; prepare a fresh plan');
        assert.deepEqual(env.nativeModuleHashes(plan.nativeId, Object.keys(FILES), true), FILES);
        state.imageBackup = backupImage(plan.baseImage, path.join(plan.directory, 'previous-native-image.tar'));
        journal('rollback-image-verified');
        const ready = await idle(plan.nativeId);
        client = ready.next; snapshot = ready.inventory; leased = true;
        assert.equal(snapshot.value, 'off');
        assert.equal(snapshot.pid, plan.nativePid ?? beforeHost.existing.nativeGate.pid);
        state.before = snapshot;
        journal('fenced');
      },
      async backup() { state.backups = await backup(plan, env, client, snapshot); journal('backed-up'); },
      async fence() { env.stableServices(); await client.request('lease-status'); },
      async select() {
        assert.equal(seal(JSON.parse(env.compose('config', '--format', 'json'))), plan.composeHash);
        const next = imageOverride(read(plan.overrideFile), plan.service, JSON.parse(beforeOverride).services[plan.service].image, plan.targetImage);
        overridePin = cas(plan.overrideFile, overridePin, jsonBytes(next));
        journal('selected-image');
      },
      async stop() {
        await client.request('lease-status');
        journal('stopping-original');
        run('docker', ['stop', '--timeout', '-1', plan.nativeId]);
        assert.equal(inspect(plan.nativeId).State.Running, false);
        leased = false;
        journal('original-stopped');
      },
      async replace() {
        env.compose('up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', plan.service);
        const id = env.compose('ps', '--all', '-q', plan.service);
        assert(/^[a-f0-9]{64}$/.test(id));
        candidate = inspect(id);
        state.candidateId = id;
        journal('candidate-created');
        env.nativeInvariant(id, plan.targetImage, false);
        run('docker', ['start', id]);
      },
      async qualify() {
        env.stableServices();
        env.nativeInvariant(candidate.Id, plan.targetImage, true);
        assert.deepEqual(env.nativeModuleHashes(candidate.Id, Object.keys(plan.targetModules), true), plan.targetModules);
        const ready = await idle(candidate.Id);
        client = ready.next; leased = true;
        assert.equal(ready.inventory.rawHash, snapshot.rawHash, 'Native startup changed source configuration');
        assert.equal(ready.inventory.invariant, snapshot.invariant);
        assert.equal(ready.inventory.cronDefinitions, snapshot.cronDefinitions);
        state.candidateBefore = ready.inventory;
        journal('candidate-qualified');
      },
      async patch() {
        journal('workshop-publication-pending');
        state.after = await client.request('patch', state.candidateBefore);
        journal('workshop-published');
      },
      async readback() { assert.equal(state.after.value, 'auto'); assert.equal(state.after.verified, true); },
      async adopt() { adopt(inspect(candidate.Id), state.candidateBefore.pid); },
      async resume() { await client.request('resume'); leased = false; },
      async health() {
        env.stableServices();
        const driver = env.updater.createHostDriver(read(plan.hostFile));
        driver.validateConfig();
        const version = run('docker', ['exec', beforeRuntime.appContainerId, 'node', '-p', "require('/app/package.json').version"]);
        await driver.health(version);
        await client.request('lease-status');
        state.health = { version, image: plan.appImage, ownerReviewVerified: true };
      },
      async finish() {
        const actual = await client.request('readback');
        assert.equal(actual.value, 'auto');
        assert.equal(actual.invariant, snapshot.invariant);
        assert.equal(actual.cronDefinitions, snapshot.cronDefinitions);
        env.stableServices();
        state.health = { ...state.health, nativeApplied: actual.applied, workshop: actual.value,
          invariantVerified: true, cronDefinitionsVerified: true };
        await client.request('close');
        journal('verified');
        env.atomicJson(path.join(plan.directory, 'cutover.private.json'), state);
        releaseLock();
      },
      async reverse() {
        assert(leased, 'Cannot reverse after admission reopened without a new reviewed fence');
        await client.request('reverse');
        journal('workshop-reversed');
      },
      async restorePointer() { overridePin = cas(plan.overrideFile, overridePin, beforeOverride); },
      async abort() {
        if (leased) { await client.request('resume'); leased = false; await client.request('close'); }
        env.stableServices();
        journal('aborted-before-stop');
        env.atomicJson(path.join(plan.directory, 'aborted.private.json'), state);
        releaseLock();
      },
      async rollback() {
        const currentId = env.compose('ps', '--all', '-q', plan.service);
        assert(/^[a-f0-9]{64}$/.test(currentId));
        const current = inspect(currentId);
        assert([plan.baseImage, plan.targetImage].includes(current.Image));
        if (current.State.Running) {
          env.nativeInvariant(current.Id, current.Image, true);
          if (!leased) {
            const ready = await idle(current.Id);
            client = ready.next; leased = true;
          }
          await client.request('lease-status');
          run('docker', ['stop', '--timeout', '-1', current.Id]);
          leased = false;
        }
        overridePin = cas(plan.overrideFile, overridePin, beforeOverride);
        env.compose('up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', plan.service);
        const id = env.compose('ps', '--all', '-q', plan.service);
        env.nativeInvariant(id, plan.baseImage, false);
        run('docker', ['start', id]);
        const ready = await idle(id);
        client = ready.next; leased = true;
        assert.equal(ready.inventory.value, 'off');
        assert.equal(ready.inventory.invariant, snapshot.invariant);
        assert.equal(ready.inventory.cronDefinitions, snapshot.cronDefinitions);
        adopt(inspect(id), ready.inventory.pid);
        await client.request('resume'); leased = false;
        await client.request('close');
        env.updater.createHostDriver(read(plan.hostFile)).preflight();
        env.stableServices();
        journal('rolled-back');
        env.atomicJson(path.join(plan.directory, 'rollback.private.json'), state);
        releaseLock();
      },
      async uncertain(reason) { journal(`blocked-uncertain-${reason}`); },
    });
    return { result: 'verified', directory: plan.directory, nativeImage: plan.targetImage, appImage: plan.appImage, workshop: 'auto' };
  } finally {
    client?.detach();
  }
}

async function main() {
  assert(process.platform === 'linux' && process.getuid() === 0, 'Host root only');
  process.umask(0o077);
  const [action, ...args] = process.argv.slice(2);
  if (action === 'plan' && args.length === 5) {
    const [root, updater, baseImage, targetImage, appImage] = args;
    console.log(JSON.stringify(prepare({ root, updater, baseImage, targetImage, appImage })));
  } else if (action === 'execute' && args.length === 2) {
    console.log(JSON.stringify(await execute(...args)));
  } else throw new Error('Use plan <root> <updater> <baseImage> <targetImage> <appImage> or execute <planFile> <planSHA256>');
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { run, pin, cas, backupImage, backupExecution, verifyRestoredBackup, backup, environment, prepare, execute, transaction };
