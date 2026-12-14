'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkTurn, buildFixture, expectedTranscript, fixtureEntityIds, diffLights, scoreEffect } = require('../lib/frost/chatGolden');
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
  let captured = [];
  const pick = (lights, ids) => Object.fromEntries(ids.filter(id => lights[id]).map(id => [id, lights[id]]));
  const scoped = (snapshot, ids) => ids.length && ids.every(id => snapshot?.lights?.[id]) ? pick(snapshot.lights, ids) : null;
  const settle = async current => {
    const same = async snapshot => (await driver.compareDevices(before, snapshot)) === true
      && diffLights(scoped(before, captured), scoped(snapshot, captured)).length === 0;
    receipt.deviceRestored = await same(current);
    if (!receipt.deviceRestored && !restorationAttempted && driver.restoreDevices) {
      restorationAttempted = true;
      receipt.restoration = await driver.restoreDevices(before, current,
        { entityIds: captured, runId: receipt.runId, sessionId: receipt.sessionId });
      current = await driver.deviceSnapshot();
      receipt.deviceRestored = await same(current);
    }
    return receipt.deviceRestored;
  };
  try {
    const { fixture, warnings } = buildFixture(await driver.fixture(), await driver.liveRegistry());
    receipt.fixture = fixture;
    receipt.warnings = warnings;
    receipt.unintendedLightChanges = 0;
    captured = fixtureEntityIds(fixture);
    before = await driver.deviceSnapshot();
    if (before?.verified !== true || !scoped(before, captured)) throw new Error('Device starting state unverified');
    persist();
    for (const original of questions) {
      const question = { ...original, question: expectedTranscript(original, fixture) };
      const scenario = question.expected.deviceScenario;
      const pre = scenario ? await driver.deviceSnapshot() : null;
      if (scenario && (pre?.verified !== true || !scoped(pre, captured))) throw new Error('Device state unverified before turn');
      const result = await driver.turn(question, { turnId: crypto.randomUUID() });
      const turnId = result.turnId || result.record?.turnId;
      if (!turnId) throw new Error('Actual UI turn identity unavailable');
      const observed = await driver.records(turnId);
      if (observed) Object.assign(result, observed);
      let effect = null;
      if (scenario) {
        const post = await driver.deviceSnapshot();
        if (post?.verified !== true || !scoped(post, captured)) throw new Error('Unknown device effect; reconcile before continuing');
        const changed = diffLights(pre.lights, post.lights);
        const ids = [...new Set([...captured, ...changed])];
        effect = { before: pick(pre.lights, ids), after: pick(post.lights, ids) };
      }
      const failures = checkTurn(question, { ...result, fixture, effect }, earlier);
      if (result.record?.turnId !== turnId || result.record?.sessionId !== receipt.sessionId) failures.push('turn-binding');
      if (scenario) receipt.unintendedLightChanges += scoreEffect(scenario, fixture, effect).unintended.length;
      receipt.turns.push({ questionId: question.id, turnId, passed: !failures.length,
        source: result.source, record: result.record || null, assertions: failures,
        answer: result.answer || '', grounding: result.grounding || [], effect,
        deviceVerified: result.deviceVerified === true });
      if (!failures.length) receipt.passed++;
      if (result.record) receipt.recordCount++;
      receipt.unintendedDeviceChanges += Math.max(result.unintendedDeviceChanges || 0,
        question.expected.category !== 'device' ? result.record?.deviceChanges || 0 : 0);
      earlier.push({ category: question.expected.category, answer: String(result.answer || '').trim() });
      persist();
      if (result.effectUnknown) throw new Error('Unknown device effect; reconcile before continuing');
    }
    if (await settle(await driver.deviceSnapshot()) !== true) throw new Error('Original device state not restored');    receipt.finishedAt = new Date().toISOString();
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
        await settle(await driver.deviceSnapshot());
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
        if (receipt.passed < 18 || receipt.recordCount !== 20 || receipt.unintendedDeviceChanges || receipt.unintendedLightChanges) process.exitCode = 1;
      }).catch(() => { console.error('Golden run incomplete; inspect private receipt. No success recorded.'); process.exitCode = 1; });
  }
}

module.exports = { runGolden, checkTurn };
