import { effectHash, fail, object, personal, sameBinding, within } from './access.mjs';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TOOL = 'messaging.send';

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

function validAction(input, grant) {
  if (!object(input) || Object.keys(input).length !== 3
      || !['channel', 'recipient', 'message'].every(key => Object.hasOwn(input, key))) {
    fail('invalid-nexus-message');
  }
  const { channel, recipient, message } = input;
  if (!['whatsapp', 'signal'].includes(channel) || grant?.agentId !== 'nexus'
      || grant[channel + 'Send'] !== true) fail('nexus-message-channel-not-authorized');
  if (channel === 'signal' ? !/^\+[1-9][0-9]{6,14}$/.test(recipient || '')
      || !grant.signalRecipients?.includes(recipient)
    : !/^[1-9][0-9]{6,14}@s\.whatsapp\.net$/.test(recipient || '')) {
    fail('nexus-message-recipient-not-authorized');
  }
  if (typeof message !== 'string' || !message.trim() || message.length > 2000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message)) fail('invalid-nexus-message');
  return { channel, recipient, message };
}

function nativeOrigin(context, runId, toolCallId, getEntry, grant) {
  const child = getEntry(context.agentId, context.sessionKey);
  const parentSessionKey = child?.parentSessionKey;
  const match = /^agent:([a-z0-9_-]{1,80}):/.exec(parentSessionKey || '');
  const root = match && getEntry(match[1], parentSessionKey);
  if (context.agentId !== 'nexus' || !UUID.test(context.sessionId || '') || !UUID.test(child?.sessionId || '')
      || child.sessionId !== context.sessionId || !UUID.test(root?.sessionId || '')
      || !textField(root?.lifecycleRevision) || !textField(child?.lifecycleRevision)
      || !textField(runId) || !textField(toolCallId) || !textField(parentSessionKey)) {
    fail('nexus-message-origin-unavailable');
  }
  const rootBinding = grant?.workerRoots?.find(binding => binding.agentId === match[1]
    && binding.sessionKey === parentSessionKey);
  if (!rootBinding || !sameBinding(rootBinding, root) || !personal(root)) fail('nexus-message-worker-not-authorized');
  return {
    root: { agentId: match[1], sessionKey: parentSessionKey, sessionId: root.sessionId,
      lifecycleRevision: root.lifecycleRevision },
    child: { agentId: context.agentId, sessionKey: context.sessionKey,
      sessionId: context.sessionId, lifecycleRevision: child.lifecycleRevision, runId },
    toolCallId, rootBinding,
  };
}

const textField = value => typeof value === 'string' && value.trim() === value && value.length > 0
  && value.length <= 255 && !/[\u0000-\u001f\u007f]/.test(value);

export function bindNexusMessageTool(tool, context) {
  const prepared = new WeakMap(), finalized = new WeakMap();
  return {
    ...tool,
    prepareBeforeToolCallParams(input, { toolCallId, hookContext, signal } = {}) {
      if (hookContext?.agentId !== context.agentId || hookContext.sessionKey !== context.sessionKey
          || hookContext.sessionId !== context.sessionId || !UUID.test(hookContext.runId || '')
          || !textField(toolCallId) || context.agentId !== 'nexus') fail('nexus-message-invocation-required');
      context.assertInvocationCurrent();
      const params = structuredClone(input);
      prepared.set(params, { toolCallId, hookContext, signal, encoded: JSON.stringify(params) });
      return params;
    },
    finalizeBeforeToolCallParams(input, original) {
      const binding = prepared.get(original);
      prepared.delete(original);
      if (!binding || JSON.stringify(input) !== binding.encoded) fail('nexus-message-invocation-required');
      binding.signal?.throwIfAborted();
      context.assertInvocationCurrent();
      const params = JSON.parse(binding.encoded);
      finalized.set(params, binding);
      return params;
    },
    async execute(toolCallId, input, signal) {
      const binding = finalized.get(input);
      finalized.delete(input);
      if (!binding || binding.toolCallId !== toolCallId) fail('nexus-message-invocation-required');
      const activeSignal = signal && binding.signal ? AbortSignal.any([signal, binding.signal]) : signal || binding.signal;
      activeSignal?.throwIfAborted();
      context.assertInvocationCurrent();
      return tool.execute(input, {
        ...context, runId: binding.hookContext.runId, toolCallId, abortSignal: activeSignal,
      });
    },
  };
}

