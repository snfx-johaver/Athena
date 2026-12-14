'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { createInstanceSettingsRepository } = require('../instanceSettingsRepository');
const { validateRouteRecord } = require('./routeRecord');
const { identifier } = require('./routeRecordStore');
const { checkTurn, expectedTranscript, validateFixture, validActuationObservation } = require('./chatGolden');

const SCOPE = 'frost-golden';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function requireEvidence(condition, message) {
  if (!condition) throw new TypeError(`Invalid golden evidence: ${message}`);
}

function validBuild(build, allowImage = false) {
  return build !== null && typeof build === 'object' && !Array.isArray(build)
    && Object.keys(build).every(key => ['sourceRevision', 'version', ...(allowImage ? ['imageId'] : [])].includes(key))
    && typeof build.sourceRevision === 'string' && typeof build.version === 'string'
    && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(build.sourceRevision || '')
    && /^\d+\.\d+\.\d+$/.test(build.version || '')
    && (!Object.hasOwn(build, 'imageId')
      || typeof build.imageId === 'string' && /^sha256:[a-f0-9]{64}$/.test(build.imageId));
}

function matchesBuild(build, identity) {
  return validBuild(build, true) && [identity.current, ...identity.compatibleSourceBuilds].some(candidate =>
    build.sourceRevision === candidate.sourceRevision && build.version === candidate.version);
}

