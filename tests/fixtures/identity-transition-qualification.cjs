'use strict';

// Offline qualification only: every container and command below is synthetic.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { applicationInvariant, createExistingDriver } = require('../../scripts/athena-existing-driver');
const { command, createHostUpdater } = require('../../scripts/athena-host');
const { atomicJson } = require('../../lib/updateSpool');
const { readCachedConnection } = require('../../scripts/openclaw-native-cli.cjs');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const seal = value => hash(JSON.stringify(value));
const id = digit => digit.repeat(64);
const stamp = '2026-01-01T00:00:00.000Z';
const later = '2026-01-02T00:00:00.000Z';
const clone = value => structuredClone(value);
const name = 'identity-transition-fixture-';
const root = fs.mkdtempSync(path.join(os.tmpdir(), name));
const calls = [];
let checks = 0;
const check = (label, fn) => { fn(); checks++; console.log(`PASS ${label}`); };
const put = (file, value) => fs.writeFileSync(file, value, { mode: 0o600 });

function crashChild() {
  const phase = process.argv[3];
  assert(['locked', 'host-written', 'runtime-written'].includes(phase));
  for (const dir of ['requests', 'recovery']) fs.mkdirSync(path.join(root, dir));
  put(path.join(root, 'recovery/host.lock'), String(process.pid));
  fs.mkdirSync(path.join(root, 'requests/pending.lock'));
  atomicJson(path.join(root, 'recovery/transition.json'), { phase });
  atomicJson(path.join(root, 'host.json'), { review: phase === 'locked' ? 'old' : 'new' });
  atomicJson(path.join(root, 'runtime.json'), { review: phase === 'runtime-written' ? 'new' : 'old' });
  atomicJson(path.join(root, 'cache.json'), { review: 'old' });
  process.stdout.write(JSON.stringify({ root, pid: process.pid }) + '\n');
  setInterval(() => {}, 1000);
}

async function crashControl(phase) {
  const child = spawn(process.execPath, [__filename, '--crash-child', phase], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const info = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Synthetic child readiness timeout')); }, 5000);
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('\n')) {
        clearTimeout(timer);
        try { resolve(JSON.parse(output.split('\n')[0])); } catch (error) { reject(error); }
      }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`Synthetic child exited early: ${stderr}`)); });
  });
  assert.equal(info.pid, child.pid);
  assert.equal(path.dirname(info.root), os.tmpdir());
  assert(path.basename(info.root).startsWith(name));
  const lock = path.join(info.root, 'recovery/host.lock');
  const pending = path.join(info.root, 'requests/pending.lock');
  const before = [fs.lstatSync(lock), fs.lstatSync(pending)];
  const exit = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  assert(child.kill('SIGKILL'));
  assert.deepEqual(await exit, { code: null, signal: 'SIGKILL' });
  assert.equal(fs.readFileSync(lock, 'utf8'), String(info.pid));
  for (const [file, index] of [[lock, 0], [pending, 1]]) {
    const after = fs.lstatSync(file);
    assert.equal(after.ino, before[index].ino);
    assert.equal(after.dev, before[index].dev);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(info.root, 'recovery/transition.json'))).phase, phase);
  const state = ['host', 'runtime', 'cache'].map(item => JSON.parse(fs.readFileSync(path.join(info.root, `${item}.json`))).review);
  assert.deepEqual(state, phase === 'locked' ? ['old', 'old', 'old'] :
    phase === 'host-written' ? ['new', 'old', 'old'] : ['new', 'new', 'old']);
  // The disposable fixture is inspected and explicitly settled, not automatically recovered.
  fs.rmSync(info.root, { recursive: true });
  checks++; console.log(`PASS SIGKILL at ${phase} retains both markers and transition evidence until fixture settlement`);
}

