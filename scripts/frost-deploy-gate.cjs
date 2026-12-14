'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateRouteRecord } = require('../lib/frost/routeRecord');
const { checkTurn, expectedTranscript, validateFixture, validActuationObservation } = require('../lib/frost/chatGolden');
const { validateCompatibleBuilds } = require('../lib/buildIdentity');

function requireEvidence(condition, message) {
  if (!condition) throw new Error(`Golden deploy gate: ${message}`);
}

function verifyGoldenReceipt(receipt, { sourceRevision, version, imageId, goldenSetBytes,
  compatibleSourceBuilds = [] } = {}) {
  requireEvidence(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sourceRevision || ''), 'exact source revision required');
  requireEvidence(/^\d+\.\d+\.\d+$/.test(version || ''), 'target version required');
  requireEvidence(Buffer.isBuffer(goldenSetBytes), 'golden set bytes required');
  const corpus = JSON.parse(goldenSetBytes.toString('utf8'));
  const questions = corpus.questions;
  requireEvidence(Array.isArray(questions) && questions.length === 20, 'canonical set must contain twenty questions');
  requireEvidence(questions.every(question => typeof question.id === 'string'
    && question.id && typeof question.expected?.category === 'string'), 'canonical question properties missing');
  const expected = new Map(questions.map(question => [question.id, question]));
  requireEvidence(expected.size === 20, 'canonical question IDs must be unique');
  requireEvidence(receipt?.schemaVersion === 1 && receipt.source === 'golden-runner'
    && receipt.phase === 'integrated' && receipt.deviceRestored === true, 'restored integrated runner receipt required');
  requireEvidence(!Object.hasOwn(receipt, 'compatibleSourceBuilds')
    && receipt.build && typeof receipt.build === 'object' && !Array.isArray(receipt.build)
    && Object.keys(receipt.build).every(key => ['version', 'sourceRevision', 'imageId'].includes(key)),
  'caller build aliases rejected');
  validateCompatibleBuilds(compatibleSourceBuilds);
  const exactBuild = receipt.build?.sourceRevision === sourceRevision && receipt.build?.version === version;
  const compatibleBuild = compatibleSourceBuilds.some(build => build.sourceRevision === receipt.build?.sourceRevision
    && build.version === receipt.build?.version);
  requireEvidence(exactBuild || compatibleBuild,
    'receipt does not match target build');
  if (imageId !== undefined) {
    requireEvidence(/^sha256:[a-f0-9]{64}$/.test(imageId)
      && (compatibleBuild && !exactBuild || receipt.build.imageId === imageId), 'receipt does not match target image');
  }
  const hash = crypto.createHash('sha256').update(goldenSetBytes).digest('hex');
  requireEvidence(receipt.goldenSetSha256 === hash, 'receipt uses a different golden set');
  requireEvidence(typeof receipt.runId === 'string' && receipt.runId.length > 0
    && typeof receipt.sessionId === 'string' && receipt.sessionId.length > 0, 'run and session identity required');
  const started = Date.parse(receipt.startedAt);
  const finished = Date.parse(receipt.finishedAt);
  requireEvidence(Number.isFinite(started) && Number.isFinite(finished) && finished >= started,
    'complete run timestamps required');
  requireEvidence(receipt.total === 20 && receipt.recordCount === 20
    && Array.isArray(receipt.turns) && receipt.turns.length === 20, 'all twenty route records required');
  requireEvidence(receipt.unintendedDeviceChanges === 0 && receipt.unintendedLightChanges === 0,
    'unintended device changes observed or unmeasured');
  let fixture;
  try { fixture = validateFixture(receipt.fixture); } catch { requireEvidence(false, 'live-registry acceptance fixture required'); }
  const turnIds = new Set();
  const questionIds = new Set();
  const earlierAnswers = [];
  let passed = 0;
  for (const [index, turn] of receipt.turns.entries()) {
    requireEvidence(turn && typeof turn.passed === 'boolean', 'explicit turn verdict required');
    const question = expected.get(turn.questionId);
    requireEvidence(question && !questionIds.has(turn.questionId), 'missing, repeated or unknown question');
    requireEvidence(turn.questionId === questions[index].id, 'canonical question order required');
    questionIds.add(turn.questionId);
    const record = validateRouteRecord(turn.record);
    if (question.expected.deviceScenario === 'noncontrol') {
      requireEvidence(validActuationObservation(turn.actuationObservation, record.turnId),
        'complete independent non-control actuation observation required');
    }
    requireEvidence(turn.source === 'telemetry', 'sample or unproven route evidence rejected');
    let transcript;
    try { transcript = expectedTranscript(question, fixture); } catch { transcript = null; }
    requireEvidence(record.transcript === transcript, 'canonical question text required');
    requireEvidence(record.turnId === turn.turnId && !turnIds.has(turn.turnId)
      && record.sessionId === receipt.sessionId, 'turn correlation mismatch');
    turnIds.add(turn.turnId);
    requireEvidence(!record.turnId.startsWith('sample-') && !record.sessionId.startsWith('sample-'),
      'sample route evidence rejected');
    requireEvidence(record.finishedAt !== null && record.stage === 'done'
      && record.totalMs !== null, 'unfinished or unmeasured route');
    requireEvidence(Date.parse(record.startedAt) >= started
      && Date.parse(record.finishedAt) <= finished, 'route outside measured run');
    requireEvidence(record.deviceChanges === 0 || question.expected.category === 'device',
      'device change outside control question');
    requireEvidence(typeof turn.answer === 'string', 'actual answer required');
    const failures = checkTurn(question, { ...turn, fixture }, earlierAnswers);
    requireEvidence(turn.passed === (failures.length === 0), 'verdict does not match measured assertions');
    earlierAnswers.push({ category: question.expected.category, answer: turn.answer.trim() });
    if (turn.passed) {
      requireEvidence(record.status === 'ok'
        && record.category === question.expected.category, 'passing verdict contradicts route');
      requireEvidence(record.foreground || question.expected.category === 'agent', 'unexpected background answer');
      requireEvidence(record.persona?.toLowerCase() !== 'main'
        && !record.path.some(step => /^(?:frost[ :/-]*)?main$/i.test(step)), 'Chat routed to main');
      passed++;
    }
  }
  requireEvidence(receipt.passed === passed && passed >= 18, 'score must be at least eighteen of twenty');
  return { passed, total: 20, recordCount: 20, sourceRevision, version, runId: receipt.runId,
    sourceEquivalent: !exactBuild };
}

