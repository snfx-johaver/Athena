'use strict';

const assert = require('node:assert/strict');
const { replacementReview, imageOverride, onlyImageChanged, seal } = require('../scripts/native-maintenance-operator.cjs');
const { transaction } = require('../scripts/deploy-native-maintenance.cjs');

const oldId = '1'.repeat(64), newId = '2'.repeat(64), otherId = '3'.repeat(64);
const base = `sha256:${'4'.repeat(64)}`, target = `sha256:${'5'.repeat(64)}`;
let checks = 0;
async function test(name, action) {
  await action(); checks++; console.log(`PASS ${name}`);
}
async function main() {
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
