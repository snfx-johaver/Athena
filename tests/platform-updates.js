'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const express = require('express');
const { product, compareVersions, validateManifest, readBoundedJson, trustFromEnv, fetchRelease } = require('../lib/platformRelease');
const { archiveImageId, releaseImageId, downloadArchive, prepareReleaseImage } = require('../lib/platformReleaseArchive');
const { createUpdateService, createUpdatesRouter, updateMaintenance } = require('../lib/platformUpdates');
const { atomicJson, executorStatus, enqueue, readJson } = require('../lib/updateSpool');
const { createHostUpdater, command, createDockerDriver, healthOrigin, waitForHealth, loadConfig } = require('../scripts/athena-host');
const { generateInstall } = require('../scripts/athena-install');
const nativeChownSync = fs.chownSync;
// The host driver hands displaced state to root; an unprivileged CI runner cannot.
if (typeof process.getuid === 'function' && process.getuid() !== 0) {
  fs.chownSync = (target, uid, gid) => (uid === 0 ? undefined : nativeChownSync(target, uid, gid));
}
const { platformSchema } = require('../lib/platformSchema');
const sessionGuard = require('../lib/sessionGuard');
const { migrate } = require('../migrate/platform');
const { settingsProbe, failingMigration, waitRegistry, instrumentDriver } = require('../scripts/validate-athena-lifecycle');
const { applicationInvariant, applicationReviewMatches, independentInvariant, composeInvariant, validateReview, createExistingDriver, reconcileBeforePreflight } = require('../scripts/athena-existing-driver');
const { applicationStateQuery } = require('../scripts/app-deployment-readiness.cjs');
const { mainCached, refreshCachedConnection } = require('../scripts/openclaw-native-cli.cjs');
const { reconcile: reconcileModule } = require('../scripts/athena-module-deployment.cjs');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-updates-'));
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const key = publicKey.export({ format: 'pem', type: 'spki' });
const trust = { url: 'https://releases.example.test/stable.json', repository: 'registry.example.test/athena/app', publicKey: key };
const release = {
  schemaVersion: 1, version: product.version.replace(/\d+$/, patch => Number(patch) + 1), minimumVersion: '5.35.2',
  image: `${trust.repository}@sha256:${'a'.repeat(64)}`,
  migrationRequired: true, notes: 'Scoped test release', publishedAt: '2026-10-24T10:00:00Z', warnings: [],
};
const envelope = r => ({ release: r, signature: crypto.sign(null, Buffer.from(JSON.stringify(r)), privateKey).toString('base64') });
let checks = 0;
function check(name, fn) { fn(); checks++; console.log(`ok ${checks} - ${name}`); }
async function test(name, fn) { await fn(); checks++; console.log(`ok ${checks} - ${name}`); }
function instance(name, failure, options = {}) {
  const root = path.join(temp, name);
  fs.mkdirSync(root);
  for (const dir of ['state', 'requests', 'status', 'recovery']) fs.mkdirSync(path.join(root, dir));
  const events = [];
  const activeRelease = options.release || release;
  const installedImage = options.installedImage || `sha256:${'b'.repeat(64)}`;
  const candidateImage = options.candidateImage || `sha256:${'c'.repeat(64)}`;
  let selected = product.version, healthCalls = 0;
  const driver = {
    validateConfig() {},
    preflight() {
      events.push('preflight');
      const candidate = selected === (activeRelease.archive?.image || activeRelease.image);
      return { version: candidate ? activeRelease.version : product.version,
        image: candidate ? options.runningImage || candidateImage : installedImage,
        sourceRevision: candidate ? 'd'.repeat(40) : 'e'.repeat(40) };
    },
    pull() { events.push('pull'); return failure === 'wrong-version' ? '1.0.0' : activeRelease.version; },
    imageId(image) {
      events.push('imageId'); assert.equal(image, activeRelease.archive?.image || activeRelease.image);
      return candidateImage;
    },
    stop() { events.push('stop'); },
    start() { events.push('start'); },
    backup(dir) {
      events.push('backup');
      if (failure === 'backup') throw new Error('backup failed');
      for (const f of ['app-image.tar', 'database.dump']) fs.writeFileSync(path.join(dir, f), `preserved ${f}`);
    },
    snapshot(dir) { events.push('snapshot'); fs.writeFileSync(path.join(dir, 'state.tar.gz'), 'identity/assets/secrets'); },
    select(image) { events.push('select'); selected = image; },
    migrate() { events.push('migrate'); if (failure === 'migration') throw new Error('migration failed'); },
    async health(version) {
      events.push(`health:${version}`); healthCalls++;
      if (failure === 'rollback' || (failure === 'health' && healthCalls === 1)) throw new Error('health failed');
    },
    restore() { events.push('restore'); selected = product.version; },
  };
  return { root, events, driver, selected: () => selected, updater: createHostUpdater({ root }, driver, async () => activeRelease) };
}

function existingFixture(name, options = {}) {
  options = { ...options, stable: true };
  const project = options.project || 'reviewed-project';
  const simulateRestoreOid = options.simulateRestoreOid;
  const root = path.join(temp, name);
  fs.mkdirSync(root);
  for (const dir of ['requests', 'status', 'recovery']) fs.mkdirSync(path.join(root, dir));
  const appId = '1'.repeat(64), dbId = '2'.repeat(64), nativeId = '3'.repeat(64);
  const startedAt = '2026-10-24T10:00:00.000Z', calls = [];
  const mounts = ['data', 'uploads', 'operator'].map((dir, i) => {
    const source = path.join(root, dir); fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'canary'), dir);
    return { Source: source, Destination: ['/app/data', '/app/public/uploads', '/operator'][i],
      Type: 'bind', RW: true, Propagation: 'rprivate' };
  });
  const app = { Id: appId, Name: '/reviewed-app', Image: `sha256:${'4'.repeat(64)}`,
    Config: { Env: ['PG_DATABASE=application_db', 'PG_USER=app_owner'], User: 'snfx',
      Cmd: ['node', 'server.js'], Entrypoint: ['docker-entrypoint.sh'], WorkingDir: '/app',
      Labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': 'web' } },
    HostConfig: { PortBindings: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '19999' }] } },
    Mounts: mounts, State: { Running: true, StartedAt: startedAt },
    NetworkSettings: { Networks: { external: { NetworkID: '5'.repeat(64), IPAMConfig: null } } } };
  const identity = { systemIdentifier: '12345678', oid: '16384', name: 'application_db', owner: 'app_owner' };
  if (options.environmentTransition) app.Config.Env.push('BROWSER_LLM_MODEL=fixture/old');
  if (options.emptyDns) for (const key of ['Dns', 'DnsOptions', 'DnsSearch']) app.HostConfig[key] = [];
  const files = ['legacy.yml', 'environment'].map(file => {
    const full = path.join(root, file); fs.writeFileSync(full, 'reviewed ' + file);
    return { path: full, sha256: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') };
  });
  const config = { root, project, port: 19999, existing: {
    service: 'web', appContainerId: appId,
    applicationSha256: crypto.createHash('sha256').update(JSON.stringify(applicationInvariant(app))).digest('hex'),
    projectDirectory: root, composeFiles: [files[0].path], files,
    database: { containerId: dbId, ...identity, user: 'app_owner', dedicatedApplicationDatabase: true },
    preservedContainers: [dbId, nativeId], preservedStartedAt: { [dbId]: startedAt, [nativeId]: startedAt },
    nativeGate: { containerId: nativeId, pid: 77 },
    mounts: mounts.map((m, i) => ({ source: m.Source, target: m.Destination, type: m.Type, writable: m.RW,
      policy: i < 2 ? 'checkpoint' : 'external',
      ...(i === 2 ? { reason: 'Independent operator resource; never restored or modified by updater' } : {}) })),
  } };
  const database = { ...structuredClone(app), Id: dbId, Name: '/reviewed-database' };
  const native = { ...structuredClone(app), Id: nativeId, Name: '/reviewed-native', Image: `sha256:${'8'.repeat(64)}`,
    State: { Running: true, StartedAt: startedAt, Health: { Status: 'healthy' } } };
  const retained = { Id: '7'.repeat(64), Image: `sha256:${'9'.repeat(64)}`,
    State: { Running: false, StartedAt: startedAt } };
  if (options.retained) {
    config.existing.nativeGate.imageId = native.Image;
    config.existing.retainedContainers = [{ containerId: retained.Id, imageId: retained.Image,
      startedAt, purpose: 'rollback', cleanupProtected: true }];
  }
  if (options.environmentTransition) {
    config.existing.environmentTransition = { name: 'BROWSER_LLM_MODEL', from: 'fixture/old', to: 'fixture/new' };
  }
  const services = {};
  let processStart = '1000', processPid = 77;
  if (options.stable) {
    for (const [role, id] of [['database', dbId], ['native', nativeId], ['cache', 'a'.repeat(64)],
      ['worker', 'b'.repeat(64)], ...(options.mediaOperator ? [['operator', 'c'.repeat(64)]] : [])]) {
      const service = role === 'native' ? native : {};
      Object.assign(service, structuredClone(app), { Id: id, Name: '/reviewed-' + role,
        Image: `sha256:${'8'.repeat(64)}`,
        State: { Running: true, StartedAt: startedAt, Health: { Status: 'healthy' } } });
      service.Config.Labels['com.docker.compose.service'] = role;
      service.Config.Hostname = id.slice(0, 12);
      service.Config.Image = 'upstream:version';
      service.Config.Env.push('NODE_VERSION=24.20.0', 'YARN_VERSION=1.22.22');
      service.Config.Labels['com.docker.compose.config-hash'] = 'old';
      service.Config.Labels['com.docker.compose.image'] = service.Image;
      service.NetworkSettings.Networks.external.Aliases = [role, id.slice(0, 12)];
      service.NetworkSettings.Networks.external.EndpointID = 'original-endpoint';
      service.Mounts = [{ Type: 'bind', Source: path.join(root, role), Destination: '/state',
        RW: true, Propagation: 'rprivate' }];
      services[role] = service;
    }
    const r = config.existing;
    r.schemaVersion = 2;
    r.independentServices = Object.entries(services).map(([role, info]) => ({ key: role,
      selector: { name: info.Name.slice(1) } }));
    delete r.preservedContainers; delete r.preservedStartedAt;
    delete r.database.containerId;
    r.database.serviceKey = 'database';
    r.nativeGate = { serviceKey: 'native' };
    if (options.composeImages) {
      const compose = { services: { web: { image: 'signed-app:unchanged' },
        native: { image: 'upstream:native-old', environment: { PRIVATE: 'unchanged' } },
        cache: { image: 'upstream:cache-old' } } };
      fs.writeFileSync(files[0].path, JSON.stringify(compose));
      files[0].independentImages = ['native', 'cache'];
      files[0].sha256 = crypto.createHash('sha256')
        .update(JSON.stringify(composeInvariant(JSON.stringify(compose), files[0].independentImages))).digest('hex');
    }
  }
  const reviewHash = crypto.createHash('sha256').update(JSON.stringify(config.existing)).digest('hex');
  const nativeCredentialFile = path.join(root, 'native-gate-secret.json');
  if (options.cache !== 'absent') {
    atomicJson(nativeCredentialFile, {
      reviewHash: options.cache === 'stale' ? '0'.repeat(64) : reviewHash,
      connection: { url: 'ws://private.invalid', password: options.cache === 'stale'
        ? 'stale-test-credential' : 'private-test-credential' },
    });
  }
  const observedStartedAt = { ...config.existing.preservedStartedAt };
  const applicationState = {
    activeAppTasks: 0, activeNativeTasks: 0, correlatedNativeTasks: 0,
    uncorrelatedNativeTasks: 0, activeBoardActions: 0, resolvingApprovals: 0,
    inconsistentRunningRuns: 0, activeRunsWithInactiveTasks: 0, idleUnknownTasks: [],
  };
  const status = { pid: 77, shutdownBudget: { activeWork: { rootRequests: 0, cronRuns: 0, sessionMutations: 0,
    terminalPersistence: 0, lifecycleWrites: 0 }, writeCustody: [] }, degradedPlugins: [] };
  const page = { sessions: [], count: 0, totalCount: 0, hasMore: false, nextOffset: null };
  atomicJson(path.join(root, 'active-image.json'), { services: { web: { image: app.Image } } });
  const faults = { before: null };
  const fixtureOptions = options;
  let changedOid = identity.oid, currentAppId = appId;
  const run = (program, args, options = {}) => {
    calls.push({ program, args, options });
    faults.before?.(program, args, options);
    if (program === 'docker' && args[0] === 'inspect') {
      if (config.existing.schemaVersion === 2) {
        const service = Object.values(services).find(value => args[1] === value.Name.slice(1) || args[1] === value.Id);
        if (service) return JSON.stringify([service]);
      }
      if ([appId, currentAppId].includes(args[1])) return JSON.stringify([{ ...app, Id: currentAppId }]);
      if (args[1] === retained.Id) return JSON.stringify([retained]);
      if (args[1] === nativeId) return JSON.stringify([{ ...native,
        State: { ...native.State, StartedAt: observedStartedAt[nativeId] } }]);
      if (args[1] === dbId) return JSON.stringify([{ ...database,
        State: { ...database.State, StartedAt: observedStartedAt[dbId] } }]);
      throw new Error('Unknown fixture container');
    }
    if (program === 'docker' && args[0] === 'exec' && args.some(arg => arg.includes("'/proc/'"))) {
      return JSON.stringify({ pid: processPid, start: processStart });
    }
    if (program === 'docker' && args[0] === 'cp'
        && [appId, currentAppId].some(id => args[1].startsWith(`${id}:/app/.athena-native-cli-`))
        && args[1].endsWith('/connection.json')) {
      fs.writeFileSync(args[2], JSON.stringify({
        url: 'ws://private.invalid', password: 'private-test-credential',
      }), { mode: 0o600 });
      return '';
    }
    if (program === 'docker' && args[0] === 'exec' && args.includes('node')
        && args.some(arg => arg.endsWith('/runner.cjs'))) {
      const request = JSON.parse(options.input);
      assert.deepEqual(Object.keys(request).sort(), ['file', 'operation']);
      assert.equal(request.operation, 'cacheConnection');
      assert.match(request.file, /^\/app\/\.athena-native-cli-[a-f0-9-]{36}\/connection\.json$/);
      assert(!options.input.includes('private-test-credential'));
      return JSON.stringify({ cached: true });
    }
    if (program === 'docker' && args.includes('-p')) return fixtureOptions.appVersion || product.version;
    if (program === 'docker' && args.includes('-e')
        && args.some(arg => arg.includes('/api/updates/reconcile-native'))) {
      if (fixtureOptions.reconciliationFails) throw new Error('Private reconciliation unavailable');
      Object.assign(applicationState, fixtureOptions.reconciledState || {});
      return JSON.stringify(fixtureOptions.reconciliationResult || { closed: 0, unresolved: [] });
    }
    if (program === 'docker' && args.includes('-e')) return JSON.stringify({ ...identity, oid: changedOid });
    if (program === 'docker' && args.includes('psql') && options.input?.startsWith('WITH active_native_runs')) {
      return JSON.stringify(applicationState);
    }
    if (program === 'docker' && args.includes('psql') && args.at(-1).startsWith('SELECT json_build_object')) {
      return JSON.stringify({ ...identity, oid: changedOid });
    }
    if (program === 'docker' && args.includes('psql') && args.at(-1).startsWith('SELECT value::text')) {
      assert.equal(args[args.indexOf('-d') + 1], identity.name);
      return JSON.stringify({ version: 1, modules: { media: { installed: true, enabled: false } } });
    }
    if (program === 'docker' && args.includes('psql') && args.at(-1).startsWith('CREATE DATABASE')) changedOid = '16385';
    if (simulateRestoreOid && program === 'docker' && args.includes('pg_restore')
        && args.includes('--create')) changedOid = '16385';
    if (program === 'docker' && args[0] === 'compose') {
      if (args.includes('config') && args.includes('--format')) {
        return JSON.stringify({ services: Object.fromEntries([
          ['web', { container_name: app.Name.slice(1) }],
          ...Object.entries(services).map(([name, info]) => [name, { container_name: info.Name.slice(1) }]),
        ]) });
      }
      if (args.includes('up')) {
        currentAppId = '6'.repeat(64); app.State.Running = true;
        if (config.existing.environmentTransition) {
          app.Config.Env = app.Config.Env.map(entry => entry.startsWith('BROWSER_LLM_MODEL=')
            ? 'BROWSER_LLM_MODEL=fixture/new' : entry);
        }
      }
      if (args.includes('ps')) return currentAppId;
    }
    if (program === 'docker' && args[0] === 'stop' && args[1] === currentAppId) app.State.Running = false;
    if (options.outputFile) fs.writeFileSync(options.outputFile, 'private checkpoint');
    if (program === 'tar' && args[0] === '-czf') fs.writeFileSync(args[1], 'private archive');
    if (program === 'tar' && args[0] === '-xzf' && args[1].endsWith('state.tar.gz')) {
      fs.copyFileSync(path.join(path.dirname(args[1]), 'mounts/review.json'), path.join(args[3], 'review.json'));
    }
    return '';
  };
  const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const nativeRequests = [];
  const nativeInventoryAppRunning = [];
  const nativeCacheRefreshes = [];
  const bridge = { mainCached(args, _execute, env, credentialFile, expectedReviewHash, io) {
    assert.equal(env.OPENCLAW_CONTAINER, options.stable ? native.Id : nativeId);
    assert.equal(credentialFile, nativeCredentialFile);
    assert.equal(expectedReviewHash, reviewHash);
    nativeInventoryAppRunning.push(app.State.Running);
    return mainCached(args, (program, argv, options) => {
      assert.equal(program, 'docker');
      const method = argv[argv.indexOf('call') + 1];
      nativeRequests.push(method);
      calls.push({ program, args: argv, options });
      return { status: 0, stdout: JSON.stringify(method === 'status' ? status : page), stderr: '' };
    }, env, credentialFile, expectedReviewHash, io);
  }, refreshCachedConnection(appContainer, credentialFile, expectedReviewHash, execute) {
    assert.equal(appContainer, currentAppId);
    assert.equal(app.State.Running, true, 'Cache refresh must occur only while the app is running');
    nativeCacheRefreshes.push(true);
    return refreshCachedConnection(appContainer, credentialFile, expectedReviewHash, execute);
  } };
  const driver = () => createExistingDriver(config, run, digest, {
    pull: () => release.version, prepareRelease: () => release.version, imageId: () => `sha256:${'c'.repeat(64)}`,
  },
    async (_c, _v, verify) => verify(), () => bridge);
  return { root, config, app, status, page, calls, run, driver, identity, observedStartedAt, applicationState, services,
    setProcess(pid, start) { processPid = pid; processStart = start; },
    onCommand(callback) { faults.before = callback; },
    nativeCredentialFile, nativeRequests, nativeInventoryAppRunning, nativeCacheRefreshes, native, retained };
}

