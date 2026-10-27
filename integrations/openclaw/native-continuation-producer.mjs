import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';

const executions = new WeakMap();
const admissions = new AsyncLocalStorage();
const text = value => typeof value === 'string' && value.trim() && value.length <= 1000;
const identityValid = value => value && ['runId', 'sessionKey', 'sessionId',
  'sessionLifecycleRevision', 'agentId'].every(key => text(value[key]));
const privateSession = value => value?.incognito === true;
const sameRequester = (identity, requester) => identity.sessionKey === requester.sessionKey
  && identity.sessionId === requester.sessionId && identity.agentId === requester.agentId
  && identity.sessionLifecycleRevision === requester.sessionLifecycleRevision;
const copyIdentity = value => Object.freeze(Object.fromEntries(['runId', 'sessionKey', 'sessionId',
  'sessionLifecycleRevision', 'agentId'].map(key => [key, value[key]])));

export function bindNativeContinuityExecution(context, binding, assertCurrent) {
  if (!binding || privateSession(binding)) return;
  if (!identityValid(binding) || typeof assertCurrent !== 'function') throw new Error('Native continuity admission identity is invalid');
  assertCurrent();
  executions.set(context, Object.freeze({ binding: copyIdentity(binding), assertCurrent }));
}

export function nativeContinuityExecution(context) {
  return executions.get(context);
}

export function nativeYieldOrigin(caller, params) {
  const retained = caller?.nativeContinuity;
  if (!retained) return;
  retained.assertCurrent();
  const identity = retained.binding;
  if (identity.runId !== params.requesterTurnRunId || identity.sessionKey !== params.requesterSessionKey
      || identity.agentId !== params.requesterAgentId || caller.operationalRunInstance?.runId !== identity.runId) {
    throw new Error('Native continuity yield does not own the admitted requester');
  }
  const { runId, ...requester } = identity;
  return { version: 1, originalRunId: runId, requester, status: 'selected' };
}

export function selectNativeContinuityBatch(entries, originalRunId, runIds, yieldGeneration) {
  if (!entries.some(entry => entry.nativeContinuity)) return;
  const first = entries[0]?.nativeContinuity;
  if (!first || first.originalRunId !== originalRunId || !Number.isSafeInteger(yieldGeneration)
      || yieldGeneration < 1 || !Array.isArray(runIds) || !runIds.length || runIds.length > 128
      || new Set(runIds).size !== runIds.length
      || entries.length !== runIds.length || entries.some(entry => !runIds.includes(entry.runId)
        || !isDeepStrictEqual(entry.nativeContinuity?.requester, first.requester)
        || entry.nativeContinuity?.originalRunId !== originalRunId)) {
    throw new Error('Native continuity selected cohort lost its original requester');
  }
  for (const entry of entries) {
    const previous = entry.nativeContinuity;
    if (previous.batch?.yieldGeneration > yieldGeneration) throw new Error('Native continuity yield generation regressed');
    if (previous.batch?.yieldGeneration === yieldGeneration) {
      if (!isDeepStrictEqual(previous.batch.runIds, [...runIds].sort())) throw new Error('Native continuity yield membership changed');
      continue;
    }
    entry.nativeContinuity = { version: 1, originalRunId, requester: { ...first.requester },
      batch: { runIds: [...runIds].sort(), yieldGeneration, attempt: 0 }, status: 'selected' };
  }
}

export async function withNativeContinuityAdmission(entries, runId, commit, assertCurrent, dispatch) {
  const records = entries.map(entry => entry.nativeContinuity);
  if (!records.some(Boolean)) return dispatch();
  const record = records[0];
  if (!record?.batch || records.some(value => !isDeepStrictEqual(value, record))) {
    throw new Error('Native continuity admission cohort is inconsistent');
  }
  const current = { record: structuredClone(record), runId, commit, assertCurrent, admitted: false };
  return admissions.run(current, dispatch);
}

