'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const producer = require('../integrations/openclaw/native-continuation-producer.cjs');
const reset = require('../integrations/openclaw/native-continuation-reset.cjs');
const { AsyncLocalStorage } = require('node:async_hooks');

function section(source, start, end) {
  assert.equal(source.split(start).length, 2, `Unique native source start: ${start}`);
  const offset = source.indexOf(start);
  const stop = source.indexOf(end, offset + start.length);
  assert(stop > offset, `Native source end: ${end}`);
  return source.slice(offset, stop);
}
function compile(source, dependencies, expression) {
  return vm.compileFunction(`${source}\nreturn ${expression};`, Object.keys(dependencies))(...Object.values(dependencies));
}

async function qualifyChatRoot(root, sources, helper, withCaller, callerFactory, binding, assertCurrent, readCaller) {
  const source = sources['chat-send-handler-D6ZFHaia.mjs'];
  const entry = { sessionKey: binding.sessionKey, sessionId: binding.sessionId, agentId: binding.agentId };
  const controllers = new Map([[binding.runId, entry]]);
  const lifecycle = () => 'boot';
  const prepared = compile(section(source, 'function bindChatSendPreparedSession(params) {', '//#endregion'), {
    getAgentEventLifecycleGeneration: lifecycle, isChatAbortControllerEntryAbortable: () => true,
    createAbortError: message => new Error(message), adoptExecRequestSession: () => {},
  }, 'bindChatSendPreparedSession')({
    sessionBinding: entry, sessionKey: binding.sessionKey, clientRunId: binding.runId,
    chatAbortControllers: controllers, lifecycleGeneration: 'boot', admission: { isActive: () => true },
  });
  const getReplyBytes = fs.readFileSync(path.join(root, 'dist', 'get-reply-CP54WE8n.mjs'));
  assert.equal(createHash('sha256').update(getReplyBytes).digest('hex'),
    'c76bfe7b1e630b2d3df70543a0d56561d45fbdf15fc56cdc4eb1f52fcf176f09', 'Actual original chat prepared-session producer');
  const getReply = getReplyBytes.toString('utf8');
  const prepareSource = section(getReply, '\tresolvedOpts?.onSessionPrepared?.({', '\n\tif (opts?.isHeartbeat');
  compile(prepareSource, { resolvedOpts: { onSessionPrepared: prepared }, sessionKey: binding.sessionKey,
    sessionId: binding.sessionId, sessionEntry: { lifecycleRevision: binding.sessionLifecycleRevision },
    storePath: 'synthetic-agent-store' }, 'undefined');
  assert.equal(entry.sessionLifecycleRevision, binding.sessionLifecycleRevision,
    'The actual guarded callback must preserve physical identity and session lifecycle together');
  const callback = compile(`const opts = { ${section(source, 'onAdmittedRunContext: (admittedRunContext) => {',
    '\n\t\t\t\t\tskillLibraryAuthoring,')} };`, {
    admission: { sessionBinding: entry, assertWorkAdmissionCurrent: assertCurrent },
    activeRunAbort: { entry }, context: { chatAbortControllers: controllers }, clientRunId: binding.runId,
    agentId: binding.agentId, isIncognitoSessionKey: key => key.startsWith('incognito:'),
    bindNativeContinuityExecution: helper.bindNativeContinuityExecution,
  }, 'opts.onAdmittedRunContext');
  const nativeContext = { operationalRunInstance: { runId: binding.runId } };
  const runnerCallback = compile(`const admission = { ${section(sources['agent-runner-run-DG5k7lnU.mjs'],
    'onAdmitted: (context) => {', '\n\t\t\t\t});')} };`, {
    bindGatewayContextResolver: () => {}, gatewayContextResolver: undefined, admittedRunContext: {},
    executionParams: { opts: { onAdmittedRunContext: callback }, followupRun: { run: {} } },
  }, 'admission.onAdmitted');
  runnerCallback(nativeContext);
  const caller = callerFactory({ agentId: binding.agentId, sessionKey: binding.sessionKey, admittedRunContext: nativeContext });
  const params = { requesterTurnRunId: binding.runId, requesterSessionKey: binding.sessionKey, requesterAgentId: binding.agentId };
  const origin = await withCaller(caller, () => helper.nativeYieldOrigin(readCaller(), params));
  assert(origin, 'The actual original chat admitted callback must reach yield identity');
  for (const change of [() => controllers.set(binding.runId, {}), () => { entry.sessionId = 'replacement'; },
    () => { entry.sessionLifecycleRevision = 'reset'; }]) {
    controllers.set(binding.runId, entry);
    entry.sessionId = binding.sessionId;
    entry.sessionLifecycleRevision = binding.sessionLifecycleRevision;
    change();
    assert.throws(() => helper.nativeYieldOrigin(caller, params), /physical session/);
  }
  controllers.set(binding.runId, entry);
  entry.sessionId = binding.sessionId;
  entry.sessionLifecycleRevision = binding.sessionLifecycleRevision;
  prepared({ sessionKey: binding.sessionKey, sessionId: binding.sessionId });
  assert.equal(entry.sessionLifecycleRevision, undefined, 'Missing prepared lifecycle invalidates former proof even without physical change');
  const legacyContext = { operationalRunInstance: { runId: binding.runId } };
  runnerCallback(legacyContext);
  assert.equal(helper.nativeContinuityExecution(legacyContext), undefined);
  return origin;
}

