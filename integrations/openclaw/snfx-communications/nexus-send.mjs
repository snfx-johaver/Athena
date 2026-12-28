import { fail, object, personal, sameBinding } from './access.mjs';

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

export function createNexusMessageSender({ store, getEntry }) {
  async function send(context, input) {
    context.abortSignal?.throwIfAborted();
    context.assertInvocationCurrent();
    if (context.agentId !== 'nexus' || !UUID.test(context.sessionId || '')
        || !UUID.test(context.runId || '') || !textField(context.toolCallId)) fail('nexus-message-invocation-required');
    const initial = store.read();
    validAction(input, initial.grant);
    nativeOrigin(context, context.runId, context.toolCallId, getEntry, initial.grant);
    fail('nexus-message-generation-admission-unavailable',
      'Stock OpenClaw cannot atomically admit this message against its parent session generation. No approval or message was sent.');
  }
  return { send };
}
