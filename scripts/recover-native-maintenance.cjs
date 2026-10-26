'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { run, pin, cas, environment } = require('./deploy-native-maintenance.cjs');
const { read, seal, replacementReview, imageOverride, waitNativeHealthy } = require('./native-maintenance-operator.cjs');
const bytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const digest = value => createHash('sha256').update(value).digest('hex');

function assertRecoveryState(plan, state, lock, planFile, planHash) {
  assert.equal(state.phase, 'candidate-created', 'Only an unpublished, created candidate can use this recovery');
  assert.equal(state.id, plan.id);
  assert.equal(state.planFile, planFile);
  assert.equal(state.planHash, planHash);
  assert.equal(lock.id, plan.id);
  assert.equal(lock.kind, 'native-maintenance');
  assert.equal(lock.planFile, planFile);
  assert(!state.after && !state.candidateBefore && state.before?.value === 'off');
  assert(/^[a-f0-9]{64}$/.test(state.candidateId) && state.candidateId !== plan.nativeId);
}

async function recover(planFile, planHash, intentHash) {
  assert.equal(pin(planFile).sha256, planHash);
  const plan = read(planFile), env = environment(plan);
  const intentFile = path.join(plan.root, 'recovery/native-maintenance.json');
  const lockFile = path.join(plan.root, 'recovery/host.lock');
  assert.equal(pin(intentFile).sha256, intentHash, 'Recovery intent changed after review');
  const state = read(intentFile);
  assertRecoveryState(plan, state, read(lockFile), planFile, planHash);
  for (const [file, expected] of Object.entries({ ...plan.sourcePins, ...plan.before })) {
    if (file !== plan.overrideFile) assert.deepEqual(pin(file), expected, 'Reviewed source/owner changed');
  }
  const original = {};
  for (const [name, file] of [['host', plan.hostFile], ['runtime', plan.runtimeFile], ['override', plan.overrideFile]]) {
    const content = fs.readFileSync(path.join(plan.directory, `${name}.before.private.json`));
    assert.equal(digest(content), plan.before[file].sha256);
    original[name] = JSON.parse(content);
  }
  const override = imageOverride(original.override, plan.service, original.override.services[plan.service].image, plan.targetImage);
  assert.deepEqual(pin(plan.overrideFile), { ...plan.before[plan.overrideFile], sha256: digest(bytes(override)) });
  const normalized = JSON.parse(env.compose('config', '--format', 'json'));
  assert.equal(normalized.services[plan.service].image, plan.targetImage);
  normalized.services[plan.service].image = original.override.services[plan.service].image;
  assert.equal(seal(normalized), plan.composeHash);
  assert.equal(state.imageBackup?.image, plan.baseImage);
  assert.equal(state.imageBackup.file, path.join(plan.directory, 'previous-native-image.tar'));
  assert.equal(pin(state.imageBackup.file).sha256, state.imageBackup.sha256);
  assert(state.imageBackup.configDigestVerified && state.imageBackup.archiveListed);
  assert.deepEqual(state.backups?.map(receipt => receipt.kind), ['full', 'config']);
  for (const receipt of state.backups) {
    assert.equal(receipt.file, path.join(plan.directory, `${receipt.kind}.tar.gz`));
    assert(receipt.verified && receipt.stagingRestored);
    assert.equal(pin(receipt.file).sha256, receipt.sha256);
  }
  env.stableServices();
  assert.equal(env.compose('ps', '--all', '-q', plan.service), state.candidateId);
  await waitNativeHealthy(id => JSON.parse(run('docker', ['inspect', id]))[0], state.candidateId);
  const candidate = env.nativeInvariant(state.candidateId, plan.targetImage, true);
  assert.deepEqual(env.nativeModuleHashes(candidate.Id, Object.keys(plan.targetModules), true), plan.targetModules);
  const cacheFile = path.join(plan.root, 'native-gate-secret.json'), cachePin = pin(cacheFile), cached = read(cacheFile);
  assert.equal(cachePin.mode & 0o077, 0);
  assert.equal(cached.reviewHash, seal(original.host.existing));
  const client = env.connect(candidate.Id);
  let phase = 'reviewed-candidate', leased = false;
  const journal = next => {
    phase = next;
    state.phase = next;
    env.atomicJson(intentFile, state);
  };
  try {
    const current = await client.request('inventory');
    assert.equal(current.imminent, 0);
    for (const key of ['rawHash', 'invariant', 'cronDefinitions', 'value']) assert.equal(current[key], state.before[key], key);
    await client.request('prepare');
    leased = true;
    state.candidateBefore = current;
    journal('candidate-recovery-fenced');
    await client.request('lease-status');
    journal('workshop-publication-pending');
    state.after = await client.request('patch', current);
    assert(state.after.verified && state.after.value === 'auto');
    journal('workshop-published');
    env.stableServices();
    const replacement = replacementReview(original.host, original.runtime, { Id: plan.nativeId }, candidate, current.pid);
    journal('adopting-owner-review');
    cas(plan.hostFile, plan.before[plan.hostFile], bytes(replacement.host));
    cas(plan.runtimeFile, plan.before[plan.runtimeFile], bytes(replacement.runtime));
    cached.reviewHash = seal(replacement.host.existing);
    cas(cacheFile, cachePin, bytes(cached));
    const driver = env.updater.createHostDriver(read(plan.hostFile));
    driver.validateConfig();
    const version = run('docker', ['exec', original.runtime.appContainerId, 'node', '-p', "require('/app/package.json').version"]);
    await driver.health(version);
    await client.request('lease-status');
    await client.request('resume');
    leased = false;
    const actual = await client.request('readback');
    assert.equal(actual.value, 'auto');
    assert(actual.applied && actual.invariant === state.before.invariant && actual.cronDefinitions === state.before.cronDefinitions);
    env.stableServices();
    await client.request('close');
    state.health = { version, image: plan.appImage, ownerReviewVerified: true, nativeApplied: actual.applied,
      workshop: actual.value, invariantVerified: true, cronDefinitionsVerified: true };
    journal('verified');
    env.atomicJson(path.join(plan.directory, 'cutover.private.json'), state);
    assert.equal(read(lockFile).id, plan.id);
    assert.equal(read(intentFile).id, plan.id);
    fs.unlinkSync(lockFile);
    fs.unlinkSync(intentFile);
    return { result: 'verified', directory: plan.directory, nativeImage: plan.targetImage,
      appImage: plan.appImage, workshop: 'auto', recoveredWithoutRestart: true };
  } catch (error) {
    if (phase === 'reviewed-candidate' && leased) await client.request('resume');
    if (phase !== 'reviewed-candidate') journal(`blocked-reviewed-recovery-${phase}`);
    throw error;
  } finally { client.detach(); }
}

if (require.main === module) {
  assert(process.platform === 'linux' && process.getuid() === 0, 'Host root only');
  process.umask(0o077);
  assert.equal(process.argv.length, 5, 'Use <planFile> <planSHA256> <reviewedIntentSHA256>');
  recover(...process.argv.slice(2)).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { assertRecoveryState, recover };