function qualifyDispatchFactory(root, admit, binding, committed) {
  const pins = {
    'internal-facade-Bgzq2Q3d.mjs': '885908ee64237d91835228674c520559e3ef8e0d58d3b1d30578debdb40853f9',
    'agent-turn-service-CE1jerF4.mjs': 'b339ac26e2b5267546531e2cc8460e14b8fa4161ade6414e7e84aa86bbcdb86c',
    'async-work-scope-DDiH0P7W.mjs': '5cd26e4c57c111ff8d2f7d053e0edcf213fb42efe9c80c310d0826d1380fd61e',
    'server-connection-work-C5HxifsO.mjs': '53d7a4e1997b37c1c2effbca73ad84c3bd83870d673d54cf5c1876632415a61e',
    'sqlite-readonly-worker-context-CtZdPPcK.mjs': '0a415d756ed0dcb4cc0cc9e8cd5d7b10f5c5838349b98552c1242d7eefcb2cae',
    'context--Udo7h6Q.mjs': 'ac3686abe41d083f782304e96165b1374297ad722f1ae4cadea7fd9d64ab2f55',
  };
  const sources = Object.fromEntries(Object.entries(pins).map(([name, hash]) => {
    const bytes = fs.readFileSync(path.join(root, 'dist', name));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, `Actual dispatch owner: ${name}`);
    return [name, bytes.toString('utf8')];
  }));
  assert.match(sources['agent-turn-service-CE1jerF4.mjs'],
    /import \{ t as createAgentTurnService \} from "\.\/agent-turn-service-BYPyyepV\.mjs";/);
  const createDeferredCore = () => Promise.withResolvers();
  const AsyncWorkScope = compile(section(sources['async-work-scope-DDiH0P7W.mjs'],
    'var AsyncWorkScope = class', '/** Inspect retained scopes'), {
    currentWorkScope: new AsyncLocalStorage(), currentWorkScopeAncestry: new AsyncLocalStorage(), createDeferredCore,
  }, 'AsyncWorkScope');
  const captureSqliteReadOnlyWorkerScope = compile(section(sources['sqlite-readonly-worker-context-CtZdPPcK.mjs'],
    'function captureSqliteReadOnlyWorkerScope()', '//#endregion'), {
    readOnlyWorkerScope: new AsyncLocalStorage(),
  }, 'captureSqliteReadOnlyWorkerScope');
  const spawn = compile(section(sources['context--Udo7h6Q.mjs'],
    'function runWithSpawnBroker(', '//#endregion'), {
    context: new AsyncLocalStorage(), gatewayStartupDisabled: false,
  }, '({ runWithSpawnBroker, getSpawnBroker })');
  const GatewayConnectionWork = compile(section(sources['server-connection-work-C5HxifsO.mjs'],
    'var GatewayConnectionWork = class', '//#endregion'), {
    AsyncWorkScope, captureSqliteReadOnlyWorkerScope, ...spawn, createDeferredCore,
  }, 'GatewayConnectionWork');
  const work = new GatewayConnectionWork();
  const dependencies = {
    createDeferredCore, getAgentEventLifecycleGeneration: () => 'boot',
    throwIfGatewayDispatchAborted: () => {}, authorizeGatewayRequestPreDispatch: async () => ({}),
    validateGatewayMethodParams: () => undefined, validateAgentParams: () => true,
    runWithGatewayRequestEnvelope: async (_method, _client, run) => run(),
    waitForGatewayDispatch: (_method, result) => result,
    unwrapGatewayMethodDispatchResponse: (_method, response) => {
      assert.equal(response.ok, true);
      return response.payload;
    },
    load: async name => {
      if (name === './agent-request-preflight-CtqYCXhw.mjs') return { prepareAgentRequestPreflight: params => params };
      if (name === './principal-C_mbCoNl.mjs') return {
        captureAgentTurnPrincipal: () => ({}), resolveAgentTurnRunObserver: () => undefined,
      };
      assert.equal(name, './agent-turn-service-CE1jerF4.mjs');
      return { createAgentTurnService: () => ({ startTurn: async ({ io }) => {
        await admit({ runId: binding.runId, resolvedSessionKey: binding.sessionKey, activeSessionAgentId: binding.agentId,
          getAdmittedSessionId: () => binding.sessionId,
          assertGatewayWorkAdmissionAllowed: () => ({ sessionId: binding.sessionId, lifecycleRevision: binding.sessionLifecycleRevision }) });
        committed();
        io.emitAcceptance([true, { runId: binding.runId, status: 'accepted' }]);
        io.emitFinal([true, { runId: binding.runId, status: 'ok' }]);
      } }) };
    },
  };
  const facadeFactory = compile(section(sources['internal-facade-Bgzq2Q3d.mjs'],
    'function createInternalAgentTurnFacade(options) {', '//#endregion').replace(/\bimport\(/g, 'load('),
  dependencies, 'createInternalAgentTurnFacade');
  const facade = facadeFactory({ getContext: () => ({
    trackExecution: run => work.track(run), chatAbortControllers: new Map(),
  }), getMethodRegistry: () => ({}) });
  return () => facade.dispatch({ idempotencyKey: binding.runId, sessionKey: binding.sessionKey,
    expectedExistingSessionId: binding.sessionId, agentId: binding.agentId }, { expectFinal: true });
}

