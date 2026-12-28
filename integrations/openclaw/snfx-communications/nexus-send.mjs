import { digest, effectHash, fail, object } from './access.mjs';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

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

const textField = value => typeof value === 'string' && value.trim() === value && value.length > 0
  && value.length <= 255 && !/[\u0000-\u001f\u007f]/.test(value);

const maskedRecipient = recipient => {
  const digits = recipient.replace(/\D/g, '');
  return '+' + '*'.repeat(Math.max(3, digits.length - 4)) + digits.slice(-4);
};

function actionIdFromKey(key) {
  return `${key.slice(0, 8)}-${key.slice(8, 12)}-5${key.slice(13, 16)}`
    + `-8${key.slice(17, 20)}-${key.slice(20, 32)}`;
}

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

export function createNexusMessageSender({ store, sources, effects }) {
  async function send(context, input) {
    context.abortSignal?.throwIfAborted();
    context.assertInvocationCurrent();
    if (context.agentId !== 'nexus' || !UUID.test(context.sessionId || '')
        || !UUID.test(context.runId || '') || !textField(context.toolCallId)) fail('nexus-message-invocation-required');
    const initial = store.read();
    const draft = validAction(input, initial.grant);
    const source = sources.describe(draft.channel, context, initial.grant);
    const signal = context.abortSignal;
    const check = () => {
      signal?.throwIfAborted();
      context.assertInvocationCurrent();
      const current = store.read();
      if (current.revision !== initial.revision) fail('nexus-message-authority-changed');
      validAction(draft, current.grant);
      if (sources.describe(draft.channel, context, current.grant).hash !== source.hash) {
        fail('nexus-message-source-changed');
      }
    };
    let prepared;
    let attempted = false;
    try {
      await sources.validateDraft?.(source, draft, check);
      check();
      prepared = await sources.prepare(source, draft, context, signal, check);
      check();
      if (!effects || ['begin', 'attempting', 'settle'].some(method => typeof effects[method] !== 'function')) {
        fail('message-effects-ledger-required');
      }
      const effectArgs = { channel: draft.channel, recipient: draft.recipient, message: draft.message };
      const idempotencyKey = digest(['messaging.send', context.runId, context.toolCallId]);
      await effects.begin({
        actionId: actionIdFromKey(idempotencyKey), idempotencyKey,
        taskId: context.runId, toolCallId: context.toolCallId, tool: 'messaging.send',
        argsHash: effectHash(effectArgs), args: effectArgs,
        audit: { workerAgentId: context.agentId, maskedRecipient: maskedRecipient(draft.recipient),
          channel: draft.channel },
      });
      await effects.attempting(idempotencyKey);
      attempted = true;
      check();
      const receipt = await prepared.dispatch(check);
      if (!receipt || typeof receipt.messageId !== 'string' || !receipt.messageId
          || receipt.messageId === 'unknown' || receipt.messageId.length > 160) {
        fail('nexus-message-outcome-unknown-do-not-retry');
      }
      await effects.settle(idempotencyKey, 'succeeded', {
        externalRef: receipt.messageId, auditOutcome: 'submitted',
      });
      return { status: 'submitted', channel: draft.channel,
        recipientLabel: draft.channel === 'whatsapp' ? '+' + draft.recipient.split('@')[0] : draft.recipient,
        notice: 'The source accepted the message. Recipient delivery is not independently confirmed; do not resend automatically.' };
    } catch (error) {
      if (attempted) {
        const rejected = error.code === 'message-source-rejected';
        const idempotencyKey = digest(['messaging.send', context.runId, context.toolCallId]);
        try {
          await effects.settle(idempotencyKey, rejected ? 'failed' : 'unknown', {
            lastError: rejected ? 'The configured source explicitly rejected the message'
              : 'The message dispatch outcome could not be confirmed',
            auditOutcome: rejected ? 'rejected' : 'unknown',
          });
        } catch (settlementError) {
          throw new AggregateError([error, settlementError], 'Message outcome and audit settlement are unconfirmed');
        }
        if (!rejected) throw Object.assign(new Error('Message outcome is unknown. Do not retry automatically.', { cause: error }), {
          code: 'nexus-message-outcome-unknown-do-not-retry',
        });
      }
      throw error;
    } finally {
      await prepared?.close();
    }
  }
  return { send };
}
