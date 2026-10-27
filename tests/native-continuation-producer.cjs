'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { patchNativeContinuationProducer, FILES } = require('../integrations/openclaw/native-continuation-producer.cjs');

(async () => {
  const helper = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'native-continuation-producer.mjs')));
  const identity = { runId: 'original', sessionKey: 'agent:main:inert',
    sessionId: 'physical', sessionLifecycleRevision: 'birth', agentId: 'main' };
  const readSource = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw',
    'native-continuation-read.mjs'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(readSource, /^import .*executeExistingOpenClawStateRead.*\n/m);
  assert.match(readSource, /^import .*isIncognitoSessionKey.*\n/m);
  assert.match(readSource, /^export async function readNativeContinuation/m);
  const reads = [];
  let response = { ok: true, type: 'subagents.continuity', continuation: null };
  const read = vm.compileFunction(`${readSource.replace(/^import [^\n]+\n/gm, '').replace(/^export /gm, '')}
return readNativeContinuation;`, ['executeExistingOpenClawStateRead', 'isIncognitoSessionKey', 'process'])(
    async (...args) => { reads.push(args); return response; }, key => key === 'incognito', process);
  assert.equal((await read(identity.runId, { ...identity, sessionLifecycleRevision: undefined })).status, 'unavailable');
  assert.equal((await read(identity.runId, { ...identity, sessionKey: 'incognito' })).status, 'unavailable');
  assert.equal(reads.length, 0, 'Missing native lifecycle or Incognito cannot query retained proof');
  assert.equal((await read(identity.runId, identity)).reason, 'continuation_not_finalized');
  assert.deepEqual(reads[0][1], { type: 'subagents.continuity', runId: identity.runId,
    requester: { sessionKey: identity.sessionKey, sessionId: identity.sessionId,
      sessionLifecycleRevision: identity.sessionLifecycleRevision, agentId: identity.agentId } });
  assert.equal(reads[0][2].current, true);
  for (const bad of [undefined, {}, { ok: true, type: 'foreign', continuation: null },
    { ok: true, type: 'subagents.continuity' }, { ok: true, type: 'subagents.continuity', continuation: 'answer' },
    { ok: true, type: 'subagents.continuity', continuation: [] }]) {
    response = bad;
    await assert.rejects(read(identity.runId, identity), /invalid (read receipt|proof)/);
  }
  const proof = { version: 1, status: 'pending' };
  response = { ok: true, type: 'subagents.continuity', continuation: proof };
  assert.equal(await read(identity.runId, identity), proof);
  const successor = { ...identity, runId: 'accepted-successor' };
  let current = true;
  let assertions = 0;
  const assertCurrent = () => { assertions++; if (!current) throw new Error('retired native source'); };
  const context = {};
  helper.bindNativeContinuityExecution(context, identity, assertCurrent);
  const caller = { operationalRunInstance: { runId: identity.runId },
    nativeContinuity: helper.nativeContinuityExecution(context) };
  const params = { requesterTurnRunId: identity.runId,
    requesterSessionKey: identity.sessionKey, requesterAgentId: identity.agentId };
  const origin = helper.nativeYieldOrigin(caller, params);
  assert.equal(origin.originalRunId, identity.runId);
  for (const change of [{ requesterTurnRunId: 'foreign' },
    { requesterSessionKey: 'foreign' }, { requesterAgentId: 'foreign' }]) {
    assert.throws(() => helper.nativeYieldOrigin(caller, { ...params, ...change }), /does not own/);
  }
  assert.throws(() => helper.nativeYieldOrigin({ ...caller, operationalRunInstance: { runId: 'foreign' } }, params), /does not own/);
  current = false;
  assert.throws(() => helper.nativeYieldOrigin(caller, params), /retired native source/);
  current = true;
  const incognito = {};
  helper.bindNativeContinuityExecution(incognito, { ...identity, incognito: true }, assertCurrent);
  assert.equal(helper.nativeContinuityExecution(incognito), undefined);
  assert.equal(helper.nativeYieldOrigin({}, params), undefined, 'Unqualified native contexts cannot mint identity');
  const entries = ['child-a', 'child-b'].map(runId => ({ runId, nativeContinuity: structuredClone(origin) }));
  helper.selectNativeContinuityBatch(entries, identity.runId, ['child-b', 'child-a'], 1);
  const state = { rearmGeneration: 1, attemptCount: 1, batchRunIds: ['child-a', 'child-b'] };
  for (const entry of entries) helper.applyNativeContinuityTransition(entry, state);
  const order = [];
  await helper.withNativeContinuityAdmission(entries, successor.runId, async admitted => {
    order.push('commit-start');
    await new Promise(resolve => setImmediate(resolve));
    for (const entry of entries) helper.applyNativeContinuityTransition(entry,
      { ...state, nativeContinuityAdmission: admitted });
    order.push('committed');
  }, assertCurrent, async () => {
    order.push('native-preaccept');
    await helper.admitNativeContinuityExecution(successor);
    assert(entries.every(entry => entry.nativeContinuity.status === 'admitted'));
    order.push('native-accepted');
  });
  assert.deepEqual(order, ['native-preaccept', 'commit-start', 'committed', 'native-accepted'],
    'Actual admission must await durable registry transition before native acceptance');
  await assert.rejects(helper.withNativeContinuityAdmission(entries, successor.runId,
    async () => { throw new Error('registry commit refused'); }, assertCurrent,
    () => helper.admitNativeContinuityExecution(successor)), /registry commit refused/);
  for (const change of [{ sessionId: 'replacement' }, { sessionLifecycleRevision: 'reset' },
    { sessionKey: 'foreign' }, { agentId: 'foreign' }, { runId: 'foreign' }, { incognito: true }]) {
    let commits = 0;
    await assert.rejects(helper.withNativeContinuityAdmission(entries, successor.runId,
      async () => { commits++; }, assertCurrent,
      () => helper.admitNativeContinuityExecution({ ...successor, ...change })), /replaced its physical requester/);
    assert.equal(commits, 0);
  }
  const receipt = { runId: successor.runId, sessionId: identity.sessionId, turnId: 'native-turn',
    requested: { provider: 'inert', model: 'inert' }, effective: { provider: 'inert', model: 'inert' },
    successfulToolNames: [], terminalDisposition: 'visible' };
  const terminalReply = { disposition: 'visible', text: 'Native finalized result' };
  const result = { meta: { agentMeta: { terminalReceipt: receipt }, terminalReply } };
  const outcome = { delivered: true, requesterVisibleFinalDelivered: true,
    nativeContinuityTerminal: helper.nativeContinuityTerminal(result) };
  for (const entry of entries) entry.requesterSettleWake = state;
  for (const change of [
    entry => { entry.nativeContinuity.admission.runId = 'foreign'; },
    entry => { entry.nativeContinuity.admission.sessionId = 'foreign'; },
    entry => { entry.requesterSettleWake.rearmGeneration = 2; },
    entry => { entry.requesterSettleWake.batchRunIds = ['other']; },
    entry => { entry.killIntent = { requestedAt: 1 }; },
    entry => { entry.killReconciliation = {}; },
    entry => { entry.suppressCompletionDelivery = true; },
  ]) {
    const entry = structuredClone(entries[0]);
    change(entry);
    assert.throws(() => helper.applyNativeContinuitySettlement(entry, outcome), /not bound/);
  }
  for (const bad of [
    { terminalReceipt: { ...receipt, runId: 'foreign' }, terminalReply },
    { terminalReceipt: receipt, terminalReply: { disposition: 'empty' } },
    { terminalReceipt: receipt, terminalReply: { disposition: 'visible', text: 'x'.repeat(4097) } },
  ]) assert.throws(() => helper.applyNativeContinuitySettlement(structuredClone(entries[0]),
    { ...outcome, nativeContinuityTerminal: bad }), /not bound/);
  for (const extra of [{ yielded: true }, { continuationPending: true }, { aborted: true }, { error: {} }]) {
    assert.equal(helper.nativeContinuityTerminal({ meta: { ...result.meta, ...extra } }), undefined);
  }
  const admittedEntries = structuredClone(entries);
  for (const entry of entries) helper.applyNativeContinuitySettlement(entry, outcome);
  assert(entries.every(entry => entry.nativeContinuity.status === 'visible'));
  assert.throws(() => helper.applyNativeContinuityTransition(structuredClone(entries[0]),
    { ...state, attemptCount: 2 }), /cannot be retried/);
  const retry = admittedEntries[0];
  helper.applyNativeContinuityTransition(retry, { ...state, attemptCount: 2 });
  assert.equal(retry.nativeContinuity.status, 'selected');
  assert.equal(retry.nativeContinuity.admission, undefined);
  helper.applyNativeContinuityTransition(retry, state);
  assert.equal(retry.nativeContinuity.batch.attempt, 2,
    'Native preparation rollback must leave proof monotonic and unadmitted without blocking native deferral');
  assert.throws(() => helper.applyNativeContinuityTransition(retry,
    { ...state, nativeContinuityAdmission: successor }), /regressed/);
  helper.applyNativeContinuityTransition(retry,
    { ...state, attemptCount: 2, nativeContinuityAdmission: { ...successor, runId: 'successor-retry' } });
  assert.equal(retry.nativeContinuity.admission.runId, 'successor-retry');
  assert.throws(() => helper.applyNativeContinuityTransition(retry, state), /regressed/);
  const cancelled = structuredClone(entries[0]);
  helper.applyNativeContinuitySettlement(cancelled);
  assert.equal(cancelled.nativeContinuity.status, 'cancelled');
  const rearmed = entries.map(entry => structuredClone(entry));
  helper.selectNativeContinuityBatch(rearmed, identity.runId, state.batchRunIds, 2);
  assert(rearmed.every(entry => entry.nativeContinuity.status === 'selected'
    && entry.nativeContinuity.batch.attempt === 0 && !entry.nativeContinuity.admission));
  assert.throws(() => helper.selectNativeContinuityBatch(rearmed, identity.runId, state.batchRunIds, 1), /regressed/);
  assert(assertions > 0);
  for (const file of Object.keys(FILES)) {
    assert.throws(() => patchNativeContinuationProducer(file, ''), /anchor/);
  }
  assert.throws(() => patchNativeContinuationProducer('unreviewed.mjs', ''), /Unreviewed/);
  const helperFile = path.join(__dirname, '..', 'integrations', 'openclaw', 'native-continuation-producer.mjs');
  const source = fs.readFileSync(helperFile, 'utf8');
  const anchor = 'await current.commit(copyIdentity(identity));';
  assert.equal(source.split(anchor).length, 2);
  const bypass = await import(`data:text/javascript,${encodeURIComponent(source.replace(anchor, 'void current.commit;'))}`);
  let plantedCommits = 0;
  await bypass.withNativeContinuityAdmission(entries, successor.runId,
    async () => { plantedCommits++; }, assertCurrent,
    () => bypass.admitNativeContinuityExecution(successor));
  assert.throws(() => assert.equal(plantedCommits, 1), assert.AssertionError,
    'Removing awaited registry admission must fail the actual commit-before-accept control');
  console.log('Native continuation producer: guarded original identity, commit-before-accept, foreign/privacy/receipt/rearm controls passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