function createGoldenSummaryStore({ pool,
  goldenSetBytes = fs.readFileSync(path.join(__dirname, '..', '..', 'tests', 'golden', 'frost-chat.json')),
  judge = checkTurn, readBuild, now = Date.now }) {
  if (!Buffer.isBuffer(goldenSetBytes) || typeof judge !== 'function' || typeof readBuild !== 'function') {
    throw new TypeError('Canonical golden bytes, judge and measured build identity are required');
  }
  const corpus = JSON.parse(goldenSetBytes.toString('utf8'));
  const questions = corpus.questions;
  requireEvidence(Array.isArray(questions) && questions.length === 20, 'twenty canonical questions required');
  const expected = new Map(questions.map(question => [question.id, question]));
  requireEvidence(expected.size === 20, 'unique canonical questions required');
  const hash = createHash('sha256').update(goldenSetBytes).digest('hex');
  const settings = createInstanceSettingsRepository(pool);

  function key(ownerId) {
    identifier(ownerId, 'owner', 255);
    return 'owner_' + createHash('sha256').update(ownerId).digest('base64url');
  }

  function currentBuild() {
    const build = readBuild();
    const current = { sourceRevision: build?.sourceRevision, version: build?.version };
    const compatibleSourceBuilds = build?.compatibleSourceBuilds === undefined ? [] : build.compatibleSourceBuilds;
    if (!validBuild(current) || !Array.isArray(compatibleSourceBuilds)
        || !compatibleSourceBuilds.every(alias => validBuild(alias))) {
      throw Object.assign(new Error('Measured golden build identity unavailable'), { code: 'GOLDEN_UNAVAILABLE' });
    }
    return { current, compatibleSourceBuilds };
  }

  async function prune() {
    await settings.ensureSchema();
    const result = await pool.query(
      "DELETE FROM instance_settings WHERE scope = $1 AND updated_at <= NOW() - INTERVAL '7 days'", [SCOPE],
    );
    return result.rowCount;
  }

  async function publish(receipt, { ownerId } = {}) {
    const ownerKey = key(ownerId);
    const identity = currentBuild();
    requireEvidence(receipt?.schemaVersion === 1 && receipt.source === 'golden-runner'
      && receipt.phase === 'integrated' && receipt.deviceRestored === true, 'restored integrated runner required');
    requireEvidence(!Object.hasOwn(receipt, 'compatibleSourceBuilds'), 'caller build aliases rejected');
    requireEvidence(Buffer.byteLength(JSON.stringify(receipt)) <= 1048576, 'receipt too large');
    requireEvidence(receipt.goldenSetSha256 === hash, 'current golden set required');
    requireEvidence(matchesBuild(receipt.build, identity), 'measured build mismatch');
    const build = { sourceRevision: receipt.build.sourceRevision, version: receipt.build.version,
      ...(receipt.build.imageId === undefined ? {} : { imageId: receipt.build.imageId }) };
    requireEvidence(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(receipt.runId || '')
      && !receipt.runId.startsWith('sample-'), 'run identity required');
    identifier(receipt.sessionId, 'sessionId', 200);
    requireEvidence(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(receipt.sessionId)
      && !receipt.sessionId.startsWith('sample-'), 'measured session required');
    const started = Date.parse(receipt.startedAt);
    const finished = Date.parse(receipt.finishedAt);
    requireEvidence(Number.isFinite(started) && Number.isFinite(finished) && started <= finished
      && started > now() - WEEK_MS && finished <= now() + 60000, 'recent complete run required');
    requireEvidence(receipt.total === 20 && receipt.recordCount === 20
      && Array.isArray(receipt.turns) && receipt.turns.length === 20, 'twenty real turns required');
    let fixture;
    try { fixture = validateFixture(receipt.fixture); } catch { requireEvidence(false, 'live-registry acceptance fixture required'); }
    requireEvidence(receipt.unintendedLightChanges === 0, 'unintended light changes observed or unmeasured');
    const ids = new Set();
    const questionIds = new Set();
    for (const [index, turn] of receipt.turns.entries()) {
      requireEvidence(expected.has(turn?.questionId) && !questionIds.has(turn.questionId), 'question coverage mismatch');
      requireEvidence(turn.questionId === questions[index].id, 'canonical question order required');
      let transcript;
      try { transcript = expectedTranscript(questions[index], fixture); } catch { transcript = null; }
      requireEvidence(turn.record?.transcript === transcript, 'canonical question text required');
      questionIds.add(turn.questionId);
      requireEvidence(turn.source === 'telemetry' && typeof turn.passed === 'boolean', 'measured turn verdict required');
      validateRouteRecord(turn.record);
      if (questions[index].expected.deviceScenario === 'noncontrol') {
        requireEvidence(validActuationObservation(turn.actuationObservation, turn.record.turnId),
          'complete independent non-control actuation observation required');
      }
      requireEvidence(turn.record.turnId === turn.turnId && !ids.has(turn.turnId)
        && !turn.turnId.startsWith('sample-') && turn.record.sessionId === receipt.sessionId, 'turn identity mismatch');
      ids.add(turn.turnId);
      requireEvidence(turn.record.stage === 'done' && turn.record.finishedAt !== null
        && turn.record.totalMs !== null && Date.parse(turn.record.startedAt) >= started
        && Date.parse(turn.record.finishedAt) <= finished, 'complete measured turn required');
      requireEvidence(typeof turn.answer === 'string' && turn.answer.length <= 20000, 'bounded answer required');
    }
    await prune();
    const { rows } = await pool.query(
      `SELECT record FROM frost_route_records WHERE owner_id = $1 AND session_id = $2
       AND turn_id = ANY($3::varchar[]) AND received_at > NOW() - INTERVAL '7 days'`,
      [ownerId, receipt.sessionId, [...ids]],
    );
    requireEvidence(rows.length === 20, 'all saved owner telemetry required');
    const saved = new Map(rows.map(row => [row.record.turnId, row.record]));
    let passed = 0;
    let unintendedDeviceChanges = 0;
    const priorAnswers = [];
    for (const turn of receipt.turns) {
      const question = expected.get(turn.questionId);
      const record = saved.get(turn.turnId);
      requireEvidence(isDeepStrictEqual(record, turn.record), 'saved telemetry mismatch');
      const failures = judge(question, { ...turn, record, fixture }, priorAnswers);
      requireEvidence(Array.isArray(failures) && failures.every(item => typeof item === 'string'),
        'measured assertions required');
      const verdict = failures.length === 0;
      requireEvidence(verdict === turn.passed,
        'asserted verdict mismatch');
      if (verdict) passed++;
      if (question.expected.category !== 'device') unintendedDeviceChanges += record.deviceChanges;
      priorAnswers.push({ category: question.expected.category, answer: turn.answer.trim() });
    }
    requireEvidence(receipt.passed === passed && receipt.unintendedDeviceChanges === unintendedDeviceChanges,
      'aggregate verdict mismatch');
    const summary = { schemaVersion: 1, source: 'golden-runner', runId: receipt.runId,
      sessionId: receipt.sessionId, passed, total: 20, recordCount: 20, unintendedDeviceChanges,
      checkedAt: new Date(now()).toISOString(), startedAt: new Date(started).toISOString(),
      finishedAt: new Date(finished).toISOString(), goldenSetSha256: hash, build };
    const { rows: written } = await pool.query(
      `INSERT INTO instance_settings (scope, setting_key, value, updated_at)
       VALUES ($1, $2, $3::jsonb, LEAST(NOW(), $4::timestamptz)) ON CONFLICT (scope, setting_key) DO UPDATE
       SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
       WHERE instance_settings.value->>'finishedAt' <= EXCLUDED.value->>'finishedAt'
       RETURNING value`,
      [SCOPE, ownerKey, JSON.stringify(summary), summary.finishedAt],
    );
    if (!written[0]) throw new TypeError('Invalid golden evidence: older run rejected');
    return written[0].value;
  }

  async function latest({ ownerId } = {}) {
    const ownerKey = key(ownerId);
    const identity = currentBuild();
    await prune();
    const summary = await settings.get(SCOPE, ownerKey);
    if (!summary || summary.goldenSetSha256 !== hash || !matchesBuild(summary.build, identity)) return null;
    const fields = ['schemaVersion', 'source', 'runId', 'sessionId', 'passed', 'total', 'recordCount',
      'unintendedDeviceChanges', 'checkedAt', 'startedAt', 'finishedAt', 'goldenSetSha256', 'build'];
    requireEvidence(isDeepStrictEqual(Object.keys(summary).sort(), fields.sort())
      && summary.schemaVersion === 1 && summary.source === 'golden-runner'
      && summary.total === 20 && summary.recordCount === 20
      && Number.isSafeInteger(summary.passed) && summary.passed >= 0 && summary.passed <= 20
      && Number.isSafeInteger(summary.unintendedDeviceChanges) && summary.unintendedDeviceChanges >= 0
      && Number.isFinite(Date.parse(summary.checkedAt)) && Number.isFinite(Date.parse(summary.finishedAt)),
    'stored summary malformed');
    if (Date.parse(summary.finishedAt) <= now() - WEEK_MS) return null;
    return summary;
  }

  return { publish, latest, prune };
}

module.exports = { createGoldenSummaryStore };
