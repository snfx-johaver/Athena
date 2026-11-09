'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const FILES = {
  'agent-turn-service-BYPyyepV.mjs': 'c482aa65400d214e2a737bfe1fb3e704c1111250de3f0cebe488bfdec2a73739',
  'gateway-caller-context-B7uUpcbg.mjs': '9c774f92e1e2f7e888b844acb5d2c4ebed745636de50050f50bfb20d4b7e5e2b',
  'subagent-registry-BKR5xEUf.mjs': '8f16022334f4f77b8861f49949c68cd9ee0bec17313f5dcabf2a658acd2f62d1',
  'subagent-announce.requester-settle-wake-BOuWAJm0.mjs': '08f64fdfabbbef948ca2adec5220267b8a547a1da6608e630807605b5c5a7201',
  'subagent-announce-delivery-CPJ8Ah6O.mjs': '2ded3ff978f76794400cceaa52c9636c30d36c8f96c6117b0b3a15e2b4311f40',
  'subagent-completion-mutation.kernel-B8NByZr3.mjs': 'ee5997d885aa2b009798efcd45ab77da72703f16a06ae7f089b322c02c54157a',
  'session-request-targets-CENcpsGJ.mjs': 'c6e5dd45f3e656e13fa501d93e2fc31072041080767f0db911d3b405db08a456',
  'chat-send-handler-D6ZFHaia.mjs': 'b1b87b52c325b5b2ef1d2005fac5f6c9f25e0d232977101297323d43d273ad9e',
  'agent-runner-run-DG5k7lnU.mjs': '7f3abebb043f9c866746fa63f73fdeb6bd40ca2752b65cb8d93be042c046f4d3',
};
const HELPER = 'snfx-native-continuation-producer.mjs';
const CANDIDATE_2026_11_1 = Object.freeze({
  files: Object.freeze([
    ['agent-turn-service-Bmd4_Dgg.mjs', 'agent-turn-service-BYPyyepV.mjs',
      'f5018ba4ee4b4cd53b9301d6a4d7e67200c9a5311fb60582f68ad22133fc9fd1',
      '1ff40c6fa1aa108f22815c1f4bef7ccf0751331b0d09d5a83da0206f76fb629c'],
    ['gateway-caller-context-C_CpiC_T.mjs', 'gateway-caller-context-B7uUpcbg.mjs',
      '00fe99afddfb0e37038a322fc70be5b1b06a79b82bf2d30e032f7d05307fbf3c',
      '72e6230aec6b9fdc1c841e84bf4898030baf69886d00d2108aad830c0bfdfbd4'],
    ['subagent-registry-BzwlpgDo.mjs', 'subagent-registry-BKR5xEUf.mjs',
      'f1b13f2138f4bf4a7262a9a6a255efc92e3fd48f093258f54fc9d6d16b6062ff',
      '8ff293076ebc08dc280c4cfe53036cfd93d8b8221b27092e978977c925086f5c'],
    ['subagent-announce.requester-settle-wake-Cq_FnDLT.mjs',
      'subagent-announce.requester-settle-wake-BOuWAJm0.mjs',
      'ebcec2e66954d46243de973ea96a8dc9a16fbe3621e029805952aa554dfc2049',
      '3e5543f58ac8111077100f5a8926f11a6b0d4c4365538a436d5e3f556ac6c305'],
    ['subagent-announce-delivery-CiRpoKGK.mjs', 'subagent-announce-delivery-CPJ8Ah6O.mjs',
      '033f1f55cbb389aabb03f0e0f11183d1e6dc94c61327410e5cbdacb019d2afef',
      '776623cd69a161ad1546b4616528b3fcdd2d98fdd5de61432650177ff4e489fc'],
    ['subagent-completion-mutation.kernel-DVTl9NNe.mjs',
      'subagent-completion-mutation.kernel-B8NByZr3.mjs',
      '51b3607b93327f62f0e4c16cb4ef1b3f2e47107d3c638d151190c56ca1e7112d',
      'ab74223b3b68b9a0c921d091a95debfaac69ce4e6fb7f5b93924a4719e92f6a7'],
    ['session-request-targets-DPiYl0S-.mjs', 'session-request-targets-CENcpsGJ.mjs',
      'f12d06a869cf6f15085074bdfccdd401e85a2d1902c47275fca835bd520804e3',
      '583784b8b8851f517234864a752959525586fa16f121e711e978daef529e4fdb'],
    ['chat-send-handler-MIThaikH.mjs', 'chat-send-handler-D6ZFHaia.mjs',
      '7e0414bebbd28fcc383c702be5ccfd64bc3feaf415d0836c091a025c102d15a8',
      'bbaafdf4a3c942838e9ef661f5dffe88b35734666a041358d15145d8db20771a'],
    ['agent-runner-run-BpDUVqbe.mjs', 'agent-runner-run-DG5k7lnU.mjs',
      '092de76009367c6466e2dc889dd4e64ae7c5a4ba44ee7744af537b057f0e4e45',
      '37f287f122cc67dd193c80059012bd46b644b2085964793fccaf599ecb45bd7d'],
  ].map(entry => Object.freeze(entry))),
  helpers: Object.freeze([
    ['snfx-native-continuation-producer.mjs', 'native-continuation-producer.mjs',
      'c66af58de22207e282058f74bfccef32f02b501d257f1b3425912a465ec20c52'],
    ['snfx-native-continuation-read.mjs', 'native-continuation-read.mjs',
      'e04aed41db9c450360cb17add585bd67cd4c4059b33e9636c7580458a6365020'],
  ].map(entry => Object.freeze(entry))),
  support: Object.freeze([
    ['incognito-session-key-BWpn88lo.mjs',
      '2541c7ae2c877cee57e2142d01fa74ea638fa47881b584eb55cf6b17d1dc13ec'],
  ].map(entry => Object.freeze(entry))),
});

