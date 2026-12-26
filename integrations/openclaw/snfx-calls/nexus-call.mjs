import requests from './request.cjs';
import effectKeys from './effect-key.cjs';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const TOOL = 'twilio.call';
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0
  && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };

function delay(signal, milliseconds) {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(signal.reason || new Error('aborted'));
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

function nativeOrigin(context, toolCallId, getEntry) {
  const child = getEntry(context.agentId, context.sessionKey);
  const parentSessionKey = child?.parentSessionKey;
  const match = /^agent:([a-z0-9_-]{1,80}):/.exec(parentSessionKey || '');
  const root = match && getEntry(match[1], parentSessionKey);
  if (context.agentId !== 'nexus' || !UUID.test(context.sessionId || '') || !UUID.test(context.runId || '')
      || !text(toolCallId) || child?.sessionId !== context.sessionId || !UUID.test(root?.sessionId || '')
      || !text(child?.lifecycleRevision) || !text(root?.lifecycleRevision)) {
    fail('nexus-call-origin-unavailable');
  }
  return {
    root: { agentId: match[1], sessionKey: parentSessionKey, sessionId: root.sessionId,
      lifecycleRevision: root.lifecycleRevision },
    child: { agentId: 'nexus', sessionKey: context.sessionKey, sessionId: context.sessionId,
      lifecycleRevision: child.lifecycleRevision, runId: context.runId },
    toolCallId,
  };
}

export function bindNexusCallTool(tool, context) {
  const prepared = new WeakMap(), finalized = new WeakMap();
  return {
    ...tool,
    prepareBeforeToolCallParams(input, { toolCallId, hookContext, signal } = {}) {
      if (hookContext?.agentId !== 'nexus' || hookContext.agentId !== context.agentId
          || hookContext.sessionKey !== context.sessionKey || hookContext.sessionId !== context.sessionId
          || !UUID.test(hookContext.runId || '') || !text(toolCallId)) fail('nexus-call-invocation-required');
      context.assertInvocationCurrent();
      const params = structuredClone(input);
      prepared.set(params, { toolCallId, hookContext, signal, encoded: JSON.stringify(params) });
      return params;
    },
    finalizeBeforeToolCallParams(input, original) {
      const binding = prepared.get(original);
      prepared.delete(original);
      if (!binding || JSON.stringify(input) !== binding.encoded) fail('nexus-call-invocation-required');
      binding.signal?.throwIfAborted();
      context.assertInvocationCurrent();
      const params = JSON.parse(binding.encoded);
      finalized.set(params, binding);
      return params;
    },
    async execute(toolCallId, input, signal) {
      const binding = finalized.get(input);
      finalized.delete(input);
      if (!binding || binding.toolCallId !== toolCallId) fail('nexus-call-invocation-required');
      const activeSignal = signal && binding.signal ? AbortSignal.any([signal, binding.signal]) : signal || binding.signal;
      activeSignal?.throwIfAborted();
      context.assertInvocationCurrent();
      return tool.execute(input, { ...context, runId: binding.hookContext.runId,
        toolCallId, abortSignal: activeSignal });
    },
  };
}

export function createNexusCallApprovalEffects({ baseUrl, bearer, fetchImpl = globalThis.fetch }) {
  async function request(body, signal) {
    if (!/^https?:\/\//.test(baseUrl || '') || typeof bearer !== 'string' || !bearer) {
      fail('nexus-call-approval-bridge-unconfigured');
    }
    signal?.throwIfAborted();
    const response = await fetchImpl(baseUrl.replace(/\/$/, '') + '/api/communication/native/frost-approval-receipts', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    let result;
    try { result = await response.json(); } catch { fail('nexus-call-approval-bridge-invalid-receipt'); }
    if (!response.ok || result?.source !== 'frost-approval-receipts') {
      fail(result?.code || 'nexus-call-approval-bridge-unavailable');
    }
    return result;
  }
  return {
    stage: ({ signal, ...input }) => request({ operation: 'stage', ...input }, signal),
    status: ({ signal, ...input }) => request({ operation: 'status', ...input }, signal),
    claim: ({ signal, ...input }) => request({ operation: 'claim', ...input }, signal),
  };
}

export function createNexusCallRunner({ call, effects, approvals, getEntry, now = Date.now,
  waitMs = 105000, pollMs = 1000, completionWaitMs = 900000, completionPollMs = 5000 }) {
  async function run(context, input) {
    const signal = context.abortSignal;
    const assertCurrent = () => { signal?.throwIfAborted(); context.assertInvocationCurrent(); };
    assertCurrent();
    if (context.agentId !== 'nexus' || !UUID.test(context.sessionId || '')
        || !UUID.test(context.runId || '') || !text(context.toolCallId)) fail('nexus-call-invocation-required');
    const identity = { agentId: context.agentId, sessionKey: context.sessionKey, sessionId: context.sessionId,
      lifecycleRevision: getEntry(context.agentId, context.sessionKey)?.lifecycleRevision,
      runId: context.runId, toolCallId: context.toolCallId };
    if (!text(identity.lifecycleRevision) || !approvals
        || ['stage', 'status', 'claim'].some(method => typeof approvals[method] !== 'function')
        || !effects || typeof effects.get !== 'function') fail('nexus-call-approval-bridge-required');
    const request = requests.validateRequest(input);
    const origin = nativeOrigin(context, context.toolCallId, getEntry);
    const snapshot = await call('snfx.calls.execute', { identity, operation: 'snapshot' }, context, signal);
    assertCurrent();
    if (snapshot?.source !== 'frost-calls' || snapshot.operation !== 'snapshot' || !Array.isArray(snapshot.calls)) {
      fail('nexus-call-snapshot-unconfirmed');
    }
    if (snapshot.calls.some(row => ['dispatching', 'started'].includes(row.phase)
        && (row.terminal !== true || ['attempting', 'unknown'].includes(row.ledger?.state))
        || ['attempting', 'unknown'].includes(row.ledger?.state))) {
      fail('call-dispatch-unknown');
    }
    const brief = await call('snfx.calls.execute', { identity, operation: 'prepare', request }, context, signal);
    assertCurrent();
    if (brief?.source !== 'frost-calls' || brief.operation !== 'prepare' || !UUID.test(brief.id || '')
        || !HASH.test(brief.revision || '') || brief.request?.telephoneNumber !== request.telephoneNumber) {
      fail('nexus-call-brief-unconfirmed');
    }
    const effectArgs = { to: brief.request.telephoneNumber, mode: 'conversation',
      message: brief.request.openingMessage, brief: requests.toBrief(brief.request) };
    const action = { callId: brief.id, revision: brief.revision, effectArgs };
    const intentReceipt = await approvals.stage({ tool: TOOL, action, origin, signal });
    const intent = intentReceipt?.intent;
    if (!intent || intent.tool !== TOOL || intent.action?.callId !== brief.id
        || intent.action?.revision !== brief.revision || !UUID.test(intent.id || '')
        || !HASH.test(intent.brief_hash || '') || !intent.origin) fail('nexus-call-approval-receipt-invalid');
    const deadline = now() + waitMs;
    let state = 'pending';
    while (state === 'pending' && now() < deadline) {
      assertCurrent();
      const status = await approvals.status({ id: intent.id, tool: TOOL, action, origin: intent.origin, signal });
      if (status?.source !== 'frost-approval-receipts' || status.id !== intent.id
          || !['pending', 'approved', 'denied', 'expired', 'unavailable'].includes(status.state)) {
        fail('nexus-call-approval-status-unconfirmed');
      }
      state = status.state;
      if (state === 'pending') await delay(signal, Math.min(pollMs, Math.max(1, deadline - now())));
    }
    if (state !== 'approved') return { status: state === 'pending' ? 'pending' : state,
      intentId: intent.id, retryAllowed: false };
    const unknown = (notice, error) => ({ status: 'unknown', intentId: intent.id, callId: brief.id,
      retryAllowed: false, notice,
      ...( /^[a-z0-9-]{1,80}$/.test(error?.code || '') ? { errorCode: error.code } : {}) });
    try {
      assertCurrent();
      const receipt = await approvals.claim({ id: intent.id, tool: TOOL, action, origin: intent.origin, signal });
      const claim = receipt?.claim;
      const expectedKey = effectKeys.effectKey({ taskId: brief.id, step: 'voicecall.initiate', args: effectArgs });
      if (receipt?.source !== 'frost-approval-receipts' || claim?.intentId !== intent.id
          || claim.actionId !== brief.id || claim.idempotencyKey !== expectedKey || claim.state !== 'attempting'
          || claim.tool !== TOOL || claim.argsHash !== effectKeys.argsHash(effectArgs)
          || claim.taskId !== context.runId || claim.toolCallId !== context.toolCallId
          || effectKeys.argsHash(claim.origin) !== effectKeys.argsHash(intent.origin)) fail('nexus-call-claim-unconfirmed');
      const effect = await effects.get(expectedKey);
      if (!effect || effect.action_id !== brief.id || effect.idempotency_key !== expectedKey
          || effect.tool !== TOOL || effect.args_hash !== claim.argsHash
          || effect.task_id !== context.runId || effect.tool_call_id !== context.toolCallId
          || effect.state !== 'attempting') fail('nexus-call-claim-unconfirmed');
      assertCurrent();
      const started = await call('snfx.calls.execute', { identity, operation: 'start', id: brief.id,
        revision: brief.revision, approvalClaim: claim }, context, signal);
      if (started?.source !== 'frost-calls' || started.operation !== 'start' || started.id !== brief.id
          || started.ledger?.actionId !== brief.id || !UUID.test(started.callId || '')) {
        return unknown('Call initiation is unconfirmed. Do not retry automatically.');
      }
      const completionDeadline = now() + completionWaitMs;
      while (now() < completionDeadline) {
        assertCurrent();
        const current = await approvals.status({ id: intent.id, tool: TOOL, action, origin: intent.origin, signal });
        if (current?.source !== 'frost-approval-receipts' || current.id !== intent.id
            || current.state !== 'consumed') fail('nexus-call-origin-no-longer-current');
        const detail = await call('snfx.calls.execute', { identity, operation: 'detail', id: brief.id }, context, signal);
        if (detail?.source !== 'frost-calls' || detail.operation !== 'detail' || detail.id !== brief.id) {
          fail('nexus-call-detail-unconfirmed');
        }
        if (detail.terminal === true) {
          return { status: 'completed', intentId: intent.id, callId: brief.id, state: detail.state,
            report: detail.report || null, reportStatus: detail.reportStatus,
            fallbackOutcome: detail.fallbackOutcome || null, retryAllowed: false };
        }
        await delay(signal, completionPollMs);
      }
      return unknown('The call may still be active, but its final requester-session report was not confirmed. Do not retry.');
    } catch (error) {
      return unknown('The approval may have been consumed or the call may have started. Inspect the call ledger; do not retry automatically.', error);
    }
  }
  return { run };
}