async function main() {
  check('existing Media activation preserves independently reviewed topology and host-only checkpoint mounts', () => {
    const f = existingFixture('existing-media-admission', { mediaOperator: true, project: 'athena-fixture' });
    atomicJson(path.join(f.root, 'host.json'), { ...f.config, driver: 'existing-compose' });
    const image = `sha256:${'a'.repeat(64)}`;
    const workerFile = path.join(f.root, 'worker.json');
    const worker = { image, profile: 'cpu', roots: [{ host: f.root, local: '/library/movies' }],
      state: f.root, scratch: '/scratch', hostScratch: f.root, models: '/models', hostModels: f.root };
    atomicJson(workerFile, worker);
    const operatorFile = path.join(f.root, 'deployment', 'operator.json');
    fs.mkdirSync(path.dirname(operatorFile));
    const operator = { config: { schemaVersion: 1, capabilities: { media: true, kometa: false },
      media: { config: workerFile, token: 'd'.repeat(64) } } };
    atomicJson(operatorFile, operator.config);
    f.services.operator.Mounts = [{ Type: 'bind', Source: operatorFile,
      Destination: '/config/operator.json', RW: false }];
    const config = { root: f.root, project: f.config.project, iconPath: path.join(f.root, 'icon.png'),
      media: { processing: true, roots: [{ host: f.root, target: '/library/movies' }] },
      operator, images: { operator: image, 'media-processor': image } };
    const intent = { id: 'a'.repeat(32), kind: 'module-compose', moduleId: 'media', action: 'enable' };
    const pinned = [...f.config.existing.files.map(file => file.path), operatorFile,
      path.join(f.root, 'host.json'), path.join(f.root, 'active-image.json')];
    const before = pinned.map(file => fs.readFileSync(file));
    fs.renameSync(f.app.Mounts[0].Source, f.app.Mounts[0].Source + '-host-only');
    assert.throws(() => f.driver().validateConfig(), /ENOENT/, 'Deployment still requires canonical checkpoint paths');
    for (const action of ['enable', 'disable']) {
      assert.deepEqual(reconcileModule(config, { ...intent, action }, args => f.run('docker', args)),
        { services: [], removed: [], runtimeOnly: true });
    }
    assert.deepEqual(pinned.map(file => fs.readFileSync(file)), before);
    assert.equal(fs.existsSync(path.join(f.root, 'compose-base.json')), false);
    assert(!f.calls.some(({ args }) => ['up', 'stop', 'rm', 'pull', 'run'].some(command => args.includes(command))));
    for (const action of ['install', 'uninstall']) {
      assert.throws(() => reconcileModule(config, { ...intent, action }, args => f.run('docker', args)), /explicit migration/);
    }
    assert.throws(() => reconcileModule({ ...config, media: { ...config.media, provision: ['radarr'] } },
      intent, args => f.run('docker', args)), /provisioning migration/);
    assert.throws(() => reconcileModule({ ...config, operator: { config: {
      ...operator.config, capabilities: { media: true, kometa: false, events: true },
    } } }, intent, args => f.run('docker', args)), /configuration migration/);
    f.services.operator.Mounts[0].RW = true;
    assert.throws(() => reconcileModule(config, intent, args => f.run('docker', args)), /mount is not verified/);
  });
  check('existing module admission denies reviewed file, database and app topology drift', () => {
    for (const fault of ['file', 'database', 'app', 'restart']) {
      const f = existingFixture('module-drift-' + fault);
      if (fault === 'file') fs.appendFileSync(f.config.existing.files[0].path, 'unreviewed');
      if (fault === 'database') f.identity.systemIdentifier = '99999';
      if (fault === 'app') f.app.Config.Env.push('UNREVIEWED=1');
      if (fault === 'restart') {
        f.onCommand((_program, args) => {
          if (args.includes('psql') && args.at(-1).startsWith('SELECT value::text')) f.app.State.StartedAt = '2026-12-01T00:00:00Z';
        });
      }
      assert.throws(() => f.driver().readModuleSelection(), /drift|changed/i);
      assert(!f.calls.some(({ args }) => ['up', 'stop', 'rm', 'pull', 'run'].some(command => args.includes(command))));
    }
  });
  check('empty Docker DNS lists and null survive app recreation without admitting configured DNS drift', () => {
    const fixture = existingFixture('empty-dns-recreation', { emptyDns: true });
    const fields = ['Dns', 'DnsOptions', 'DnsSearch'];
    fields.forEach(key => { fixture.app.HostConfig[key] = []; });
    const baseline = applicationInvariant(fixture.app);
    const seal = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const hash = seal(baseline);
    for (let mask = 0; mask < 8; mask++) {
      fields.forEach((key, index) => { fixture.app.HostConfig[key] = mask & 2 ** index ? [] : null; });
      const actual = applicationInvariant(fixture.app);
      assert(applicationReviewMatches(actual, hash));
      assert(applicationReviewMatches(baseline, seal(actual)), 'empty metadata equivalence is bidirectional');
      assert.equal(fixture.driver().preflight().image, fixture.app.Image);
    }
    for (const key of fields) {
      const changed = structuredClone(baseline);
      changed.host[key] = ['changed.example.test'];
      assert(!applicationReviewMatches(changed, hash), key);
      assert(!applicationReviewMatches(baseline, seal(changed)), 'configured DNS cannot disappear');
    }
    const changed = structuredClone(baseline);
    changed.host.Privileged = true;
    assert(!applicationReviewMatches(changed, hash));
    assert(fields.every(key => baseline.host[key].length === 0), 'matching does not mutate its input');
  });
  await test('health uses only the configured private IP and unchanged port; default remains loopback', async () => {
    const calls = [];
    let verified = false;
    await waitForHealth({ healthHost: '192.168.1.5', port: 19999 }, product.version, () => { verified = true; },
      async (url, options) => {
        calls.push([url, options.timeoutMs]);
        return url.endsWith('/api/health') ? { status: 'ok' } : { version: product.version };
      });
    assert.deepEqual(calls, [
      ['http://192.168.1.5:19999/api/health', 2000], ['http://192.168.1.5:19999/api/version', 2000],
    ]);
    assert.equal(verified, true);
    assert.equal(healthOrigin({ port: 9900 }), 'http://127.0.0.1:9900');
    for (const host of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.2.1', '127.0.0.2',
      '::1', '0:0:0:0:0:0:0:1', 'fd12::1', 'fc00::2']) {
      assert.match(healthOrigin({ healthHost: host, port: 9900 }), /:9900$/);
    }
    for (const host of ['', null, {}, 'localhost', 'https://192.168.1.5', '192.168.1.5:9900',
      'user@192.168.1.5', '192.168.1.5/path', '192.168.1.5?x', '0.0.0.0', '8.8.8.8',
      '169.254.169.254', '172.32.0.1', '172.15.0.1', '::', 'fe80::1', '::ffff:127.0.0.1',
      '2001:4860:4860::8888', 'fd12::1%eth0', '[::1]']) {
      assert.throws(() => healthOrigin({ healthHost: host, port: 9900 }), /Health host/);
      await assert.rejects(waitForHealth({ healthHost: host, port: 9900 }, product.version,
        () => assert.fail('invalid health host reached DB'), () => assert.fail('invalid health host sent request')), /Health host/);
    }
    const configRoot = path.join(temp, 'health-config');
    fs.mkdirSync(configRoot);
    fs.writeFileSync(path.join(configRoot, 'release-public.pem'), key);
    const configFile = path.join(configRoot, 'host.json');
    const config = { root: configRoot, repository: trust.repository, project: 'health-test', port: 19999,
      composeSha256: 'a'.repeat(64), manifestUrl: trust.url, healthHost: '10.1.2.3' };
    atomicJson(configFile, config);
    assert.equal(loadConfig(configFile).healthHost, '10.1.2.3');
    atomicJson(configFile, { ...config, healthHost: 'https://evil.invalid' });
    assert.throws(() => loadConfig(configFile), /Health host/);
    atomicJson(configFile, { ...config, restoreDatabaseUser: 'restore_admin' });
    assert.throws(() => loadConfig(configFile), /Invalid host configuration/);
    const server = require('node:http').createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url === '/api/health' ? { status: 'ok' } : { version: product.version }));
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      await waitForHealth({ healthHost: '127.0.0.1', port: server.address().port }, product.version, () => {});
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
  check('existing deployment requires explicit complete dedicated database, mounts and native review', () => {
    const f = existingFixture('existing-schema');
    assert.equal(validateReview(f.config), f.config.existing);
    for (const mutate of [
      r => { r.database.dedicatedApplicationDatabase = false; },
      r => { r.database.name = 'postgres'; },
      r => { r.mounts[0].policy = 'external'; },
      r => { r.mounts[2].reason = ''; },
      r => { r.composeFiles.push(path.join(f.root, 'unreviewed.yml')); },
      r => { delete r.nativeGate; },
      r => { r.mounts[2].source = r.mounts[0].source; },
      r => { r.mounts[2].source = f.root; },
      r => { r.mounts[2].target = '/run/docker.sock'; },
    ]) {
      const copy = structuredClone(f.config); mutate(copy.existing);
      assert.throws(() => validateReview(copy), undefined, mutate.toString());
    }
  });
  check('existing invariant ignores unordered Docker serialization, not changed values or duplicate environment', () => {
    const f = existingFixture('existing-canonical');
    f.app.HostConfig.Binds = ['b:b', 'a:a'];
    f.app.HostConfig.Mounts = f.app.Mounts.map(mount => ({
      Type: mount.Type, Source: mount.Source, Target: mount.Destination, ReadOnly: !mount.RW,
      BindOptions: { Propagation: mount.Propagation },
    }));
    f.app.HostConfig.OomKillDisable = null;
    const expected = structuredClone(applicationInvariant(f.app));
    f.app.Config.Env.reverse(); f.app.HostConfig.Binds.reverse(); f.app.HostConfig.Mounts.reverse();
    f.app.HostConfig.OomKillDisable = false;
    assert.deepEqual(applicationInvariant(f.app), expected);
    f.app.HostConfig.Mounts[0].ReadOnly = true;
    assert.notDeepEqual(applicationInvariant(f.app), expected, 'Typed mount values remain bound to the review');
    f.app.HostConfig.Mounts[0].ReadOnly = false;
    f.app.Config.Env.push('PG_DATABASE=other');
    assert.throws(() => applicationInvariant(f.app), /Duplicate/);
  });
  check('existing review accepts only equivalent empty DNS serialization and rejects real configuration drift', () => {
    const f = existingFixture('existing-empty-dns');
    const keys = ['Dns', 'DnsOptions', 'DnsSearch'];
    keys.forEach(key => { f.app.HostConfig[key] = null; });
    const reviewed = applicationInvariant(f.app);
    const hash = crypto.createHash('sha256').update(JSON.stringify(reviewed)).digest('hex');
    for (let mask = 0; mask < 8; mask++) {
      keys.forEach((key, index) => { f.app.HostConfig[key] = mask & 2 ** index ? [] : null; });
      assert.equal(applicationReviewMatches(applicationInvariant(f.app), hash), true);
    }
    for (const key of keys) {
      const changed = structuredClone(reviewed);
      changed.host[key] = ['changed.example.test'];
      assert.equal(applicationReviewMatches(changed, hash), false, 'Nonempty ' + key + ' remains review-bound');
    }
    const changed = structuredClone(reviewed);
    changed.config.Env.push(['UNREVIEWED_SETTING', 'changed']);
    assert.equal(applicationReviewMatches(changed, hash), false, 'DNS normalization cannot hide environment drift');
  });
  check('service inventory requires exact names, without a permanent independent configuration policy', () => {
    const f = existingFixture('stable-schema', { stable: true });
    assert.equal(validateReview(f.config), f.config.existing);
    for (const mutate of [
      r => { r.schemaVersion = 3; },
      r => { r.preservedContainers = []; },
      r => { r.database.containerId = '2'.repeat(64); },
      r => { r.nativeGate.pid = 77; },
      r => { r.nativeGate.imageId = `sha256:${'8'.repeat(64)}`; },
      r => { r.database.serviceKey = 'unknown'; },
      r => { r.nativeGate.serviceKey = 'database'; },
      r => { r.independentServices[0].selector.name = '--all'; },
      r => { r.independentServices[0].selector.name = 'name;command'; },
      r => { r.independentServices[0].selector.id = '2'.repeat(64); },
      r => { r.independentServices[0].configurationSha256 = '0'.repeat(64); },
      r => { r.independentServices.push({ ...r.independentServices[0] }); },
    ]) {
      const copy = structuredClone(f.config); mutate(copy.existing);
      assert.throws(() => validateReview(copy), undefined, mutate.toString());
    }
  });
  check('canonical Compose supplies service inventory and skips missing reviewed names', () => {
    const f = existingFixture('compose-inventory', { stable: true });
    f.config.existing.independentServices.push({ key: 'retired', selector: { name: 'retired-container' } });
    f.services.newservice = structuredClone(f.services.worker);
    f.services.newservice.Id = 'c'.repeat(64);
    f.services.newservice.Name = '/new-container';
    f.services.newservice.Config.Labels['com.docker.compose.service'] = 'newservice';
    const warnings = [], warn = console.warn;
    console.warn = message => warnings.push(message);
    try {
      const observed = f.driver().reviewedServices();
      assert(observed.some(service => service.key === 'newservice'));
      assert(!observed.some(service => service.key === 'retired'));
      assert(warnings.some(message => message.includes('retired') && message.includes('skipping')));
      assert(f.calls.every(call => !call.args.includes('retired-container')));
    } finally { console.warn = warn; }
  });
  check('independent service changes before a transaction do not require configuration approval', () => {
    const f = existingFixture('stable-replacement', { stable: true }), driver = f.driver();
    assert.equal(driver.preflight().version, product.version);
    assert.equal(driver.preflight().sourceRevision, null);
    for (const [index, info] of Object.values(f.services).entries()) {
      const old = info.Id;
      info.Id = String(index + 4).repeat(64);
      info.Config.Hostname = info.Id.slice(0, 12);
      info.Config.Image = 'upstream:new-version';
      info.Config.Env = info.Config.Env.map(value => value.startsWith('NODE_VERSION=') ? 'NODE_VERSION=24.22.1' : value);
      info.Config.Env.push('INTEGRATION_SETTING=operator-changed');
      info.Config.Labels['operator.integration'] = 'changed';
      info.Config.Labels['com.docker.compose.config-hash'] = 'new';
      info.Image = `sha256:${'c'.repeat(64)}`;
      info.Config.Labels['com.docker.compose.image'] = info.Image;
      info.Config.Labels['org.opencontainers.image.version'] = 'qualified-new-version';
      info.Config.Labels['org.opencontainers.image.revision'] = 'qualified-new-build';
      info.Config.Labels['org.label-schema.build-date'] = '2026-11-24';
      info.Config.Labels.maintainer = 'upstream image publisher';
      info.State.StartedAt = '2026-11-24T10:00:00Z';
      info.NetworkSettings.Networks.external.EndpointID = 'replacement-endpoint';
      info.NetworkSettings.Networks.external.IPAddress = '192.0.2.40';
      info.NetworkSettings.Networks.external.Gateway = '192.0.2.1';
      info.NetworkSettings.Networks.external.MacAddress = '02:42:00:00:00:01';
      info.NetworkSettings.Networks.external.Aliases = info.NetworkSettings.Networks.external.Aliases
        .map(value => value === old.slice(0, 12) ? info.Id.slice(0, 12) : value);
      assert.equal(driver.preflight().version, product.version, `Replacement of ${info.Name} must work`);
    }
    f.status.pid = 91; f.setProcess(91, '2000');
    assert.equal(driver.preflight().version, product.version, 'A new current native process is valid before binding');
    for (const [apply, revert] of [
      [() => { f.services.cache.State.Running = false; }, () => { f.services.cache.State.Running = true; }],
      [() => { f.identity.systemIdentifier = '999'; }, () => { f.identity.systemIdentifier = '12345678'; }],
      [() => { f.identity.owner = 'other'; }, () => { f.identity.owner = 'app_owner'; }],
      [() => { f.status.pid = 92; }, () => { f.status.pid = 91; }],
    ]) {
      apply(); assert.throws(() => driver.preflight()); revert();
    }
    assert.equal(driver.preflight().version, product.version);
    assert.equal(f.calls.some(call => ['stop', 'up', 'pg_dump'].some(arg => call.args.includes(arg))), false);
  });
  check('private transaction baselines reject every role restart/replacement and endpoint churn across driver restart', () => {
    const f = existingFixture('stable-operation', { stable: true }), driver = f.driver();
    const id = crypto.randomUUID();
    assert.throws(() => driver.stop(), /bound operation/);
    driver.beginOperation(id);
    const file = path.join(f.root, 'recovery', 'existing-operation.json'), saved = readJson(file);
    assert.equal(saved.services.length, 4);
    assert.deepEqual(saved.nativeProcess, { pid: 77, start: '1000' });
    assert.equal(readJson(path.join(f.root, 'status', 'operation.json')), null,
      'Private baseline is not an app-readable status artifact');
    for (const info of Object.values(f.services)) {
      for (const field of ['Id', 'Image']) {
        const before = info[field];
        info[field] = field === 'Id' ? 'f'.repeat(64) : `sha256:${'f'.repeat(64)}`;
        if (field === 'Id') {
          info.Config.Hostname = info.Id.slice(0, 12);
          info.NetworkSettings.Networks.external.Aliases = info.NetworkSettings.Networks.external.Aliases
            .map(value => value === before.slice(0, 12) ? info.Id.slice(0, 12) : value);
        }
        assert.throws(() => f.driver().validateConfig(), /during operation/);
        if (field === 'Id') {
          info.Config.Hostname = before.slice(0, 12);
          info.NetworkSettings.Networks.external.Aliases = info.NetworkSettings.Networks.external.Aliases
            .map(value => value === info.Id.slice(0, 12) ? before.slice(0, 12) : value);
        }
        info[field] = before;
      }
      const startedAt = info.State.StartedAt;
      info.State.StartedAt = '2026-11-24T11:00:00Z';
      assert.throws(() => f.driver().beginOperation(id, true), /during operation/);
      info.State.StartedAt = startedAt;
      info.NetworkSettings.Networks.external.EndpointID = 'during-operation';
      assert.throws(() => driver.endOperation(id), /during operation/);
      info.NetworkSettings.Networks.external.EndpointID = 'original-endpoint';
    }
    f.setProcess(77, '2000');
    assert.throws(() => f.driver().preflight(), /NATIVE_INVENTORY_UNVERIFIABLE/);
    f.setProcess(77, '1000');
    atomicJson(file, { ...saved, nativeProcess: undefined });
    assert.throws(() => f.driver().validateConfig(), /baseline/);
    atomicJson(file, { ...saved, services: saved.services.slice(1) });
    assert.throws(() => f.driver().validateConfig(), /baseline/);
    atomicJson(file, saved);
    assert.throws(() => f.driver().beginOperation(crypto.randomUUID(), true), /explicit recovery/);
    f.driver().beginOperation(id, true);
    f.driver().endOperation(id);
    assert.equal(fs.existsSync(file), false);
    assert.throws(() => f.driver().beginOperation(id, true), /Missing operation baseline/);
  });
  check('shared Compose allows only reviewed independent image changes before a transaction, never during one', () => {
    const f = existingFixture('stable-compose-images', { stable: true, composeImages: true }), driver = f.driver();
    const file = f.config.existing.files[0].path;
    const value = readJson(file);
    value.services.native.image = 'upstream:native-new';
    value.services.cache.image = 'upstream:cache-new';
    atomicJson(file, value);
    assert.equal(driver.preflight().version, product.version);
    const id = crypto.randomUUID();
    driver.beginOperation(id);
    value.services.native.image = 'upstream:native-too-late';
    atomicJson(file, value);
    assert.throws(() => f.driver().validateConfig(), /during operation/);
    value.services.native.image = 'upstream:native-new';
    atomicJson(file, value);
    driver.endOperation(id);
    for (const mutate of [
      v => { v.services.web.image = 'unapproved-app'; },
      v => { v.services.native.environment.PRIVATE = 'changed'; },
      v => { v.services.cache.privileged = true; },
      v => { v.services.native.volumes = ['/unreviewed:/state']; },
      v => { delete v.services.native.image; },
    ]) {
      const changed = structuredClone(value); mutate(changed); atomicJson(file, changed);
      assert.throws(() => driver.preflight());
      atomicJson(file, value);
    }
    assert.throws(() => composeInvariant('services:\n  native: {image: a}\n  native: {image: b}\n', ['native']),
      /Invalid reviewed Compose/);
    assert.throws(() => composeInvariant('services: !untrusted {}', ['native']), /Invalid reviewed Compose/);
    const copy = structuredClone(f.config);
    copy.existing.files[0].independentImages.push('web');
    assert.throws(() => validateReview(copy), /image exceptions/);
  });
  check('native process binding reads start identity without imposing binary or command names', () => {
    const f = existingFixture('stable-native-process', { stable: true });
    f.driver().preflight();
    const source = f.calls.find(call => call.args.some(arg => arg.includes("'/proc/'"))).args.at(-2);
    function execute(start) {
      let output;
      const stat = `77 (openclaw-gateway) ${Array.from({ length: 20 }, (_, i) => i === 19 ? start : '0').join(' ')}`;
      vm.runInNewContext(source, { require: name => {
        assert.equal(name, 'fs');
        return { readFileSync: file => {
          assert.equal(file, '/proc/77/stat');
          return stat;
        } };
      }, process: { argv: ['node', '77'] }, console: { log(value) { output = JSON.parse(value); } } });
      return output;
    }
    assert.deepEqual(JSON.parse(JSON.stringify(execute('1234'))), { pid: 77, start: '1234' });
    assert.throws(() => execute('missing'), /start identity/);
  });
  await test('existing backup transaction checkpoints stable policy but retains exact private bindings until verified', async () => {
    const f = existingFixture('stable-backup-flow', { stable: true });
    const file = path.join(f.root, 'recovery', 'existing-operation.json');
    let witnessedStop = false;
    f.onCommand((_program, args) => {
      if (args[0] === 'stop') {
        witnessedStop = true;
        assert.equal(readJson(file).services.length, 4, 'The baseline must be durable before stopping');
      }
    });
    const updater = createHostUpdater(f.config, f.driver());
    await updater.backup('stable-checkpoint');
    assert.equal(witnessedStop, true);
    assert.equal(readJson(path.join(f.root, 'status', 'operation.json')).state, 'checkpoint_created');
    assert.equal(fs.existsSync(file), false);
    assert.equal(f.app.State.Running, true);
    await createHostUpdater(f.config, f.driver()).restore('stable-checkpoint');
    assert.equal(readJson(path.join(f.root, 'status', 'operation.json')).state, 'rolled_back');
    assert.equal(fs.existsSync(file), false);
    const manifestFile = path.join(f.root, 'recovery', 'stable-checkpoint', 'checkpoint.json');
    const manifest = readJson(manifestFile);
    atomicJson(manifestFile, { ...manifest, existingReviewSha256: '0'.repeat(64) });
    const before = f.calls.length;
    await assert.rejects(createHostUpdater(f.config, f.driver()).restore('stable-checkpoint'), /different reviewed/);
    assert.equal(f.calls.slice(before).some(call => call.args.includes('stop')), false);
    assert.equal(fs.existsSync(file), false);
  });
  await test('interrupted backup never rebaselines service drift or a lost binding during recover-original', async () => {
    const f = existingFixture('stable-backup-recovery', { stable: true });
    f.onCommand((_program, args) => {
      if (args.includes('pg_dump')) f.services.worker.State.StartedAt = '2026-11-24T11:00:00Z';
    });
    await assert.rejects(createHostUpdater(f.config, f.driver()).backup('interrupted'), /during operation/);
    const operation = readJson(path.join(f.root, 'status', 'operation.json'));
    const file = path.join(f.root, 'recovery', 'existing-operation.json');
    assert.equal(operation.state, 'recovery_required');
    assert.equal(readJson(file).id, operation.operationId);
    f.onCommand(null);
    const before = f.calls.length;
    await assert.rejects(createHostUpdater(f.config, f.driver()).recoverOriginal(), /during operation/);
    assert.equal(f.calls.slice(before).some(call => call.args.includes('up')), false);
    const baseline = readJson(file);
    fs.unlinkSync(file);
    await assert.rejects(createHostUpdater(f.config, f.driver()).recoverOriginal(), /Missing operation baseline/);
    atomicJson(file, baseline);
    f.services.worker.State.StartedAt = '2026-10-24T10:00:00.000Z';
    await createHostUpdater(f.config, f.driver()).recoverOriginal();
    assert.equal(readJson(path.join(f.root, 'status', 'operation.json')).phase, 'original_verified');
    assert.equal(fs.existsSync(file), false);
  });
  check('managed DB/cache transactions bind current identities, reject drift after restart and never start dependencies', () => {
    const f = existingFixture('managed-transaction', { stable: true });
    fs.mkdirSync(path.join(f.root, 'state'));
    const topology = { services: { app: {}, db: {}, redis: {} } };
    fs.writeFileSync(path.join(f.root, 'compose.yaml'), JSON.stringify(topology));
    const config = { root: f.root, project: 'athena',
      composeSha256: crypto.createHash('sha256').update(JSON.stringify(topology)).digest('hex') };
    const services = { db: f.services.database, redis: f.services.cache };
    for (const [name, info] of Object.entries(services)) {
      info.Config.Labels['com.docker.compose.project'] = config.project;
      info.Config.Labels['com.docker.compose.service'] = name;
    }
    const identity = { systemIdentifier: '12345678', oid: '16384', name: 'athena', owner: 'athena' };
    const calls = [];
    const run = (_program, args) => {
      calls.push(args);
      if (args[0] === 'compose' && args.includes('--format')) return JSON.stringify(topology);
      if (args[0] === 'ps') return services[args.at(-1).split('=').at(-1)].Id;
      if (args[0] === 'inspect') return JSON.stringify([Object.values(services).find(info => info.Id === args[1])]);
      if (args.includes('psql')) return JSON.stringify(identity);
      return '';
    };
    const driver = createDockerDriver(config, run), id = crypto.randomUUID();
    services.db.Id = 'd'.repeat(64);
    services.db.Config.Hostname = services.db.Id.slice(0, 12);
    services.db.State.StartedAt = '2026-11-24T10:00:00Z';
    driver.beginOperation(id);
    const file = path.join(f.root, 'recovery', 'managed-operation.json'), saved = readJson(file);
    services.redis.State.StartedAt = '2026-11-24T11:00:00Z';
    assert.throws(() => createDockerDriver(config, run).beginOperation(id, true), /during operation/);
    assert.throws(() => driver.start(), /during operation/);
    assert.equal(calls.some(args => args.includes('up')), false);
    services.redis.State.StartedAt = '2026-10-24T10:00:00.000Z';
    identity.oid = '999';
    assert.throws(() => driver.start(), /during operation/);
    identity.oid = '16384';
    identity.systemIdentifier = '999';
    assert.throws(() => driver.start(), /during operation/);
    identity.systemIdentifier = '12345678';
    fs.rmdirSync(path.join(f.root, 'state'));
    createDockerDriver(config, run).validateConfig(true);
    fs.mkdirSync(path.join(f.root, 'state'));
    driver.start();
    assert(calls.find(args => args.includes('up')).includes('--no-deps'));
    fs.appendFileSync(path.join(f.root, 'compose.yaml'), '\n');
    assert.throws(() => driver.start(), /Compose changed during operation/);
    fs.writeFileSync(path.join(f.root, 'compose.yaml'), JSON.stringify(topology));
    driver.endOperation(id);
    assert.equal(fs.existsSync(file), false);
    assert.throws(() => createDockerDriver(config, run).beginOperation(id, true), /Missing managed/);
    atomicJson(file, { ...saved, services: [] });
    assert.throws(() => createDockerDriver(config, run).validateConfig(), /baseline/);
  });
  check('managed inventory permits canonical Compose without a cache service', () => {
    const f = existingFixture('managed-without-cache', { stable: true });
    fs.mkdirSync(path.join(f.root, 'state'));
    const topology = { services: { app: {}, db: {} } };
    const text = JSON.stringify(topology);
    fs.writeFileSync(path.join(f.root, 'compose.yaml'), text);
    const config = { root: f.root, project: 'athena',
      composeSha256: crypto.createHash('sha256').update(text).digest('hex') };
    const db = f.services.database;
    db.Config.Labels['com.docker.compose.project'] = config.project;
    db.Config.Labels['com.docker.compose.service'] = 'db';
    const run = (_program, args) => {
      if (args[0] === 'compose' && args.includes('--format')) return text;
      if (args[0] === 'ps') return db.Id;
      if (args[0] === 'inspect') return JSON.stringify([db]);
      if (args.includes('psql')) return JSON.stringify({ systemIdentifier: '12345678', oid: '16384',
        name: 'athena', owner: 'athena' });
      return '';
    };
    const driver = createDockerDriver(config, run), id = crypto.randomUUID();
    driver.beginOperation(id);
    assert.deepEqual(readJson(path.join(f.root, 'recovery', 'managed-operation.json')).services.map(s => s.name), ['db']);
    driver.endOperation(id);
  });
  check('containerized existing updates require exact reviewed parent mounts and a pinned operator', () => {
    const { updateJob } = require('../apps/operator/updates');
    const f = existingFixture('existing-operator-context');
    const parent = { Id: 'b'.repeat(64), Image: `sha256:${'a'.repeat(64)}`, Config: { Labels: {
      'com.docker.compose.project': f.config.project, 'com.docker.compose.service': 'operator',
      'net.unraid.docker.icon': 'file:///private/fox.png',
    } } };
    const file = path.join(f.root, 'host.json');
    assert.throws(() => updateJob(f.config, file, parent), /checkpoint parent/);
    f.config.existing.checkpointParents = [f.root];
    const job = updateJob(f.config, file, parent);
    assert.deepEqual(job.args.slice(-5), [parent.Image, '/opt/athena/apps/operator/update-helper.js',
      '/opt/athena/scripts/athena-host.js', 'tick', file]);
    assert(job.args.includes(`type=bind,source=${f.root},target=${f.root}`));
    assert.equal(job.args.filter(arg => arg.startsWith('type=bind')).length, 2);
    assert(job.args.includes('host'));
    assert(job.args.includes(`container:${parent.Id}`), 'PID-based recovery locks stay in the supervisor namespace');
    assert.deepEqual(job.args.flatMap((arg, index) => arg === '--cap-add' ? [job.args[index + 1]] : []),
      ['CHOWN', 'DAC_OVERRIDE', 'FOWNER']);
    f.config.existing.checkpointParents.push(path.dirname(f.root));
    assert.throws(() => updateJob(f.config, file, parent), /checkpoint parent/);
    f.config.existing.checkpointParents = [f.root];
    parent.Image = 'mutable:latest';
    assert.throws(() => updateJob(f.config, file, parent), /installed operator image/);
  });
  check('existing preflight rejects configuration, mounts, networks, database and incomplete native inventory before writes', () => {
    const f = existingFixture('existing-drift'), driver = f.driver();
    assert.equal(driver.preflight().version, product.version);
    assert.equal(driver.imageId('candidate'), `sha256:${'c'.repeat(64)}`);
    for (const [apply, revert] of [
      [() => { f.app.Config.Env.push('INJECTED=changed'); }, () => { f.app.Config.Env.pop(); }],
      [() => { f.app.Mounts[0].RW = false; }, () => { f.app.Mounts[0].RW = true; }],
      [() => { f.app.NetworkSettings.Networks.external.NetworkID = 'wrong'; },
        () => { f.app.NetworkSettings.Networks.external.NetworkID = '5'.repeat(64); }],
      [() => { f.identity.systemIdentifier = '999'; }, () => { f.identity.systemIdentifier = '12345678'; }],
      [() => { f.page.totalCount = 1; }, () => { f.page.totalCount = 0; }],
      [() => { f.status.pid = 78; }, () => { f.status.pid = 77; }],
    ]) {
      apply(); assert.throws(() => driver.preflight()); revert();
    }
    fs.appendFileSync(f.config.existing.files[1].path, 'drift');
    assert.throws(() => driver.preflight(), /file drift/);
    assert.equal(f.calls.some(c => ['stop', 'up', 'run', 'pg_dump'].some(arg => c.args.includes(arg))), false);
  });
  check('active native identity and idle checks exclude but protect stopped rollback containers', () => {
    const f = existingFixture('existing-retained-native', { retained: true }), driver = f.driver();
    assert.equal(driver.preflight().version, product.version);
    for (const [apply, revert] of [
      [() => { f.retained.State.Running = true; }, () => { f.retained.State.Running = false; }],
      [() => { f.retained.Image = `sha256:${'b'.repeat(64)}`; },
        () => { f.retained.Image = f.config.existing.retainedContainers[0].imageId; }],
      [() => { f.retained.State.StartedAt = '2026-10-25T10:00:00Z'; },
        () => { f.retained.State.StartedAt = f.config.existing.retainedContainers[0].startedAt; }],
      [() => { f.status.pid = 78; }, () => { f.status.pid = 77; }],
    ]) {
      apply(); assert.throws(() => driver.preflight()); revert();
    }
    assert.equal(driver.preflight().version, product.version);
    assert(f.nativeRequests.length > 0);
    assert(f.calls.every(call => !['start', 'stop', 'rm', 'restart'].includes(call.args[0])));
    assert(f.calls.filter(call => call.args.includes(f.retained.Id)).every(call => call.args[0] === 'inspect'),
      'Rollback material may only be inspected, never activated or removed');
    for (const mutate of [
      r => { r.retainedContainers[0].cleanupProtected = false; },
      r => { r.retainedContainers[0].imageId = 'unverified'; },
      r => { r.retainedContainers.push({ ...r.retainedContainers[0] }); },
    ]) {
      const copy = structuredClone(f.config); mutate(copy.existing);
      assert.throws(() => validateReview(copy));
    }
  });
  check('reviewed browser environment transition survives active-native reconciliation without accepting other drift', () => {
    const f = existingFixture('existing-retained-transition', { retained: true, environmentTransition: true });
    const driver = f.driver();
    assert.equal(driver.preflight().version, product.version);
    const operationId = crypto.randomUUID();
    driver.beginOperation(operationId);
    driver.select(release.image);
    driver.start();
    driver.endOperation(operationId);
    assert.equal(readJson(path.join(f.root, 'existing-runtime.json')).environmentTransitionApplied, true);
    assert.equal(driver.preflight().version, product.version);
    f.app.Config.Env.push('UNREVIEWED=changed');
    assert.throws(() => driver.preflight(), /topology drift/);
    f.app.Config.Env.pop();
    f.app.Config.Env = f.app.Config.Env.map(entry => entry.startsWith('BROWSER_LLM_MODEL=')
      ? 'BROWSER_LLM_MODEL=unreviewed/model' : entry);
    assert.throws(() => driver.preflight(), /environment transition drift/);
    assert.equal(f.retained.State.Running, false);
  });
  check('missing fixed native runner blocks existing-app preflight before any stop', () => {
    const f = existingFixture('existing-missing-native-runner');
    const driver = createExistingDriver(f.config, f.run,
      file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      { pull: () => release.version, imageId: () => `sha256:${'c'.repeat(64)}` },
      async (_c, _v, verify) => verify(),
      () => { throw new Error('Reviewed native runner bundle is missing'); });
    assert.throws(() => driver.preflight(), error => error.code === 'NATIVE_INVENTORY_UNVERIFIABLE');
    assert.equal(f.app.State.Running, true);
    assert.equal(f.calls.some(call => call.args.some(arg => ['stop', 'up', 'run'].includes(arg))), false);
  });
  check('confirmed native work blocks app replacement and native maintenance', () => {
    const f = existingFixture('existing-separated-readiness'), driver = f.driver();
    const runId = 'c0d95ef2-bf8f-4630-9f2d-2fb90b61bb9e';
    f.page.sessions = [{ key: 'agent:fixture:main', hasActiveRun: true, activeRunIds: [runId] }];
    f.page.count = 1; f.page.totalCount = 1;
    f.status.shutdownBudget.activeWork.rootRequests = 1;
    f.status.shutdownBudget.writeCustody.push('native-owned-write');
    f.status.degradedPlugins.push('native-only-degradation');
    f.applicationState.activeNativeTasks = 1;
    f.applicationState.correlatedNativeTasks = 1;
    assert.throws(() => driver.preflight(), /NATIVE_RUN_IN_FLIGHT/);
    const readiness = readJson(path.join(f.root, 'status/deployment-readiness.json'));
    assert.equal(readiness.decision, 'blocked');
    assert.equal(readiness.native.activeRunCount, 1);
    assert.equal(readiness.native.maintenanceEvidenceState, 'complete');
    assert.equal(readiness.native.writeCustodyCount, 1);
    assert.equal(readiness.native.degradedPluginsCount, 1);
    assert.doesNotMatch(JSON.stringify(readiness), /native-owned-write|native-only-degradation|fixture/);
    assert.throws(() => driver.validateRelease({ migrationRequired: true }), /NATIVE_MAINTENANCE_BUSY/);
    assert.deepEqual(readJson(path.join(f.root, 'status/deployment-readiness.json')).reasonCodes,
      ['NATIVE_RUN_IN_FLIGHT', 'NATIVE_MAINTENANCE_BUSY']);
    assert.equal(f.calls.some(c => c.args.some(arg => ['stop', 'up', 'run'].includes(arg))), false);
  });
  check('preflight reports only old unknown native links as idle', () => {
    const f = existingFixture('existing-idle-unknown'), driver = f.driver();
    const key = 'agent:atlas:subagent:fixture';
    const session = { key, agentId: 'atlas', hasActiveRun: true, lastActivityAt: Date.now() - 901000 };
    f.page.sessions = [session]; f.page.count = 1; f.page.totalCount = 1;
    const lines = [];
    const original = console.info;
    try {
      console.info = line => lines.push(line);
      assert.equal(driver.preflight().version, product.version);
      assert.equal(lines.length, 1);
      assert.match(lines[0], /^Idle unknown native run id=agent:atlas:subagent:fixture agent=atlas age_seconds=\d+$/);
      session.lastActivityAt = Date.now();
      assert.throws(() => driver.preflight(), /NATIVE_RUN_LINK_UNKNOWN/);
      assert.equal(lines.length, 1);
    } finally {
      console.info = original;
    }
  });
  check('app-only readiness does not require native-maintenance counters but migration remains fail-closed', () => {
    const f = existingFixture('existing-maintenance-evidence-unavailable'), driver = f.driver();
    delete f.status.shutdownBudget.activeWork.rootRequests;
    assert.equal(driver.preflight().version, product.version);
    const readiness = readJson(path.join(f.root, 'status/deployment-readiness.json'));
    assert.equal(readiness.decision, 'ready');
    assert.equal(readiness.native.maintenanceEvidenceState, 'unavailable');
    assert.equal(readiness.native.activeWork, null);
    assert.equal(readiness.native.writeCustodyCount, null);
    assert.throws(() => driver.validateRelease({ migrationRequired: true }),
      /NATIVE_MAINTENANCE_UNVERIFIABLE/);
    const maintenanceReadiness = readJson(path.join(f.root, 'status/deployment-readiness.json'));
    assert.equal(maintenanceReadiness.decision, 'blocked');
    assert.equal(maintenanceReadiness.reasonCodes[0], 'NATIVE_MAINTENANCE_UNVERIFIABLE');
    assert.equal(maintenanceReadiness.native.activeWork, null);
    assert.equal(f.calls.some(c => c.args.some(arg => ['stop', 'up', 'run'].includes(arg))), false);
  });
  check('app deployment records specific refusal codes before any stop for active hazards', () => {
    for (const [field, code] of [
      ['activeAppTasks', 'APP_TASK_IN_FLIGHT'],
      ['activeBoardActions', 'APP_EFFECT_IN_FLIGHT'],
      ['resolvingApprovals', 'APPROVAL_TRANSITION_IN_FLIGHT'],
      ['uncorrelatedNativeTasks', 'NATIVE_TASK_UNCORRELATED'],
      ['activeRunsWithInactiveTasks', 'TASK_RUN_STATE_INCONSISTENT'],
    ]) {
      const f = existingFixture(`existing-refusal-${field}`);
      f.applicationState[field] = 1;
      if (field === 'uncorrelatedNativeTasks') f.applicationState.activeNativeTasks = 1;
      const driver = f.driver();
      assert.throws(() => driver.preflight(), new RegExp(code));
      const readiness = readJson(path.join(f.root, 'status/deployment-readiness.json'));
      assert.equal(readiness.decision, 'blocked');
      assert.equal(readiness.reasonCodes[0], code);
      assert.equal(f.calls.some(c => c.args.some(arg => ['stop', 'up', 'run'].includes(arg))), false);
    }
  });
  check('historical running run rows without a live native run remain diagnostic', () => {
    const f = existingFixture('existing-stale-run-diagnostic'), driver = f.driver();
    f.applicationState.inconsistentRunningRuns = 1;
    assert.equal(driver.preflight().version, product.version);
    const readiness = readJson(path.join(f.root, 'status/deployment-readiness.json'));
    assert.equal(readiness.decision, 'ready');
    assert.deepEqual(readiness.reasonCodes, []);
    assert.equal(readiness.application.inconsistentRunningRuns, 1);
    assert.equal(readiness.application.activeRunsWithInactiveTasks, 0);
    driver.beginOperation(crypto.randomUUID());
    driver.stop(true);
    driver.select(`sha256:${'b'.repeat(64)}`);
    driver.start();
    assert.equal(f.app.State.Running, true, 'A diagnostic historical run row must not block recovery restart');
  });
  check('preflight reconciles stale native tasks before counting and refuses unknown links', () => {
    const f = existingFixture('existing-preflight-reconciles', {
      appVersion: '5.129.3', reconciledState: { activeNativeTasks: 0, uncorrelatedNativeTasks: 0 },
      reconciliationResult: { closed: 1, unresolved: [] },
    });
    f.applicationState.activeNativeTasks = 1;
    f.applicationState.uncorrelatedNativeTasks = 1;
    assert.equal(f.driver().preflight().version, '5.129.3');
    const reconcile = f.calls.findIndex(call => call.args.some(arg => arg.includes('/api/updates/reconcile-native')));
    const count = f.calls.findIndex(call => call.options.input?.startsWith('WITH active_native_runs'));
    assert(reconcile >= 0 && count > reconcile);

    const id = '00000000-0000-4000-8000-000000000001';
    const unknown = existingFixture('existing-preflight-unknown', {
      appVersion: '5.129.3', reconciliationResult: { closed: 0,
        unresolved: [{ id, reason: 'native_linkage_unknown' }] },
    });
    assert.throws(() => unknown.driver().preflight(), /NATIVE_TASK_UNCORRELATED/);
    assert.deepEqual(readJson(path.join(unknown.root, 'status', 'deployment-readiness.json')).unresolvedTasks,
      [{ id, reason: 'native_linkage_unknown' }]);
    const failed = existingFixture('existing-preflight-no-socket', { appVersion: '5.129.3', reconciliationFails: true });
    assert.throws(() => failed.driver().preflight(), error => error.code === 'APP_STATE_UNVERIFIABLE'
      && error.cause.message === 'Restart reconciliation could not be verified');
  });
  check('preflight admits only verified idle unknown tasks without a live worker', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const unresolved = [{ id, reason: 'native_linkage_unknown' }];
    const f = existingFixture('existing-idle-unknown-task', {
      reconciliationResult: { closed: 0, unresolved },
    });
    const driver = f.driver();
    const lines = [];
    const original = console.info;
    try {
      console.info = line => lines.push(line);
      f.applicationState.idleUnknownTasks = [{ id, agentId: 'atlas', ageSeconds: 900 }];
      assert.equal(driver.preflight().version, product.version);
      assert.deepEqual(lines, [`Idle unknown native run id=${id} agent=atlas age_seconds=900`]);
      f.applicationState.idleUnknownTasks = [];
      assert.throws(() => driver.preflight(), /NATIVE_TASK_UNCORRELATED/);
      assert.throws(() => driver.beginOperation(crypto.randomUUID()), /NATIVE_TASK_UNCORRELATED/);
      f.applicationState.idleUnknownTasks = [{ id, agentId: 'atlas', ageSeconds: 899 }];
      assert.throws(() => driver.preflight(), /APP_STATE_UNVERIFIABLE/);
      f.applicationState.idleUnknownTasks = [{ id, agentId: 'atlas', ageSeconds: 900 }];
      driver.beginOperation(crypto.randomUUID());
      driver.stop();
      driver.select(`sha256:${'b'.repeat(64)}`);
      driver.start();
      assert.equal(f.app.State.Running, true);
    } finally {
      console.info = original;
    }
    const active = existingFixture('existing-active-worker-task', {
      reconciliationResult: { closed: 0, unresolved: [{ id, reason: 'application_worker_active' }] },
    });
    active.applicationState.idleUnknownTasks = [{ id, agentId: 'atlas', ageSeconds: 3600 }];
    assert.throws(() => active.driver().preflight(), /NATIVE_TASK_UNCORRELATED/);
  });
  check('reviewed bootstrap reconciles before preflight and fails closed without a response', () => {
    let called = false;
    reconcileBeforePreflight(() => {
      called = true;
      return JSON.stringify({ closed: 0, unresolved: [] });
    }, temp, 'app', '5.129.2', { reviewedBootstrap: true });
    assert.equal(called, true);
    assert.throws(() => reconcileBeforePreflight(() => undefined, temp, 'app', '5.129.2',
      { reviewedBootstrap: true }), /Restart reconciliation could not be verified/);
    const unresolved = [{ id: '00000000-0000-4000-8000-000000000001', reason: 'native_linkage_unknown' }];
    const unknown = () => JSON.stringify({ closed: 0, unresolved });
    const managedRoot = existingFixture('managed-reconciliation-strict').root;
    assert.throws(() => reconcileBeforePreflight(unknown, managedRoot, 'app', '5.129.2'),
      /NATIVE_TASK_UNCORRELATED/);
    assert.deepEqual(reconcileBeforePreflight(unknown, managedRoot, 'app', '5.129.2',
      { allowIdleCandidates: true }), unresolved);

    const f = existingFixture('existing-bootstrap-reconciles', { appVersion: '5.129.2' });
    assert.equal(f.driver().preflight().version, '5.129.2');
    const reconcile = f.calls.findIndex(call => call.args.some(arg => arg.includes('/api/updates/reconcile-native')));
    const count = f.calls.findIndex(call => call.options.input?.startsWith('WITH active_native_runs'));
    assert(reconcile >= 0 && count > reconcile);
  });
  check('native inventory uses the review-bound private cache for running and stopped-app read-only calls', () => {
    const f = existingFixture('existing-cached-native', { cache: 'absent' }), driver = f.driver();
    driver.preflight();
    let cached = readJson(f.nativeCredentialFile);
    assert.equal(cached.reviewHash, crypto.createHash('sha256').update(JSON.stringify(f.config.existing)).digest('hex'));
    assert.equal(cached.connection.password, 'private-test-credential');
    assert.equal(f.nativeCacheRefreshes.length, 1, 'A missing cache must be populated while the app is running');
    atomicJson(f.nativeCredentialFile, {
      reviewHash: '0'.repeat(64),
      connection: { url: 'ws://private.invalid', password: 'stale-test-credential' },
    });
    driver.preflight();
    cached = readJson(f.nativeCredentialFile);
    assert.equal(cached.reviewHash, crypto.createHash('sha256').update(JSON.stringify(f.config.existing)).digest('hex'));
    assert.equal(cached.connection.password, 'private-test-credential');
    assert.equal(f.nativeCacheRefreshes.length, 2, 'A stale review and rotated credential must be refreshed');
    assert(f.nativeRequests.includes('sessions.list'));
    assert(f.nativeRequests.includes('status'));
    const nativeCliCalls = f.calls.filter(call => call.args.includes('/app/openclaw.mjs'));
    assert(nativeCliCalls.length > 0);
    assert(nativeCliCalls.every(call => !call.args.includes('private-test-credential')
      && call.options.env.OPENCLAW_GATEWAY_PASSWORD === 'private-test-credential'));
    const runnerCopyCalls = f.calls.filter(call => call.args[0] === 'cp'
      && !call.args[1].startsWith(`${f.app.Id}:`));
    assert(runnerCopyCalls.length > 0);
    assert(runnerCopyCalls.every(call => call.options.env.OPENCLAW_GATEWAY_URL === ''
      && call.options.env.OPENCLAW_GATEWAY_PASSWORD === ''
      && !JSON.stringify(call.options.env).includes('private-test-credential')));
    driver.beginOperation(crypto.randomUUID());
    driver.stop();
    const refreshesAtStop = f.nativeCacheRefreshes.length;
    const file = path.join(f.root, 'native-gate-secret.json'), good = readJson(file);
    atomicJson(file, { ...good, reviewHash: 'wrong' });
    assert.throws(() => driver.stop(true), error => error.code === 'NATIVE_INVENTORY_UNVERIFIABLE'
      && /recovery credential/.test(error.cause.message));
    assert(f.nativeInventoryAppRunning.includes(false), 'Recovery readiness must use cached credentials after app stop');
    assert.equal(f.nativeCacheRefreshes.length, refreshesAtStop, 'Stopped-app recovery must not query app settings');
    atomicJson(file, { ...good, connection: {} });
    assert.throws(() => driver.stop(true), error => error.code === 'NATIVE_INVENTORY_UNVERIFIABLE'
      && /recovery connection/.test(error.cause.message));
    atomicJson(file, good);
    f.status.shutdownBudget.writeCustody.push('active-writer');
    driver.stop(true);
    assert(f.nativeRequests.length > nativeCliCalls.length);
    assert.equal(f.app.State.Running, false);
  });
  await test('existing driver checkpoints only app mounts and dedicated DB, preserves independent services through restore', async () => {
    const f = existingFixture('existing-restore', { retained: true, environmentTransition: true }), driver = f.driver();
    const installed = driver.preflight(), checkpoint = path.join(f.root, 'recovery/checkpoint');
    fs.mkdirSync(checkpoint);
    driver.beginOperation(crypto.randomUUID());
    driver.stop(); driver.backup(checkpoint, installed); driver.snapshot(checkpoint);
    driver.select(release.image); driver.migrate(); driver.start(); await driver.health(release.version);
    driver.stop(true);
    assert.throws(() => driver.restore(checkpoint, { ...installed, existingReviewSha256: 'wrong' }), /different reviewed/);
    driver.restore(checkpoint, installed); driver.start(); await driver.health(product.version);
    assert.equal(fs.readFileSync(path.join(f.root, 'operator/canary'), 'utf8'), 'operator');
    for (const c of f.calls.filter(c => c.program === 'docker' && c.args[0] === 'compose'
      && ['up', 'run'].some(arg => c.args.includes(arg)))) {
      assert.ok(c.args.includes('--no-deps'));
      assert.ok(c.args.includes('web'));
      assert.equal(c.args.includes('db'), false);
    }
    const drops = f.calls.filter(c => c.args.some(arg => arg.startsWith('DROP DATABASE')));
    assert.equal(drops.length, 1);
    assert.equal(drops[0].args.at(-1), 'DROP DATABASE "application_db" WITH (FORCE)');
    assert.equal(drops[0].args[drops[0].args.indexOf('-U') + 1], 'app_owner');
    const restored = f.calls.find(c => c.args.includes('pg_restore') && c.args.includes('--create'));
    assert.equal(restored.args[restored.args.indexOf('-U') + 1], 'app_owner');
    assert.equal(f.calls.some(c => c.program === 'tar' && c.args.includes(path.join(f.root, 'operator'))), false);
    assert.ok(fs.readdirSync(f.root).some(name => name.startsWith('data.athena-displaced-')));
    assert.equal(f.retained.State.Running, false);
    assert(f.calls.filter(call => call.args.includes(f.retained.Id)).every(call => call.args[0] === 'inspect'));
  });
  await test('separate restore role preserves the reviewed app identity during interrupted recovery', async () => {
    const f = existingFixture('existing-maintenance-recovery', { stable: true, simulateRestoreOid: true });
    const review = JSON.stringify(f.config.existing);
    await createHostUpdater(f.config, f.driver()).backup('exact-checkpoint');
    const checkpoint = path.join(f.root, 'recovery/exact-checkpoint/checkpoint.json');
    const manifest = fs.readFileSync(checkpoint);
    f.onCommand((_program, args) => {
      if (args.at(-1).startsWith('DROP DATABASE')) throw new Error('Application role cannot drop database');
    });
    await assert.rejects(createHostUpdater(f.config, f.driver()).restore('exact-checkpoint'), /cannot drop/);
    const journalFile = path.join(f.root, 'status/operation.json');
    const baselineFile = path.join(f.root, 'recovery/existing-operation.json');
    const runtimeFile = path.join(f.root, 'existing-runtime.json');
    const operationId = readJson(journalFile).operationId, baseline = readJson(baselineFile);
    assert.equal(readJson(journalFile).state, 'rollback_failed');
    f.config.restoreDatabaseUser = 'restore_admin';
    let restoredIdentity = false;
    f.onCommand((_program, args) => {
      if (args[0] === 'compose' && args.includes('up')) {
        assert.equal(readJson(baselineFile).id, operationId);
        assert.equal(readJson(baselineFile).database.oid, '16385');
        assert.equal(readJson(runtimeFile).databaseOid, '16385');
        restoredIdentity = true;
      }
    });
    const offset = f.calls.length;
    await createHostUpdater(f.config, f.driver()).restore('exact-checkpoint');
    assert(restoredIdentity);
    assert.equal(readJson(journalFile).state, 'rolled_back');
    assert.equal(readJson(journalFile).operationId, operationId);
    assert.equal(fs.existsSync(baselineFile), false);
    assert(fs.readFileSync(checkpoint).equals(manifest));
    assert.equal(JSON.stringify(f.config.existing), review);
    assert(f.app.Config.Env.includes('PG_USER=app_owner'));
    const calls = f.calls.slice(offset);
    const drop = calls.find(call => call.args.at(-1).startsWith('DROP DATABASE'));
    const restore = calls.find(call => call.args.includes('pg_restore') && call.args.includes('--create'));
    for (const call of [drop, restore]) {
      assert.equal(call.args[call.args.indexOf('-U') + 1], 'restore_admin');
      assert(call.args.includes(f.services.database.Id));
      assert(call.args.includes('postgres'));
    }
    assert(calls.filter(call => call.args.includes('pg_dump')).every(call =>
      call.args[call.args.indexOf('-U') + 1] === 'app_owner'));
    assert.equal(baseline.database.oid, '16384');
  });
  await test('failed maintenance restore retains its original recovery baseline and checkpoint', async () => {
    const f = existingFixture('failed-maintenance-recovery', { stable: true });
    await createHostUpdater(f.config, f.driver()).backup('exact-checkpoint');
    f.config.restoreDatabaseUser = 'restore_admin';
    const checkpoint = path.join(f.root, 'recovery/exact-checkpoint/checkpoint.json');
    const manifest = fs.readFileSync(checkpoint);
    f.onCommand((_program, args) => {
      if (args.includes('pg_restore') && args.includes('--create')) throw new Error('Maintenance restore failed');
    });
    await assert.rejects(createHostUpdater(f.config, f.driver()).restore('exact-checkpoint'), /Maintenance restore failed/);
    const baseline = readJson(path.join(f.root, 'recovery/existing-operation.json'));
    const journal = readJson(path.join(f.root, 'status/operation.json'));
    assert.equal(journal.state, 'rollback_failed');
    assert.equal(baseline.id, journal.operationId);
    assert.equal(baseline.database.oid, '16384');
    assert.equal(readJson(path.join(f.root, 'existing-runtime.json')).databaseOid, '16384');
    assert.equal(readJson(path.join(f.root, 'existing-restore.json')).checkpoint, 'exact-checkpoint');
    assert(fs.readFileSync(checkpoint).equals(manifest));
  });
  check('invalid separate restore roles are rejected', () => {
    for (const value of ['', 'admin;DROP', { user: 'admin' }, null]) {
      const f = existingFixture('invalid-restore-role-' + crypto.randomUUID());
      f.config.restoreDatabaseUser = value;
      assert.throws(() => f.driver(), /Invalid host-only restore database user/);
      assert.equal(f.calls.length, 0);
    }
  });
  check('single authoritative product version and numeric semantic comparison', () => {
    assert.equal(product.version, require('../package.json').version);
    assert.equal(compareVersions('5.9.0', '5.10.0'), -1);
    assert.throws(() => compareVersions('1.0.0;sh', '1.0.0'));
  });
  check('signature, pinned digest, metadata and compatibility negative controls', () => {
    assert.equal(validateManifest(envelope(release), trust).version, release.version);
    assert.throws(() => validateManifest({ ...envelope(release), release: { ...release, notes: 'tampered' } }, trust));
    for (const r of [
      { ...release, image: 'evil.test/app@sha256:' + 'a'.repeat(64) },
      { ...release, image: trust.repository + ':latest' },
      { ...release, image: trust.repository + '@sha256:' + 'a'.repeat(63) },
      { ...release, version: '../../shell' },
      { ...release, minimumVersion: '99.0.0' },
      { ...release, migrationRequired: 'true' },
      { ...release, publishedAt: 'not-a-date' },
    ]) assert.throws(() => validateManifest(envelope(r), trust));
  });
  await test('bounded body, HTTP error, broken JSON and total deadline are observable failures', async () => {
    const good = { fetchImpl: async () => new Response(JSON.stringify(envelope(release))) };
    assert.equal((await readBoundedJson(trust.url, good)).release.version, release.version);
    await assert.rejects(readBoundedJson(trust.url, { ...good, maxBytes: 5 }), /size limit/);
    await assert.rejects(readBoundedJson(trust.url, { fetchImpl: async () => new Response('no', { status: 500 }) }), /HTTP 500/);
    await assert.rejects(readBoundedJson(trust.url, { fetchImpl: async () => new Response('broken') }));
    await assert.rejects(readBoundedJson(trust.url, {
      timeoutMs: 10,
      fetchImpl: async (_, options) => new Response(new ReadableStream({
        start(controller) { options.signal.addEventListener('abort', () => controller.error(new Error('deadline'))); },
      })),
    }), /deadline/);
  });
  const keyFile = path.join(temp, 'public.pem');
  fs.writeFileSync(keyFile, key);
  const env = { ATHENA_RELEASE_URL: trust.url, ATHENA_RELEASE_REPOSITORY: trust.repository,
    ATHENA_RELEASE_PUBLIC_KEY_FILE: keyFile };
  await test('GitHub private/public signed archives, bounded redirects and immutable import controls', async () => {
    const bytes = Buffer.from('synthetic compressed image');
    const github = { url: 'https://api.github.com/repos/example/athena/releases/latest',
      repository: 'github.com/example/athena', publicKey: key, githubToken: 'synthetic-private-token' };
    const archiveRelease = { ...release, schemaVersion: 2, repository: github.repository,
      image: `sha256:${'c'.repeat(64)}`, archive: { name: 'athena-app.tar.gz',
        bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') } };
    const signed = envelope(archiveRelease);
    const assets = [{ id: 1, name: 'athena-release.json', state: 'uploaded', size: JSON.stringify(signed).length },
      { id: 2, name: 'athena-app.tar.gz', state: 'uploaded', size: bytes.length }];
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/releases/latest') || url.endsWith(`/releases/tags/v${release.version}`)) {
        return new Response(JSON.stringify({ tag_name: `v${release.version}`, draft: false, prerelease: false, assets }));
      }
      if (url.endsWith('/assets/1')) return new Response(JSON.stringify(signed));
      if (url.endsWith('/assets/2')) return new Response('', { status: 302,
        headers: { location: 'https://release-assets.githubusercontent.com/private-image?temporary=synthetic' } });
      assert(url.startsWith('https://release-assets.githubusercontent.com/'));
      assert.equal(options.headers, undefined, 'Private API credentials must not reach redirected storage');
      return new Response(bytes);
    };
    const verified = await fetchRelease(github, { fetchImpl });
    assert.equal(verified.image, archiveRelease.image);
    assert.equal(calls[0].options.headers.Authorization, 'Bearer synthetic-private-token');
    await fetchRelease({ ...github, githubToken: '' }, { fetchImpl });
    assert.equal(calls.at(-1).options.headers.Authorization, undefined, 'Public repositories require no credential');
    const file = path.join(temp, 'archive-control.gz');
    await downloadArchive(github, verified, file, { fetchImpl });
    assert.deepEqual(fs.readFileSync(file), bytes);
    fs.unlinkSync(file);
    await assert.rejects(downloadArchive(github, { ...verified,
      archive: { ...verified.archive, sha256: '0'.repeat(64) } }, file, { fetchImpl }), /SHA-256/);
    fs.unlinkSync(file);
    await assert.rejects(fetchRelease(github, { fetchImpl: async (url, options) => url.endsWith('/assets/1')
      ? new Response('', { status: 302, headers: { location: 'https://attacker.example/release' } })
      : fetchImpl(url, options) }), /approved storage/);
    await assert.rejects(fetchRelease(github, { fetchImpl: async (url, options) => url.endsWith('/assets/1')
      ? new Response(JSON.stringify(envelope({ ...archiveRelease, version: '99.0.0' })))
      : fetchImpl(url, options) }), /tag does not match/i);
    assert.throws(() => validateManifest(envelope({ ...archiveRelease,
      repository: 'github.com/attacker/athena' }), github));
    const commands = [];
    let loaded = false;
    const run = (program, args) => {
      commands.push(args);
      if (args[1] === 'ls') return loaded ? verified.image : '';
      if (args[0] === 'load') { loaded = true; return ''; }
      if (args[0] === 'image' && args[1] === 'inspect') return verified.image;
      if (args[0] === 'run') return verified.version;
      throw new Error('Unexpected image import command');
    };
    assert.equal(await prepareReleaseImage({ ...github, root: temp }, verified, run, { fetchImpl }), verified.version);
    assert(commands.some(args => args[0] === 'load'));
    assert(!commands.some(args => args[0] === 'pull'), 'Archive releases must not depend on a registry');
    assert.equal(fs.readdirSync(temp).some(name => name.startsWith('.athena-release-')), false);
  });
  check('published archive identities come from the exported configuration, not the builder image store', () => {
    const config = Buffer.from('{"architecture":"amd64","os":"linux","config":{}}');
    const hash = crypto.createHash('sha256').update(config).digest('hex');
    const tag = 'athena-release-app:1.0.0';
    for (const entry of [`${hash}.json`, `blobs/sha256/${hash}`]) {
      const readEntry = name => name === 'manifest.json'
        ? Buffer.from(JSON.stringify([{ Config: entry, RepoTags: [tag] }])) : config;
      assert.equal(archiveImageId('archive.tar.gz', tag, readEntry), `sha256:${hash}`);
      assert.throws(() => archiveImageId('archive.tar.gz', 'wrong:tag', readEntry), /selected Docker image/);
    }
    assert.throws(() => archiveImageId('archive.tar.gz', tag, name => name === 'manifest.json'
      ? Buffer.from(JSON.stringify([{ Config: `${'0'.repeat(64)}.json`, RepoTags: [tag] }])) : config), /digest mismatch/);
    assert.throws(() => archiveImageId('archive.tar.gz', tag, name => {
      assert.equal(name, 'manifest.json', 'Invalid member paths must never be extracted');
      return Buffer.from(JSON.stringify([{ Config: '../private.json', RepoTags: [tag] }]));
    }), /selected Docker image/);
  });
  await test('classic and containerd imports use only their exact signed identities through deployment', async () => {
    const github = { url: 'https://api.github.com/repos/example/athena/releases/latest',
      repository: 'github.com/example/athena', publicKey: key };
    const signedRelease = { ...release, schemaVersion: 2, repository: github.repository,
      image: `sha256:${'c'.repeat(64)}`, archive: { name: 'athena-app.tar.gz',
        image: `sha256:${'d'.repeat(64)}`, bytes: 10, sha256: 'e'.repeat(64) } };
    const verified = validateManifest(envelope(signedRelease), github);
    assert.throws(() => validateManifest(envelope({ ...signedRelease,
      archive: { ...signedRelease.archive, image: 'unsigned:tag' } }), github), /schema/);
    for (const image of [verified.image, verified.archive.image]) {
      const run = (program, args) => {
        assert.equal(program, 'docker');
        if (args[1] === 'ls') return image;
        if (args[1] === 'inspect') { assert.equal(args.at(-1), image); return image; }
        assert.equal(args[0], 'run');
        assert(args.includes(image));
        return verified.version;
      };
      assert.equal(await prepareReleaseImage({ root: temp }, verified, run), verified.version);
      assert.equal(releaseImageId(verified, run), image);
    }
    assert.throws(() => releaseImageId(verified, () => `sha256:${'f'.repeat(64)}`), /signed release identities/);
    const i = instance('archive-host-selection', null, { release: verified, candidateImage: verified.archive.image });
    i.driver.prepareRelease = async () => verified.version;
    i.driver.releaseImageId = () => verified.archive.image;
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, verified);
    await i.updater.tick();
    assert.equal(i.selected(), verified.archive.image, 'The signed request must deploy the resolved immutable image');
    const journal = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(journal.state, 'succeeded');
    assert.equal(journal.releaseImage, verified.image);
    assert.equal(journal.archiveImage, verified.archive.image);
    assert.equal(journal.targetImage, verified.archive.image);
    assert.equal(journal.installedImage, verified.archive.image);
    assert.equal(journal.sourceRevision, 'd'.repeat(40));
  });
  await test('hourly background discovery is single-flight, stoppable and never queues an installation', async () => {
    let time = Date.now(), loads = 0, scheduled, interval, cancellations = 0;
    const timer = { unref() {} };
    const service = createUpdateService({ env, now: () => time, loadRelease: async () => { loads++; return release; },
      schedule: (callback, ms) => { scheduled = callback; interval = ms; return timer; },
      cancel: actual => { assert.equal(actual, timer); cancellations++; } });
    service.start(); service.start();
    await service.check();
    assert.equal(loads, 1);
    assert.equal(interval, 3600000, 'Background release discovery must run hourly, not every readiness tick');
    time += 3600000;
    scheduled();
    await service.check();
    assert.equal(loads, 2);
    assert.equal(service.status().updateAvailable, true);
    service.stop();
    assert.equal(cancellations, 1);
    const unconfigured = createUpdateService({ env: {}, schedule: () => assert.fail('Unconfigured sources must not poll') });
    unconfigured.start();
  });
  await test('host scheduled check queues and deploys a verified newer release once', async () => {
    const i = instance('scheduled-auto-apply');
    let checks = 0;
    const updater = createHostUpdater({ root: i.root }, i.driver, async () => { checks++; return release; });
    await updater.tick({ scheduled: true });
    assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).state, 'succeeded');
    assert.equal(i.selected(), release.image);
    assert.equal(checks, 2);
    await updater.tick({ scheduled: true });
    assert.equal(checks, 2);
    assert(!i.events.includes('restore'));
  });
  await test('automatic release change before installation schedules a fresh signed check', async () => {
    const newer = { ...release, version: release.version.replace(/\d+$/, patch => Number(patch) + 1),
      image: `${trust.repository}@sha256:${'d'.repeat(64)}` };
    const i = instance('scheduled-release-changed', null, { release: newer });
    i.driver.prepareRelease = async candidate => candidate.version;
    i.driver.imageId = () => `sha256:${'c'.repeat(64)}`;
    let checks = 0;
    const updater = createHostUpdater({ root: i.root }, i.driver, async () => ++checks === 1 ? release : newer);
    const before = Date.now();
    await assert.rejects(updater.tick({ scheduled: true }), /no longer valid/);
    const failed = readJson(path.join(i.root, 'status', 'operation.json'));
    const schedule = readJson(path.join(i.root, 'status', 'automatic-check.json'));
    assert.equal(failed.failure.reasonCode, 'RELEASE_CHANGED');
    assert(Date.parse(schedule.nextCheckAt) >= before + 60000);
    assert(Date.parse(schedule.nextCheckAt) < before + 65000);
    assert.equal(readJson(path.join(i.root, 'requests', 'pending.json')), null);
    assert(!i.events.includes('stop'));
    await updater.tick({ scheduled: true });
    assert.equal(checks, 2, 'The scheduled retry must not run before its due time');
    atomicJson(path.join(i.root, 'status', 'automatic-check.json'), { ...schedule, nextCheckAt: new Date(0).toISOString() });
    await updater.tick({ scheduled: true });
    assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).state, 'succeeded');
    assert.equal(i.selected(), newer.image);
  });
  await test('a manually queued stale release does not alter automatic discovery', async () => {
    const i = instance('manual-release-changed');
    const checkFile = path.join(i.root, 'status', 'automatic-check.json');
    const schedule = { nextCheckAt: new Date(Date.now() + 3600000).toISOString() };
    atomicJson(checkFile, schedule);
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') },
      { ...release, image: `${trust.repository}@sha256:${'d'.repeat(64)}` });
    await assert.rejects(i.updater.tick({ scheduled: true }), /no longer valid/);
    assert.deepEqual(readJson(checkFile), schedule);
    assert(!i.events.includes('stop'));
  });
  await test('automatic failures after stopping services do not trigger the early retry', async () => {
    const i = instance('scheduled-no-retry-after-stop', 'migration');
    const before = Date.now();
    await assert.rejects(i.updater.tick({ scheduled: true }), /migration failed/);
    const schedule = readJson(path.join(i.root, 'status', 'automatic-check.json'));
    assert(Date.parse(schedule.nextCheckAt) >= before + 3600000);
    assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).state, 'recovery_required');
    assert(i.events.includes('stop'));
  });
  await test('scheduled check respects disabled auto-apply and ignores equal or older releases', async () => {
    const disabled = instance('scheduled-auto-disabled');
    let checks = 0;
    await createHostUpdater({ root: disabled.root, autoApply: false }, disabled.driver,
      async () => { checks++; return release; }).tick({ scheduled: true });
    assert.equal(checks, 1);
    assert.deepEqual(readJson(path.join(disabled.root, 'status', 'automatic-check.json')).available, true);
    assert(!disabled.events.includes('stop'));
    for (const [name, version] of [['equal', product.version], ['older', '0.0.1']]) {
      const i = instance(`scheduled-auto-${name}`);
      await createHostUpdater({ root: i.root }, i.driver, async () => ({ ...release, version }))
        .tick({ scheduled: true });
      assert(!i.events.includes('stop'));
      assert.equal(readJson(path.join(i.root, 'requests', 'pending.json')), null);
    }
  });
  await test('scheduled check refuses a failed signature or image verification before queueing', async () => {
    for (const failure of ['signature', 'digest']) {
      const i = instance(`scheduled-auto-invalid-${failure}`);
      if (failure === 'digest') i.driver.prepareRelease = async () => { throw new Error('digest mismatch'); };
      const updater = createHostUpdater({ root: i.root }, i.driver, async () => {
        if (failure === 'signature') throw new Error('signature invalid');
        return release;
      });
      await assert.rejects(updater.tick({ scheduled: true }), failure === 'signature' ? /signature/ : /digest/);
      assert.equal(readJson(path.join(i.root, 'requests', 'pending.json')), null);
      assert(!i.events.includes('stop'));
      assert(!i.events.includes('restore'));
    }
  });
  await test('scheduled failure receipts distinguish validation failures without recording private error content', async () => {
    const secret = 'private-message-and-argument';
    const cases = [
      ['signature', () => validateManifest({ ...envelope(release), signature: '' }, trust), 'RELEASE_SIGNATURE_INVALID'],
      ['manifest', () => validateManifest(envelope({ ...release, version: 'bad' }), trust), 'RELEASE_MANIFEST_INVALID'],
      ['archive', () => archiveImageId('unused', 'expected', () => Buffer.from('[]')), 'RELEASE_ARCHIVE_INVALID'],
      ['unknown', () => { throw Object.assign(new Error(secret), { code: secret, stdout: secret, args: [secret] }); },
        'UNCLASSIFIED_CHECK_RELEASE'],
    ];
    for (const [name, fail, reasonCode] of cases) {
      const i = instance(`reason-scheduled-${name}`);
      const updater = createHostUpdater({ root: i.root }, i.driver, async () => fail());
      await assert.rejects(updater.tick({ scheduled: true }));
      const content = fs.readFileSync(path.join(i.root, 'status', 'operation.json'), 'utf8');
      assert(!content.includes(secret));
      const op = JSON.parse(content);
      assert.deepEqual(op.failure, { step: 'check-release', reasonCode, command: null, exitCode: null });
      assert.deepEqual(op.lastFailure, op.failure);
      assert(!i.events.includes('stop'));
    }
  });
  await test('preflight reports a bounded failing stage without disclosing command output', async () => {
    const f = existingFixture('preflight-stage-database');
    f.onCommand((_program, args) => {
      if (args.includes('node') && args.some(arg => typeof arg === 'string' && arg.includes('pg_control_system'))) {
        throw Object.assign(new Error('private database details'), { commandName: 'docker', exitCode: 1 });
      }
    });
    const driver = f.driver();
    assert.throws(() => driver.preflight(), error => error.preflightStage === 'database-connection'
      && error.commandName === 'docker');
    const i = instance('preflight-stage-receipt');
    i.driver.preflight = () => driver.preflight();
    await assert.rejects(i.updater.tick(), /private database details/);
    const content = fs.readFileSync(path.join(i.root, 'status', 'operation.json'), 'utf8');
    assert(!content.includes('private database details'));
    assert.deepEqual(JSON.parse(content).failure, {
      step: 'preflight', reasonCode: 'COMMAND_FAILED', command: 'docker', exitCode: 1,
      preflightStage: 'database-connection',
    });
    assert(!i.events.includes('stop'));
  });
  await test('known queued-release and scheduled failures have distinct fixed reason codes', async () => {
    const cases = [
      ['invalid-request', release, { id: 'invalid', version: release.version, image: release.image }, 'INVALID_UPDATE_REQUEST'],
      ['changed', release, { id: crypto.randomUUID(), version: release.version, image: 'changed' }, 'RELEASE_CHANGED'],
      ['downgrade', { ...release, version: '0.0.1', minimumVersion: '0.0.1' }, null, 'DOWNGRADE_REFUSED'],
      ['upgrade-floor', { ...release, minimumVersion: release.version }, null, 'UPGRADE_UNSUPPORTED'],
    ];
    for (const [name, candidate, suppliedRequest, expected] of cases) {
      const i = instance(`reason-queued-${name}`, null, { release: candidate });
      atomicJson(path.join(i.root, 'requests', 'pending.json'), suppliedRequest || {
        id: crypto.randomUUID(), version: candidate.version, image: candidate.image,
      });
      await assert.rejects(i.updater.tick());
      assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).failure.reasonCode, expected);
      assert(!i.events.includes('stop'));
    }
    const invalidSchedule = instance('reason-invalid-schedule');
    atomicJson(path.join(invalidSchedule.root, 'status', 'automatic-check.json'), { nextCheckAt: 'invalid' });
    await assert.rejects(invalidSchedule.updater.tick({ scheduled: true }), /Invalid automatic update schedule/);
    assert.equal(readJson(path.join(invalidSchedule.root, 'status', 'operation.json')).failure.reasonCode, 'INVALID_UPDATE_SCHEDULE');
    const invalidImage = instance('reason-invalid-image');
    invalidImage.driver.imageId = () => 'not-an-image-id';
    await assert.rejects(invalidImage.updater.tick({ scheduled: true }), /Cannot identify candidate image/);
    assert.equal(readJson(path.join(invalidImage.root, 'status', 'operation.json')).failure.reasonCode, 'RELEASE_IMAGE_INVALID');
  });
  await test('a successful update retains the previous failure code read by a stale updater', async () => {
    const i = instance('reason-retained');
    const updater = createHostUpdater({ root: i.root }, i.driver, async () => { throw new Error('private error'); });
    await assert.rejects(updater.tick({ scheduled: true }), /private error/);
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await i.updater.tick();
    const op = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(op.state, 'succeeded');
    assert.equal(op.failure, undefined);
    assert.equal(op.lastFailure.reasonCode, 'UNCLASSIFIED_CHECK_RELEASE');
    assert(!JSON.stringify(op).includes('private error'));
  });
  check('unconfigured and insecure release sources fail closed', () => {
    assert.throws(() => trustFromEnv({}));
    assert.throws(() => trustFromEnv({ ...env, ATHENA_RELEASE_URL: 'http://localhost/manifest' }));
    assert.throws(() => trustFromEnv({ ...env, ATHENA_RELEASE_URL: 'https://user:pass@example.test/release' }));
  });
  await test('configured status, throttle, preflight and durable single-request spool', async () => {
    const i = instance('service');
    Object.assign(env, { ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests'), ATHENA_UPDATE_STATUS_DIR: path.join(i.root, 'status') });
    let time = Date.now(), loads = 0;
    const service = createUpdateService({ env, now: () => time, loadRelease: async () => { loads++; return release; } });
    assert.equal(service.status().latestVersion, null);
    await service.check(); await service.check();
    assert.equal(loads, 1);
    assert.equal(service.status().updateAvailable, true);
    assert.equal(service.preflight(release.version).preflight.ready, false);
    assert.throws(() => service.apply(release.version));
    atomicJson(path.join(i.root, 'status', 'executor.json'), { ready: true, checkedAt: new Date(time).toISOString() });
    assert.equal(service.preflight(release.version).preflight.ready, true);
    assert.equal(service.apply(release.version).state, 'queued');
    assert.equal(readJson(path.join(i.root, 'requests', 'pending.json')).image, release.image);
    assert.throws(() => service.apply(release.version), /already queued/);
    const readiness = {
      schemaVersion: 1, observedAt: new Date(time).toISOString(), evidenceState: 'complete',
      decision: 'blocked', reasonCodes: ['APP_TASK_IN_FLIGHT'],
      native: { sessionCount: 2, activeRunCount: 1, activeWork: {
        rootRequests: 1, cronRuns: 0, sessionMutations: 0, terminalPersistence: 0, lifecycleWrites: 0,
      }, maintenanceEvidenceState: 'complete', writeCustodyCount: 0, degradedPluginsCount: 0 },
      application: { activeAppTasks: 1, activeNativeTasks: 0, correlatedNativeTasks: 0,
        uncorrelatedNativeTasks: 0, activeBoardActions: 0, resolvingApprovals: 0,
        inconsistentRunningRuns: 0, activeRunsWithInactiveTasks: 0 },
      privatePrompt: 'must not be surfaced',
    };
    atomicJson(path.join(i.root, 'status', 'deployment-readiness.json'), readiness, 0o644);
    const snapshot = executorStatus(env, time).readiness;
    assert.equal(snapshot.reasonCodes[0], 'APP_TASK_IN_FLIGHT');
    assert.equal(snapshot.native.maintenanceEvidenceState, 'complete');
    assert.equal(snapshot.native.unknownRunCount, null);
    assert.equal(Object.hasOwn(snapshot, 'privatePrompt'), false);
    atomicJson(path.join(i.root, 'status', 'deployment-readiness.json'), { ...readiness, decision: 'ready' }, 0o644);
    assert.throws(() => executorStatus(env, time), /Inconsistent app deployment readiness snapshot/);
    const historicalRun = {
      ...readiness,
      decision: 'ready',
      reasonCodes: [],
      native: { ...readiness.native, activeRunCount: 0 },
      application: { ...readiness.application, activeAppTasks: 0, inconsistentRunningRuns: 1 },
    };
    atomicJson(path.join(i.root, 'status', 'deployment-readiness.json'), historicalRun, 0o644);
    assert.equal(executorStatus(env, time).readiness.decision, 'ready',
      'The executor accepts a ready snapshot with only a historical run-row inconsistency');
    atomicJson(path.join(i.root, 'status', 'deployment-readiness.json'), {
      ...readiness,
      native: { sessionCount: 2, activeRunCount: 1, maintenanceEvidenceState: 'unavailable',
        activeWork: null, writeCustodyCount: null, degradedPluginsCount: null },
    }, 0o644);
    const maintenanceUnknown = executorStatus(env, time).readiness;
    assert.equal(maintenanceUnknown.native.maintenanceEvidenceState, 'unavailable');
    assert.equal(maintenanceUnknown.native.activeWork, null);
    const unresolvedId = '00000000-0000-4000-8000-000000000001';
    atomicJson(path.join(i.root, 'status', 'deployment-readiness.json'), {
      schemaVersion: 1, observedAt: new Date(time).toISOString(), evidenceState: 'unavailable',
      decision: 'blocked', reasonCodes: ['NATIVE_TASK_UNCORRELATED'],
      unresolvedTasks: [{ id: unresolvedId, reason: 'native_linkage_unknown', content: 'must not be surfaced' }],
    }, 0o644);
    assert.deepEqual(executorStatus(env, time).readiness.unresolvedTasks,
      [{ id: unresolvedId, reason: 'native_linkage_unknown' }]);
    atomicJson(path.join(i.root, 'status', 'deployment-readiness.json'), {
      ...readiness, native: { ...readiness.native, unknownRunCount: 1, unknownRunSessions: [] },
    }, 0o644);
    assert.throws(() => executorStatus(env, time), /Invalid complete app deployment readiness snapshot/);
    fs.rmSync(path.join(i.root, 'status', 'deployment-readiness.json'));
    time += 91000;
    assert.equal(executorStatus(env, time).available, false);
    assert.equal(service.preflight(release.version).preflight.ready, false);
  });
  await test('release check failure never invents latest or update availability', async () => {
    const service = createUpdateService({ env, loadRelease: async () => { throw new Error('test negative control'); } });
    const result = await service.check();
    assert.equal(result.latestVersion, null);
    assert.equal(result.updateAvailable, false);
    assert.match(result.checkError, /failed/);
  });
  await test('HTTP authorization: anonymous, expired, cross-role, CSRF and arbitrary target controls', async () => {
    const { PGlite } = require('@electric-sql/pglite');
    const db = new PGlite();
    await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, role text,
      credential_version integer, must_change_credentials boolean, allowed_emails jsonb DEFAULT '[]');
      CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);`);
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/006_instance_settings.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_microsoft_owner_identity.sql'), 'utf8'));
    const settings = { integrations: { msClientId: 'configured-client', msAllowedEmail: 'owner@example.test' } };
    await db.query("INSERT INTO instance_settings(scope,setting_key,value) VALUES ('system','settings',$1)", [settings]);
    const id = '00000000-0000-4000-8000-000000000101';
    await db.query('INSERT INTO admin_users VALUES ($1,$2,$3,$4,$5,$6)',
      [id, 'reader', 'reader', 3, false, JSON.stringify([{ email: 'linked@example.test' }])]);
    const identity = { issuer: 'fixture-issuer', subject: 'fixture-subject' };
    const principal = 'microsoft:' + crypto.createHash('sha256')
      .update(JSON.stringify([identity.issuer, identity.subject])).digest('hex');
    const base = { authenticated: true, createdAt: Date.now() };
    const actors = {
      reader: { ...base, username: 'reader', userId: 'admin:' + id, credentialVersion: 3 },
      linked: { ...base, username: 'reader', userId: 'admin:' + id, loginEmail: 'linked@example.test',
        microsoftIdentity: identity, linkedAdminId: id, credentialVersion: 3 },
      global: { ...base, username: 'owner@example.test', userId: principal, microsoftIdentity: identity,
        microsoftOwnerGeneration: 1 },
    };
    for (const [sid, actor] of Object.entries(actors)) {
      await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", [sid, actor]);
    }
    const pool = { connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.sessionID = req.headers['x-test-user'];
      req.session = actors[req.sessionID] ? { ...actors[req.sessionID] } : {};
      if (req.headers['x-expired']) req.session.createdAt = Date.now() - 25 * 3600000;
      if (req.headers['x-missing-version']) delete req.session.credentialVersion;
      if (req.headers['x-missing-id']) delete req.session.userId;
      if (req.headers['x-old-version']) req.session.credentialVersion = 2;
      next();
    });
    const service = {
      status: () => ({ installedVersion: product.version }),
      check: async () => ({ checked: true }),
      preflight: () => ({ ready: true }),
      apply: () => ({ state: 'queued' }),
    };
    app.use('/api/admin/updates', createUpdatesRouter({
      requireAuth: sessionGuard.requireAuth,
      verifyCsrf: (req, res, next) => req.headers['x-csrf-token'] === 'test-token' ? next() : res.sendStatus(403),
      getPool: () => pool, service,
    }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/admin/updates`;
    try {
      assert.equal((await fetch(url)).status, 401);
      assert.equal((await fetch(url, { headers: { 'x-test-user': 'reader' } })).status, 200);
      for (const name of ['reader', 'linked']) {
        assert.equal((await fetch(url, { headers: { 'x-test-user': name, 'x-missing-version': '1' } })).status, 403);
        assert.equal((await fetch(url, { headers: { 'x-test-user': name, 'x-old-version': '1' } })).status, 403);
        assert.equal((await fetch(url, { headers: { 'x-test-user': name, 'x-missing-id': '1' } })).status, 403);
      }
      assert.equal((await fetch(url, { headers: { 'x-test-user': 'reader', 'x-expired': '1' } })).status, 401);
      for (const name of ['linked', 'global']) assert.equal((await fetch(url, { headers: { 'x-test-user': name } })).status, 200);
      await db.query("UPDATE admin_users SET credential_version=4 WHERE id=$1", [id]);
      for (const name of ['reader', 'linked']) assert.equal((await fetch(url, { headers: { 'x-test-user': name } })).status, 403);
      await db.query("UPDATE admin_users SET credential_version=3,allowed_emails='[]' WHERE id=$1", [id]);
      assert.equal((await fetch(url, { headers: { 'x-test-user': 'linked' } })).status, 403);
      await db.query("DELETE FROM user_sessions WHERE sid='linked'");
      assert.equal((await fetch(url, { headers: { 'x-test-user': 'linked' } })).status, 403);
      await db.query("UPDATE instance_settings SET value=$1 WHERE scope='system' AND setting_key='settings'",
        [{ integrations: { ...settings.integrations, msAllowedEmail: 'replacement@example.test' } }]);
      assert.equal((await fetch(url, { headers: { 'x-test-user': 'global' } })).status, 403);
      await db.query("UPDATE instance_settings SET value=$1 WHERE scope='system' AND setting_key='settings'", [settings]);
      assert.equal((await fetch(url, { headers: { 'x-test-user': 'global' } })).status, 403,
        'Restoring the allowlist never revives a revoked Microsoft session');
      assert.equal((await fetch(url + '/check', { method: 'POST', headers: { 'x-test-user': 'reader' } })).status, 403);
      const headers = { 'x-test-user': 'reader', 'x-csrf-token': 'test-token', 'Content-Type': 'application/json' };
      assert.equal((await fetch(url + '/apply', { method: 'POST', headers, body: JSON.stringify({ version: release.version, shell: 'bad' }) })).status, 400);
      assert.equal((await fetch(url + '/apply', { method: 'POST', headers, body: JSON.stringify({ version: release.version }) })).status, 202);
      await db.query("DELETE FROM user_sessions WHERE sid='reader'");
      assert.equal((await fetch(url, { headers })).status, 403);
    } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
  });
  await test('checkpoint journal measures staged files and hard links for updates and named backups', async () => {
    for (const kind of ['update', 'named']) {
      const i = instance(`checkpoint-metrics-${kind}`);
      const snapshot = i.driver.snapshot;
      i.driver.snapshot = dir => {
        snapshot(dir);
        const staging = path.join(dir, 'mounts');
        fs.mkdirSync(staging);
        fs.writeFileSync(path.join(staging, 'staged.tar.gz'), 'staged content');
        fs.linkSync(path.join(staging, 'staged.tar.gz'), path.join(staging, 'hard-link'));
      };
      if (kind === 'update') {
        enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
        await i.updater.tick();
      } else {
        await i.updater.backup('named-checkpoint');
      }
      const op = readJson(path.join(i.root, 'status', 'operation.json'));
      const dir = path.join(i.root, 'recovery', op.checkpoint);
      const expected = ['app-image.tar', 'database.dump', 'state.tar.gz', 'checkpoint.json',
        path.join('mounts', 'staged.tar.gz')]
        .reduce((sum, file) => sum + fs.statSync(path.join(dir, file)).size, 0);
      assert.equal(op.checkpointBytes, expected, 'nested staging is included and hard-linked bytes are counted once');
      assert(Number.isFinite(op.checkpointDurationMs) && op.checkpointDurationMs >= 0);
      assert.equal(op.state, kind === 'update' ? 'succeeded' : 'checkpoint_created');
    }
  });
  await test('checkpoint measurement rejects links without traversing them', async () => {
    const i = instance('checkpoint-metrics-symlink');
    const outside = path.join(i.root, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'untouched'), 'outside checkpoint');
    const snapshot = i.driver.snapshot;
    i.driver.snapshot = dir => {
      snapshot(dir);
      fs.symlinkSync(outside, path.join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    };
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await assert.rejects(i.updater.tick(), /symlink or unsupported entry/);
    const op = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(op.state, 'recovery_required');
    assert.equal(op.failure.reasonCode, 'CHECKPOINT_INCOMPLETE');
    assert.equal(op.failure.step, 'checkpoint');
    assert.equal(op.checkpointBytes, undefined);
    assert(!i.events.includes('migrate'));
    assert.equal(fs.readFileSync(path.join(outside, 'untouched'), 'utf8'), 'outside checkpoint');
  });
  await test('host durable success orders backup before migration and records verified version', async () => {
    const i = instance('success');
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await i.updater.tick();
    const op = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(op.state, 'succeeded');
    assert.equal(op.installedVersion, release.version);
    assert.equal(op.installedImage, `sha256:${'c'.repeat(64)}`);
    assert.ok(i.events.indexOf('snapshot') < i.events.indexOf('migrate'));
    assert.equal(i.updater.validateCheckpoint(op.checkpoint).manifest.version, product.version);
    assert.equal(fs.existsSync(path.join(i.root, 'requests', 'pending.lock')), false);
    // Named manual rollback also uses the full verified checkpoint, not a hardcoded pre-5.0 image.
    await i.updater.restore(op.checkpoint);
    assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).state, 'rolled_back');
    const file = path.join(i.root, 'recovery', op.checkpoint, 'database.dump');
    fs.appendFileSync(file, 'corrupt');
    const previousStops = i.events.filter(x => x === 'stop').length;
    await assert.rejects(i.updater.restore(op.checkpoint), /checksum/);
    assert.equal(i.events.filter(x => x === 'stop').length, previousStops);
    assert.throws(() => i.updater.validateCheckpoint('../old'));
  });
  await test('idle observation preserves historical receipts and a new request cannot inherit their provenance', async () => {
    const i = instance('historical-provenance');
    const file = path.join(i.root, 'status', 'operation.json');
    const historical = { id: crypto.randomUUID(), state: 'succeeded', phase: 'verified',
      sourceDeployment: true, sourceRevision: 'f'.repeat(40), targetImage: `sha256:${'f'.repeat(64)}`,
      installedVersion: '5.35.2', sourcePatchSha256: 'a'.repeat(64), reasonCode: 'OLD_FAILURE',
      recovery: { outcome: 'historically verified' }, verification: { assets: 'historical' } };
    atomicJson(file, historical);
    const bytes = fs.readFileSync(file);
    const updater = createHostUpdater({ root: i.root }, i.driver, async () => release);
    await updater.tick();
    assert.deepEqual(fs.readFileSync(file), bytes, 'Observation must not restamp historical terminal evidence');
    const env = { ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests'), ATHENA_UPDATE_STATUS_DIR: path.join(i.root, 'status') };
    assert.deepEqual(executorStatus(env).installed, {
      version: product.version, image: `sha256:${'b'.repeat(64)}`, sourceRevision: 'e'.repeat(40),
    });
    const request = enqueue(env, release);
    i.driver.stop = () => {
      const progressing = readJson(file);
      assert.equal(progressing.id, request.id);
      assert.equal(progressing.phase, 'backup');
      assert.equal(progressing.originalImage, `sha256:${'b'.repeat(64)}`);
      assert.equal(progressing.sourceRevision, undefined);
      for (const key of ['sourcePatchSha256', 'reasonCode', 'recovery', 'verification', 'installedVersion']) {
        assert.equal(progressing[key], undefined, `New request inherited ${key}`);
      }
    };
    await updater.tick();
    const current = readJson(file);
    assert.equal(current.id, request.id);
    assert.equal(current.sourceDeployment, false);
    assert.equal(current.sourceRevision, 'd'.repeat(40));
    const failing = instance('historical-rejected-provenance', 'wrong-version');
    const rejectedFile = path.join(failing.root, 'status', 'operation.json');
    atomicJson(rejectedFile, historical);
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(failing.root, 'requests') }, release);
    await assert.rejects(createHostUpdater({ root: failing.root }, failing.driver, async () => release).tick(), /package version/);
    const rejected = readJson(rejectedFile);
    assert.equal(rejected.state, 'failed');
    for (const key of ['sourceRevision', 'targetImage', 'sourceDeployment', 'installedVersion', 'recovery', 'verification']) {
      assert.equal(rejected[key], undefined, `Rejected request inherited ${key}`);
    }
  });
  await test('failure retains the attempted target without claiming a verified running image', async () => {
    const i = instance('forward-recovery-provenance', 'health');
    const request = enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await assert.rejects(i.updater.tick(), /health failed/);
    const journal = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(journal.id, request.id);
    assert.equal(journal.targetImage, `sha256:${'c'.repeat(64)}`);
    assert.equal(journal.installedImage, undefined);
    assert.equal(journal.sourceRevision, undefined);
    assert.equal(journal.state, 'recovery_required');
    assert.equal(journal.phase, 'manual_forward_recovery_required');
    assert.deepEqual(journal.failure, { step: 'health', reasonCode: 'UNCLASSIFIED_HEALTH', command: null, exitCode: null });
    assert.equal(i.events.includes('restore'), false);
  });
  check('installed identity requires a fresh ready observation and never falls back to historical source fields', () => {
    const i = instance('identity-observation'), status = path.join(i.root, 'status');
    const env = { ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests'), ATHENA_UPDATE_STATUS_DIR: status };
    const now = Date.now(), checkedAt = new Date(now).toISOString();
    const installed = { version: product.version, image: `sha256:${'b'.repeat(64)}`, sourceRevision: null };
    atomicJson(path.join(status, 'operation.json'), { state: 'succeeded', sourceRevision: 'f'.repeat(40) });
    atomicJson(path.join(status, 'executor.json'), { ready: true, checkedAt, installed: { ...installed, privateExtra: 'not returned' } });
    assert.deepEqual(executorStatus(env, now).installed, installed);
    assert.equal(executorStatus(env, now + 90000).installed, null);
    assert.equal(executorStatus(env, now - 1).installed, null);
    atomicJson(path.join(status, 'executor.json'), { ready: false, checkedAt, installed });
    assert.equal(executorStatus(env, now).installed, null);
    atomicJson(path.join(status, 'executor.json'), { ready: true, checkedAt });
    assert.equal(executorStatus(env, now).installed, null, 'An older executor cannot establish source identity');
    for (const invalid of [false, 0, { ...installed, image: 'mutable:tag' },
      { ...installed, sourceRevision: 'a'.repeat(41) }]) {
      atomicJson(path.join(status, 'executor.json'), { ready: true, checkedAt, installed: invalid });
      assert.throws(() => executorStatus(env, now), /Invalid installed deployment identity/);
    }
  });
  await test('a newer release also rejects a different running image after health', async () => {
    const i = instance('newer-image-mismatch', null, { runningImage: `sha256:${'f'.repeat(64)}` });
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await assert.rejects(i.updater.tick(), /image verification failed/);
    assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).state, 'recovery_required');
    assert.equal(i.events.includes('restore'), false);
  });
  await test('admission refusal without a baseline preserves its real error instead of inventing recovery', async () => {
    const f = existingFixture('operation-admission-refusal', { stable: true });
    const driver = f.driver();
    const refusal = Object.assign(new Error('original admission refusal'), { code: 'APP_STATE_UNVERIFIABLE' });
    driver.beginOperation = () => { throw refusal; };
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(f.root, 'requests') }, release);
    await assert.rejects(createHostUpdater(f.config, driver, async () => release).tick(), error => error === refusal);
    const journal = readJson(path.join(f.root, 'status', 'operation.json'));
    assert.equal(journal.state, 'failed');
    assert.deepEqual(journal.failure, { step: 'begin-operation', reasonCode: 'APP_STATE_UNVERIFIABLE', command: null, exitCode: null });
    assert.equal(journal.reasonCode, undefined);
    assert.equal(fs.existsSync(path.join(f.root, 'recovery', 'existing-operation.json')), false);
    assert.equal(f.calls.some(call => call.args[0] === 'stop'), false);
  });
  await test('backup admission refusal without a baseline does not leave a false recovery gate', async () => {
    const f = existingFixture('backup-admission-refusal', { stable: true });
    const driver = f.driver();
    const refusal = Object.assign(new Error('backup admission refusal'), { code: 'APP_STATE_UNVERIFIABLE' });
    driver.beginOperation = () => { throw refusal; };
    await assert.rejects(createHostUpdater(f.config, driver).backup('refused-checkpoint'), error => error === refusal);
    const journal = readJson(path.join(f.root, 'status', 'operation.json'));
    assert.equal(journal.state, 'failed');
    assert.equal(journal.phase, 'prevalidation');
    assert.deepEqual(journal.failure, { step: 'begin-operation', reasonCode: 'APP_STATE_UNVERIFIABLE', command: null, exitCode: null });
    assert.equal(journal.reasonCode, undefined);
    assert.equal(fs.existsSync(path.join(f.root, 'recovery', 'existing-operation.json')), false);
    assert.equal(f.calls.some(call => call.args[0] === 'stop'), false);
    await createHostUpdater(f.config, f.driver()).backup('verified-checkpoint');
    assert.equal(readJson(path.join(f.root, 'status', 'operation.json')).state, 'checkpoint_created');
  });
  const sameVersionRelease = {
    ...release, version: product.version, minimumVersion: product.version,
    image: `${trust.repository}@sha256:${'d'.repeat(64)}`, migrationRequired: false,
  };
  await test('host accepts a signed same-version release only when its image identity differs', async () => {
    const i = instance('same-version-new-image', null, { release: sameVersionRelease });
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, sameVersionRelease);
    await i.updater.tick();
    const op = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(op.state, 'succeeded');
    assert.equal(op.originalVersion, product.version);
    assert.equal(op.installedVersion, product.version);
    assert.ok(i.events.indexOf('imageId') < i.events.indexOf('stop'));
    assert.ok(i.events.lastIndexOf('preflight') > i.events.indexOf(`health:${product.version}`));
  });
  await test('host rejects an identical same-version image before stopping the app', async () => {
    const image = `sha256:${'c'.repeat(64)}`;
    const i = instance('same-version-identical-image', null, {
      release: sameVersionRelease, installedImage: image, candidateImage: image,
    });
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, sameVersionRelease);
    await assert.rejects(i.updater.tick(), /different image/);
    assert.equal(i.events.includes('stop'), false);
    assert.equal(i.events.includes('backup'), false);
    const op = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(op.state, 'failed');
    assert.equal(op.failure.reasonCode, 'SAME_VERSION_IMAGE_UNCHANGED');
  });
  await test('host never restores when the same-version image identity is not active after restart', async () => {
    const i = instance('same-version-image-mismatch', null, {
      release: sameVersionRelease, runningImage: `sha256:${'e'.repeat(64)}`,
    });
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, sameVersionRelease);
    await assert.rejects(i.updater.tick(), /image verification failed/);
    assert.equal(i.events.includes('restore'), false);
    assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).state, 'recovery_required');
  });
  for (const failure of ['migration', 'health', 'rollback', 'backup', 'wrong-version']) {
    await test(`host negative control: ${failure}`, async () => {
      const i = instance(failure, failure);
      enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
      await assert.rejects(i.updater.tick());
      const op = readJson(path.join(i.root, 'status', 'operation.json'));
      assert.equal(op.state, failure === 'wrong-version' ? 'failed' : 'recovery_required');
      if (failure === 'wrong-version') assert.equal(op.failure.reasonCode, 'RELEASE_VERSION_MISMATCH');
      assert.equal(i.events.includes('restore'), false);
      if (failure === 'wrong-version') assert.equal(i.events.includes('stop'), false);
      if (failure === 'backup') assert.equal(i.events.includes('migrate'), false);
      if (failure === 'rollback') assert.equal(fs.existsSync(path.join(i.root, 'requests', 'pending.lock')), true);
    });
  }
  await test('failures at each update stage never drop, restore or reinitialize the database', async () => {
    for (const stage of ['preflight', 'pull', 'imageId', 'beginOperation', 'stop', 'backup',
      'snapshot', 'select', 'migrate', 'start', 'health', 'endOperation']) {
      const i = instance(`no-database-replacement-${stage}`);
      const forbidden = [];
      for (const action of ['drop', 'restore', 'reinitialize']) {
        i.driver[action] = () => { forbidden.push(action); throw new Error(`unexpected ${action}`); };
      }
      const original = i.driver[stage] || (() => {});
      let failed = false;
      i.driver[stage] = function (...args) {
        if (!failed) { failed = true; throw new Error(`injected ${stage} failure`); }
        return original.apply(this, args);
      };
      enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
      await assert.rejects(i.updater.tick(), new RegExp(`injected ${stage} failure`));
      assert.deepEqual(forbidden, [], stage);
    }
  });
  await test('existing driver migration failure issues no destructive database commands', async () => {
    const f = existingFixture('existing-migration-no-database-replacement', { stable: true });
    const driver = f.driver();
    driver.releaseImageId = () => release.image;
    f.onCommand((program, args) => {
      if (program === 'docker' && args.includes('migrate/platform.js')) throw new Error('injected migration failure');
    });
    await test('failed command receipt contains only step, reason, command name and exit code', async () => {
      const i = instance('private-command-failure');
      const secret = 'fixture-command-private-output';
      i.driver.migrate = () => {
        try {
          command(process.execPath, ['-e',
            `process.stdout.write('${secret}');process.stderr.write('${secret}');process.exit(41)`]);
        } catch (cause) {
          throw new Error(secret, { cause });
        }
      };
      enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
      await assert.rejects(i.updater.tick(), error => error.message === secret && /failed \(41\)/.test(error.cause.message));
      const bytes = fs.readFileSync(path.join(i.root, 'status', 'operation.json'), 'utf8');
      assert(!bytes.includes(secret));
      const journal = JSON.parse(bytes);
      assert.deepEqual(journal.failure, { step: 'migration', reasonCode: 'COMMAND_FAILED',
        command: path.basename(process.execPath), exitCode: 41 });
      assert.equal(journal.error, undefined);
      assert.equal(journal.stdout, undefined);
      assert.equal(journal.stderr, undefined);
    });
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(f.root, 'requests') }, release);
    await assert.rejects(createHostUpdater(f.config, driver, async () => release).tick(), /injected migration failure/);
    const unsafe = f.calls.filter(({ args }) => args.some(arg =>
      typeof arg === 'string' && (/\b(?:DROP|CREATE)\s+DATABASE\b/i.test(arg) || /\binitdb\b/i.test(arg)))
      || (args.includes('pg_restore') && !args.includes('--list')));
    assert.deepEqual(unsafe, []);
    assert.equal(readJson(path.join(f.root, 'status', 'operation.json')).state, 'recovery_required');
  });
  await test('failed migration keeps the selected release and its checkpoint for manual recovery', async () => {
    const i = instance('migration-forward-recovery', 'migration');
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await assert.rejects(i.updater.tick(), /migration failed/);
    const journal = readJson(path.join(i.root, 'status', 'operation.json'));
    assert.equal(journal.state, 'recovery_required');
    assert.equal(journal.interruptedPhase, 'migration');
    assert.equal(journal.phase, 'manual_forward_recovery_required');
    assert.equal(i.selected(), release.image);
    assert.equal(i.updater.validateCheckpoint(journal.checkpoint).manifest.version, product.version);
    assert.equal(i.events.includes('restore'), false);
    assert.equal(fs.existsSync(path.join(i.root, 'requests', 'pending.lock')), true);
  });
  await test('migration readiness refusal is persisted before candidate pull or app stop', async () => {
    const i = instance('migration-readiness-refusal');
    let receivedRelease = null;
    i.driver.validateRelease = candidate => {
      receivedRelease = candidate;
      throw Object.assign(new Error('NATIVE_MAINTENANCE_BUSY'), { code: 'NATIVE_MAINTENANCE_BUSY' });
    };
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await assert.rejects(i.updater.tick(), error => error.code === 'NATIVE_MAINTENANCE_BUSY');
    assert.equal(receivedRelease, release);
    assert.equal(i.events.includes('pull'), false);
    assert.equal(i.events.includes('stop'), false);
    assert.deepEqual(readJson(path.join(i.root, 'status', 'operation.json')).failure,
      { step: 'validate-release', reasonCode: 'NATIVE_MAINTENANCE_BUSY', command: null, exitCode: null });
  });
  await test('interrupted operation and exclusive host lock require explicit recovery', async () => {
    const i = instance('interrupted');
    atomicJson(path.join(i.root, 'status', 'operation.json'), { state: 'running', phase: 'migration' });
    await assert.rejects(i.updater.tick(), /Interrupted/);
    assert.equal(i.events.length, 0);
    fs.writeFileSync(path.join(i.root, 'recovery', 'host.lock'), '12345');
    await assert.rejects(i.updater.tick(), /EEXIST/);
  });
  await test('named backups preserve interrupted receipts read under the host lock', async () => {
    for (const state of ['running', 'recovery_required', 'rollback_failed']) {
      for (const name of ['fresh-checkpoint', '../invalid']) {
        const i = instance(`backup-admission-${state}-${name === '../invalid' ? 'invalid' : 'valid'}`);
        const file = path.join(i.root, 'status', 'operation.json');
        const heartbeat = path.join(i.root, 'status', 'executor.json');
        atomicJson(heartbeat, { ready: false, marker: 'preserve' });
        atomicJson(file, { state, phase: 'backup', operationId: crypto.randomUUID(),
          failure: { reasonCode: 'INTERRUPTED_OPERATION' } });
        const before = fs.readFileSync(file), beforeHeartbeat = fs.readFileSync(heartbeat);
        await assert.rejects(i.updater.backup(name), error => error.reasonCode === 'INTERRUPTED_OPERATION');
        assert.deepEqual(fs.readFileSync(file), before);
        assert.deepEqual(fs.readFileSync(heartbeat), beforeHeartbeat);
        assert.deepEqual(i.events, []);
        assert.equal(fs.existsSync(path.join(i.root, 'recovery', 'fresh-checkpoint')), false);
      }
    }
  });
  await test('a stale backup instance cannot overwrite a failed update or bypass its lock', async () => {
    const i = instance('backup-after-failed-update', 'migration');
    const file = path.join(i.root, 'status', 'operation.json');
    const staleBackup = i.updater;
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(i.root, 'requests') }, release);
    await assert.rejects(createHostUpdater({ root: i.root }, i.driver, async () => release).tick(), /migration failed/);
    const before = fs.readFileSync(file), events = [...i.events];
    assert.equal(JSON.parse(before).state, 'recovery_required');
    await assert.rejects(staleBackup.backup('fresh-checkpoint'), error => error.reasonCode === 'INTERRUPTED_OPERATION');
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(i.events, events);
    const lock = path.join(i.root, 'recovery', 'host.lock');
    fs.writeFileSync(lock, '12345');
    assert.throws(() => staleBackup.backup('fresh-checkpoint'), /EEXIST/);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(i.events, events);
    fs.unlinkSync(lock);
  });
  await test('a corrupt lock-time journal fails closed and releases the host lock', async () => {
    const i = instance('corrupt-lock-time-journal');
    const file = path.join(i.root, 'status', 'operation.json');
    const heartbeat = path.join(i.root, 'status', 'executor.json');
    atomicJson(heartbeat, { ready: false, marker: 'preserve' });
    const beforeHeartbeat = fs.readFileSync(heartbeat);
    fs.writeFileSync(file, '{invalid');
    for (const action of [() => i.updater.tick(), () => i.updater.backup('fresh-checkpoint')]) {
      await assert.rejects(action(), SyntaxError);
      assert.equal(fs.readFileSync(file, 'utf8'), '{invalid');
      assert.deepEqual(fs.readFileSync(heartbeat), beforeHeartbeat);
      assert.deepEqual(i.events, []);
      assert.equal(fs.existsSync(path.join(i.root, 'recovery', 'host.lock')), false);
    }
  });
  await test('host revalidates tampered request against trusted source before stopping', async () => {
    const i = instance('tampered');
    atomicJson(path.join(i.root, 'requests', 'pending.json'), { id: crypto.randomUUID(), version: release.version, image: 'evil/image:latest' });
    await assert.rejects(i.updater.tick(), /no longer valid/);
    assert.equal(readJson(path.join(i.root, 'status', 'operation.json')).failure.reasonCode, 'RELEASE_CHANGED');
    assert.equal(i.events.includes('stop'), false);
  });
  await test('failed stop preserves the migration error and keeps maintenance active', async () => {
    const i = instance('forward-recovery-failure', 'migration');
    const stop = i.driver.stop;
    i.driver.stop = recovering => {
      if (recovering) throw new Error('stop failed');
      return stop();
    };
    atomicJson(path.join(i.root, 'requests', 'pending.json'),
      { id: crypto.randomUUID(), version: release.version, image: release.image });
    await assert.rejects(i.updater.tick(), /migration failed/);
    const journal = readJson(path.join(i.root, 'status/operation.json'));
    assert.equal(journal.state, 'recovery_required');
    assert.equal(journal.phase, 'stop_failed');
    assert.deepEqual(journal.failure, { step: 'migration', reasonCode: 'UNCLASSIFIED_MIGRATION', command: null, exitCode: null });
    assert.deepEqual(journal.stopFailure, { step: 'stop', reasonCode: 'UNCLASSIFIED_STOP', command: null, exitCode: null });
    assert.equal(i.events.includes('restore'), false);
    let status;
    updateMaintenance({ ATHENA_UPDATE_STATUS_DIR: path.join(i.root, 'status') })({ method: 'POST' }, {
      status(code) { status = code; return this; }, json() {},
    }, () => assert.fail('unsafe writes must remain blocked'));
    assert.equal(status, 503);
  });
  check('maintenance pauses unsafe writes and fails closed when host status is corrupt', () => {
    const i = instance('maintenance');
    const middleware = updateMaintenance({ ATHENA_UPDATE_STATUS_DIR: path.join(i.root, 'status') });
    let next = false, status = null;
    const response = { status(code) { status = code; return this; }, json() { return this; } };
    atomicJson(path.join(i.root, 'status', 'operation.json'), { state: 'running' });
    middleware({ method: 'POST' }, response, () => { next = true; });
    assert.equal(status, 503); assert.equal(next, false);
    middleware({ method: 'GET' }, response, () => { next = true; });
    assert.equal(next, true);
    next = false;
    fs.writeFileSync(path.join(i.root, 'status', 'operation.json'), 'broken');
    middleware({ method: 'PUT' }, response, () => { next = true; });
    assert.equal(status, 503); assert.equal(next, false);
  });
  await test('interrupted backup can recover only the original image, never skip a migration rollback', async () => {
    const i = instance('recover-original');
    const file = path.join(i.root, 'status', 'operation.json');
    atomicJson(file, { state: 'running', phase: 'backup', originalVersion: product.version, originalImage: `sha256:${'b'.repeat(64)}` });
    const restarted = i.updater;
    await assert.rejects(restarted.tick(), /Interrupted/);
    await restarted.recoverOriginal();
    assert.equal(readJson(file).phase, 'original_verified');
    atomicJson(file, { state: 'running', phase: 'migration', originalVersion: product.version, originalImage: `sha256:${'b'.repeat(64)}` });
    const late = createHostUpdater({ root: i.root }, i.driver);
    await assert.rejects(late.recoverOriginal(), /only safe before migration/);
    const invalid = instance('invalid-backup-name');
    await assert.rejects(invalid.updater.backup('../escape'), /new explicit checkpoint name/);
    assert.equal(invalid.events.includes('stop'), false);
    assert.equal(readJson(path.join(invalid.root, 'status', 'operation.json')).failure.reasonCode, 'CHECKPOINT_INVALID');
    const guarded = instance('invalid-backup-preserves-recovery');
    const guardedFile = path.join(guarded.root, 'status', 'operation.json');
    atomicJson(guardedFile, { state: 'recovery_required', phase: 'manual_forward_recovery_required' });
    await assert.rejects(guarded.updater.backup('../escape'), /Interrupted/);
    assert.equal(readJson(guardedFile).state, 'recovery_required');
  });
  const uiSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'platform-updates.js'), 'utf8');
  async function renderUi(authorized, overrides) {
    const listeners = {}, inserted = [], calls = [];
    const element = () => ({ textContent: '', disabled: false, hidden: false, listeners: {},
      addEventListener(type, listener) { this.listeners[type] = listener; },
      setAttribute() {}, replaceChildren(...kids) { this.children = kids; }, insertAdjacentElement(_, child) { inserted.push(child); } });
    const elements = Object.fromEntries(['panel-updates', 'updates-message', 'updates-installed', 'updates-latest',
      'updates-availability', 'updates-executor', 'updates-operation', 'updates-release', 'updates-release-version',
      'updates-release-date', 'updates-release-migration', 'updates-release-minimum', 'updates-release-warnings',
      'updates-release-warnings-row', 'updates-release-notes', 'updates-release-notes-row', 'updates-check',
      'updates-preflight', 'updates-apply', 'updates-compatibility-help', 'navLogoBtn', 'admin-brand-menu-button'].map(id => [id, element()]));
    const document = {
      hidden: false, getElementById: id => elements[id], createElement: element,
      addEventListener: (type, listener) => { listeners[type] = listener; },
    };
    const status = { installedVersion: product.version, latestVersion: release.version, checkedAt: new Date().toISOString(),
      updateAvailable: true, release: { ...release, ...overrides }, executor: { available: true, operation: null } };
    const control = { failStatus: false, authorized };
    const fetchMock = async (url, options) => {
      calls.push([url, options]);
      if (url === '/api/auth/check') return { status: 200, ok: true, json: async () => ({ authenticated: control.authorized }) };
      if (!control.authorized || control.denied) return { status: control.denied === 403 ? 403 : 401, ok: false };
      if (control.failStatus && !url.endsWith('/apply')) return { status: 500, ok: false, json: async () => ({ error: 'boom' }) };
      const body = url === '/api/csrf' ? { token: 'local-test' }
        : url.endsWith('/apply') ? { state: 'queued', request: { id: 'local-request' } }
          : url.endsWith('/preflight') ? { ...status, preflight: { ready: true, errors: [] } } : status;
      return { status: 200, ok: true, json: async () => body };
    };
    vm.runInNewContext(uiSource, { document, window: { confirm: () => true }, fetch: fetchMock, setInterval: () => 0 });
    await new Promise(resolve => setImmediate(resolve));
    return { elements, listeners, inserted, calls, status, control };
  }
  const uiHarness = overrides => renderUi(true, overrides);
  await test('Updates UI shows only authorized badges, queues honestly, and hides immediately on logout', async () => {
    const anonymous = await renderUi(false);
    assert.equal(anonymous.inserted.length, 0);
    assert.deepEqual(anonymous.calls.map(([url]) => url), ['/api/auth/check']);
    const admin = await renderUi(true);
    assert.equal(admin.inserted.length, 2);
    assert.ok(admin.inserted.every(b => b.href === '/admin#updates' && !b.hidden));
    admin.elements['updates-preflight'].listeners.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(admin.elements['updates-apply'].disabled, false);
    await admin.elements['updates-apply'].listeners.click();
    assert.match(admin.elements['updates-message'].textContent, /queued, not yet executed/);
    const submitted = admin.calls.find(([url]) => url.endsWith('/apply'));
    assert.equal(submitted[1].body, JSON.stringify({ version: release.version }));
    admin.listeners['snfx-auth']({ detail: { authenticated: false } });
    assert.ok(admin.inserted.every(b => b.hidden));
  });
  await test('Updates UI refreshes after in-page login and clears stale authorization errors', async () => {
    const ui = await renderUi(false);
    ui.control.authorized = true;
    ui.listeners['snfx-auth']({ detail: { authenticated: true } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.elements['updates-installed'].textContent, product.version);
    ui.control.denied = 401;
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(ui.elements['updates-message'].textContent, /Session expired/);
    assert.equal(ui.elements['updates-installed'].textContent, 'Unavailable');
  });
  await test('Updates UI distinguishes historical operation provenance from observed running source', async () => {
    const ui = await renderUi(true);
    ui.status.executor.operation = { state: 'succeeded', phase: 'verified', sourceRevision: 'f'.repeat(40) };
    ui.status.executor.installed = { version: product.version, image: `sha256:${'b'.repeat(64)}`, sourceRevision: 'a'.repeat(40) };
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    const text = ui.elements['updates-operation'].textContent;
    assert.match(text, /Last operation: succeeded/);
    assert(text.includes(ui.status.executor.installed.image));
    assert(text.includes('a'.repeat(40)));
    assert(!text.includes('f'.repeat(40)));
    ui.status.executor.installed = null;
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(ui.elements['updates-operation'].textContent, /not currently observed/);
  });
  await test('Updates UI shows the last failure reason and does not show legacy error output', async () => {
    const ui = await renderUi(true);
    ui.status.executor.operation = { state: 'failed', phase: 'prevalidation',
      failure: { reasonCode: 'RELEASE_CHANGED' }, error: 'private command output' };
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(ui.elements['updates-operation'].textContent, /Last failure: RELEASE_CHANGED/);
    ui.status.executor.operation.failure.preflightStage = 'database-connection';
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(ui.elements['updates-operation'].textContent, /Preflight stage: database-connection/);
    ui.status.executor.operation.failure.preflightStage = 'private command output';
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert(!ui.elements['updates-operation'].textContent.includes('private command output'));
    ui.status.executor.operation = { state: 'succeeded', phase: 'verified',
      lastFailure: { reasonCode: 'RELEASE_CHANGED' } };
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(ui.elements['updates-operation'].textContent, /Last failure: RELEASE_CHANGED/);
    ui.status.executor.operation = { state: 'failed', phase: 'prevalidation', error: 'private command output' };
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert(!ui.elements['updates-operation'].textContent.includes('private command output'));
    assert(!ui.elements['updates-operation'].textContent.includes('Last failure:'));
  });
  await test('Updates UI displays the privacy-safe deployment refusal code', async () => {
    const ui = await renderUi(true);
    ui.status.executor = {
      available: false, reason: 'generic executor failure', operation: null,
      readiness: { decision: 'blocked', reasonCodes: ['APP_TASK_IN_FLIGHT'] },
    };
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.elements['updates-executor'].textContent, 'Blocked: APP_TASK_IN_FLIGHT');
    ui.status.executor.available = true;
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.elements['updates-executor'].textContent, 'Blocked: APP_TASK_IN_FLIGHT',
      'A fresh executor heartbeat must not mask a blocked readiness snapshot');
    ui.control.denied = 403;
    ui.listeners.visibilitychange();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.elements['updates-message'].textContent, 'Authenticated account access required');
    ui.control.denied = false;
    ui.listeners['snfx-auth']({ detail: { authenticated: true } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.elements['updates-installed'].textContent, product.version);
    assert.equal(ui.elements['updates-message'].textContent, '');
    const admin = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
    const dashboard = admin.slice(admin.indexOf('function showDashboard()'), admin.indexOf('let authBootStarted'));
    assert.match(dashboard, /dispatchEvent\(new CustomEvent\('snfx-auth', \{ detail: \{ authenticated: true \} \}\)\)/);
  });
  await test('Updates UI renders structured release details without raw text blocks or markup injection', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin', 'index.html'), 'utf8');
    const panelHtml = html.slice(html.indexOf('id="panel-updates"'), html.indexOf('</section>', html.indexOf('id="panel-updates"')));
    assert.match(panelHtml, /<table class="updates-table">/);
    assert.doesNotMatch(panelHtml, /<dl>|<pre/);
    for (const id of ['updates-installed', 'updates-latest', 'updates-availability', 'updates-executor', 'updates-operation',
      'updates-release-version', 'updates-release-date', 'updates-release-migration', 'updates-release-minimum']) {
      assert.match(panelHtml, new RegExp(`<th scope="row">[^<]+</th><td id="${id}"`), id);
    }
    assert.match(panelHtml, /class="updates-actions"/);
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'platform-updates.js'), 'utf8');
    assert.doesNotMatch(source, /innerHTML/);
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'ui', 'styles', 'navigation.css'), 'utf8'), /\.snfx-update-badge\b/);
    const ui = await uiHarness({ warnings: ['Back up first', '<img src=x onerror=1>'], notes: 'Line one\nLine two' });
    const e = ui.elements;
    assert.equal(e['updates-release'].hidden, false);
    assert.equal(e['updates-release-version'].textContent, release.version);
    assert.equal(e['updates-release-migration'].textContent, 'Required');
    assert.equal(e['updates-release-minimum'].textContent, release.minimumVersion);
    assert.deepEqual(e['updates-release-warnings'].children.map(li => li.textContent), ['Back up first', '<img src=x onerror=1>']);
    assert.equal(e['updates-release-warnings-row'].hidden, false);
    assert.match(e['updates-compatibility-help'].textContent, /not a live failure report/);
    assert.match(e['updates-executor'].textContent, /Connected; run pre-update validation/);
    assert.equal(e['updates-apply'].disabled, true, 'Compatibility notes do not bypass live preflight');
    assert.equal(e['updates-release-notes'].textContent, 'Line one\nLine two');
    assert.ok(ui.inserted.every(b => b.className === 'snfx-update-badge'));
    const bare = await uiHarness({ warnings: [], notes: '' });
    assert.equal(bare.elements['updates-release-warnings-row'].hidden, true);
    assert.equal(bare.elements['updates-release-notes-row'].hidden, true);
  });
  await test('Preflight readiness survives unchanged polls and is invalidated by identity change, error, auth loss, check and apply', async () => {
    const poll = async ui => { ui.listeners.visibilitychange(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r)); };
    async function ready() {
      const ui = await uiHarness({});
      ui.elements['updates-preflight'].listeners.click();
      await new Promise(r => setImmediate(r));
      assert.equal(ui.elements['updates-apply'].disabled, false);
      return ui;
    }
    let ui = await ready();
    await poll(ui); await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, false, 'unchanged polls keep a verified preflight');
    assert.match(ui.elements['updates-message'].textContent, /^Preflight passed/);
    for (const state of ['succeeded', 'rolled_back', 'failed', 'checkpoint_created']) {
      const terminal = await uiHarness({});
      terminal.status.executor.operation = { state, phase: 'verified' };
      terminal.elements['updates-preflight'].listeners.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(terminal.elements['updates-apply'].disabled, false, state + ' must not block the next update');
    }
    ui.status.release = { ...ui.status.release, image: 'registry.example.test/athena/app@sha256:' + 'c'.repeat(64) };
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'a different release identity invalidates');
    ui = await ready();
    ui.status.latestVersion = '9.9.9'; ui.status.release = { ...ui.status.release, version: '9.9.9' };
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'a newer release invalidates');
    ui = await ready();
    ui.status.executor = { available: false, reason: 'down', operation: null };
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'executor loss invalidates');
    ui.status.executor = { available: true, operation: null };
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'recovery does not resurrect readiness');
    ui = await ready();
    ui.status.executor = { available: true, operation: { state: 'queued', phase: 'pending' } };
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'an active operation invalidates');
    ui = await ready();
    ui.control.failStatus = true;
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'a failed poll invalidates');
    ui = await ready();
    ui.control.denied = true;
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'auth loss invalidates');
    ui = await ready();
    ui.elements['updates-check'].listeners.click();
    ui.status.updateAvailable = true;
    await new Promise(r => setImmediate(r));
    assert.equal(ui.elements['updates-apply'].disabled, true, 'an explicit re-check requires a fresh preflight');
    ui = await ready();
    await ui.elements['updates-apply'].listeners.click();
    await poll(ui);
    assert.equal(ui.elements['updates-apply'].disabled, true, 'apply consumes readiness');
    ui = await uiHarness({});
    assert.equal(ui.elements['updates-apply'].disabled, true, 'never ready without a service preflight');
  });
  check('clean-install artifacts are generic, persistent, secret-separated and non-overwriting', () => {
    const root = path.join(temp, 'install');
    generateInstall({ root, trust, release });
    const compose = readJson(path.join(root, 'compose.yaml'));
    assert.equal(compose.services.app.ports[0], '127.0.0.1:9900:3000');
    assert.ok(compose.services.app.volumes.includes('./status:/run/athena/status:ro'));
    assert.equal(JSON.stringify(compose).includes('docker.sock'), false);
    const content = fs.readFileSync(path.join(root, 'state', 'data', 'content.json'), 'utf8');
    assert.deepEqual(JSON.parse(content), require('../lib/initialSiteContent').initialSiteContent(),
      'Signed installs use the same modern starter document as source installs');
    assert.equal(fs.existsSync(path.join(root, 'state', 'data', 'settings.json')), false,
      'A legacy settings file would incorrectly classify a fresh PG-backed installation as an import');
    assert.doesNotMatch(content, /Joris|snfx\.nl|192\.168|council|nexus/i);
    assert.match(fs.readFileSync(path.join(root, 'state', 'secrets', 'runtime.env'), 'utf8'), /INITIAL_ADMIN_PASSWORD=[a-f0-9]{64}/);
    assert.throws(() => generateInstall({ root, trust, release }), /must be empty/);
    const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8');
    const clean = platformSchema(schema, { ATHENA_INSTANCE_MODE: 'clean' });
    assert.doesNotMatch(clean, /INSERT INTO frost_(agents|boards)/);
    assert.match(clean, /CREATE TABLE IF NOT EXISTS frost_boards/);
    assert.equal(platformSchema(schema, {}), schema);
    assert.throws(() => platformSchema('no markers', { ATHENA_INSTANCE_MODE: 'clean' }));
  });
  check('default Compose and source bootstrap share private healthy core dependencies, never the NAS stack', () => {
    const template = readJson(path.join(__dirname, '..', 'docker-compose.yml'));
    function topology(compose) {
      assert.deepEqual(Object.keys(compose.services).sort(), ['app', 'db', 'redis']);
      assert.equal(compose.networks.backend.internal, true);
      assert.deepEqual(compose.services.db.networks, ['backend']);
      assert.deepEqual(compose.services.redis.networks, ['backend']);
      assert.deepEqual(compose.services.app.networks, ['application', 'backend']);
      for (const name of ['db', 'redis']) {
        assert.equal(compose.services[name].ports, undefined);
        assert.ok(compose.services[name].healthcheck.test.length > 1);
        assert.equal(compose.services.app.depends_on[name].condition, 'service_healthy');
      }
      assert.ok(compose.services.db.volumes.includes('./database:/var/lib/postgresql/data'));
      assert.match(compose.services.app.ports[0], /^127\.0\.0\.1:\d+:3000$/);
      assert.equal(compose.services.app.environment.PG_HOST, 'db');
      assert.equal(compose.services.app.environment.REDIS_HOST, 'redis');
      assert.equal(compose.services.app.environment.ATHENA_INSTANCE_MODE, 'clean');
      const runtimeTopology = structuredClone(compose);
      for (const service of Object.values(runtimeTopology.services)) delete service.labels;
      assert.doesNotMatch(JSON.stringify(runtimeTopology), /KOMETA|unraid|docker\.sock|whisper|xtts|openclaw/i);
    }
    topology(template);
    const exposed = structuredClone(template);
    exposed.services.db.ports = ['5432:5432'];
    assert.throws(() => topology(exposed));
    const unhealthy = structuredClone(template);
    unhealthy.services.app.depends_on.redis.condition = 'service_started';
    assert.throws(() => topology(unhealthy));
    const externalDb = structuredClone(template);
    externalDb.services.db.networks = ['application'];
    assert.throws(() => topology(externalDb));
    const root = path.join(temp, 'local-install');
    generateInstall({ root, source: true, port: 19900 });
    assert.deepEqual(readJson(path.join(root, 'state', 'data', 'content.json')),
      require('../lib/initialSiteContent').initialSiteContent());
    const compose = readJson(path.join(root, 'compose.yaml'));
    topology(compose);
    assert.equal(compose.services.app.build, path.join(__dirname, '..'));
    assert.equal(compose.services.app.image, `athena-local:${product.version}`);
    assert.equal(compose.services.app.volumes.some(v => v.includes('release-public.pem')), false);
    const env = fs.readFileSync(path.join(root, 'state/secrets/runtime.env'), 'utf8');
    assert.doesNotMatch(env, /ATHENA_RELEASE_|OPENCLAW|WHISPER|XTTS|snfx\.nl|192\.168/);
    const password = env.match(/^PG_PASSWORD=(.+)$/m)[1];
    assert.match(password, /^[a-f0-9]{64}$/);
    assert.equal(fs.readFileSync(path.join(root, 'state/secrets/database.env'), 'utf8')
      .match(/^POSTGRES_PASSWORD=(.+)$/m)[1], password);
    assert.equal(fs.existsSync(path.join(root, 'state/data/settings.json')), false);
    assert.throws(() => generateInstall({ root, source: true }), /must be empty/);
    assert.throws(() => generateInstall({ root: path.join(temp, 'mixed-source'), source: true, trust, release }), /Choose/);
    assert.throws(() => generateInstall({ root: path.join(temp, 'missing-release') }), /Choose/);
    const other = path.join(temp, 'other-install');
    generateInstall({ root: other, source: true });
    assert.notEqual(readJson(path.join(root, 'host.json')).project, readJson(path.join(other, 'host.json')).project);
    const cliRoot = path.join(temp, 'cli-install');
    const output = command(process.execPath, [path.join(__dirname, '..', 'scripts', 'athena-install.js'),
      '--local', cliRoot, '19901', '--generate-only']);
    assert.match(output, /nothing started/);
    topology(readJson(path.join(cliRoot, 'compose.yaml')));
    assert.doesNotMatch(output, /PG_PASSWORD|SESSION_SECRET|INITIAL_ADMIN_PASSWORD/);
    assert.throws(() => command(process.execPath, [path.join(__dirname, '..', 'scripts', 'athena-install.js'),
      '--local', cliRoot, '19901', '--generate-only']), /failed \(1\)/);
    const released = readJson(path.join(temp, 'install', 'compose.yaml'));
    topology(released);
    assert.equal(released.services.app.build, undefined);
    assert.equal(released.services.app.image, release.image);
  });
  check('private host umask cannot make app-readable lifecycle status and public key unreadable', () => {
    const root = path.join(temp, 'private-umask');
    const previous = process.umask(0o077);
    try {
      generateInstall({ root, trust, release });
      atomicJson(path.join(root, 'status', 'executor.json'), { ready: true }, 0o644);
      atomicJson(path.join(root, 'status', 'operation.json'), { state: 'succeeded' }, 0o644);
      atomicJson(path.join(root, 'recovery', 'private.json'), { private: true });
    } finally {
      process.umask(previous);
    }
    if (process.platform !== 'win32') {
      for (const [relative, mode] of [
        ['status', 0o755], ['release-public.pem', 0o644],
        ['status/executor.json', 0o644], ['status/operation.json', 0o644],
        ['recovery/private.json', 0o600], ['state/secrets/runtime.env', 0o600],
        ['state/secrets/database.env', 0o600], ['recovery', 0o700], ['state/secrets', 0o700],
      ]) assert.equal(fs.statSync(path.join(root, ...relative.split('/'))).mode & 0o777, mode);
    }
    assert.equal(readJson(path.join(root, 'status', 'executor.json')).ready, true);
  });
  check('host command observes nonzero exit and does not echo sensitive subprocess output', () => {
    assert.equal(command(process.execPath, ['-e', 'process.stdout.write("ok")']), 'ok');
    assert.throws(() => command(process.execPath, ['-e', 'process.stderr.write("PRIVATE");process.exit(7)']), e => !e.message.includes('PRIVATE') && e.message.includes('7'));
    const partial = path.join(temp, 'partial-command-output');
    assert.throws(() => command(process.execPath, ['-e',
      'process.stdout.write("PRIVATE");process.stderr.write("PRIVATE");process.exit(7)'], { outputFile: partial }));
    assert.equal(fs.existsSync(partial), false);
  });
  check('real driver uses fixed commands and local health source, no shell from request', () => {
    const root = path.join(temp, 'driver'); fs.mkdirSync(root);
    for (const dir of ['state', 'requests', 'status', 'recovery']) fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, 'compose.yaml'), '{}');
    const config = { root, project: 'athena', composeSha256: crypto.createHash('sha256').update('{}').digest('hex') };
    const calls = [];
    const run = (bin, args) => {
      calls.push([bin, args]);
      if (args.some(arg => arg.includes('/api/updates/reconcile-native'))) {
        return JSON.stringify({ closed: 0, unresolved: [] });
      }
      if (args.includes('ps')) return 'a'.repeat(64);
      if (args.includes('{{json .Config.Labels}}')) return JSON.stringify({ 'org.opencontainers.image.revision': 'a'.repeat(40) });
      if (args.includes('inspect')) return `sha256:${'b'.repeat(64)}`;
      if (args.includes('-p')) return product.version;
      return '';
    };
    const driver = createDockerDriver(config, run);
    assert.equal(driver.preflight().version, product.version);
    assert.equal(driver.preflight().sourceRevision, 'a'.repeat(40));
    assert.equal(driver.imageId('registry.example.test/athena/app@sha256:' + 'c'.repeat(64)),
      `sha256:${'b'.repeat(64)}`);
    assert.ok(calls.some(([bin, args]) => bin === 'docker' && args.includes('--format')
      && args.includes('{{.Id}}') && args.includes('registry.example.test/athena/app@sha256:' + 'c'.repeat(64))));
    assert.ok(calls.every(([bin]) => bin === 'docker'));
    fs.writeFileSync(path.join(root, 'compose.yaml'), 'tampered');
    assert.throws(() => driver.preflight(), /Compose changed/);
    assert.throws(() => driver.validateConfig(), /Compose changed/);
  });
  check('full restore emits fixed database replacement commands, not pg_restore --clean', () => {
    const root = path.join(temp, 'replacement-driver'); fs.mkdirSync(root);
    for (const dir of ['state', 'requests', 'status', 'recovery']) fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, 'compose.yaml'), '{}');
    const config = { root, project: 'athena', composeSha256: crypto.createHash('sha256').update('{}').digest('hex') };
    const checkpointDir = path.join(root, 'recovery', 'baseline'); fs.mkdirSync(checkpointDir);
    const calls = [];
    const driver = createDockerDriver(config, (bin, args, options) => {
      calls.push({ bin, args, options });
      if (options?.outputFile) fs.writeFileSync(options.outputFile, 'private displaced database evidence');
      if (args.includes('ps')) return 'a'.repeat(64);
      if (args.some(arg => arg.startsWith('SELECT EXISTS'))) return 'true';
      if (bin === 'tar' && args.includes('-xzf')) fs.mkdirSync(path.join(root, 'state'));
      return '';
    });
    driver.validateConfig(true);
    driver.stop(true);
    driver.restore(checkpointDir, { image: `sha256:${'b'.repeat(64)}` });
    const replace = calls.find(c => c.args.includes('DROP DATABASE IF EXISTS athena WITH (FORCE)'));
    assert.ok(replace, 'Full restore must drop objects absent from the old dump, not just use --clean');
    assert.ok(replace.args.includes('CREATE DATABASE athena OWNER athena'));
    assert.equal(replace.args[replace.args.indexOf('-d') + 1], 'postgres');
    const restore = calls.find(c => c.args.includes('pg_restore') && c.args.includes('--single-transaction'));
    assert.equal(restore.args[restore.args.indexOf('-d') + 1], 'athena');
    assert.equal(restore.args.includes('--clean'), false);
    assert.ok(calls.some(c => c.args.includes('pg_dump') && c.options?.outputFile));
    assert.ok(calls.indexOf(replace) < calls.indexOf(restore));
    fs.rmdirSync(path.join(root, 'state'));
    driver.validateConfig(true);
    assert.throws(() => driver.validateConfig(), /ENOENT/);
  });
  await test('runner driver stages preserve synchronous returns, async results and original failures', async () => {
    const stages = [], failures = [];
    const driver = { value: 7 };
    const error = new Error('private fixture');
    for (const name of ['validateConfig', 'preflight', 'pull', 'stop', 'backup', 'snapshot',
      'migrate', 'start', 'health', 'restore', 'select']) {
      driver[name] = function (value) { assert.equal(this, driver); return this.value + value; };
    }
    driver.migrate = () => { throw error; };
    driver.health = async () => { throw error; };
    driver.restore = async () => 11;
    assert.equal(instrumentDriver(driver, value => stages.push(value), value => failures.push(value)), driver);
    assert.equal(driver.preflight(2), 9, 'A synchronous preflight must not become a Promise');
    assert.equal(await driver.restore(), 11);
    assert.throws(() => driver.migrate(), e => e === error);
    await assert.rejects(driver.health(), e => e === error);
    assert.deepEqual(stages, ['driver-preflight', 'driver-restore', 'driver-migrate', 'driver-health']);
    assert.deepEqual(failures, ['driver-migrate', 'driver-health']);
  });
  await test('registry readiness requires a real bounded Docker registry response', async () => {
    let ready = false;
    let requests = 0;
    const server = require('node:http').createServer((req, res) => {
      requests++;
      res.setHeader('Docker-Distribution-Api-Version', 'registry/2.0');
      res.writeHead(ready ? 200 : 503);
      res.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/v2/`;
    try {
      await assert.rejects(waitRegistry(url, 50), /readiness deadline exceeded/);
      assert.ok(requests > 0, 'Readiness must actually contact the registry');
      ready = true;
      await waitRegistry(url, 2000);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    await assert.rejects(waitRegistry(url, 50), /readiness deadline exceeded/);
  });
  await test('real PostgreSQL clean schema, replay and transaction rollback preserve instance rows', async () => {
    const { PGlite } = require('@electric-sql/pglite');
    const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
    const db = new PGlite({ extensions: { uuid_ossp } });
    await db.waitReady;
    const adapter = { connect: async () => {}, query: sql => db.exec(sql), end: async () => {} };
    try {
      await migrate(adapter);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_agents')).rows[0].n, 0);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_boards')).rows[0].n, 0);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM blog_posts')).rows[0].n, 0);
      async function deploymentState(runIds, unknownTaskIds = []) {
        const result = await db.query(applicationStateQuery(runIds, unknownTaskIds));
        return JSON.parse(Object.values(result.rows[0])[0]);
      }
      assert.deepEqual(await deploymentState([]), {
        activeAppTasks: 0, activeNativeTasks: 0, correlatedNativeTasks: 0,
        uncorrelatedNativeTasks: 0, activeBoardActions: 0, resolvingApprovals: 0,
        inconsistentRunningRuns: 0, activeRunsWithInactiveTasks: 0, idleUnknownTasks: [],
      });
      const nativeRunId = 'c0d95ef2-bf8f-4630-9f2d-2fb90b61bb9e';
      const nativeTask = (await db.query(`INSERT INTO frost_agent_tasks
        (owner,title,objective,status,runtime_id,agent_id,correlation_id,sensitivity,repository_context)
        VALUES ('fixture','redacted','not returned','running','openclaw','main','fixture-turn','private',
          $1::jsonb) RETURNING id`, [JSON.stringify({ nativeAgent: {
        origin: 'openclaw-native-v1', runId: nativeRunId, sessionKey: 'must-not-be-selected',
      } })])).rows[0];
      await db.query("INSERT INTO frost_agent_runs(task_id,runtime_id,status) VALUES($1,'openclaw','running')",
        [nativeTask.id]);
      await db.query(`INSERT INTO frost_agent_approvals(task_id,action_type,safe_summary,status)
        VALUES($1,'external','redacted','resolving')`, [nativeTask.id]);
      const correlated = await deploymentState([nativeRunId]);
      assert.equal(correlated.activeNativeTasks, 1);
      assert.equal(correlated.correlatedNativeTasks, 1);
      assert.equal(correlated.resolvingApprovals, 1);
      await db.query("UPDATE frost_agent_tasks SET updated_at=NOW() - INTERVAL '16 minutes' WHERE id=$1",
        [nativeTask.id]);
      const idleTask = await deploymentState([], [nativeTask.id]);
      assert.equal(idleTask.activeNativeTasks, 0);
      assert.equal(idleTask.idleUnknownTasks.length, 1);
      assert.equal(idleTask.idleUnknownTasks[0].id, nativeTask.id);
      assert(idleTask.idleUnknownTasks[0].ageSeconds >= 960);
      assert.equal((await deploymentState([nativeRunId], [nativeTask.id])).idleUnknownTasks.length, 0,
        'A linked live run cannot be treated as idle');
      await db.query(`INSERT INTO frost_agent_events(task_id,event_type,safe_summary)
        VALUES ($1,'task.progress','redacted')`, [nativeTask.id]);
      assert.equal((await deploymentState([], [nativeTask.id])).idleUnknownTasks.length, 0,
        'Recent event activity blocks an otherwise old task');
      await db.query("UPDATE frost_agent_runs SET status='completed',completed_at=NOW() WHERE task_id=$1",
        [nativeTask.id]);
      assert.equal((await deploymentState([nativeRunId])).uncorrelatedNativeTasks, 1);
      await db.query("UPDATE frost_agent_runs SET status='running',completed_at=NULL WHERE task_id=$1",
        [nativeTask.id]);
      await db.query("UPDATE frost_agent_tasks SET status='completed' WHERE id=$1", [nativeTask.id]);
      const inconsistent = await deploymentState([nativeRunId]);
      assert.equal(inconsistent.inconsistentRunningRuns, 1);
      assert.equal(inconsistent.activeRunsWithInactiveTasks, 1);
      const historicalOnly = await deploymentState([]);
      assert.equal(historicalOnly.inconsistentRunningRuns, 1);
      assert.equal(historicalOnly.activeRunsWithInactiveTasks, 0);
      await db.query("INSERT INTO admin_users(username,password_hash) VALUES ('instance-admin','test-only')");
      const dalModule = { exports: {} };
      const dalPath = require.resolve('../migrate/dal');
      const dalRequire = require('node:module').createRequire(dalPath);
      vm.runInNewContext(fs.readFileSync(dalPath, 'utf8'), {
        module: dalModule, process, console, Buffer,
        require: name => name === 'pg' ? { Pool: class {
          on() {}
          query(sql, values) { return db.query(sql, values); }
        } } : dalRequire(name),
      });
      await db.query('UPDATE admin_users SET allowed_emails=$1::jsonb WHERE username=$2',
        [JSON.stringify([{ email: ' Linked@Example.test ' }]), 'instance-admin']);
      await db.query("INSERT INTO admin_users(username,password_hash,role,allowed_emails) VALUES ($1,$2,$3,$4::jsonb)",
        ['reader', 'test-only', 'reader', JSON.stringify([{ email: 'reader@example.test' }])]);
      assert.equal(await dalModule.exports.users.isAdminAllowedEmail('linked@example.test'), true);
      assert.equal(await dalModule.exports.users.isAdminAllowedEmail('reader@example.test'), false);
      assert.equal(await dalModule.exports.users.isAdminAllowedEmail("x' OR true --"), false);
      await db.query("UPDATE admin_users SET role='reader' WHERE username='instance-admin'");
      assert.equal(await dalModule.exports.users.isAdminAllowedEmail('linked@example.test'), false);
      await db.query("UPDATE admin_users SET role='admin',allowed_emails='[]' WHERE username='instance-admin'");
      assert.equal(await dalModule.exports.users.isAdminAllowedEmail('linked@example.test'), false);
      await migrate(adapter);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_users WHERE username='instance-admin'")).rows[0].n, 1);
      let calls = 0;
      await assert.rejects(migrate({
        ...adapter,
        query: async sql => {
          calls++;
          if (calls === 5) throw new Error('planted migration failure');
          return db.exec(sql);
        },
      }), /planted migration failure/);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_users WHERE username='instance-admin'")).rows[0].n, 1);

      const env = { SESSION_SECRET: crypto.randomBytes(32).toString('hex'), NODE_ENV: 'production' };
      const cryptoModule = { exports: {} };
      vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'social', 'crypto.js'), 'utf8'),
        { module: cryptoModule, require, process: { env }, console, Buffer });
      let output;
      const context = {
        require: name => {
          if (name === '/app/social/crypto') return cryptoModule.exports;
          if (name === 'pg') return { Pool: class {
            async query(sql, values) {
              const result = await db.query(sql, values);
              return { ...result, rowCount: result.affectedRows };
            }
            async end() {}
          } };
          return require(name);
        },
        process: { env, stdout: { write: text => { output = text; } } },
      };
      async function probe(seed = false) {
        output = '';
        await vm.runInNewContext(`(${settingsProbe.toString()})(${seed})`, context);
        return output;
      }
      await db.exec('DROP TABLE IF EXISTS instance_settings');
      await assert.rejects(probe(), /instance_settings/,
        'Missing PG settings cannot be mistaken for a successful persistence check');
      await db.exec(`CREATE TABLE instance_settings (
        scope TEXT, setting_key TEXT, value JSONB, updated_at TIMESTAMPTZ DEFAULT now(),
        updated_by TEXT, PRIMARY KEY(scope,setting_key));
        INSERT INTO instance_settings(scope,setting_key,value) VALUES
        ('system','settings','{}'),('system','design','{}'),('system','music','{}'),
        ('system','identity','{"systemName":"Athena","assistantName":"Frost","userDisplayName":""}');`);
      const digest = await probe(true);
      assert.match(digest, /^[a-f0-9]{64}$/);
      assert.equal(await probe(), digest);
      await migrate(adapter);
      assert.equal(await probe(), digest);
      const saved = (await db.query('SELECT scope,setting_key,value FROM instance_settings')).rows;
      await db.query(`UPDATE instance_settings SET value=value || '{"systemName":"changed"}'::jsonb
        WHERE scope='system' AND setting_key='identity'`);
      assert.notEqual(await probe(), digest, 'A real PG row mutation must change the probe result');
      await vm.runInNewContext(`(${failingMigration.toString()})()`, context);
      await assert.rejects(probe(), /did not survive/,
        'The real failing-migration fixture must destroy the settings canary before rollback');
      for (const row of saved) {
        await db.query('UPDATE instance_settings SET value=$1::jsonb WHERE scope=$2 AND setting_key=$3',
          [JSON.stringify(row.value), row.scope, row.setting_key]);
      }
      assert.equal(await probe(), digest);
    } finally { await db.close(); }
  });
  console.log(`passed ${checks} groups; failed 0`);
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => fs.rmSync(temp, { recursive: true, force: true }));