function once(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Native continuation producer anchor missing or ambiguous');
  return source.replace(before, after);
}

function requireHash(bytes, expected, name) {
  if (createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new Error(`Unqualified native continuation candidate owner: ${name}`);
  }
}

function patchNativeContinuationProducer(file, source) {
  if (!Object.hasOwn(FILES, file)) throw new Error('Unreviewed native continuation producer');
  if (file === 'agent-turn-service-BYPyyepV.mjs') {
    source = `import { admitNativeContinuityExecution, bindNativeContinuityExecution } from './${HELPER}';\n` + source;
    source = once(source, '\t\tfollowupCompletion?.markAccepted(params.runId);',
      `\t\tconst continuityEntry = params.assertGatewayWorkAdmissionAllowed();
\t\tconst nativeContinuityBinding = continuityEntry?.sessionId === params.getAdmittedSessionId()
\t\t\t&& typeof continuityEntry.lifecycleRevision === "string" ? {
\t\t\trunId: params.runId, sessionKey: params.resolvedSessionKey,
\t\t\tsessionId: continuityEntry.sessionId, sessionLifecycleRevision: continuityEntry.lifecycleRevision,
\t\t\tagentId: params.activeSessionAgentId,
\t\t\tincognito: continuityEntry.incognito === true || isIncognitoSessionKey(params.resolvedSessionKey)
\t\t} : undefined;
\t\tif (nativeContinuityBinding && activeRunAbort.entry) activeRunAbort.entry.sessionLifecycleRevision = nativeContinuityBinding.sessionLifecycleRevision;
\t\tawait admitNativeContinuityExecution(nativeContinuityBinding);
\t\tparams.assertGatewayWorkAdmissionAllowed();
\t\tfollowupCompletion?.markAccepted(params.runId);`);
    source = once(source, '\t\t\toperationalRunInstance,\n\t\t\ttimeoutSeconds,',
      '\t\t\toperationalRunInstance,\n\t\t\tnativeContinuityBinding,\n\t\t\ttimeoutSeconds,');
    source = once(source, '\t\t\t\t\t\t\tonAdmittedRunContext: (admittedRunContext) => {',
      `\t\t\t\t\t\t\tonAdmittedRunContext: (admittedRunContext) => {
\t\t\t\t\t\t\t\tbindNativeContinuityExecution(admittedRunContext, prepared.nativeContinuityBinding, assertDispatchCurrent);`);
  } else if (file === 'gateway-caller-context-B7uUpcbg.mjs') {
    source = `import { nativeContinuityExecution } from './${HELPER}';\n` + source;
    source = once(source, '\t\toperationalRunInstance: params.admittedRunContext.operationalRunInstance,',
      '\t\toperationalRunInstance: params.admittedRunContext.operationalRunInstance,\n'
        + '\t\tnativeContinuity: nativeContinuityExecution(params.admittedRunContext),');
    source = once(source, '\t\t...operationalRunInstance ? { operationalRunInstance } : {},',
      '\t\t...operationalRunInstance ? { operationalRunInstance } : {},\n'
        + '\t\t...inheritedValue("nativeContinuity") ? { nativeContinuity: inheritedValue("nativeContinuity") } : {},');
  } else if (file === 'subagent-registry-BKR5xEUf.mjs') {
    source = `import { nativeYieldOrigin, selectNativeContinuityBatch } from './${HELPER}';\n` + source;
    source = once(source, 'm as withoutGatewayToolCallerIdentity, t as captureGatewayToolCallerAssertion',
      'm as withoutGatewayToolCallerIdentity, o as getGatewayToolCallerIdentity, t as captureGatewayToolCallerAssertion');
    source = once(source, '\t\tconst preparedAuthority = prepareRequesterCronAuthority(params) ?? null;',
      '\t\tconst nativeContinuityOrigin = nativeYieldOrigin(getGatewayToolCallerIdentity(), params);\n'
        + '\t\tconst preparedAuthority = prepareRequesterCronAuthority(params) ?? null;');
    source = once(source, '\t\t\tresult = await config.markRequesterYielded({\n\t\t\t\t...params,',
      '\t\t\tresult = await config.markRequesterYielded({\n\t\t\t\t...params,\n\t\t\t\tnativeContinuityOrigin,');
    source = once(source, '\t\t\t\tfor (const entry of entries) entry.requesterTurnYielded = true;',
      `\t\t\t\tfor (const entry of entries) {
\t\t\t\t\tentry.requesterTurnYielded = true;
\t\t\t\t\tif (params.nativeContinuityOrigin && !entry.nativeContinuity) entry.nativeContinuity = structuredClone(params.nativeContinuityOrigin);
\t\t\t\t}`);
    source = once(source, '\t\t\tif (pauseRequester) {\n\t\t\t\tpauseRequester.completion',
      '\t\t\tif (needsCohortRelease && rearmGeneration !== undefined) '
        + 'selectNativeContinuityBatch(entries, requesterTurnRunId, batchRunIds, rearmGeneration);\n'
        + '\t\t\tif (pauseRequester) {\n\t\t\t\tpauseRequester.completion');
  } else if (file === 'subagent-announce.requester-settle-wake-BOuWAJm0.mjs') {
    source = `import { withNativeContinuityAdmission } from './${HELPER}';\n` + source;
    source = once(source, '\t\t\tconst dispatch = () => subagentRuns.runWithCompletionBatchAuthority(settledBatch, () => withRequesterCronAuthority({',
      `\t\t\tconst nativeDispatch = () => subagentRuns.runWithCompletionBatchAuthority(settledBatch, () => withRequesterCronAuthority({`);
    source = once(source, '\t\t\tdelivery = await withSubagentProgressDraft(settledBatch, directIdempotencyKey,',
      `\t\t\tconst dispatch = () => withNativeContinuityAdmission(settledBatch, directIdempotencyKey,
\t\t\t\tasync identity => {
\t\t\t\t\tawait transitionBatch({ ...state, nativeContinuityAdmission: identity });
\t\t\t\t\tif (!refreshBatch()) throw new Error("Native continuation admission lost its batch");
\t\t\t\t}, () => {
\t\t\t\t\tif (!isSourceSessionEffectsAllowed()) throw new Error("Native continuation source changed before admission");
\t\t\t\t}, nativeDispatch);
\t\t\tdelivery = await withSubagentProgressDraft(settledBatch, directIdempotencyKey,`);
  } else if (file === 'subagent-announce-delivery-CPJ8Ah6O.mjs') {
    source = `import { nativeContinuityTerminal } from './${HELPER}';\n` + source;
    source = once(source, '\t\t\treturn buildRequesterCompletionDeliveryResult(requesterVisibleFinalCommitted, directAnnounceResult?.meta?.finalAssistantVisibleText);',
      `\t\t\tconst delivery = buildRequesterCompletionDeliveryResult(requesterVisibleFinalCommitted, directAnnounceResult?.meta?.finalAssistantVisibleText);
\t\t\tconst nativeTerminal = requesterVisibleFinalCommitted && nativeContinuityTerminal(directAnnounceResult);
\t\t\treturn nativeTerminal ? { ...delivery, nativeContinuityTerminal: nativeTerminal } : delivery;`);
  } else if (file === 'subagent-completion-mutation.kernel-B8NByZr3.mjs') {
    source = patchNativeContinuityKernel(source);
  } else if (file === 'chat-send-handler-D6ZFHaia.mjs') {
    source = `import { bindNativeContinuityExecution } from './${HELPER}';\n` + source;
    source = once(source, '\tconst sessionBinding = activeRunAbort.entry;\n\tconst onSessionPrepared',
      '\tconst sessionBinding = activeRunAbort.entry;\n'
        + '\tconst continuityEntry = admittedSessionEntry ?? initialSessionEntry;\n'
        + '\tif (continuityEntry?.sessionId === sessionBinding.sessionId) sessionBinding.sessionLifecycleRevision = continuityEntry.lifecycleRevision;\n'
        + '\tconst onSessionPrepared');
    source = once(source, '\t\tsessionBinding.sessionId = binding.sessionId;\n\t};',
      '\t\tsessionBinding.sessionId = binding.sessionId;\n'
        + '\t\tif (typeof binding.lifecycleRevision === "string") sessionBinding.sessionLifecycleRevision = binding.lifecycleRevision;\n'
        + '\t\telse delete sessionBinding.sessionLifecycleRevision;\n\t};');
    source = once(source, '\t\t\t\t\tdashboardReadAdmission,\n\t\t\t\t\tskillLibraryAuthoring,',
      `\t\t\t\t\tdashboardReadAdmission,
\t\t\t\t\tonAdmittedRunContext: (admittedRunContext) => {
\t\t\t\t\t\tconst owner = admission.sessionBinding;
\t\t\t\t\t\tif (typeof owner?.sessionLifecycleRevision !== "string" || !owner.sessionLifecycleRevision.trim() || isIncognitoSessionKey(owner.sessionKey)) return;
\t\t\t\t\t\tconst identity = { runId: clientRunId, sessionKey: owner.sessionKey, sessionId: owner.sessionId,
\t\t\t\t\t\t\tsessionLifecycleRevision: owner.sessionLifecycleRevision, agentId };
\t\t\t\t\t\tbindNativeContinuityExecution(admittedRunContext, identity, () => {
\t\t\t\t\t\t\tadmission.assertWorkAdmissionCurrent();
\t\t\t\t\t\t\tif (admittedRunContext.operationalRunInstance.runId !== clientRunId
\t\t\t\t\t\t\t\t|| context.chatAbortControllers.get(clientRunId) !== owner
\t\t\t\t\t\t\t\t|| activeRunAbort.entry !== owner || owner.sessionId !== identity.sessionId
\t\t\t\t\t\t\t\t|| owner.sessionLifecycleRevision !== identity.sessionLifecycleRevision) {
\t\t\t\t\t\t\t\tthrow new Error("Native chat continuation no longer owns its admitted physical session");
\t\t\t\t\t\t\t}
\t\t\t\t\t\t});
\t\t\t\t\t},
\t\t\t\t\tskillLibraryAuthoring,`);
  } else if (file === 'agent-runner-run-DG5k7lnU.mjs') {
    source = once(source, '\t\t\t\t\t\tadmittedRunContext.current = context;\n\t\t\t\t\t\texecutionParams.followupRun.run.skillLibraryAuthoring?.bind(context);',
      '\t\t\t\t\t\tadmittedRunContext.current = context;\n'
        + '\t\t\t\t\t\texecutionParams.opts?.onAdmittedRunContext?.(context);\n'
        + '\t\t\t\t\t\texecutionParams.followupRun.run.skillLibraryAuthoring?.bind(context);');
  } else {
    source = "import { readNativeContinuation } from './snfx-native-continuation-read.mjs';\n" + source;
    source = once(source, '\t\tconst { session, ...result } = projectAgentJobObservation(snapshot);',
      `\t\tconst { session, ...result } = projectAgentJobObservation(snapshot);
\t\tif (result.yielded === true) result.continuation = await readNativeContinuation(runId, session);`);
  }
  return source;
}

