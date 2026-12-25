import { randomUUID } from 'node:crypto';
import { assertCaller, digest, effectHash, fail, object, sameBinding, within } from './access.mjs';
import boundary from './boundary.cjs';

export const communicationOperation = boundary.communicationOperation;
const block = code => ({ block: true, blockReason: code });
const fingerprint = draft => digest([draft.channel, draft.recipient, draft.message, draft.sourceHash,
  draft.agentId, draft.caller, draft.grantRevision, draft.expiresAt]);
const recipientLabel = draft => draft.channel === 'whatsapp' ? '+' + draft.recipient.split('@')[0] : draft.recipient;
const preview = draft => `Channel: ${draft.channel === 'whatsapp' ? 'WhatsApp' : 'Signal'}\nRecipient: ${recipientLabel(draft)}`
  + `\nDraft:\n${draft.message}\n\nSend this exact draft once?`;
const exactId = input => {
  if (!object(input) || Object.keys(input).length !== 1
      || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.draftId || '')) fail('exact-message-draft-id-required');
  return input.draftId;
};

export function bindMessagingSendTool(tool, context) {
  const prepared = new WeakMap(), finalized = new WeakMap();
  function verify(bound, toolCallId, signal) {
    signal?.throwIfAborted();
    if (typeof bound?.runId !== 'string'
        || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(bound.runId)
        || typeof toolCallId !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(toolCallId)
        || typeof bound.assertInvocationCurrent !== 'function') fail('current-message-invocation-required');
    bound.assertInvocationCurrent();
  }
  return {
    ...tool,
    prepareBeforeToolCallParams(input, { toolCallId, hookContext, signal } = {}) {
      if (!context?.sessionId || hookContext?.agentId !== context.agentId
          || hookContext.sessionKey !== context.sessionKey || hookContext.sessionId !== context.sessionId
          || context.runId !== undefined && context.runId !== hookContext.runId) fail('current-message-invocation-required');
      const bound = { ...context, runId: hookContext.runId };
      verify(bound, toolCallId, signal);
      exactId(input);
      const params = JSON.parse(JSON.stringify(input));
      prepared.set(params, { context: bound, toolCallId, signal, encoded: JSON.stringify(params) });
      return params;
    },
    finalizeBeforeToolCallParams(input, original) {
      const binding = prepared.get(original);
      prepared.delete(original);
      if (!binding || JSON.stringify(input) !== binding.encoded) fail('current-message-invocation-required');
      verify(binding.context, binding.toolCallId, binding.signal);
      const params = JSON.parse(binding.encoded);
      finalized.set(params, binding);
      return params;
    },
    async execute(toolCallId, input, signal) {
      const binding = finalized.get(input);
      finalized.delete(input);
      if (!binding || binding.toolCallId !== toolCallId) fail('current-message-invocation-required');
      const combined = signal && binding.signal ? AbortSignal.any([signal, binding.signal]) : signal || binding.signal;
      verify(binding.context, toolCallId, combined);
      return tool.execute(toolCallId, input, combined, binding.context);
    },
  };
}