async function main() {
  for (const dir of ['requests', 'status', 'recovery', 'data', 'uploads']) fs.mkdirSync(path.join(root, dir));
  put(path.join(root, 'data/canary'), 'data-before');
  put(path.join(root, 'uploads/canary'), 'uploads-before');
  const compose = path.join(root, 'compose.json');
  const initialCompose = {
    services: {
      app: { container_name: 'fixture-app', image: 'image-app', ports: ['12345:3000'],
        volumes: ['data:/app/data', 'uploads:/app/public/uploads'], networks: { front: { aliases: ['fixture-app', 'app'] } } },
      db: { container_name: 'fixture-db', image: 'image-db', volumes: ['database:/var/lib/postgresql/data'],
        networks: { front: { aliases: ['fixture-db', 'db'] } } },
      cache: { container_name: 'fixture-cache', image: 'image-cache', networks: { front: { aliases: ['fixture-cache'] } } },
      native: { container_name: 'fixture-native', image: 'image-native' },
      model: { container_name: 'fixture-model', image: 'image-model' },
      helper: { container_name: 'fixture-helper', image: 'image-helper', networks: { front: { aliases: ['fixture-helper'] } } },
      release: { container_name: 'fixture-release', image: 'image-release' },
      worker: { container_name: 'fixture-worker', image: 'image-worker' },
    },
  };
  const candidateCompose = clone(initialCompose);
  const targets = ['app', 'db', 'cache', 'helper', 'release', 'worker'];
  for (const service of targets) {
    const item = candidateCompose.services[service];
    item.container_name = `Athena-${service}`;
    item.labels = { 'net.unraid.docker.icon': 'file:///fixture/fox.png' };
  }
  function assertOnlyPresentationChanged(before, after) {
    const normalized = clone(after);
    for (const service of targets) {
      assert.equal(normalized.services[service].container_name, `Athena-${service}`);
      assert.deepEqual(normalized.services[service].labels, { 'net.unraid.docker.icon': 'file:///fixture/fox.png' });
      delete normalized.services[service].labels;
      normalized.services[service].container_name = before.services[service].container_name;
    }
    assert.deepEqual(normalized, before);
  }
  check('synthetic Compose diff preserves ports, volumes, aliases and excluded services', () => {
    assertOnlyPresentationChanged(initialCompose, candidateCompose);
    for (const mutate of [
      c => { c.services.app.ports = []; },
      c => { c.services.db.volumes = []; },
      c => { c.services.app.networks.front.aliases.shift(); },
      c => { c.services.native.image = 'replacement'; },
      c => { c.services.model.container_name = 'Athena-model'; },
    ]) {
      const bad = clone(candidateCompose); mutate(bad);
      assert.throws(() => assertOnlyPresentationChanged(initialCompose, bad));
    }
  });
  check('independent synthetic project diffs are scoped to exact selected services', () => {
    const groups = [
      ['core', ['app', 'cache']], ['database', ['db']], ['release', ['release']], ['worker', ['worker']],
      ['helper-a', ['helper']], ['helper-b', ['helper']], ['helper-c', ['helper']], ['helper-d', ['helper']],
      ['excluded', ['native', 'model']],
    ];
    const projects = groups.map(([project, services]) => ({
      project, services: Object.fromEntries(services.map(service => [service, clone(initialCompose.services[service])])),
    }));
    const edited = clone(projects);
    for (const project of edited) for (const [service, value] of Object.entries(project.services)) {
      if (project.project === 'excluded') continue;
      value.container_name = `Athena-${project.project}-${service}`;
      value.labels = { 'net.unraid.docker.icon': 'file:///fixture/fox.png' };
    }
    const verify = candidate => {
      const normalized = clone(candidate);
      for (const project of normalized) for (const [service, value] of Object.entries(project.services)) {
        if (project.project === 'excluded') continue;
        const original = projects.find(item => item.project === project.project).services[service];
        assert.equal(value.container_name, `Athena-${project.project}-${service}`);
        assert.deepEqual(value.labels, { 'net.unraid.docker.icon': 'file:///fixture/fox.png' });
        value.container_name = original.container_name;
        delete value.labels;
      }
      assert.deepEqual(normalized, projects);
    };
    verify(edited);
    const changed = clone(edited);
    changed.find(project => project.project === 'helper-c').services.helper.networks.front.aliases = [];
    assert.throws(() => verify(changed));
  });
  put(compose, JSON.stringify(initialCompose));
  const mounts = ['data', 'uploads'].map((dir, index) => ({
    Source: path.join(root, dir), Destination: ['/app/data', '/app/public/uploads'][index],
    Type: 'bind', RW: true, Propagation: 'rprivate',
  }));
  const app = {
    Id: id('1'), Name: '/fixture-app', Image: `sha256:${id('4')}`,
    Config: { Env: ['PG_DATABASE=fixture_db', 'PG_USER=fixture_user'], Cmd: ['node'], Entrypoint: [],
      User: 'fixture', WorkingDir: '/app',
      Labels: { 'com.docker.compose.project': 'fixture', 'com.docker.compose.service': 'app' } },
    HostConfig: { PortBindings: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '12345' }] } },
    Mounts: mounts, State: { Running: true, StartedAt: stamp },
    NetworkSettings: { Networks: { front: { NetworkID: id('5'), IPAMConfig: null, Aliases: ['fixture-app', 'app'] } } },
  };
  const oldApp = clone(app), database = { systemIdentifier: '12345678', oid: '12345', name: 'fixture_db', owner: 'fixture_user' };
  const inventory = {
    [id('1')]: app,
    [id('2')]: { Id: id('2'), State: { Running: true, StartedAt: stamp } },
    [id('3')]: { Id: id('3'), State: { Running: true, StartedAt: stamp } },
  };
  const config = { root, project: 'fixture', existing: {
    service: 'app', appContainerId: id('1'), applicationSha256: seal(applicationInvariant(app)),
    projectDirectory: root, composeFiles: [compose], files: [{ path: compose, sha256: hash(fs.readFileSync(compose)) }],
    database: { containerId: id('2'), ...database, user: 'fixture_user', dedicatedApplicationDatabase: true },
    preservedContainers: [id('2'), id('3')], preservedStartedAt: { [id('2')]: stamp, [id('3')]: stamp },
    nativeGate: { containerId: id('3'), pid: 7 },
    mounts: mounts.map(m => ({ source: m.Source, target: m.Destination, type: m.Type, writable: true, policy: 'checkpoint' })),
  } };
  const oldConfig = clone(config), oldHash = seal(oldConfig.existing), runtimeFile = path.join(root, 'existing-runtime.json');
  const cacheFile = path.join(root, 'native-gate-secret.json');
  const oldRuntime = { reviewHash: oldHash, appContainerId: id('1'), databaseOid: database.oid };
  atomicJson(runtimeFile, oldRuntime);
  atomicJson(cacheFile, { reviewHash: oldHash, connection: { url: 'ws://localhost:12345/', password: 'synthetic' } });
  const run = (program, args, options = {}) => {
    calls.push([program, ...args]);
    if (program === 'docker' && args[0] === 'inspect') {
      assert(inventory[args[1]], 'unknown synthetic container');
      return JSON.stringify([inventory[args[1]]]);
    }
    if (program === 'docker' && args[0] === 'compose' && args.includes('config')) return '';
    if (program === 'docker' && args[0] === 'exec' && args.includes('psql')) {
      if (args.at(-1).startsWith('SELECT json_build_object')) return JSON.stringify(database);
      if (args.at(-1).startsWith('DROP DATABASE')) return '';
    }
    if (program === 'docker' && args[0] === 'exec' && args.includes('pg_restore')) return '';
    if (program === 'docker' && args[0] === 'exec' && args.includes('pg_dump')) {
      assert(options.outputFile); put(options.outputFile, 'synthetic displaced database'); return '';
    }
    if (program === 'docker' && args[0] === 'load') return '';
    if (program === 'tar' && args[0] === '-tzf') return 'review.json\nmount-0.tar.gz\nmount-1.tar.gz';
    if (program === 'tar' && args[0] === '-xOzf') return JSON.stringify({ reviewHash: oldHash });
    if (program === 'tar' && args[0] === '-xzf') {
      if (args[1].endsWith('state.tar.gz')) atomicJson(path.join(args[3], 'review.json'), { reviewHash: oldHash });
      else put(path.join(args[3], 'canary'), args[1].includes('mount-0') ? 'data-before' : 'uploads-before');
      return '';
    }
    throw new Error(`Unexpected synthetic command: ${program} ${args[0]}`);
  };
  const driver = cfg => createExistingDriver(cfg, run, file => hash(fs.readFileSync(file)), {}, async () => {});
  check('old reviewed topology and credential binding accepted by real driver', () => {
    driver(oldConfig).validateConfig();
    assert.equal(readCachedConnection(cacheFile, oldHash).password, 'synthetic');
  });
  check('driver application invariant omits aliases and icon labels', () => {
    const changed = clone(app);
    changed.NetworkSettings.Networks.front.Aliases = ['different'];
    changed.Config.Labels['net.unraid.docker.icon'] = 'different';
    assert.deepEqual(applicationInvariant(changed), applicationInvariant(app));
  });
  const checkpointDir = path.join(root, 'recovery/baseline');
  fs.mkdirSync(checkpointDir);
  const files = ['app-image.tar', 'database.dump', 'state.tar.gz'];
  for (const file of files) put(path.join(checkpointDir, file), 'synthetic ' + file);
  const checkpoint = { name: 'baseline', version: '1.2.3', image: app.Image, existingReviewSha256: oldHash,
    sha256: Object.fromEntries(files.map(file => [file, hash(fs.readFileSync(path.join(checkpointDir, file)))])) };
  atomicJson(path.join(checkpointDir, 'checkpoint.json'), checkpoint);

  check('independent archived-review integrity evidence requires a separately pinned manifest and complete old review', () => {
    const archived = path.join(root, 'archived'), archive = path.join(root, 'recovery/archived');
    fs.mkdirSync(archived); fs.mkdirSync(archive);
    atomicJson(path.join(archived, 'review.json'), { reviewHash: oldHash,
      files: oldConfig.existing.files, mounts: oldConfig.existing.mounts,
      database: oldConfig.existing.database, preservedContainers: oldConfig.existing.preservedContainers });
    command('tar', ['-czf', path.join(archive, 'state.tar.gz'), '-C', archived, 'review.json']);
    for (const file of ['app-image.tar', 'database.dump']) put(path.join(archive, file), 'synthetic archive');
    const manifest = { name: 'archived', version: '1.2.3', image: app.Image, existingReviewSha256: oldHash,
      sha256: Object.fromEntries(files.map(file => [file, hash(fs.readFileSync(path.join(archive, file)))])) };
    const manifestFile = path.join(archive, 'checkpoint.json');
    atomicJson(manifestFile, manifest);
    const manifestBytes = fs.readFileSync(manifestFile), pinnedManifest = hash(manifestBytes);
    const originals = Object.fromEntries([...files, 'checkpoint.json'].map(file =>
      [file, hash(fs.readFileSync(path.join(archive, file)))]));
    const verify = (anchor, historical) => {
      assert.equal(hash(fs.readFileSync(manifestFile)), anchor, 'Independently reviewed manifest digest mismatch');
      const { dir, manifest: saved } = createHostUpdater({ root }, {}).validateCheckpoint('archived');
      const historicalDriver = createExistingDriver(historical, command,
        file => hash(fs.readFileSync(file)), {}, async () => {});
      historicalDriver.validateRestore(dir, saved);
      assert.equal(hash(fs.readFileSync(manifestFile)), anchor, 'Manifest changed during inspection');
      return { integrity: 'matched', provenance: 'external-anchor-required', restored: false };
    };
    assert.deepEqual(verify(pinnedManifest, oldConfig),
      { integrity: 'matched', provenance: 'external-anchor-required', restored: false });
    assert.throws(() => verify('0'.repeat(64), oldConfig), /manifest digest mismatch/);
    const wrong = clone(oldConfig);
    wrong.existing.nativeGate.pid++;
    assert.throws(() => verify(pinnedManifest, wrong), /different reviewed deployment/);
    const incomplete = clone(oldConfig);
    delete incomplete.existing.preservedStartedAt;
    assert.throws(() => verify(pinnedManifest, incomplete), /startup identities/);
    atomicJson(manifestFile, { ...manifest, existingReviewSha256: '0'.repeat(64) });
    assert.throws(() => verify(pinnedManifest, oldConfig), /manifest digest mismatch/);
    fs.writeFileSync(manifestFile, manifestBytes);
    fs.appendFileSync(path.join(archive, 'database.dump'), 'tamper');
    assert.throws(() => verify(pinnedManifest, oldConfig), /checksum mismatch/);
    put(path.join(archive, 'database.dump'), 'synthetic archive');
    assert.deepEqual(Object.fromEntries([...files, 'checkpoint.json'].map(file =>
      [file, hash(fs.readFileSync(path.join(archive, file)))])), originals);
    assert.deepEqual(verify(pinnedManifest, oldConfig),
      { integrity: 'matched', provenance: 'external-anchor-required', restored: false });
  });

  const next = clone(oldConfig);
  next.existing.appContainerId = id('6');
  next.existing.database.containerId = id('7');
  next.existing.preservedContainers[0] = id('7');
  delete next.existing.preservedStartedAt[id('2')];
  next.existing.preservedStartedAt[id('7')] = later;
  app.Id = id('6'); app.Name = '/Athena-app'; app.State.StartedAt = later;
  app.Config.Labels['net.unraid.docker.icon'] = 'file:///fixture/fox.png';
  inventory[id('6')] = app;
  inventory[id('7')] = { Id: id('7'), State: { Running: true, StartedAt: later } };
  next.existing.applicationSha256 = seal(applicationInvariant(app));
  put(compose, JSON.stringify(candidateCompose));
  next.existing.files[0].sha256 = hash(fs.readFileSync(compose));
  const newHash = seal(next.existing), newRuntime = { ...oldRuntime, reviewHash: newHash, appContainerId: id('6') };
  check('partial publication of review, runtime and credential cache fails closed', () => {
    assert.throws(() => driver(oldConfig).validateConfig(), /file drift/);
    assert.throws(() => driver(next).validateConfig(), /review changed/);
    atomicJson(runtimeFile, newRuntime);
    driver(next).validateConfig();
    assert.throws(() => readCachedConnection(cacheFile, newHash), /credential unavailable/);
    atomicJson(cacheFile, { reviewHash: newHash, connection: { url: 'ws://localhost:12345/', password: 'synthetic' } });
    assert.equal(readCachedConnection(cacheFile, newHash).password, 'synthetic');
    assert.notEqual(newHash, oldHash);
  });
  for (const phase of ['locked', 'host-written', 'runtime-written']) await crashControl(phase);
  check('new review accepts replacement identities but rejects old checkpoint before restore commands', () => {
    driver(next).validateConfig();
    const count = calls.length;
    assert.throws(() => driver(next).restore(checkpointDir, checkpoint), /different reviewed deployment/);
    assert.equal(calls.length, count);
  });
  check('blindly changing checkpoint manifest review still fails the archived review check', () => {
    const before = Object.fromEntries(files.map(file => [file, hash(fs.readFileSync(path.join(checkpointDir, file)))]));
    const start = calls.length;
    assert.throws(() => driver(next).restore(checkpointDir, { ...checkpoint, existingReviewSha256: newHash }),
      /Checkpoint inventory mismatch/);
    assert.deepEqual(Object.fromEntries(files.map(file => [file, hash(fs.readFileSync(path.join(checkpointDir, file)))])), before);
    assert(!calls.slice(start).some(args => args[0] === 'docker' &&
      (args[1] === 'load' || args.some(arg => arg.startsWith('DROP DATABASE')))));
  });
  check('changed independent identity, database identity and mount each refuse validation', () => {
    inventory[id('7')].State.StartedAt = stamp;
    assert.throws(() => driver(next).validateConfig(), /Independent service/);
    inventory[id('7')].State.StartedAt = later;
    database.systemIdentifier = '999';
    assert.throws(() => driver(next).validateConfig(), /database identity drift/);
    database.systemIdentifier = '12345678';
    app.Mounts[0].Source = path.join(root, 'uploads');
    assert.throws(() => driver(next).validateConfig(), /topology drift/);
    app.Mounts[0].Source = path.join(root, 'data');
    driver(next).validateConfig();
  });
  let stopped = 0;
  const actual = driver(next);
  const updater = createHostUpdater({ root }, {
    validateConfig: actual.validateConfig,
    validateRestore: actual.validateRestore,
    stop() { stopped++; },
    restore: actual.restore,
    start() { assert.fail('must not start after review mismatch'); },
  });
  await assert.rejects(updater.restore('baseline'), /different reviewed deployment/);
  assert.equal(stopped, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'status/operation.json'))).state, 'rollback_failed');
  checks++; console.log('PASS actual updater refuses cross-review restore before stop; rollback_failed recorded');

  check('old review permits its old checkpoint after exact synthetic identity rollback', () => {
    put(compose, JSON.stringify(initialCompose));
    inventory[id('1')] = oldApp;
    atomicJson(runtimeFile, oldRuntime);
    atomicJson(cacheFile, { reviewHash: oldHash, connection: { url: 'ws://localhost:12345/', password: 'synthetic' } });
    driver(oldConfig).restore(checkpointDir, checkpoint);
    assert.equal(fs.readFileSync(path.join(root, 'data/canary'), 'utf8'), 'data-before');
    assert.equal(fs.readFileSync(path.join(root, 'uploads/canary'), 'utf8'), 'uploads-before');
    assert(calls.some(args => args[0] === 'docker' && args.some(arg => arg.startsWith('DROP DATABASE'))));
  });
  console.log(`${checks} offline controls passed; no Docker or external service executed`);
}

if (process.argv[2] === '--crash-child') crashChild();
else {
  main().then(() => fs.rmSync(root, { recursive: true }), error => {
    console.error(error.stack);
    console.error(`Synthetic fixture retained: ${root}`);
    process.exitCode = 1;
  });
}