function patchNativeContinuityKernel(source) {
  source = `import { applyNativeContinuityTransition, applyNativeContinuitySettlement } from './${HELPER}';\n`
    + "import { archiveNativeContinuity } from './snfx-native-continuity-sql.mjs';\n" + source;
  source = once(source, '\tfor (const { subagent, queued, retire } of mutations) {',
    '\tfor (const { subagent, queued, retire } of mutations) {\n'
      + '\t\tarchiveNativeContinuity(database.db, [bindSubagentRunRecord(subagent)], []);');
  source = once(source, '\t\t\tif (params.operation.kind === "complete") return {',
    '\t\t\tif (params.operation.kind === "complete") applyNativeContinuitySettlement(subagent);\n'
      + '\t\t\tif (params.operation.kind === "complete") return {');
  source = once(source, '\t\t\ttransitionRequesterSettleWakeState(subagent, params.operation.state);',
    '\t\t\tapplyNativeContinuityTransition(subagent, params.operation.state);\n'
      + '\t\t\ttransitionRequesterSettleWakeState(subagent, params.operation.state);');
  source = once(source, '\t\tmutation.retire = completeRequesterSettleWakeState(mutation.subagent);',
    '\t\tapplyNativeContinuitySettlement(mutation.subagent, params.outcome);\n'
      + '\t\tmutation.retire = completeRequesterSettleWakeState(mutation.subagent);');
  return source;
}

