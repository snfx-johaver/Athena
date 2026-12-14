'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyGoldenReceipt } = require('../scripts/frost-deploy-gate.cjs');
const { getBuildIdentity, compatibleSourceBuilds, validateCompatibleBuilds } = require('../lib/buildIdentity');
const sample = require('./fixtures/frost-route-records.json')[0];
const fixture = { group: { entityId: 'light.office_joris', memberIds: Array.from({ length: 9 }, (_, i) => 'light.member_' + i) },
  hueEntityId: 'light.member_0', outsideLight: { entityId: 'light.hall', friendlyName: 'Hall',
    provenance: { source: 'live-registry', candidateCount: 1, registryDigest: 'f'.repeat(64) } } };

const sourceRevision = 'a'.repeat(40);
const version = '1.2.3';
const questions = Array.from({ length: 20 }, (_, index) => ({
  id: `question-${index}`, question: sample.transcript, expected: { category: 'general', tools: [] },
}));
const goldenSetBytes = Buffer.from(JSON.stringify({ questions }));
const options = { sourceRevision, version, goldenSetBytes };
const receipt = {
  schemaVersion: 1, source: 'golden-runner', phase: 'integrated', deviceRestored: true,
  build: { version, sourceRevision },
  goldenSetSha256: crypto.createHash('sha256').update(goldenSetBytes).digest('hex'),
  runId: 'fixture-run', sessionId: 'fixture-session',
  startedAt: '2026-12-14T08:59:00.000Z', finishedAt: '2026-12-14T09:10:00.000Z',
  passed: 20, total: 20, recordCount: 20, unintendedDeviceChanges: 0, unintendedLightChanges: 0, fixture,
  turns: questions.map((question, index) => ({
    questionId: question.id, turnId: `turn-${index}`, source: 'telemetry', passed: true,
    answer: `Explanation number ${index}.`,
    record: { ...structuredClone(sample), turnId: `turn-${index}`, sessionId: 'fixture-session' },
  })),
};
assert.equal(verifyGoldenReceipt(receipt, options).passed, 20);
const borderline = structuredClone(receipt);
borderline.passed = 18;
for (const turn of borderline.turns.slice(18)) {
  turn.passed = false;
  turn.record.status = 'failed';
  turn.record.reason = 'No answer';
}
assert.equal(verifyGoldenReceipt(borderline, options).passed, 18);

for (const mutate of [
  value => { value.passed = 17; },
  value => { value.phase = 'baseline'; },
  value => { value.deviceRestored = null; },
  value => { value.unintendedDeviceChanges = null; },
  value => { value.unintendedLightChanges = 1; },
  value => { delete value.fixture; },
  value => { value.fixture.outsideLight.entityId = 'light.member_1'; },
  value => { value.fixture.group.entityId = 'light.other'; },
  value => { value.fixture.hueEntityId = null; },
  value => { value.fixture.outsideLight = null; },
  value => { value.build.sourceRevision = 'b'.repeat(40); },
  value => { value.goldenSetSha256 = '0'.repeat(64); },
  value => { value.turns.pop(); },
  value => { value.turns[1].questionId = value.turns[0].questionId; },
  value => {
    [value.turns[0].questionId, value.turns[1].questionId] = [value.turns[1].questionId, value.turns[0].questionId];
  },
  value => { value.turns[0].record.transcript = 'A different question'; },
  value => { value.turns[0].answer = ''; },
  value => { value.turns[0].source = 'sample'; },
  value => { value.turns[0].record.sessionId = 'another-session'; },
  value => { value.turns[0].record.deviceChanges = 1; },
  value => { value.turns[0].record.foreground = false; },
  value => { value.turns[0].record.persona = 'main'; },
  value => { value.turns[0].record.startedAt = '2026-12-13T09:00:00.000Z'; },
  value => { value.turns[0].record.status = 'mismatch'; value.turns[0].record.reason = 'Wrong path'; },
  value => { value.turns[0].record.finishedAt = null; value.turns[0].record.stage = 'thinking'; },
]) {
  const invalid = structuredClone(receipt);
  mutate(invalid);
  assert.throws(() => verifyGoldenReceipt(invalid, options));
}
assert.throws(() => verifyGoldenReceipt(receipt, { ...options, sourceRevision: '' }));
{
  const noncontrolQuestions = structuredClone(questions);
  noncontrolQuestions[0].expected.deviceScenario = 'noncontrol';
  const bytes = Buffer.from(JSON.stringify({ questions: noncontrolQuestions }));
  const measured = structuredClone(receipt);
  measured.goldenSetSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const lights = { 'light.office_joris': { state: 'on', attributes: {} } };
  measured.turns[0].effect = { before: lights, after: lights };
  measured.turns[0].actuationObservation = { source: 'home-assistant-service-events', scope: 'all-domains',
    complete: true, turnId: measured.turns[0].turnId, events: [] };
  const measuredOptions = { ...options, goldenSetBytes: bytes };
  assert.equal(verifyGoldenReceipt(measured, measuredOptions).passed, 20);
  for (const change of [
    turn => { delete turn.actuationObservation; },
    turn => { turn.actuationObservation.complete = false; },
    turn => { turn.actuationObservation.scope = 'light'; },
    turn => { turn.actuationObservation.events = [{ domain: 'scene', service: 'turn_on' }]; },
    turn => { turn.actuationObservation.turnId = 'other'; },
  ]) {
    const invalid = structuredClone(measured); change(invalid.turns[0]);
    assert.throws(() => verifyGoldenReceipt(invalid, measuredOptions), /observation/);
  }
}
assert.throws(() => verifyGoldenReceipt(receipt, { ...options, imageId: `sha256:${'c'.repeat(64)}` }));
const packagedVersion = require('../package.json').version;
assert.deepEqual(getBuildIdentity({
  readFile: () => JSON.stringify({ version: packagedVersion, sourceRevision }),
}), { version: packagedVersion, sourceRevision });
assert.deepEqual(getBuildIdentity({
  readFile: () => { const error = new Error('Missing'); error.code = 'ENOENT'; throw error; },
}), { version: packagedVersion, sourceRevision: null });
assert.throws(() => getBuildIdentity({
  readFile: () => JSON.stringify({ version: packagedVersion, sourceRevision: 'invented' }),
}), /does not match/);
assert.throws(() => getBuildIdentity({ readFile: () => '{broken' }), /unreadable/);
const target = { ...options, sourceRevision: 'b'.repeat(40), version: '1.2.4',
  compatibleSourceBuilds: [{ version, sourceRevision }] };
