'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkTurn } = require('../lib/frost/chatGolden');
const corpusFile = path.join(__dirname, '..', 'tests', 'golden', 'frost-chat.json');

async function runGoldenRun({ driver, output, phase = 'integrated' }) {
  if (!['baseline', 'integrated'].includes(phase)) throw new Error('Invalid golden phase');
  const bytes = fs.readFileSync(corpusFile);
  const { questions } = JSON.parse(bytes);
  if (questions.length !== 20 || new Set(questions.map(q => q.id)).size !== 20) throw new Error('Invalid golden corpus');
  const build = await driver.build();
  if (!build?.version || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(build.sourceRevision || '')) throw new Error('Unproven build identity');
  if (phase === 'baseline' && build.version !== '5.121.4') throw new Error('Baseline must use v5.121.4');
  const receipt = { schemaVersion: 1, source: 'golden-runner', phase, build,
    goldenSetSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    runId: crypto.randomUUID(), sessionId: driver.sessionId,
    startedAt: new Date().toISOString(), finishedAt: null, passed: 0, total: 20,
    recordCount: 0, unintendedDeviceChanges: 0, turns: [] };
  if (!receipt.sessionId) throw new Error('One owned session is required');
  const persist = () => fs.writeFileSync(output, JSON.stringify(receipt, null, 2));
  const earlier = [];
  let before;
  let restorationAttempted = false;
  try {
    before = await driver.deviceSnapshot();
    if (before?.verified !== true) throw new Error('Device starting state unverified');
    persist();
    for (const question of questions) {
      const result = await driver.turn(question, { turnId: crypto.randomUUID() });
      const turnId = result.turnId || result.record?.turnId;
      if (!turnId) throw new Error('Actual UI turn identity unavailable');
      const observed = await driver.records(turnId);
      if (observed) Object.assign(result, observed);
      const failures = checkTurn(question, result, earlier);
      if (result.record?.turnId !== turnId || result.record?.sessionId !== receipt.sessionId) failures.push('turn-binding');
      receipt.turns.push({ questionId: question.id, turnId, passed: !failures.length,
        source: result.source, record: result.record || null, assertions: failures,
        answer: result.answer || '', grounding: result.grounding || [],
        deviceVerified: result.deviceVerified === true });
      if (!failures.length) receipt.passed++;
      if (result.record) receipt.recordCount++;
      receipt.unintendedDeviceChanges += Math.max(result.unintendedDeviceChanges || 0,
        question.expected.category !== 'device' ? result.record?.deviceChanges || 0 : 0);
      earlier.push({ category: question.expected.category, answer: String(result.answer || '').trim() });
      persist();
      if (result.effectUnknown) throw new Error('Unknown device effect; reconcile before continuing');
    }
    let after = await driver.deviceSnapshot();
    receipt.deviceRestored = await driver.compareDevices(before, after);
    if (!receipt.deviceRestored && driver.restoreDevices) {
      restorationAttempted = true;
      receipt.restoration = await driver.restoreDevices(before, after);
      after = await driver.deviceSnapshot();
      receipt.deviceRestored = await driver.compareDevices(before, after);
    }
    if (receipt.deviceRestored !== true) throw new Error('Original device state not restored');
    receipt.finishedAt = new Date().toISOString();
    persist();
    if (phase === 'integrated' && receipt.recordCount === 20) {
      const saved = await driver.saveSummary(receipt);
      if (saved?.source !== 'telemetry' || !saved.summary) throw new Error('Golden summary not server validated');
      await driver.publish?.(saved.summary);
    }
    return receipt;
  } catch (error) {
    receipt.incomplete = true;
    if (before?.verified === true) {
      try {
        let current = await driver.deviceSnapshot();
        receipt.deviceRestored = await driver.compareDevices(before, current);
        if (!receipt.deviceRestored && !restorationAttempted && driver.restoreDevices) {
          restorationAttempted = true;
          receipt.restoration = await driver.restoreDevices(before, current);
          current = await driver.deviceSnapshot();
          receipt.deviceRestored = await driver.compareDevices(before, current);
        }
        receipt.reconciliation = receipt.deviceRestored ? 'Original state verified' : 'Original state not restored';
      } catch {
        receipt.deviceRestored = false;
        receipt.reconciliation = 'Guarded reconciliation unavailable';
      }
    }
    throw error;
  } finally {
    persist();
  }
}

async function runGolden(options) {
  try { return await runGoldenRun(options); }
  finally { await options.driver.close(); }
}

if (require.main === module) {
  const [adapter, output, phase] = process.argv.slice(2);
  if (!adapter || !output || !path.isAbsolute(adapter) || !path.isAbsolute(output)) {
    console.error('Usage: node scripts/frost-chat-golden.cjs <private-driver-absolute-path> <private-output-json> [baseline|integrated]');
    process.exitCode = 2;
  } else {
    Promise.resolve(require(adapter).createDriver()).then(driver => runGolden({ driver, output, phase }))
      .then(receipt => {
        console.log(JSON.stringify({ passed: receipt.passed, total: receipt.total, recordCount: receipt.recordCount,
          unintendedDeviceChanges: receipt.unintendedDeviceChanges }));
        if (receipt.passed < 18 || receipt.recordCount !== 20 || receipt.unintendedDeviceChanges) process.exitCode = 1;
      }).catch(() => { console.error('Golden run incomplete; inspect private receipt. No success recorded.'); process.exitCode = 1; });
  }
}

module.exports = { runGolden, checkTurn };