function patchNativeContinuityKernel2026111(source) {
  source = `import { applyNativeContinuityTransition, applyNativeContinuitySettlement } from './${HELPER}';\n` + source;
  source = once(source, '\t\t\tif (params.operation.kind === "complete") return {',
    '\t\t\tif (params.operation.kind === "complete") applyNativeContinuitySettlement(subagent);\n'
      + '\t\t\tif (params.operation.kind === "complete") return {');
  source = once(source, '\t\t\ttransitionRequesterSettleWakeState(subagent, params.operation.state);',
    '\t\t\tapplyNativeContinuityTransition(subagent, params.operation.state);\n'
      + '\t\t\ttransitionRequesterSettleWakeState(subagent, params.operation.state);');
  return once(source, '\t\tmutation.retire = completeRequesterSettleWakeState(mutation.subagent);',
    '\t\tapplyNativeContinuitySettlement(mutation.subagent, params.outcome);\n'
      + '\t\tmutation.retire = completeRequesterSettleWakeState(mutation.subagent);');
}

function prepareNativeContinuationProducerPatch(root, staged = []) {
  const outputs = [];
  for (const [file, hash] of Object.entries(FILES)) {
    const target = path.join(root, 'dist', file);
    const bytes = fs.readFileSync(target);
    if (createHash('sha256').update(bytes).digest('hex') !== hash) {
      throw new Error(`Unqualified native continuation owner: ${file}`);
    }
    const prepared = staged.find(([existing]) => existing === target);
    outputs.push([target, patchNativeContinuationProducer(file, prepared?.[1] ?? bytes.toString('utf8'))]);
  }
  outputs.push([path.join(root, 'dist', HELPER),
    fs.readFileSync(path.join(__dirname, 'native-continuation-producer.mjs'), 'utf8')]);
  outputs.push([path.join(root, 'dist', 'snfx-native-continuation-read.mjs'),
    fs.readFileSync(path.join(__dirname, 'native-continuation-read.mjs'), 'utf8')]);
  return outputs;
}