function main(args) {
  const [receiptFile, ...flags] = args;
  requireEvidence(receiptFile && flags.length % 2 === 0,
    'usage: frost-deploy-gate.cjs RECEIPT --source-revision SHA --version VERSION [--image-id sha256:...] [--build-identity PATH]');
  const options = {};
  const names = { '--source-revision': 'sourceRevision', '--version': 'version', '--image-id': 'imageId',
    '--build-identity': 'buildIdentityFile' };
  for (let index = 0; index < flags.length; index += 2) {
    const key = names[flags[index]];
    requireEvidence(key && !Object.hasOwn(options, key), 'unknown or repeated argument');
    options[key] = flags[index + 1];
  }
  if (options.buildIdentityFile) {
    const identity = JSON.parse(fs.readFileSync(options.buildIdentityFile, 'utf8'));
    requireEvidence(identity.sourceRevision === options.sourceRevision && identity.version === options.version,
      'packaged target identity mismatch');
    options.compatibleSourceBuilds = validateCompatibleBuilds(
      identity.compatibleSourceBuilds === undefined ? [] : identity.compatibleSourceBuilds);
  }
  options.goldenSetBytes = fs.readFileSync(path.join(__dirname, '..', 'tests', 'golden', 'frost-chat.json'));
  const result = verifyGoldenReceipt(JSON.parse(fs.readFileSync(receiptFile, 'utf8')), options);
  console.log(`Golden deploy gate passed: ${result.passed}/${result.total}; twenty real route records; zero unintended device changes`);
  if (result.sourceEquivalent) console.log('Measured build retained: target has verified metadata-only source equivalence, not the same image identity');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message.startsWith('Golden deploy gate:') ? error.message
      : 'Golden deploy gate: receipt or canonical evidence unreadable');
    process.exitCode = 1;
  }
}

module.exports = { verifyGoldenReceipt };