export function createMessagingEffects({ baseUrl, bearer, fetchImpl = globalThis.fetch }) {
  async function request(operation, input) {
    if (!/^https?:\/\//.test(baseUrl || '') || typeof bearer !== 'string' || !bearer) {
      throw Object.assign(new Error('Frost effects PostgreSQL bridge is not configured'), { code: 'effects-bridge-unconfigured' });
    }
    const response = await fetchImpl(baseUrl.replace(/\/$/, '') + '/api/communication/native/frost-effects', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, ...input }), signal: AbortSignal.timeout(10000),
    });
    let body;
    try { body = await response.json(); } catch { throw Object.assign(new Error('effects-bridge-invalid-receipt'), { code: 'effects-bridge-invalid-receipt' }); }
    if (!response.ok || body?.source !== 'frost-effects') {
      throw Object.assign(new Error(body?.message || 'Frost effects PostgreSQL write was not confirmed'), {
        code: body?.code || 'effects-write-unavailable',
      });
    }
    return body.effect;
  }
  return {
    async begin(input) {
      const row = await request('begin', input);
      if (!row || row.action_id !== input.actionId || row.idempotency_key !== input.idempotencyKey
          || row.tool !== 'messaging.send' || row.state !== 'intended'
          || row.args_hash !== input.argsHash || row.task_id !== input.taskId || row.tool_call_id !== input.toolCallId
          || !row.approval_receipt || effectHash(row.approval_receipt) !== effectHash(input.approvalReceipt)) {
        fail('effects-bridge-invalid-receipt');
      }
      return row;
    },
    async attempting(idempotencyKey) {
      const row = await request('attempting', { idempotencyKey });
      if (!row || row.idempotency_key !== idempotencyKey || row.tool !== 'messaging.send'
          || row.state !== 'attempting') fail('effects-bridge-invalid-receipt');
      return row;
    },
    async settle(idempotencyKey, state, options = {}) {
      const row = await request('settle', { idempotencyKey, state,
        externalRef: options.externalRef || null, lastError: options.lastError || null });
      if (!row || row.idempotency_key !== idempotencyKey || row.tool !== 'messaging.send'
          || row.state !== state) fail('effects-bridge-invalid-receipt');
      return row;
    },
    get: idempotencyKey => request('get', { idempotencyKey }),
  };
}

