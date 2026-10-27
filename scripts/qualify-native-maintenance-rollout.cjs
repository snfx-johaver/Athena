'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { control, onlyImageChanged, seal, nativeInvariant: sealNativeInvariant, waitNativeHealthy } = require('./native-maintenance-operator.cjs');
const { assertOwnerIdle } = require('../integrations/openclaw/guidance-sync.cjs');
const { pin, cas, backupImage, backup, backupExecution } = require('./deploy-native-maintenance.cjs');
const { recover } = require('./recover-native-maintenance.cjs');

async function main() {
  assert.equal(process.env.NATIVE_MAINTENANCE_DISPOSABLE, '1');
  assert(process.platform === 'linux' && process.getuid() === 0);
  const [baseImage, targetImage] = process.argv.slice(2);
  assert(/^sha256:[a-f0-9]{64}$/.test(baseImage) && /^sha256:[a-f0-9]{64}$/.test(targetImage) && baseImage !== targetImage);
  process.umask(0o077);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-maintenance-rehearsal-'));
  const project = `maintenance-qualification-${randomUUID()}`;
  const state = path.join(directory, 'synthetic-state');
  fs.mkdirSync(state, { mode: 0o700 });
  const passwordFile = '/home/node/.openclaw/qualification-password.txt';
  const password = randomBytes(32).toString('hex');
  const configuration = {
    gateway: { mode: 'local', bind: 'loopback', port: 19875, auth: { mode: 'password', password },
      controlUi: { enabled: false } },
    agents: { defaults: { workspace: '/home/node/.openclaw/workspace', skipBootstrap: true } },
    plugins: { enabled: false }, cron: { enabled: false }, tools: { deny: ['*'] },
    skills: { workshop: { autonomous: { mode: 'off' } } },
  };
  fs.writeFileSync(path.join(state, 'openclaw.json'), JSON.stringify(configuration), { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'qualification-password.txt'), password, { mode: 0o600 });
  for (const file of [state, path.join(state, 'openclaw.json'), path.join(state, 'qualification-password.txt')]) fs.chownSync(file, 1000, 1000);
  const composeFile = path.join(directory, 'compose.private.json');
  const compose = { services: { native: {
    image: baseImage, user: 'node',
    command: ['node', 'openclaw.mjs', 'gateway', '--bind', 'loopback', '--port', '19875',
      '--auth', 'password', '--password-file', passwordFile],
    network_mode: 'none', read_only: true,
    tmpfs: ['/tmp:rw,nosuid,nodev,mode=1777', '/home/node/.cache:rw,nosuid,nodev,uid=1000,gid=1000,mode=0700'],
    volumes: [`${state}:/home/node/.openclaw`], environment: { NATIVE_MAINTENANCE_DISPOSABLE: '1' },
    labels: { 'snfx.maintenance.qualification': project }, mem_limit: '2g', cpus: 1, pids_limit: 256,
  } } };
  function run(program, args, timeout = 120000) {
    try { return execFileSync(program, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
    catch { throw new Error(`Disposable ${program} operation failed`); }
  }
  const dockerCompose = (...args) => run('docker', ['compose', '--project-name', project, '-f', composeFile, ...args]);
  const inspect = id => JSON.parse(run('docker', ['inspect', id]))[0];
  let client, qualified = false;
  try {
    const ownerFile = path.join(directory, 'owner-cas.private.json');
    fs.writeFileSync(ownerFile, '{"synthetic":"before"}\n', { mode: 0o600 });
    const beforePin = pin(ownerFile);
    const afterPin = cas(ownerFile, beforePin, Buffer.from('{"synthetic":"after"}\n'));
    assert.equal(fs.readFileSync(ownerFile, 'utf8'), '{"synthetic":"after"}\n');
    assert.throws(() => cas(ownerFile, beforePin, Buffer.from('must not publish')));
    cas(ownerFile, afterPin, Buffer.from('{"synthetic":"before"}\n'));
    assert.equal(pin(ownerFile).sha256, beforePin.sha256);
    console.log('PASS actual private owner-file expected-hash publication, stale rejection and conditional reverse');
    const imageArchive = path.join(directory, 'previous-image.tar');
    const imageReceipt = backupImage(baseImage, imageArchive);
    assert.equal(imageReceipt.image, baseImage);
    run('docker', ['load', '--input', imageArchive]);
    assert.equal(run('docker', ['image', 'inspect', '--format', '{{.Id}}', baseImage]), baseImage);
    console.log('PASS private pinned native image archive, config digest/list validation and Docker load recovery');
    fs.writeFileSync(composeFile, JSON.stringify(compose), { mode: 0o600 });
    dockerCompose('up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', 'native');
    let id = dockerCompose('ps', '--all', '-q', 'native');
    assert(inspect(id).HostConfig.NetworkMode === 'none' && inspect(id).State.Running === false);
    run('docker', ['start', id]);
    await waitNativeHealthy(inspect, id);
    client = control(id, passwordFile, assertOwnerIdle);
    console.log('START synthetic pinned-base native owner inventory');
    await client.ready;
    await sleep(2000);
    const initial = await client.request('inventory');
    const originalId = id;
    assert.equal(initial.value, 'off');
    const retained = path.join(state, 'root-retained-synthetic');
    const captured = path.join(state, 'root-capture-synthetic');
    for (const dir of [retained, captured]) fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(retained, 'retained.txt'), 'synthetic retained bytes\n', { mode: 0o600 });
    fs.writeFileSync(path.join(retained, 'openclaw.json'), '{"historical":"not-current"}\n', { mode: 0o600 });
    fs.writeFileSync(path.join(captured, '.openclaw-private-update-capture'),
      'openclaw-private-update-capture-v1\n', { mode: 0o600 });
    fs.writeFileSync(path.join(captured, 'excluded.txt'), 'synthetic excluded bytes\n', { mode: 0o600 });
    const denied = spawnSync('docker', ['exec', id, 'openclaw', 'backup', 'create',
      '--verify', '--json', '--output', '/tmp/node-backup.tar.gz'], { encoding: 'utf8', timeout: 120000 });
    assert.notEqual(denied.status, 0);
    assert((denied.stdout || '').includes('Private update capture marker is unreadable'));
    await client.request('prepare');
    const receipts = await backup({ nativeId: id, directory }, {
      atomicJson: (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 }),
    }, client, initial);
    assert.deepEqual(receipts.map(receipt => receipt.kind), ['full', 'config']);
    assert(receipts.every(receipt => receipt.verified && receipt.stagingRestored && pin(receipt.file).sha256 === receipt.sha256));
    const temporary = JSON.parse(fs.readFileSync(path.join(directory, 'backup.private.json'))).temporary;
    const validate = `const fs=require('fs'),path=require('path'),files=[];
      function walk(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){
        const f=path.join(p,e.name);if(e.isDirectory())walk(f);else files.push(f);}}
      walk(${JSON.stringify(`${temporary}/full-restore`)});
      const retained=files.filter(f=>f.endsWith('/root-retained-synthetic/retained.txt'));
      if(retained.length!==1||fs.readFileSync(retained[0],'utf8')!=='synthetic retained bytes\\n'
        ||files.some(f=>f.endsWith('/root-capture-synthetic/excluded.txt')))throw Error('Private capture boundary failed');`;
    run('docker', [...backupExecution(id, temporary), 'node', '-e', validate]);
    await client.request('resume');
    assert.equal(fs.statSync(retained).uid, 0);
    assert.equal(fs.statSync(retained).mode & 0o777, 0o700);
    console.log('PASS production backup path retains root-private data, excludes native capture markers, verifies fresh restores and preserves permissions');
    const originalLease = await client.request('prepare');
    assert(Number.isFinite(originalLease.expiresAtMs));
    run('sleep', ['125'], 140000);
    const renewedLease = await client.request('lease-status');
    assert(renewedLease.expiresAtMs > originalLease.expiresAtMs + 60000,
      'Separate native controller must renew even while the host event loop is blocked beyond original lease expiry');
    await client.request('resume');
    console.log('PASS same-connection renewal survives 125-second synchronous host block beyond original 120-second expiry');
    const nativeInvariant = info => {
      const { applicationInvariant } = require(process.env.NATIVE_MAINTENANCE_OWNER_DRIVER || './athena-existing-driver.js');
      return sealNativeInvariant(info, applicationInvariant,
        name => JSON.parse(run('docker', ['network', 'inspect', name]))[0].Id);
    };
    const expectedInvariant = nativeInvariant(inspect(id));
    const originalCompose = JSON.parse(dockerCompose('config', '--format', 'json'));
    for (const image of [targetImage, baseImage, targetImage]) {
      await client.request('prepare');
      await client.request('lease-status');
      run('docker', ['stop', '--timeout', '-1', id]);
      client.detach();
      assert.equal(inspect(id).State.Running, false);
      compose.services.native.image = image;
      fs.writeFileSync(composeFile, JSON.stringify(compose), { mode: 0o600 });
      onlyImageChanged(originalCompose, JSON.parse(dockerCompose('config', '--format', 'json')), 'native', image);
      dockerCompose('up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', 'native');
      id = dockerCompose('ps', '--all', '-q', 'native');
      const stopped = inspect(id);
      assert.equal(stopped.State.Running, false);
      assert.equal(stopped.Image, image);
      assert.equal(nativeInvariant(stopped), expectedInvariant, 'Stopped candidate changes private configuration/topology');
      run('docker', ['start', id]);
      assert.equal(nativeInvariant(inspect(id)), expectedInvariant);
      await waitNativeHealthy(inspect, id);
      client = control(id, passwordFile, assertOwnerIdle);
      await client.ready;
      await sleep(2000);
      const current = await client.request('inventory');
      assert.equal(current.rawHash, initial.rawHash);
      assert.equal(current.invariant, initial.invariant);
      assert.equal(current.cronDefinitions, initial.cronDefinitions);
      console.log(`PASS isolated native-only recreation to ${image}; state, tool denial and private topology unchanged`);
    }
    const json = value => JSON.stringify(value, null, 2) + '\n';
    fs.writeFileSync(composeFile, json(compose));
    const originalOverride = JSON.parse(json(compose));
    originalOverride.services.native.image = baseImage;
    const host = { existing: { preservedContainers: [originalId], preservedStartedAt: { [originalId]: 'synthetic-original' },
      nativeGate: { containerId: originalId, pid: initial.pid } } };
    const runtime = { reviewHash: seal(host.existing), appContainerId: id };
    const hostFile = path.join(directory, 'host.json'), runtimeFile = path.join(directory, 'existing-runtime.json');
    fs.writeFileSync(hostFile, json(host), { mode: 0o600 });
    fs.writeFileSync(runtimeFile, json(runtime), { mode: 0o600 });
    fs.writeFileSync(path.join(directory, 'native-gate-secret.json'),
      json({ reviewHash: runtime.reviewHash, connection: { fixture: 'synthetic-only' } }), { mode: 0o600 });
    for (const [name, value] of [['host', host], ['runtime', runtime], ['override', originalOverride]]) {
      fs.writeFileSync(path.join(directory, `${name}.before.private.json`), json(value), { mode: 0o600 });
    }
    fs.mkdirSync(path.join(directory, 'recovery'), { mode: 0o700 });
    fs.mkdirSync(path.join(directory, 'scripts'), { mode: 0o700 });
    fs.mkdirSync(path.join(directory, 'lib'), { mode: 0o700 });
    const ownerDriver = process.env.NATIVE_MAINTENANCE_OWNER_DRIVER;
    assert(ownerDriver);
    const updater = path.join(directory, 'scripts/athena-host.js');
    fs.writeFileSync(updater, `const assert=require('assert/strict');
      assert.equal(process.env.NATIVE_MAINTENANCE_DISPOSABLE,'1');
      exports.createHostDriver=host=>({validateConfig(){assert.equal(host.existing.nativeGate.containerId,${JSON.stringify(id)});},
        async health(version){assert(typeof version==='string'&&version.length>0);}});`);
    fs.writeFileSync(path.join(directory, 'scripts/athena-existing-driver.js'),
      `module.exports=require(${JSON.stringify(ownerDriver)});`);
    fs.writeFileSync(path.join(directory, 'lib/updateSpool.js'),
      `module.exports=require(${JSON.stringify(path.join(path.dirname(ownerDriver), '../lib/updateSpool.js'))});`);
    const { FILES } = require('../integrations/openclaw/maintenance-config.cjs');
    const names = [...Object.keys(FILES), 'snfx-maintenance-config.mjs'];
    const targetModules = JSON.parse(run('docker', ['exec', id, 'node', '-e',
      `const fs=require('fs'),crypto=require('crypto');console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}
        .map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync('/app/dist/'+n)).digest('hex')]))));`]));
    const planFile = path.join(directory, 'plan.private.json'), recoveryId = randomUUID();
    const { createHash } = require('node:crypto');
    const sha = value => createHash('sha256').update(value).digest('hex');
    const plan = { id: recoveryId, root: directory, directory, updater, baseImage, targetImage, appImage: targetImage,
      nativeId: originalId, hostFile, runtimeFile, overrideFile: composeFile, service: 'native', project,
      projectDirectory: directory, composeFiles: [composeFile], passwordFile, nativeInvariant: expectedInvariant,
      targetModules, sourcePins: {}, preserved: [], composeHash: seal(originalCompose),
      before: { [hostFile]: pin(hostFile), [runtimeFile]: pin(runtimeFile),
        [composeFile]: { ...pin(composeFile), sha256: sha(json(originalOverride)) } } };
    fs.writeFileSync(planFile, json(plan), { mode: 0o600 });
    const planHash = pin(planFile).sha256;
    const imageFile = path.join(directory, 'previous-native-image.tar');
    fs.linkSync(imageArchive, imageFile);
    const intentFile = path.join(directory, 'recovery/native-maintenance.json');
    fs.writeFileSync(intentFile, json({ id: recoveryId, phase: 'candidate-created', planFile, planHash,
      candidateId: id, before: initial, backups: receipts, imageBackup: { ...imageReceipt, file: imageFile } }), { mode: 0o600 });
    fs.writeFileSync(path.join(directory, 'recovery/host.lock'),
      json({ id: recoveryId, kind: 'native-maintenance', planFile }), { mode: 0o600 });
    await assert.rejects(recover(planFile, planHash, '0'.repeat(64)), /intent changed after review/);
    const recovered = await recover(planFile, planHash, pin(intentFile).sha256);
    assert.equal(recovered.recoveredWithoutRestart, true);
    assert.equal(recovered.workshop, 'auto');
    assert(!fs.existsSync(intentFile) && !fs.existsSync(path.join(directory, 'recovery/host.lock')));
    const published = JSON.parse(fs.readFileSync(path.join(directory, 'cutover.private.json'))).after;
    assert.equal(JSON.parse(fs.readFileSync(hostFile)).existing.nativeGate.containerId, id);
    await client.request('prepare');
    await client.request('reverse', published);
    await client.request('resume');
    const final = await client.request('readback');
    assert.equal(final.value, 'off');
    assert.equal(final.invariant, initial.invariant);
    await client.request('close');
    console.log('PASS hash-reviewed candidate recovery, real native CAS/readback/resume, owner adoption and exact reverse without restart; synthetic app-health stub only');
    console.log(JSON.stringify({ result: 'qualified-offline', inferenceRuns: 0, liveMounts: false,
      network: 'none', state: 'synthetic-only', forcedKills: 0 }));
    qualified = true;
  } finally {
    client?.detach();
    if (!qualified) {
      for (const file of fs.readdirSync(directory).filter(file => file.endsWith('-failure.private.json'))) {
        console.error(fs.readFileSync(path.join(directory, file), 'utf8'));
      }
    }
    const ids = run('docker', ['ps', '-aq', '--filter', `label=snfx.maintenance.qualification=${project}`]).split('\n').filter(Boolean);
    for (const id of ids) {
      const info = inspect(id);
      assert.equal(info.Config.Labels['snfx.maintenance.qualification'], project);
      if (!qualified) {
        console.error(JSON.stringify({ fixtureState: info.State }));
        const logs = spawnSync('docker', ['logs', '--tail', '30', info.Id], { encoding: 'utf8', timeout: 10000 });
        assert.equal(logs.status, 0);
        console.error((logs.stdout || '') + (logs.stderr || ''));
      }
      if (info.State.Running) run('docker', ['stop', '--timeout', '-1', info.Id]);
      run('docker', ['rm', info.Id]);
    }
    assert(fs.realpathSync(directory) === directory && directory.startsWith(path.join(os.tmpdir(), 'native-maintenance-rehearsal-')));
    fs.rmSync(directory, { recursive: true });
  }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