export function createNexusApprovalEffects({ baseUrl, bearer, fetchImpl = globalThis.fetch }) {
  async function request(body) {
    if (!/^https?:\/\//.test(baseUrl || '') || typeof bearer !== 'string' || !bearer) {
      fail('nexus-message-approval-bridge-unconfigured');
    }
    const response = await fetchImpl(baseUrl.replace(/\/$/, '') + '/api/communication/native/frost-approval-receipts', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    let result;
    try { result = await response.json(); } catch { fail('nexus-message-approval-bridge-invalid-receipt'); }
    if (!response.ok || result?.source !== 'frost-approval-receipts') {
      fail(result?.code || 'nexus-message-approval-bridge-unavailable');
    }
    return result;
  }
  return {
    stage: input => request({ operation: 'stage', ...input }),
    status: input => request({ operation: 'status', ...input }),
    claim: input => request({ operation: 'claim', ...input }),
  };
}

export function createNexusMessageSender({ store, effects, approvals, sources, getEntry, now = Date.now,
  waitMs = 110000, pollMs = 400 }) {
  async function send(context, input) {
    const signal = context.abortSignal;
    const assertCurrent = () => {
      signal?.throwIfAborted();
      context.assertInvocationCurrent();
    };
    assertCurrent();
    if (context.agentId !== 'nexus' || !UUID.test(context.sessionId || '')
        || !UUID.test(context.runId || '') || !textField(context.toolCallId)) fail('nexus-message-invocation-required');
    const initial = store.read();
    const action = validAction(input, initial.grant);
    const origin = nativeOrigin(context, context.runId, context.toolCallId, getEntry, initial.grant);
    const rootBinding = origin.rootBinding;
    delete origin.rootBinding;
    const source = sources.describe(action.channel, context, initial.grant);
    const draft = { ...action, sourceHash: source.hash };
    const check = () => {
      assertCurrent();
      const state = store.read();
      if (state.revision !== initial.revision || state.grant?.agentId !== 'nexus'
          || state.grant?.[action.channel + 'Send'] !== true
          || sources.describe(action.channel, context, state.grant).hash !== source.hash) {
        fail('nexus-message-authority-changed');
      }
      const child = getEntry('nexus', origin.child.sessionKey);
      const root = getEntry(origin.root.agentId, origin.root.sessionKey);
      if (!sameBinding(origin.child, child) || child.parentSessionKey !== origin.root.sessionKey
          || !sameBinding(rootBinding, root) || !personal(root)) fail('nexus-message-worker-authority-changed');
    };
    await sources.validateDraft?.(source, draft, check);
    check();
    if (!effects || ['get', 'settle'].some(method => typeof effects[method] !== 'function')
        || !approvals || ['stage', 'status', 'claim'].some(method => typeof approvals[method] !== 'function')) {
      fail('nexus-message-approval-bridge-required');
    }

    const intentReceipt = await approvals.stage({ tool: TOOL, action, origin });
    const intent = intentReceipt?.intent;
    if (!intent || intent.tool !== TOOL || intent.action?.channel !== action.channel
        || intent.action?.recipient !== action.recipient || intent.action?.message !== action.message
        || !UUID.test(intent.id || '') || !intent.origin || !intent.brief_hash) fail('nexus-message-approval-receipt-invalid');
    const until = now() + waitMs;
    let state = 'pending';
    while (state === 'pending' && now() < until) {
      check();
      const status = await approvals.status({ id: intent.id, tool: TOOL, action, origin: intent.origin });
      if (status?.source !== 'frost-approval-receipts' || status.id !== intent.id
          || !['pending', 'approved', 'denied', 'expired', 'unavailable'].includes(status.state)) {
        fail('nexus-message-approval-status-unconfirmed');
      }
      state = status.state;
      if (state === 'pending') await delay(signal, Math.min(pollMs, Math.max(1, until - now())));
    }
    if (state === 'pending') return { status: 'pending', intentId: intent.id, retryAllowed: false };
    if (state !== 'approved') return { status: state, intentId: intent.id, retryAllowed: false };

    check();
    const claim = await approvals.claim({ id: intent.id, tool: TOOL, action, origin: intent.origin });
    if (claim?.source !== 'frost-approval-receipts' || claim.claim?.actionId !== intent.id
        || claim.claim.tool !== TOOL || claim.claim.state !== 'attempting'
        || !/^[a-f0-9]{64}$/.test(claim.claim.idempotencyKey || '')
        || claim.claim.argsHash !== effectHash(action)) fail('nexus-message-claim-unconfirmed');
    const key = claim.claim.idempotencyKey;
    const effect = await effects.get(key);
    if (effect?.action_id !== intent.id || effect.idempotency_key !== key
        || effect.tool !== TOOL || effect.state !== 'attempting' || effect.args_hash !== effectHash(action)) {
      fail('nexus-message-claim-unconfirmed');
    }

    let prepared;
    let dispatchStarted = false, settlementAttempted = false;
    try {
      check();
      prepared = await within(sources.prepare(source, draft, context, signal, check), 8000,
        'nexus-message-source-prepare-timeout');
      check();
      dispatchStarted = true;
      const receipt = await prepared.dispatch(check);
      const messageId = typeof receipt?.messageId === 'string' && receipt.messageId
        && receipt.messageId !== 'unknown' ? receipt.messageId : null;
      settlementAttempted = true;
      await effects.settle(key, 'unknown', { externalRef: messageId,
        lastError: 'Source acceptance does not confirm message delivery' });
      return { status: 'unknown', intentId: intent.id, retryAllowed: false,
        notice: 'Delivery is unconfirmed. Do not resend automatically.' };
    } catch (error) {
      if (settlementAttempted) throw Object.assign(new Error('Message delivery and ledger settlement are unconfirmed', {
        cause: error,
      }), { code: 'nexus-message-outcome-unknown-do-not-retry' });
      const resolution = dispatchStarted ? 'unknown' : 'failed';
      settlementAttempted = true;
      try {
        await effects.settle(key, resolution, { lastError: dispatchStarted
          ? 'Messaging dispatch outcome was not confirmed' : 'Messaging source was not dispatched' });
      } catch (settlementError) {
        throw new AggregateError([error, settlementError], 'Message outcome and ledger settlement are unconfirmed');
      }
      if (dispatchStarted) return { status: 'unknown', intentId: intent.id, retryAllowed: false,
        notice: 'Dispatch outcome is unconfirmed. Do not resend automatically.' };
      throw error;
    } finally {
      await prepared?.close();
    }
  }
  return { send };
}