export async function admitNativeContinuityExecution(identity) {
  const current = admissions.getStore();
  if (!current) return;
  current.assertCurrent();
  if (!identityValid(identity) || privateSession(identity) || identity.runId !== current.runId
      || !sameRequester(identity, current.record.requester)) {
    throw new Error('Native continuation admission replaced its physical requester');
  }
  await current.commit(copyIdentity(identity));
  current.assertCurrent();
  current.admitted = true;
}

export function applyNativeContinuityTransition(entry, state) {
  const record = entry.nativeContinuity;
  if (!record) return;
  if (!record.batch || record.batch.yieldGeneration !== state.rearmGeneration
      || !isDeepStrictEqual(record.batch.runIds, [...(state.batchRunIds || [])].sort())) {
    entry.nativeContinuity = { ...record, status: 'cancelled' };
    return;
  }
  const attempt = state.attemptCount;
  if (!Number.isSafeInteger(attempt) || attempt < 0) throw new Error('Native continuity attempt is invalid');
  if (attempt < record.batch.attempt) {
    if (record.status === 'selected' && !record.admission && !state.nativeContinuityAdmission) return;
    throw new Error('Native continuity admitted attempt regressed');
  }
  if (record.status === 'visible' && attempt !== record.batch.attempt) throw new Error('Native continuity finalized successor cannot be retried');
  let next = { ...record, batch: { ...record.batch, attempt } };
  if (attempt > record.batch.attempt) {
    next = { version: 1, originalRunId: record.originalRunId, requester: record.requester,
      batch: next.batch, status: 'selected' };
  }
  const admission = state.nativeContinuityAdmission;
  if (admission) {
    if (attempt < 1 || !identityValid(admission) || !sameRequester(admission, record.requester)
        || admission.runId === record.originalRunId
        || record.admission && attempt === record.batch.attempt
          && !isDeepStrictEqual(record.admission, admission)) {
      throw new Error('Native continuation successor admission is not current');
    }
    next = { ...next, status: 'admitted', admission: copyIdentity(admission) };
  }
  entry.nativeContinuity = next;
}

export function applyNativeContinuitySettlement(entry, outcome) {
  const record = entry.nativeContinuity;
  if (!record) return;
  const terminal = outcome?.nativeContinuityTerminal;
  if (outcome?.delivered && outcome.requesterVisibleFinalDelivered && terminal) {
    const { terminalReceipt, terminalReply } = terminal;
    if (record.status !== 'admitted' || !record.admission || !record.batch
        || entry.requesterSettleWake?.rearmGeneration !== record.batch.yieldGeneration
        || !isDeepStrictEqual([...(entry.requesterSettleWake?.batchRunIds || [])].sort(), record.batch.runIds)
        || entry.killIntent || entry.killReconciliation || entry.suppressCompletionDelivery
        || terminalReceipt?.runId !== record.admission.runId
        || terminalReceipt.sessionId !== record.admission.sessionId
        || terminalReceipt.terminalDisposition !== 'visible'
        || terminalReply?.disposition !== 'visible'
        || typeof terminalReply.text !== 'string' || !terminalReply.text.trim() || terminalReply.text.length > 4096) {
      throw new Error('Native continuation final receipt is not bound to its admitted successor');
    }
    entry.nativeContinuity = { ...record, status: 'visible',
      terminalReceipt: structuredClone(terminalReceipt), terminalReply: structuredClone(terminalReply) };
  } else if (!outcome?.delivered || outcome.storeReplaced) {
    entry.nativeContinuity = { ...record, status: 'cancelled' };
  }
}

export function nativeContinuityTerminal(result) {
  if (result?.meta?.yielded === true || result?.meta?.continuationPending === true
      || result?.meta?.aborted || result?.meta?.error) return;
  const terminalReceipt = result?.meta?.agentMeta?.terminalReceipt;
  const terminalReply = result?.meta?.terminalReply;
  if (terminalReceipt?.terminalDisposition !== 'visible' || terminalReply?.disposition !== 'visible') return;
  return { terminalReceipt, terminalReply };
}
