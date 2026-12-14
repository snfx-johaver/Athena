'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkTurn, buildFixture, validateScenario, expectedTranscript, fixtureEntityIds, diffLights, scoreEffect,
  validActuationObservation, externalLightIds, derivedLightIds } = require('../lib/frost/chatGolden');
const corpusFile = path.join(__dirname, '..', 'tests', 'golden', 'frost-chat.json');

async function runGoldenRun({ driver, output, phase = 'integrated' }) {
  if (!['baseline', 'integrated'].includes(phase)) throw new Error('Invalid golden phase');
  const bytes = fs.readFileSync(corpusFile);
  const { questions } = JSON.parse(bytes);
  if (questions.length !== 20 || new Set(questions.map(q => q.id)).size !== 20) throw new Error('Invalid golden corpus');
  const build = structuredClone(await driver.build());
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
  let reconciliationRequired = false;
  let turnInFlight = false;
  const externalEvents = [];
  const ownedOriginal = new Map();
  const pick = (lights, ids) => Object.fromEntries(ids.filter(id => lights[id]).map(id => [id, lights[id]]));
  const scoped = (snapshot, ids) => ids.length && ids.every(id => snapshot?.lights?.[id]) ? pick(snapshot.lights, ids) : null;
  const settle = async current => {
    if (current?.verified !== true || !scoped(current, captured)) throw new Error('Restoration state unverified');
    externalEvents.push(...(current.externalEvents || []));
    const external = externalLightIds(externalEvents);
    const derived = derivedLightIds(current.lights, new Set(ownedOriginal.keys()));
    const outsideChanges = diffLights(before.lights, current.lights)
      .filter(id => !captured.includes(id) && !external.has(id) && !derived.has(id));
    if (outsideChanges.length) {
      reconciliationRequired = true;
      receipt.reconciliation = 'Uncaptured light changes require manual reconciliation; ownership is unproven';
    }
    const same = async snapshot => (await driver.compareDevices(structuredClone(before), structuredClone(snapshot))) === true
      && diffLights(Object.fromEntries(ownedOriginal), pick(snapshot.lights, [...ownedOriginal.keys()])).length === 0
      && diffLights(scoped(before, captured), scoped(snapshot, captured)).every(id => external.has(id) || derived.has(id));
    receipt.deviceRestored = await same(current);
    if (!receipt.deviceRestored && !restorationAttempted && driver.restoreDevices) {
      restorationAttempted = true;
      receipt.restoration = structuredClone(await driver.restoreDevices(structuredClone(before), structuredClone(current),
        { entityIds: [...captured], runId: receipt.runId, sessionId: receipt.sessionId }));
      current = structuredClone(await driver.deviceSnapshot());
      receipt.deviceRestored = await same(current);
    }
    if (reconciliationRequired) receipt.deviceRestored = false;
    return receipt.deviceRestored;
  };
  try {
    const { fixture, warnings } = buildFixture(await driver.fixture(), await driver.liveRegistry());
    receipt.fixture = fixture;
    receipt.warnings = warnings;
    receipt.unintendedLightChanges = 0;
    captured = fixtureEntityIds(fixture);
    before = structuredClone(await driver.deviceSnapshot());
    if (before?.verified !== true || !scoped(before, captured)) throw new Error('Device starting state unverified');
    persist();
    for (const original of questions) {
      const scenario = original.expected.deviceScenario;
      let unavailable = null;
      if (scenario) {
        try { validateScenario(fixture, scenario); } catch { unavailable = 'fixture-unavailable'; }
        if (scenario === 'noncontrol' && (typeof driver.startActuationObservation !== 'function'
          || typeof driver.stopActuationObservation !== 'function')) unavailable = 'actuation-observer-unavailable';
      }
      if (unavailable) {
        receipt.turns.push({ questionId: original.id, turnId: null, passed: false, source: null, record: null,
          assertions: [unavailable], answer: '', grounding: [], effect: null, deviceVerified: false });
        persist();
        continue;
      }
      const question = { ...structuredClone(original), question: expectedTranscript(original, fixture) };
      const pre = structuredClone(await driver.deviceSnapshot());
      if (pre?.verified !== true || !scoped(pre, captured)) throw new Error('Device state unverified before turn');
      const targets = scenario?.startsWith('group-') ? fixture.group.memberIds
        : scenario === 'single-member' ? [fixture.hueEntityId] : scenario === 'outside-on' ? [fixture.outsideLight.entityId] : [];
      for (const id of targets) if (!ownedOriginal.has(id)) ownedOriginal.set(id, structuredClone(pre.lights[id]));
      const context = { runId: receipt.runId, sessionId: receipt.sessionId, turnId: crypto.randomUUID() };
      const observation = scenario === 'noncontrol' ? await driver.startActuationObservation({ ...context }) : null;
      if (scenario === 'noncontrol' && observation?.available !== true) {
        receipt.turns.push({ questionId: original.id, turnId: null, passed: false, source: null, record: null,
          assertions: ['actuation-observer-unavailable'], answer: '', grounding: [], effect: null, deviceVerified: false });
        persist();
        continue;
      }
      let result;
      turnInFlight = true;
      try { result = structuredClone(await driver.turn(structuredClone(question), { ...context })); }
      catch (error) {
        reconciliationRequired = true;
        receipt.reconciliation = 'Interrupted turn has unknown effects; manual reconciliation needed';
        throw error;
      }
      const turnId = result.turnId || result.record?.turnId;
      if (!turnId) throw new Error('Actual UI turn identity unavailable');
      if (turnId !== context.turnId) throw new Error('Actual UI turn identity differs from owned turn');
      const observed = await driver.records(turnId);
      if (observed) Object.assign(result, structuredClone(observed));
      const actuationObservation = scenario === 'noncontrol'
        ? structuredClone(await driver.stopActuationObservation(observation, { ...context })) : null;
      let effect = null;
      const post = structuredClone(await driver.deviceSnapshot());
      if (post?.verified !== true || !scoped(post, captured)) throw new Error('Unknown device effect; reconcile before continuing');
      const changed = diffLights(pre.lights, post.lights);
      const turnExternalEvents = [...(result.externalEvents || []), ...(post.externalEvents || [])];
      externalEvents.push(...turnExternalEvents);
      const external = externalLightIds(turnExternalEvents);
      if (scenario) {
        const ids = [...new Set([...captured, ...changed, ...Object.keys(post.lights)
          .filter(id => Array.isArray(post.lights[id]?.attributes?.entity_id))])];
        effect = { before: pick(pre.lights, ids), after: pick(post.lights, ids), externalEvents: turnExternalEvents };
      }
      const failures = checkTurn(question, { ...result, fixture, effect, actuationObservation }, earlier);
      if (result.record?.turnId !== turnId || result.record?.sessionId !== receipt.sessionId) failures.push('turn-binding');
      const unintended = scenario ? scoreEffect(scenario, fixture, effect, actuationObservation, turnId).unintended
        : changed.filter(id => !external.has(id));
      turnInFlight = false;
      receipt.unintendedLightChanges += unintended.length;
      if (unintended.length) {
        if (!failures.includes('unintended-light-change')) failures.push('unintended-light-change');
        reconciliationRequired = true;
        receipt.reconciliation = 'Unexpected light changes require manual reconciliation; ownership is unproven';
      }
      receipt.turns.push({ questionId: question.id, turnId, passed: !failures.length,
        source: result.source, record: result.record || null, assertions: failures,
        answer: result.answer || '', grounding: result.grounding || [], effect, actuationObservation,
        deviceVerified: result.deviceVerified === true, externalEvents: turnExternalEvents });
      if (!failures.length) receipt.passed++;
      if (result.record) receipt.recordCount++;
      receipt.unintendedDeviceChanges += Math.max(result.unintendedDeviceChanges || 0,
        question.expected.category !== 'device' ? result.record?.deviceChanges || 0 : 0);
      earlier.push({ category: question.expected.category, answer: String(result.answer || '').trim() });
      persist();
      if (reconciliationRequired) throw new Error('Unexpected light change; reconciliation needed');
      if (scenario === 'noncontrol' && !validActuationObservation(actuationObservation, turnId)) {
        reconciliationRequired = true;
        receipt.reconciliation = 'Non-control actuation observation incomplete or nonempty; reconciliation needed';
        throw new Error('Non-control actuation unproven; reconciliation needed');
      }
      if (result.effectUnknown) {
        reconciliationRequired = true;
        receipt.reconciliation = 'Device effect unknown; manual reconciliation needed';
        throw new Error('Unknown device effect; reconcile before continuing');
      }
    }
    if (await settle(await driver.deviceSnapshot()) !== true) throw new Error('Original device state not restored');    receipt.finishedAt = new Date().toISOString();
    persist();
    if (phase === 'integrated' && receipt.recordCount === 20) {
      const saved = await driver.saveSummary(structuredClone(receipt));
      if (saved?.source !== 'telemetry' || !saved.summary) throw new Error('Golden summary not server validated');
      await driver.publish?.(saved.summary);
    }
    return receipt;
  } catch (error) {
    receipt.incomplete = true;
    if (turnInFlight) {
      reconciliationRequired = true;
      receipt.reconciliation = 'Interrupted or unobserved turn; manual reconciliation needed';
    }
    if (before?.verified === true) {
      try {
        await settle(await driver.deviceSnapshot());
        if (!reconciliationRequired) receipt.reconciliation = receipt.deviceRestored ? 'Original state verified' : 'Original state not restored';
      } catch {
        receipt.deviceRestored = false;
        receipt.reconciliation = 'Guarded reconciliation unavailable; manual reconciliation needed';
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
