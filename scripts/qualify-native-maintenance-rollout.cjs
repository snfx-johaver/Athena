'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { control, onlyImageChanged, nativeInvariant: sealNativeInvariant, waitNativeHealthy } = require('./native-maintenance-operator.cjs');
const { assertOwnerIdle } = require('../integrations/openclaw/guidance-sync.cjs');
const { pin, cas, backupImage } = require('./deploy-native-maintenance.cjs');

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
  function run(program, args) {
    try { return execFileSync(program, args, { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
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
    let latest = initial;
    assert.equal(initial.value, 'off');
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
      latest = current;
      assert.equal(current.rawHash, initial.rawHash);
      assert.equal(current.invariant, initial.invariant);
      assert.equal(current.cronDefinitions, initial.cronDefinitions);
      console.log(`PASS isolated native-only recreation to ${image}; state, tool denial and private topology unchanged`);
    }
    await client.request('prepare');
    await client.request('lease-status');
    const changed = await client.request('patch', latest);
    assert.equal(changed.value, 'auto');
    await client.request('reverse');
    await client.request('resume');
    const final = await client.request('readback');
    assert.equal(final.value, 'off');
    assert.equal(final.invariant, initial.invariant);
    await client.request('close');
    console.log('PASS trusted-file native operator CAS/readback/exact reverse and resume after image-only rollback/reapply');
    console.log(JSON.stringify({ result: 'qualified-offline', inferenceRuns: 0, liveMounts: false,
      network: 'none', state: 'synthetic-only', forcedKills: 0 }));
    qualified = true;
  } finally {
    client?.detach();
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
main().catch(error => { console.error(error.message); process.exitCode = 1; });
