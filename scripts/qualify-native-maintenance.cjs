'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomBytes, createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

async function main() {
  if (process.env.NATIVE_MAINTENANCE_DISPOSABLE !== '1' || process.argv.length !== 3) {
    throw new Error('Requires an explicitly disposable, network-isolated native image and runtime root');
  }
  const root = path.resolve(process.argv[2]);
  process.umask(0o077);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, '2026.10.6');
  assert(!fs.readFileSync(path.join(root, 'dist/snfx-maintenance-config.mjs')).includes(13),
    'Installed helper bytes must be canonical LF on Windows and Linux builds');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'native-maintenance-qualification-'));
  const state = path.join(temp, 'state');
  const configPath = path.join(state, 'openclaw.json');
  const home = path.join(temp, 'home');
  const workspace = path.join(temp, 'workspace');
  const token = randomBytes(32).toString('hex');
  const clients = [];
  let gateway;
  let logs = '';
  for (const dir of [state, home, workspace]) fs.mkdirSync(dir, { mode: 0o700 });
  fs.writeFileSync(path.join(workspace, 'synthetic.txt'), 'synthetic disposable qualification only\n', { mode: 0o600 });
  const config = {
    gateway: { mode: 'local', bind: 'loopback', port: 19873,
      auth: { mode: 'token', token }, controlUi: { enabled: false } },
    agents: { defaults: { workspace: path.join(temp, 'workspace'), skipBootstrap: true } },
    tools: { deny: ['*'] },
    plugins: { enabled: false },
    cron: { enabled: false },
    skills: { workshop: { autonomous: { mode: 'off' } } },
  };
  fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  const env = {
    PATH: process.env.PATH, HOME: home, TMPDIR: temp,
    OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: configPath,
    NATIVE_MAINTENANCE_DISPOSABLE: '1', NO_COLOR: '1',
  };
  const load = name => import(pathToFileURL(path.join(root, 'dist', name)).href);
  try {
    const cli = args => {
      const result = spawnSync(process.execPath, [path.join(root, 'openclaw.mjs'), ...args], {
        env, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return JSON.parse(result.stdout);
    };
    cli(['config', 'validate', '--json']);
    const backupPath = path.join(temp, 'config-backup.tar.gz');
    const backup = cli(['backup', 'create', '--only-config', '--verify', '--json', '--output', backupPath]);
    assert.equal(backup.verified, true);
    assert.equal(fs.statSync(backupPath).mode & 0o077, 0);
    const verification = cli(['backup', 'verify', backupPath, '--json']);
    assert.ok(verification);
    const restoredPath = path.join(temp, 'restore');
    const restored = cli(['backup', 'restore', backupPath, '--target', restoredPath, '--json']);
    assert.ok(restored);
    assert.equal(fs.statSync(restoredPath).mode & 0o077, 0);
    const recovered = [];
    function findConfigs(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) findConfigs(full);
        else if (entry.name === 'openclaw.json') recovered.push(full);
      }
    }
    findConfigs(restoredPath);
    assert.equal(recovered.length, 1);
    assert.deepEqual(fs.readFileSync(recovered[0]), fs.readFileSync(configPath));
    console.log('PASS actual native private config archive -> verification -> fresh staging restore -> byte-exact recovery');

    // These owner controls run against installed code, not a model or a second Gateway.
    process.env.OPENCLAW_STATE_DIR = path.join(temp, 'control-state');
    fs.mkdirSync(process.env.OPENCLAW_STATE_DIR, { mode: 0o700 });
    process.env.OPENCLAW_CONFIG_PATH = path.join(process.env.OPENCLAW_STATE_DIR, 'openclaw.json');
    fs.copyFileSync(configPath, process.env.OPENCLAW_CONFIG_PATH);
    process.env.HOME = home;
    const io = await load('io.runtime-U68pYEhG.mjs');
    const { r: replaceConfigFile } = await load('mutate-CTJaBdPs.mjs');
    const writeBase = await io.c();
    const change = structuredClone(writeBase.sourceConfig);
    change.skills.workshop.autonomous.mode = 'auto';
    const competingWrites = await Promise.allSettled([
      replaceConfigFile({ sourceConfig: change, baseHash: writeBase.hash }),
      replaceConfigFile({ sourceConfig: change, baseHash: writeBase.hash }),
    ]);
    assert.equal(competingWrites.filter(result => result.status === 'fulfilled').length, 1);
    const rejectedWrite = competingWrites.find(result => result.status === 'rejected');
    assert.equal(rejectedWrite.reason.name, 'ConfigMutationConflictError');
    const committed = await io.c();
    assert.equal(committed.sourceConfig.skills.workshop.autonomous.mode, 'auto');
    await assert.rejects(replaceConfigFile({ sourceConfig: writeBase.sourceConfig, baseHash: writeBase.hash }));
    await replaceConfigFile({ sourceConfig: writeBase.sourceConfig, baseHash: committed.hash });
    assert.equal((await io.c()).sourceConfig.skills.workshop.autonomous.mode, 'off');
    console.log('PASS installed native file lock serializes competing CAS writes; stale reverse fails and exact reverse succeeds');
    const coordinator = await load('gateway-suspend-coordinator-T1XVdZkG.mjs');
    const admission = await load('gateway-work-admission-BI6ttcDD.mjs');
    assert.throws(() => admission.createGatewaySuspendConfigRootWorkAdmission({}));
    const owner = {};
    const inspect = { getRootRequests: () => 0, getRootRequestHolders: () => [] };
    const preparation = { requestId: 'installed-control', client: owner,
      pauseScheduling() {}, resumeScheduling() {}, inspect };
    const busyResult = coordinator.s({ ...preparation, inspect: { ...inspect, getChatRuns: () => 1 } });
    assert.equal(busyResult.status, 'busy');
    assert.equal(admission.d(), 'accepting');
    let now = Date.now();
    const prepared = coordinator.s({ ...preparation, nowMs: () => now });
    assert.equal(prepared.status, 'ready');
    assert.equal(admission.M('planted-new-work'), null);
    assert.throws(() => coordinator.acquireGatewayConfigMaintenance(prepared.suspensionId, {}));
    const lease = coordinator.acquireGatewayConfigMaintenance(prepared.suspensionId, owner);
    assert.throws(() => coordinator.acquireGatewayConfigMaintenance(prepared.suspensionId, owner));
    assert.equal(coordinator.l(prepared.suspensionId).reason, 'maintenance-busy');
    assert.equal(coordinator.t({ suspensionId: prepared.suspensionId, owner: { isCurrent: () => true } }).ok, false);
    now += 120001;
    assert.throws(() => lease.assertCurrent());
    lease.release();
    assert.equal(coordinator.i(prepared.suspensionId).status, 'running');
    assert.equal(admission.d(), 'accepting');
    const lifecycle = coordinator.s(preparation);
    const reconnected = {};
    assert.equal(coordinator.s({ ...preparation, client: reconnected }).status, 'ready');
    assert.throws(() => coordinator.acquireGatewayConfigMaintenance(lifecycle.suspensionId, owner));
    assert.throws(() => coordinator.acquireGatewayConfigMaintenance(lifecycle.suspensionId, reconnected));
    assert.equal(coordinator.l(lifecycle.suspensionId).ok, true);
    console.log('PASS installed atomic busy/foreign-owner/concurrent/expiry/resume controls; new work is refused while fenced');

    gateway = spawn(process.execPath, [path.join(root, 'openclaw.mjs'), 'gateway', 'run',
      '--allow-unconfigured', '--bind', 'loopback', '--port', '19873'], {
      env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    gateway.stdout.on('data', data => { logs = (logs + data).slice(-100000); });
    gateway.stderr.on('data', data => { logs = (logs + data).slice(-100000); });
    const { t: GatewayClient } = await load('client-CEQLDSRp.mjs');
    async function connect(scopes) {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Disposable Gateway connect timed out')), 45000);
        const client = new GatewayClient({
          url: 'ws://127.0.0.1:19873', token, role: 'operator', scopes,
          clientName: 'cli', clientVersion: 'maintenance-offline-qualification', mode: 'cli',
          deviceIdentity: null,
          onHelloOk: hello => { clearTimeout(timer); resolve({ client, hello }); },
          onConnectError: () => {},
        });
        clients.push(client);
        client.start();
      });
    }
    const { client, hello } = await connect(['operator.admin', 'operator.read', 'operator.write']);
    assert(hello.features.methods.includes('gateway.suspend.config'));
    const { client: foreign } = await connect(['operator.admin', 'operator.read']);
    const { client: reader } = await connect(['operator.read']);
    const call = (connection, method, params) => connection.request(method, params, { timeoutMs: 20000 });
    const request = (connection, suspensionId, rest) => call(connection, 'gateway.suspend.config', {
      suspensionId, path: 'skills.workshop.autonomous.mode', ...rest,
    });
    const before = await call(client, 'config.get', {});
    let held;
    for (let attempt = 0; attempt < 60; attempt++) {
      held = await call(client, 'gateway.suspend.prepare', { requestId: 'offline-workshop-cas' });
      if (held.status === 'ready') break;
      assert.equal(held.status, 'busy', JSON.stringify(held));
      await sleep(500);
    }
    assert.equal(held.status, 'ready', JSON.stringify(held));
    const fullBackupPath = path.join(temp, 'full-backup.tar.gz');
    const fullBackup = cli(['backup', 'create', '--verify', '--json', '--output', fullBackupPath]);
    assert.equal(fullBackup.verified, true);
    assert.equal(fs.statSync(fullBackupPath).mode & 0o077, 0);
    cli(['backup', 'verify', fullBackupPath, '--json']);
    const fullRestorePath = path.join(temp, 'full-restore');
    cli(['backup', 'restore', fullBackupPath, '--target', fullRestorePath, '--json']);
    const restoredFiles = [];
    function findRestored(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) findRestored(file);
        else if (entry.isFile()) restoredFiles.push(file);
      }
    }
    findRestored(fullRestorePath);
    const restoredConfig = restoredFiles.filter(file => path.basename(file) === 'openclaw.json');
    assert.equal(restoredConfig.length, 1);
    assert.deepEqual(fs.readFileSync(restoredConfig[0]), fs.readFileSync(configPath));
    const restoredWorkspace = restoredFiles.filter(file => path.basename(file) === 'synthetic.txt');
    assert.equal(restoredWorkspace.length, 1);
    assert.deepEqual(fs.readFileSync(restoredWorkspace[0]), fs.readFileSync(path.join(workspace, 'synthetic.txt')));
    const databases = restoredFiles.filter(file => /\.(?:sqlite3?|db)$/.test(file));
    assert(databases.length > 0, 'Full backup must exercise an actual native SQLite state database');
    const { DatabaseSync } = require('node:sqlite');
    for (const file of databases) {
      const database = new DatabaseSync(file, { readOnly: true });
      try { assert.deepEqual(database.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check), ['ok']); }
      finally { database.close(); }
    }
    assert.equal((await call(client, 'gateway.suspend.status', { suspensionId: held.suspensionId })).status, 'ready');
    console.log('PASS full native backup while fenced; separate verification, private staging restore, workspace/config recovery and SQLite integrity');
    const fenced = error => error.gatewayCode === 'UNAVAILABLE' && error.message.includes('suspension');
    await assert.rejects(call(client, 'config.get', {}), fenced);
    await assert.rejects(call(client, 'config.patch', { baseHash: before.hash,
      raw: '{"skills":{"workshop":{"autonomous":{"mode":"auto"}}}}' }), fenced);
    await assert.rejects(call(client, 'chat.send', { sessionKey: 'agent:main:synthetic', message: 'not admitted' }), fenced);
    await assert.rejects(request(reader, held.suspensionId, { operation: 'read' }),
      error => error.gatewayCode === 'FORBIDDEN' && error.message.includes('operator.admin'));
    await assert.rejects(request(foreign, held.suspensionId, { operation: 'read' }));
    await assert.rejects(request(client, 'wrong-lease', { operation: 'read' }));
    const read = await request(client, held.suspensionId, { operation: 'read' });
    assert.equal(read.value, 'off');
    await assert.rejects(request(client, held.suspensionId, {
      operation: 'patch', baseHash: 'stale-hash', expectedValue: 'off', value: 'auto',
    }));
    const concurrent = await Promise.allSettled([0, 1].map(() => request(client, held.suspensionId, {
      operation: 'patch', baseHash: read.hash, expectedValue: 'off', value: 'auto',
    })));
    assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(concurrent.find(result => result.status === 'rejected').reason.message, /another transaction|expected revision/);
    const result = concurrent.find(result => result.status === 'fulfilled').value;
    assert.equal(result.verified, true);
    assert.equal(result.value, 'auto');
    assert.equal(JSON.parse(fs.readFileSync(configPath)).skills.workshop.autonomous.mode, 'auto');
    await assert.rejects(request(client, held.suspensionId, {
      operation: 'patch', baseHash: read.hash, expectedValue: 'auto', value: 'off',
    }));
    const reverse = await request(client, held.suspensionId, {
      operation: 'patch', baseHash: result.hash, expectedValue: 'auto', value: 'off',
    });
    assert.equal(reverse.verified, true);
    assert.equal(reverse.value, 'off');
    const after = await request(client, held.suspensionId, { operation: 'read' });
    assert.equal(after.hash, reverse.hash);
    const persisted = JSON.parse(fs.readFileSync(configPath));
    assert.equal(persisted.meta.lastTouchedVersion, '2026.10.6');
    assert(Object.keys(persisted.meta).every(key => ['lastTouchedVersion', 'migrations'].includes(key)));
    if (persisted.meta.migrations) {
      assert(Object.entries(persisted.meta.migrations).every(([key, value]) =>
        ['modelPolicyAllowlist', 'utilityModelSeparation'].includes(key) && value === true));
    }
    delete persisted.meta;
    assert.deepEqual(persisted, config);
    await call(client, 'gateway.suspend.resume', { suspensionId: held.suspensionId });
    await assert.rejects(request(client, held.suspensionId, { operation: 'read' }));
    assert.equal((await call(client, 'config.get', {})).config.skills.workshop.autonomous.mode, 'off');
    console.log('PASS actual authenticated Gateway: scope and connection checks, ordinary work denied, CAS/readback/conditional reverse, resume');
    console.log(JSON.stringify({
      runtime: 'OpenClaw 2026.10.6', network: 'container network none; only loopback fixture Gateway',
      inferenceRuns: 0, realCredentials: false, liveStateMounted: false,
      backupSha256: createHash('sha256').update(fs.readFileSync(backupPath)).digest('hex'),
      result: 'qualified-offline',
    }));
  } catch (error) {
    console.error(logs);
    throw error;
  } finally {
    for (const client of clients) client.stop();
    if (gateway && gateway.exitCode === null) {
      gateway.kill('SIGTERM');
      for (let i = 0; i < 100 && gateway.exitCode === null; i++) await sleep(100);
      if (gateway.exitCode === null) gateway.kill('SIGKILL');
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
