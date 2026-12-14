'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifyGoldenReceipt } = require('../scripts/frost-deploy-gate.cjs');
const { getBuildIdentity } = require('../lib/buildIdentity');
const sample = require('./fixtures/frost-route-records.json')[0];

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
  passed: 20, total: 20, recordCount: 20, unintendedDeviceChanges: 0,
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
console.log('Golden deploy gate: valid 20/20 and 18/20; twenty-one failing evidence controls rejected');