assert.equal(verifyGoldenReceipt(receipt, target).sourceEquivalent, true);
assert.throws(() => verifyGoldenReceipt({ ...receipt, build: { ...receipt.build,
  compatibleSourceBuilds: target.compatibleSourceBuilds } }, { ...target, compatibleSourceBuilds: [] }));
assert.throws(() => verifyGoldenReceipt({ ...receipt, build: { ...receipt.build,
  compatibleSourceBuilds: target.compatibleSourceBuilds } }, options), /caller build aliases/);
assert.throws(() => verifyGoldenReceipt({ ...receipt, compatibleSourceBuilds: target.compatibleSourceBuilds },
  options), /caller build aliases/);
assert.throws(() => validateCompatibleBuilds([{ version, sourceRevision: 'unproven' }]));
for (const build of [{ version: [version], sourceRevision }, { version, sourceRevision: [sourceRevision] },
  { version, sourceRevision, untrusted: true }]) {
  assert.throws(() => validateCompatibleBuilds([build]), /compatibility/);
}
assert.throws(() => getBuildIdentity({ readFile: () => JSON.stringify({
  version: packagedVersion, sourceRevision: [sourceRevision],
}) }), /does not match/);
assert.throws(() => getBuildIdentity({ readFile: () => JSON.stringify({
  version: packagedVersion, sourceRevision, compatibleSourceBuilds: 'claimed-equivalent',
}) }), /compatibility/);

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'frost-source-'));
const git = args => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const commit = message => {
  git(['add', '.']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=',
    'commit', '--quiet', '-m', message]);
  return git(['rev-parse', 'HEAD']).trim();
};
try {
  git(['init', '--quiet']);
  const writePackage = (value, dependency = '1.0.0') => fs.writeFileSync(path.join(directory, 'package.json'),
    JSON.stringify({ version: value, dependencies: { fixture: dependency } }));
  writePackage('1.2.3');
  fs.writeFileSync(path.join(directory, 'runtime.js'), 'original runtime');
  const measured = commit('fixture measured source');
  writePackage('1.2.4');
  fs.writeFileSync(path.join(directory, 'CHANGELOG.md'), 'Release notes');
  const release = commit('fixture release metadata');
  assert.deepEqual(compatibleSourceBuilds({ sourceRevision: release, git }),
    [{ version: '1.2.3', sourceRevision: measured }]);
  writePackage('1.2.5', '2.0.0');
  const dependencies = commit('fixture changed dependency');
  assert.deepEqual(compatibleSourceBuilds({ sourceRevision: dependencies, git }), []);
  fs.writeFileSync(path.join(directory, 'runtime.js'), 'different runtime');
  const runtime = commit('fixture changed runtime');
  assert.deepEqual(compatibleSourceBuilds({ sourceRevision: runtime, git }), []);
} finally { fs.rmSync(directory, { recursive: true }); }
console.log('Golden deploy gate: valid 20/20 and 18/20; invalid evidence and caller build aliases rejected');
console.log('Source equivalence: real Git metadata-only release accepted; dependency/runtime changes and untrusted aliases rejected');