async function qualify(root) {
  const sources = {};
  for (const [file, hash] of Object.entries(producer.FILES)) {
    const bytes = fs.readFileSync(path.join(root, 'dist', file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, `Pinned owner: ${file}`);
    const patched = producer.patchNativeContinuationProducer(file, bytes.toString('utf8'));
    const syntax = spawnSync(process.execPath, ['--input-type=module', '--check'],
      { input: patched, encoding: 'utf8', timeout: 30000 });
    assert.equal(syntax.status, 0, syntax.stderr);
    sources[file] = patched;
  }
  const resetSources = {};
  for (const [file, hash] of Object.entries(reset.FILES)) {
    const bytes = fs.readFileSync(path.join(root, 'dist', file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, `Pinned reset owner: ${file}`);
    const patched = reset.patchNativeContinuityReset(file, bytes.toString('utf8'));
    const syntax = spawnSync(process.execPath, ['--input-type=module', '--check'],
      { input: patched, encoding: 'utf8', timeout: 30000 });
    assert.equal(syntax.status, 0, syntax.stderr);
    assert.throws(() => reset.patchNativeContinuityReset(file, ''), /anchor missing/);
    resetSources[file] = patched;
  }
  let locked = false;
  let revokeFails = false;
  const resetEvents = [];
  const resetOwner = compile(section(resetSources['session-accessor.sqlite-deletion-Db73CZM2.mjs'],
    'async function withSqliteSessionMutations(', '/** Called only at the synchronous SQL edge'), {
    parseAgentSessionKey: () => ({ agentId: 'main' }),
    isCompetingSessionWorkAdmissionActive: () => false,
    captureAgentHarnessSessionContextResets: () => undefined,
    toDatabaseOptions: scope => scope, deletions: new AsyncLocalStorage(),
    runExclusiveSessionLifecycleMutation: async (kind, options) => {
      assert.equal(kind, 'delete-prepare');
      assert.deepEqual(options.identities, ['agent:main:qualified', 'physical']);
      locked = true;
      try { return await options.run(); } finally { locked = false; }
    },
    revokeNativeContinuityBeforeReset: async (scope, targets, check) => {
      assert(locked, 'Revocation must run inside the actual native lifecycle lease');
      check();
      assert.equal(targets[0].lifecycleRevision, 'birth');
      if (revokeFails) throw new Error('native revocation unavailable');
      resetEvents.push('durable-revocation');
    },
  }, 'withSqliteSessionMutations');
  const resetScope = { agentId: 'main', path: 'synthetic-agent', ownerStorePath: 'synthetic-agent' };
  const resetEntry = [{ sessionKey: 'agent:main:qualified', entry: { sessionId: 'physical', lifecycleRevision: 'birth' } }];
  const resetOptions = { contextReset: true, assertSourceCurrent: () => assert(locked) };
  await resetOwner(resetScope, resetEntry, () => { resetEvents.push('agent-reset'); }, resetOptions);
  assert.deepEqual(resetEvents, ['durable-revocation', 'agent-reset']);
  resetEvents.length = 0;
  revokeFails = true;
  await assert.rejects(resetOwner(resetScope, resetEntry, () => resetEvents.push('agent-reset'), resetOptions),
    /revocation unavailable/);
  assert.deepEqual(resetEvents, [], 'Native reset cannot precede failed journal revocation');
  revokeFails = false;
  await assert.rejects(resetOwner(resetScope, resetEntry, () => { throw new Error('native reset rollback'); }, resetOptions),
    /reset rollback/);
  assert.deepEqual(resetEvents, ['durable-revocation'], 'Reset rollback cannot restore a retired continuity generation');
  const helper = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'native-continuation-producer.mjs')));
  let current = true;
  const assertCurrent = () => { if (!current) throw new Error('native source retired'); };
  const binding = { runId: 'original', sessionKey: 'agent:main:qualified', sessionId: 'physical',
    sessionLifecycleRevision: 'birth', agentId: 'main' };
  const admitted = {};
  const turn = sources['agent-turn-service-BYPyyepV.mjs'];
  const acceptanceSource = section(turn, '\t\tconst continuityEntry = params.assertGatewayWorkAdmissionAllowed();',
    '\t\tfollowupCompletion?.markAccepted(params.runId);');
  const admit = compile(`return async params => { ${acceptanceSource} return nativeContinuityBinding; };`,
    { admitNativeContinuityExecution: helper.admitNativeContinuityExecution,
      isIncognitoSessionKey: () => false, activeRunAbort: { entry: {} } }, 'undefined');
  const prepared = { nativeContinuityBinding: await admit({
    runId: binding.runId, resolvedSessionKey: binding.sessionKey, activeSessionAgentId: binding.agentId,
    getAdmittedSessionId: () => binding.sessionId,
    assertGatewayWorkAdmissionAllowed: () => { assertCurrent(); return { sessionId: binding.sessionId,
      lifecycleRevision: binding.sessionLifecycleRevision }; },
  }) };
  const callbackSource = section(turn, 'onAdmittedRunContext: (admittedRunContext) => {',
    '\n\t\t\t\t\t\t\tinternalDeliveryMediaUrls:').replace(/,\s*$/, '');
  const callback = compile(`const owner = { ${callbackSource} };`, {
    prepared, assertDispatchCurrent: assertCurrent,
    bindNativeContinuityExecution: helper.bindNativeContinuityExecution,
    skillLibraryAuthoring: undefined, bindGatewayContextResolver: () => {},
    params: { context: { resolveGatewayContext() {} } }, getAdmittedRunDelegatedAuthority: () => ({}),
  }, 'owner.onAdmittedRunContext');
  prepared.activeRunAbort = { registered: false };
  callback(admitted);
  const callerSource = section(sources['gateway-caller-context-B7uUpcbg.mjs'],
    'function createAdmittedGatewayToolCallerIdentity(params) {', 'function getGatewayToolCallerIdentity()');
  const callerFactory = compile(callerSource, {
    nativeContinuityExecution: helper.nativeContinuityExecution,
    getAdmittedRunDelegatedAuthority: () => ({}), readAdmittedRunOperatorAuthority: () => ({}),
    bindGatewayToolContextResolver: () => undefined, getGatewayContextResolver: () => undefined,
    composeReceiptAuthority: () => assertCurrent, captureAdmittedRunActiveAssertion: () => assertCurrent,
  }, 'createAdmittedGatewayToolCallerIdentity');
  admitted.operationalRunInstance = { runId: binding.runId };
  const caller = callerFactory({ agentId: binding.agentId, sessionKey: binding.sessionKey, admittedRunContext: admitted });
  const gatewayToolCallerStorage = new AsyncLocalStorage();
  const withCaller = compile(section(sources['gateway-caller-context-B7uUpcbg.mjs'],
    'async function withGatewayToolCallerIdentity(identity, run) {',
    '/** Narrows one host-owned approval call'), {
    gatewayToolCallerStorage, composeReceiptAuthority: () => assertCurrent,
    bindGatewayToolContextResolver: () => undefined,
  }, 'withGatewayToolCallerIdentity');
  const normalizedOrigin = await withCaller(caller, () => helper.nativeYieldOrigin(gatewayToolCallerStorage.getStore(),
    { requesterTurnRunId: binding.runId, requesterSessionKey: binding.sessionKey, requesterAgentId: binding.agentId }));
  assert(normalizedOrigin, 'The actual caller normalizer must retain the guarded native binding');
  const origin = await qualifyChatRoot(root, sources, helper, withCaller, callerFactory, binding, assertCurrent,
    () => gatewayToolCallerStorage.getStore());
  assert.equal(origin.requester.sessionId, binding.sessionId);
  const registry = sources['subagent-registry-BKR5xEUf.mjs'];
  const yieldSource = section(registry, 'function selectRequesterTurnChildren(',
    'async function settleRequesterTurnAfterSessionSpawns$1(params)');
  const markYielded = compile(yieldSource, {
    isRequesterCompletionCohortCurrent: () => true, getLatestSubagentRunByChildSessionKeyFromRuns: () => null,
    SubagentRegistryWriteError: Error, SubagentRegistryMutationRejectedError: Error,
    sameRequesterSettleBatch: (left, right) => left.length === right.length,
  }, 'markRequesterTurnYieldedInRuns');
  const entries = ['child-one', 'child-two'].map(runId => ({
    runId, childSessionKey: `agent:main:${runId}`, requesterSessionKey: binding.sessionKey,
    requesterAgentId: binding.agentId, requesterTurnRunId: binding.runId,
    expectsCompletionMessage: true, execution: { status: 'running' },
  }));
  const runs = new Map(entries.map(entry => [entry.runId, entry]));
  const transfer = async operation => {
    operation.validateSelection?.();
    await operation.prepare?.();
    operation.mutate(entries);
    operation.finish?.(entries);
    operation.release?.(entries);
    operation.afterRelease?.(entries);
  };
  const params = { runs, requesterSessionKey: binding.sessionKey, requesterAgentId: binding.agentId,
    requesterTurnRunId: binding.runId, nativeContinuityOrigin: origin, transfer };
  assert.equal(await markYielded(params), 2);
  assert(entries.every(entry => entry.nativeContinuity.originalRunId === binding.runId));
  const settleSource = section(registry, 'async function settleRequesterTurnAfterSessionSpawns$1(params)',
    '//#endregion');
  const noop = () => {};
  const settle = compile(settleSource, {
    selectRequesterTurnChildren: (_runs, _key, _agent, original) => entries.filter(entry => entry.requesterTurnRunId === original),
    compareSubagentRunGeneration: () => 0, isSameSubagentRunOwner: (a, b) => a === b,
    SubagentRegistryWriteError: Error, SubagentRegistryMutationRejectedError: Error,
    nextRearmGeneration: () => 1, isDeepStrictEqual: require('node:util').isDeepStrictEqual,
    isRequesterYieldCohortMember: () => false, selectNativeContinuityBatch: helper.selectNativeContinuityBatch,
    trackSubagentProgressYield: noop, promoteFollowupYield: noop, promoteRequesterCronAuthority: noop,
    promoteRequesterFinalAttachment: noop, markSubagentRunPausedAfterYield: noop, ANNOUNCE_COMPLETION_HARD_EXPIRY_MS: 1000,
  }, 'settleRequesterTurnAfterSessionSpawns$1');
  assert.equal(await settle({ ...params, requesterYielded: true, schedule: noop,
    acceptedSessionSpawns: entries.map(entry => ({ runId: entry.runId, childSessionKey: entry.childSessionKey,
      expectsCompletionMessage: true })) }), true);
  assert(entries.every(entry => !entry.requesterTurnRunId && entry.nativeContinuity.batch.yieldGeneration === 1),
    'Native actual release clears transient requester without dropping durable origin/batch');
  const kernel = section(sources['subagent-completion-mutation.kernel-B8NByZr3.mjs'],
    'function mutateRequesterBatch(database, params) {', 'function reconcileRequesterWake(database, params)');
  const nativeKernel = compile(kernel, {
    readRequesterBatch: (_db, value) => value.entries.map(entry => ({ expected: entry, subagent: entry })),
    commitCompletionMutations: (_db, values) => values,
    transitionRequesterSettleWakeState: (entry, state) => { entry.requesterSettleWake = { ...state }; },
    applyNativeContinuityTransition: helper.applyNativeContinuityTransition,
    applyNativeContinuitySettlement: helper.applyNativeContinuitySettlement,
    completeRequesterSettleWakeState: entry => { delete entry.requesterSettleWake; return true; },
    consumeSubagentPauseNotice: () => false, ensureDeliveryState: entry => (entry.delivery ||= {}),
    clearSubagentPendingDelivery: noop, reconcileRequesterWake: () => { throw new Error('Unexpected replay'); },
  }, 'mutateRequesterBatch');
  const state = { ...entries[0].requesterSettleWake, rearmGeneration: 1, attemptCount: 1,
    batchRunIds: entries.map(entry => entry.runId).sort() };
  nativeKernel({}, { kind: 'requesterWake', operation: { kind: 'transition', state }, entries });
  const successor = { ...binding, runId: 'accepted-successor' };
  const dispatch = qualifyDispatchFactory(root, admit, successor,
    () => assert(entries.every(entry => entry.nativeContinuity.admission?.runId === successor.runId),
      'Actual native facade/tracker admission must commit before acceptance'));
  await helper.withNativeContinuityAdmission(entries, successor.runId, async identity =>
    nativeKernel({}, { kind: 'requesterWake', operation: { kind: 'transition',
      state: { ...state, nativeContinuityAdmission: identity } }, entries }), assertCurrent,
  dispatch);
  assert(entries.every(entry => entry.nativeContinuity.admission.runId === successor.runId));
  const terminalReceipt = { runId: successor.runId, sessionId: binding.sessionId, terminalDisposition: 'visible' };
  const terminalReply = { disposition: 'visible', text: 'Qualified native final answer' };
  nativeKernel({}, { kind: 'requesterBatch', entries, now: 1, outcome: { delivered: true,
    requesterVisibleFinalDelivered: true, nativeContinuityTerminal: { terminalReceipt, terminalReply } } });
  assert(entries.every(entry => entry.nativeContinuity.status === 'visible'
    && !entry.requesterSettleWake), 'Actual kernel preserves finalized proof before native retirement');
  current = false;
  assert.throws(() => helper.nativeYieldOrigin(caller, params), /retired/);
  console.log('PASS pinned native full-module syntax and actual admission/caller/yield/release/kernel producer source; synthetic/offline only');
}

if (require.main === module) qualify(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { qualify };