export function createMessagingSender({ store, effects = null, getEntry, sources, now = Date.now,
  consumeTimeoutMs = 2000, normalizeChannel }) {
  const approvals = new Map();
  function current(context, signal, requireOwner = true) {
    signal?.throwIfAborted();
    if (requireOwner) {
      if (typeof context?.assertInvocationCurrent !== 'function') fail('native-invocation-required');
      context.assertInvocationCurrent();
    }
    const state = store.read();
    const grant = assertCaller(context, state, getEntry, { requireOwner });
    return { state, grant };
  }
  function readDraft(context, input, signal, requireOwner = true) {
    const id = exactId(input), { state, grant } = current(context, signal, requireOwner);
    const draft = state.drafts[id];
    if (!draft || state.attempts[id]) fail('message-draft-unavailable-or-consumed');
    if (draft.expiresAt <= now() || draft.grantRevision !== state.revision || draft.agentId !== context.agentId
        || draft.caller.sessionKey !== context.sessionKey || draft.caller.sessionId !== context.sessionId
        || !sameBinding(draft.caller, getEntry(context.agentId, context.sessionKey))
        || draft.fingerprint !== fingerprint(draft) || !grant[draft.channel + 'Send']) fail('message-draft-expired-or-not-authorized');
    if (draft.channel === 'signal' && !grant.signalRecipients.includes(draft.recipient)) fail('message-recipient-not-authorized');
    const source = sources.describe(draft.channel, context, grant);
    if (source.hash !== draft.sourceHash) fail('message-source-changed');
    return { id, draft, source };
  }
  const approvalKey = context => {
    if (!context?.runId || !context.toolCallId || context.abortSignal?.aborted) fail('current-message-invocation-required');
    return digest([context.agentId, context.sessionKey, context.sessionId, context.runId, context.toolCallId]);
  };
  return {
    drafts(context, signal) {
      const { state } = current(context, signal);
      const results = [];
      for (const [draftId, draft] of Object.entries(state.drafts)) {
        if (draft.expiresAt <= now() || draft.grantRevision !== state.revision
            || draft.agentId !== context.agentId || draft.caller?.sessionKey !== context.sessionKey
            || draft.caller?.sessionId !== context.sessionId) continue;
        const checked = readDraft(context, { draftId }, signal);
        results.push({ draftId, channel: checked.draft.channel, recipientLabel: recipientLabel(checked.draft),
          message: checked.draft.message, expiresAt: new Date(checked.draft.expiresAt).toISOString() });
      }
      current(context, signal);
      return results;
    },
    async draft(context, input, signal) {
      if (!object(input) || Object.keys(input).some(key => !['channel', 'recipient', 'message'].includes(key))) fail('invalid-message-draft');
      const { state, grant } = current(context, signal);
      const { channel, recipient, message } = input;
      if (!['signal', 'whatsapp'].includes(channel) || !grant[channel + 'Send']) fail('message-send-not-authorized');
      if (channel === 'signal' ? !/^\+[1-9][0-9]{6,14}$/.test(recipient || '') || !grant.signalRecipients.includes(recipient)
        : !/^[1-9][0-9]{6,14}@s\.whatsapp\.net$/.test(recipient || '')) fail('exact-authorized-direct-recipient-required');
      if (typeof message !== 'string' || !message.trim() || message.length > 2000
          || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message)) fail('invalid-message-draft');
      if (preview(input).length > 512) fail('message-draft-exceeds-complete-preview-limit');
      const source = sources.describe(channel, context, grant);
      const row = { channel, recipient, message, sourceHash: source.hash, agentId: context.agentId,
        caller: { sessionKey: context.sessionKey, sessionId: context.sessionId,
          lifecycleRevision: getEntry(context.agentId, context.sessionKey).lifecycleRevision },
        grantRevision: state.revision, expiresAt: now() + 120000 };
      row.fingerprint = fingerprint(row);
      const check = () => {
        const live = current(context, signal);
        if (live.state.revision !== row.grantRevision || sources.describe(channel, context, live.grant).hash !== row.sourceHash) {
          fail('message-draft-authority-changed');
        }
      };
      await sources.validateDraft?.(source, input, check);
      check();
      const draftId = await store.stage(row, check, now());
      check();
      return { status: 'draft-only', draftId, channel, recipientLabel: recipientLabel(row), message, fingerprint: row.fingerprint,
        expiresAt: new Date(row.expiresAt).toISOString(),
        approvalRequired: 'Subsequent native human allow-once approval of this exact draft is required. This preview is not approval.' };
    },
    evaluate(event, context) {
      if (event.toolName !== 'messaging_send') {
        const operation = communicationOperation(event, normalizeChannel);
        if (operation === 'read') {
          try {
            // Standalone native read-policy calls supply trusted keys but omit the session ID.
            const caller = context.sessionId === undefined
              ? { ...context, sessionId: getEntry(context.agentId, context.sessionKey)?.sessionId } : context;
            const { grant } = current(caller, context.abortSignal, false);
            const channel = event.toolName.trim().toLowerCase().startsWith('whatsapp__') ? 'whatsapp' : 'signal';
            if (!grant[channel + 'Read']) return block('communications-read-not-authorized');
          } catch { return block('communications-read-not-authorized'); }
        }
        if (operation && operation !== 'read') return block('use-dedicated-exact-draft-approved-messaging-send');
        return;
      }
      try {
        const { id, draft } = readDraft(context, event.params, context.abortSignal, false), key = approvalKey(context);
        for (const [other, token] of approvals) if (token.expiresAt <= now()) approvals.delete(other);
        if (approvals.has(key) || approvals.size >= 128) fail('message-approval-already-pending-or-full');
        const token = { id, fingerprint: draft.fingerprint, expiresAt: draft.expiresAt, approved: false };
        approvals.set(key, token);
        return { requireApproval: {
          pluginId: 'snfx-communications', title: 'Review message draft',
          description: preview(draft),
          severity: 'critical', timeoutMs: Math.max(1, Math.min(120000, draft.expiresAt - now())),
          allowedDecisions: ['allow-once', 'deny'],
          onResolution(resolution) {
            if (approvals.get(key) !== token) return;
            if (resolution === 'allow-once' && now() < token.expiresAt) {
              token.approved = true;
              token.approvedAt = new Date(now()).toISOString();
              token.receiptId = randomUUID();
            }
            else approvals.delete(key);
          },
        } };
      } catch (error) { return block(error.code || 'message-approval-unavailable'); }
    },
    async send(context, input, callId, signal) {
      const invocation = { ...context, toolCallId: callId }, key = approvalKey(invocation);
      const token = approvals.get(key);
      approvals.delete(key);
      if (!token?.approved || token.id !== exactId(input) || token.expiresAt <= now()) fail('exact-human-message-approval-required');
      const { id, draft, source } = readDraft(context, input, signal);
      if (draft.fingerprint !== token.fingerprint) fail('approved-message-draft-changed');
      if (!effects || ['begin', 'attempting', 'settle'].some(method => typeof effects[method] !== 'function')) {
        fail('message-effects-ledger-required');
      }
      const deadline = new AbortController();
      const activeSignal = AbortSignal.any([deadline.signal, AbortSignal.timeout(25000), signal,
        context.abortSignal].filter(Boolean));
      const check = () => {
        activeSignal.throwIfAborted();
        const live = current(context, signal);
        if (live.state.revision !== draft.grantRevision || draft.expiresAt <= now()
            || sources.describe(draft.channel, context, live.grant).hash !== draft.sourceHash) fail('message-approval-stale');
      };
      let prepared, attempted = false;
      const effectArgs = { draftId: id, channel: draft.channel, recipient: draft.recipient, message: draft.message };
      const effectKeyValue = digest(['messaging.send', context.runId, callId]);
      const actionId = `${effectKeyValue.slice(0, 8)}-${effectKeyValue.slice(8, 12)}-5${effectKeyValue.slice(13, 16)}`
        + `-8${effectKeyValue.slice(17, 20)}-${effectKeyValue.slice(20, 32)}`;
      try {
        prepared = await within(sources.prepare(source, draft, context, activeSignal, check),
          8000, 'message-source-prepare-timeout');
        check();
        await within(store.consumeDraft(id, draft.fingerprint, check, now()), consumeTimeoutMs, 'message-consumption-timeout');
        check();
        const approvalReceipt = {
          version: 1,
          receiptId: token.receiptId,
          source: 'openclaw.plugin-approval',
          decision: 'allow-once',
          approvedAt: token.approvedAt,
          actionHash: effectHash(effectArgs),
          binding: {
            agentId: context.agentId,
            sessionKey: context.sessionKey,
            sessionId: context.sessionId,
            runId: context.runId,
            toolCallId: callId,
          },
        };
        await effects.begin({
          actionId,
          idempotencyKey: effectKeyValue,
          taskId: context.runId,
          toolCallId: callId,
          tool: 'messaging.send',
          argsHash: effectHash(effectArgs),
          args: effectArgs,
          approvalReceipt,
        });
        await effects.attempting(effectKeyValue);
        attempted = true;
        // This is the tool's own awaited execution boundary, not a best-effort hook.
        const dispatchReceipt = await prepared.dispatch(check);
        attempted = false;
        try {
          const externalRef = typeof dispatchReceipt?.messageId === 'string' && dispatchReceipt.messageId
            && dispatchReceipt.messageId !== 'unknown' ? dispatchReceipt.messageId : null;
          await effects.settle(effectKeyValue, 'unknown', {
            externalRef,
            lastError: 'The source accepted the message but delivery was not confirmed',
          });
        } catch (error) {
          throw Object.assign(new Error('Message delivery and ledger settlement are unconfirmed; do not retry', { cause: error }), {
            code: 'message-outcome-unknown-approval-consumed-do-not-retry',
          });
        }
        return { status: 'unknown', channel: draft.channel, attemptId: id, receipt: 'source-accepted',
          notice: 'Delivery could not be confirmed. Do not resend automatically.', retryAllowed: false };
      } catch (error) {
        if (attempted) {
          try {
            await effects.settle(effectKeyValue, 'unknown', {
              lastError: 'Messaging dispatch outcome was not confirmed',
            });
          } catch (settlementError) {
            throw new AggregateError([error, settlementError], 'Messaging outcome and ledger settlement are unconfirmed');
          }
          throw Object.assign(new Error('Message delivery could not be confirmed; do not resend automatically', { cause: error }), {
            code: 'message-outcome-unknown-approval-consumed-do-not-retry',
          });
        }
        throw error;
      } finally {
        deadline.abort();
        await prepared?.close();
      }
    },
  };
}
