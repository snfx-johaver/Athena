'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { replacementReview, imageOverride, onlyImageChanged, seal } = require('../scripts/native-maintenance-operator.cjs');
const { run, backupExecution, verifyRestoredBackup, transaction } = require('../scripts/deploy-native-maintenance.cjs');
const { assertRecoveryState } = require('../scripts/recover-native-maintenance.cjs');

const oldId = '1'.repeat(64), newId = '2'.repeat(64), otherId = '3'.repeat(64);
const base = `sha256:${'4'.repeat(64)}`, target = `sha256:${'5'.repeat(64)}`;
let checks = 0;
async function test(name, action) {
  await action(); checks++; console.log(`PASS ${name}`);
}
async function main() {
  await test('candidate recovery rejects stale ownership, previous publication and unrelated phases', () => {
    const plan = { id: 'reviewed', nativeId: oldId }, file = '/private/plan.json', hash = 'reviewed-hash';
    const state = { id: plan.id, phase: 'candidate-created', planFile: file, planHash: hash,
      before: { value: 'off' }, candidateId: newId };
    const lock = { id: plan.id, kind: 'native-maintenance', planFile: file };
    assertRecoveryState(plan, state, lock, file, hash);
    for (const changed of [{ phase: 'workshop-published' }, { id: 'foreign' }, { planHash: 'stale' },
      { after: { value: 'auto' } }, { candidateBefore: {} }, { candidateId: oldId }, { before: { value: 'auto' } }]) {
      assert.throws(() => assertRecoveryState(plan, { ...state, ...changed }, lock, file, hash));
    }
    assert.throws(() => assertRecoveryState(plan, state, { ...lock, id: 'foreign' }, file, hash));
  });
  await test('recovery verifies exact manifest-mapped config, not historical namesakes or arbitrary database files', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-restore-check-'));
    const archiveRoot = 'synthetic-archive', source = '/home/node/.openclaw/openclaw.json';
    const root = path.join(directory, archiveRoot), state = path.join(root, 'state');
    const expected = '{"current":true}\n';
    const hash = require('node:crypto').createHash('sha256').update(expected).digest('hex');
    fs.mkdirSync(path.join(state, 'history'), { recursive: true });
    const config = path.join(state, 'openclaw.json');
    fs.writeFileSync(config, expected);
    fs.writeFileSync(path.join(state, 'history', 'openclaw.json'), expected);
    fs.writeFileSync(path.join(state, 'history', 'not-a-database.db'), 'historical opaque data');
    const manifest = { schemaVersion: 1, archiveRoot, paths: { configPath: source },
      assets: [{ sourcePath: '/home/node/.openclaw', archivePath: `${archiveRoot}/state` }], sqliteSnapshots: [] };
    const save = () => fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest));
    try {
      save();
      verifyRestoredBackup(directory, source, hash, false);
      fs.writeFileSync(config, '{"wrong":true}');
      assert.throws(() => verifyRestoredBackup(directory, source, hash, false), /Exact native config recovery mismatch/);
      fs.writeFileSync(config, expected);
      assert.throws(() => verifyRestoredBackup(directory, source, hash, true), /No recovered native database/);
      manifest.assets[0].archivePath = '../outside';
      save();
      assert.throws(() => verifyRestoredBackup(directory, source, hash, false), /escapes native archive root/);
      manifest.assets[0].archivePath = `${archiveRoot}/state`;
      manifest.assets.push({ ...manifest.assets[0] });
      save();
      assert.throws(() => verifyRestoredBackup(directory, source, hash, false), /no unique native asset mapping/);
    } finally { fs.rmSync(directory, { recursive: true }); }
  });
  await test('backup uses exact native paths and transient root-private environment only', () => {
    const temporary = '/tmp/native-maintenance-backup-synthetic123';
    const args = backupExecution(oldId, temporary);
    assert.deepEqual(args, ['exec', '--user', '0', '--env', 'OPENCLAW_STATE_DIR=/home/node/.openclaw',
      '--env', 'OPENCLAW_CONFIG_PATH=/home/node/.openclaw/openclaw.json', '--env', `HOME=${temporary}`,
      '--env', `TMPDIR=${temporary}`, '--env', `XDG_CACHE_HOME=${temporary}/.cache`, oldId]);
    for (const invalid of ['/home/node/.openclaw', temporary + '/../state', temporary + ';echo']) {
      assert.throws(() => backupExecution(oldId, invalid));
    }
    assert.throws(() => backupExecution('unreviewed-container-name', temporary));
  });
  await test('failed backup command preserves private diagnostics without echoing content or reporting success', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-failure-log-'));
    const file = path.join(directory, 'failure.private.json');
    try {
      assert.throws(() => run(process.execPath, ['-e',
        "process.stderr.write('synthetic-private-diagnostic');process.exit(17)"], 10000, file),
      error => error.message.includes('status=17') && !error.message.includes('synthetic-private-diagnostic'));
      const receipt = JSON.parse(fs.readFileSync(file));
      assert.equal(receipt.status, 17);
      assert.equal(receipt.stderr, 'synthetic-private-diagnostic');
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
    } finally {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      fs.rmdirSync(directory);
    }
  });
  await test('image selection changes exactly one existing service image', () => {
    const before = { services: { native: { image: base, environment: { KEEP: 'unchanged' } }, app: { image: 'unchanged' } } };
    const after = imageOverride(before, 'native', base, target);
    onlyImageChanged(before, after, 'native', target);
    assert.equal(before.services.native.image, base);
    assert.throws(() => imageOverride(before, 'native', target, target));
    assert.throws(() => imageOverride(before, 'native', base, 'unqualified:mutable'));
    after.services.app.image = target;
    assert.throws(() => onlyImageChanged(before, after, 'native', target));
  });
  await test('owner refresh preserves app, database, grants and unrelated services', () => {
    const host = { marker: 'preserve', existing: { preservedContainers: [oldId, otherId],
      preservedStartedAt: { [oldId]: 'before', [otherId]: 'untouched' }, nativeGate: { containerId: oldId, pid: 7 },
      database: { oid: '123' }, files: [{ path: 'unchanged' }], secretReference: 'preserved-not-a-secret' } };
    const runtime = { reviewHash: seal(host.existing), appContainerId: otherId, databaseOid: '123' };
    const updated = replacementReview(host, runtime, { Id: oldId }, { Id: newId, State: { StartedAt: 'after' } }, 9);
    assert.deepEqual(updated.host.existing.preservedContainers, [newId, otherId]);
    assert.equal(updated.host.existing.preservedStartedAt[otherId], 'untouched');
    assert.equal(updated.runtime.appContainerId, otherId);
    assert.equal(updated.runtime.reviewHash, seal(updated.host.existing));
    assert.equal(host.existing.nativeGate.containerId, oldId);
    assert.throws(() => replacementReview(host, { ...runtime, reviewHash: 'stale' }, { Id: oldId }, { Id: newId }, 9));
  });
  await test('stable native review preserves version-independent policy and refuses changed data or security', () => {
    const { independentInvariant } = require('../scripts/athena-existing-driver');
    const after = { Id: newId, Name: '/reviewed-native', Image: target,
      Config: { Env: [], Cmd: ['openclaw', 'gateway'], Labels: {} },
      HostConfig: {}, Mounts: [{ Type: 'bind', Source: '/private/native-state', Destination: '/state', RW: true }],
      NetworkSettings: { Networks: {} }, State: { Running: true } };
    const host = { existing: { schemaVersion: 2, nativeGate: { serviceKey: 'native' },
      independentServices: [{ key: 'native', selector: { name: 'reviewed-native' },
        configurationSha256: seal(independentInvariant(after)) }], database: { systemIdentifier: '123', oid: '456' } } };
    const runtime = { reviewHash: seal(host.existing), appContainerId: otherId, databaseOid: '456' };
    const updated = replacementReview(host, runtime, { Id: oldId }, after, 91);
    assert.deepEqual(updated.host, host);
    assert.deepEqual(updated.runtime, runtime);
    after.HostConfig.Privileged = true;
    assert.throws(() => replacementReview(host, runtime, { Id: oldId }, after, 91), /data\/security/);
    delete after.HostConfig.Privileged;
    after.Mounts[0].Source = '/other-state';
    assert.throws(() => replacementReview(host, runtime, { Id: oldId }, after, 91), /data\/security/);
  });
  const normal = ['gate', 'backup', 'fence', 'select', 'stop', 'replace', 'qualify', 'patch', 'readback',
    'adopt', 'health', 'resume', 'finish'];
  async function exercise(failure) {
    const calls = [];
    const io = Object.fromEntries([...normal, 'reverse', 'rollback', 'restorePointer', 'abort', 'uncertain'].map(name =>
      [name, async reason => {
        calls.push(reason ? `${name}:${reason}` : name);
        if (name === failure) throw new Error(`planted ${name} failure`);
      }]));
    if (failure) await assert.rejects(transaction(io), new RegExp(`planted ${failure} failure`));
    else await transaction(io);
    return calls;
  }
  await test('successful transaction orders backup, fence, stop, qualification, publication and resume', async () => {
    assert.deepEqual(await exercise(), normal);
  });
  for (const stage of ['gate', 'backup', 'fence']) {
    await test(`${stage} failure aborts without selection, interruption or publication`, async () => {
      const calls = await exercise(stage);
      assert.equal(calls.at(-1), 'abort');
      assert(!calls.includes('select') && !calls.includes('stop') && !calls.includes('patch'));
    });
  }
  await test('selection failure attempts only conditional pointer restore before abort', async () => {
    assert.deepEqual((await exercise('select')).slice(-2), ['restorePointer', 'abort']);
  });
  await test('uncertain stop never recreates, resumes, publishes or force-kills', async () => {
    const calls = await exercise('stop');
    assert.equal(calls.at(-1), 'uncertain:stop');
    assert(!calls.includes('rollback') && !calls.includes('resume'));
  });
  for (const stage of ['replace', 'qualify']) {
    await test(`${stage} failure uses image-only rollback without publishing Workshop`, async () => {
      const calls = await exercise(stage);
      assert.equal(calls.at(-1), 'rollback');
      assert(!calls.includes('patch') && !calls.includes('reverse'));
    });
  }
  await test('uncertain publication does not infer a hash, reverse blindly or reopen admission', async () => {
    const calls = await exercise('patch');
    assert.equal(calls.at(-1), 'uncertain:publication');
    assert(!calls.includes('rollback') && !calls.includes('reverse') && !calls.includes('resume'));
  });
  for (const stage of ['readback', 'adopt', 'health']) {
    await test(`${stage} failure conditionally reverses before image rollback`, async () => {
      assert.deepEqual((await exercise(stage)).slice(-2), ['reverse', 'rollback']);
    });
  }
  console.log(`${checks} native maintenance operator checks passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