function patchNativeContinuationProducer2026111(oldName, source) {
  if (oldName === 'subagent-completion-mutation.kernel-B8NByZr3.mjs') {
    return patchNativeContinuityKernel2026111(source);
  }
  if (oldName === 'agent-runner-run-DG5k7lnU.mjs') {
    return once(source, '\t\tadmittedRunContext.current = context;\n'
      + '\t\tparams.followupRun.run.skillLibraryAuthoring?.bind(context);',
    '\t\tadmittedRunContext.current = context;\n'
      + '\t\tparams.opts?.onAdmittedRunContext?.(context);\n'
      + '\t\tparams.followupRun.run.skillLibraryAuthoring?.bind(context);');
  }
  return patchNativeContinuationProducer(oldName, source);
}

function prepareNativeContinuationProducerPatch2026111(root, staged = []) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.11.1') {
    throw new Error('Only qualified OpenClaw 2026.11.1 native continuation producers are supported');
  }
  const dist = path.join(root, 'dist');
  for (const [name, expected] of CANDIDATE_2026_11_1.support) {
    requireHash(fs.readFileSync(path.join(dist, name)), expected, `candidate continuation support ${name}`);
  }
  const outputs = [];
  for (const [name, oldName, before, after] of CANDIDATE_2026_11_1.files) {
    const file = path.join(dist, name);
    const prepared = staged.find(([target]) => target === file);
    const bytes = prepared ? Buffer.from(prepared[1]) : fs.readFileSync(file);
    requireHash(bytes, before, name);
    const content = patchNativeContinuationProducer2026111(oldName, bytes.toString('utf8'));
    requireHash(content, after, `patched ${name}`);
    outputs.push([file, content]);
  }
  for (const [name, sourceName, expected] of CANDIDATE_2026_11_1.helpers) {
    let content = fs.readFileSync(path.join(__dirname, sourceName), 'utf8');
    if (name === 'snfx-native-continuation-read.mjs') {
      content = once(content,
        "import { t as executeExistingOpenClawStateRead } from './openclaw-state-db-readonly-BIkj_Itn.mjs';",
        "import { executeExistingOpenClawStateRead } from './openclaw-state-db-readonly-DsH78RDc.mjs';");
      content = once(content,
        "import { r as isIncognitoSessionKey } from './session-key-CmZ4o9-l.mjs';",
        "import { i as isIncognitoSessionKey } from './incognito-session-key-BWpn88lo.mjs';");
    }
    requireHash(content, expected, `candidate helper ${name}`);
    const file = path.join(dist, name);
    if (fs.existsSync(file)) throw new Error(`OpenClaw 2026.11.1 continuation helper already exists: ${name}`);
    outputs.push([file, content]);
  }
  return outputs;
}

module.exports = { FILES, HELPER, patchNativeContinuationProducer, patchNativeContinuityKernel,
  CANDIDATE_2026_11_1, patchNativeContinuityKernel2026111, patchNativeContinuationProducer2026111,
  prepareNativeContinuationProducerPatch, prepareNativeContinuationProducerPatch2026111 };
