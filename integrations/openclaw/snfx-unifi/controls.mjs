import { CAMERA_VALUES, CHANGES, validateChange } from './client.mjs';

export function ownsUnifi(agentId, configuration = {}) {
  if (configuration.authorityMode === undefined) return agentId === 'grid';
  if (configuration.authorityMode === 'frost-primary') return agentId === 'main';
  return false;
}

const WINDOW_MS = 120000;
const domainFor = name => name === 'unifi_network__manage' ? 'network'
  : name === 'unifi_protect__configure' ? 'protect' : null;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const denied = () => { throw new Error('UniFi control requires current native invocation effect authority'); };

export function approvalForChange(event, context, enabled, configuration = {}) {
  const domain = domainFor(event.toolName);
  if (!domain) return;
  if (!enabled || !ownsUnifi(context.agentId, configuration) || !context.sessionId || !context.sessionKey
      || !context.runId || !context.toolCallId || context.abortSignal?.aborted) {
    return { block: true, blockReason: 'UniFi control requires a current private owning tool run' };
  }
  let effect;
  try { effect = validateChange(domain, event.params); }
  catch { return { block: true, blockReason: 'Invalid bounded UniFi change' }; }
  return {
    requireApproval: {
      pluginId: 'snfx-unifi',
      title: `UniFi ${domain}: ${effect.operation}`,
      description: `Console ${configuration.origin || '(configured console)'}, site ${configuration.site || 'default'}. `
        + `Allow exactly one ${effect.operation} on target ${effect.targetId}`
        + (effect.value ? ` with value ${effect.value}` : '')
        + '? This changes a real device or service. Device restart is not verified by command acceptance.',
      severity: 'critical',
      timeoutMs: WINDOW_MS,
      allowedDecisions: ['allow-once', 'deny'],
    },
  };
}

export function createControlTool({ domain, context, client, enabled,
  configuration = { enableWrites: enabled }, now = Date.now }) {
  const name = domain === 'network' ? 'unifi_network__manage' : 'unifi_protect__configure';
  const prepared = new WeakMap();
  const finalized = new WeakMap();
  const scope = config => [config?.origin, config?.site || 'default', config?.certificateSha256,
    config?.credentialFiles?.network, config?.credentialFiles?.protect, config?.authorityMode];
  const configuredScope = scope(configuration);
  function assertOwner() {
    if (!enabled || !ownsUnifi(context.agentId, configuration) || !context.sessionId || !context.sessionKey
        || typeof context.assertInvocationCurrent !== 'function'
        || typeof context.getRuntimeConfig !== 'function') denied();
    const entry = context.getRuntimeConfig()?.plugins?.entries?.['snfx-unifi'];
    if (entry?.enabled === false || entry?.config?.enableWrites !== true
        || !same(scope(entry.config), configuredScope)) denied();
    context.assertInvocationCurrent();
  }
  return {
    name,
    description: `Change exactly one UniFi ${domain} target after native human allow-once approval. `
      + 'Never retry an ambiguous mutation. No arbitrary API paths, bulk actions or recordings.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        operation: { type: 'string', enum: CHANGES[domain] },
        targetId: { type: 'string', pattern: '^[a-f0-9]{24}$' },
        ...(domain === 'protect' ? { value: { type: 'string',
          enum: [...new Set(Object.values(CAMERA_VALUES).flat())] } } : {}),
      },
      required: ['operation', 'targetId', ...(domain === 'protect' ? ['value'] : [])],
    },
    async prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal } = {}) {
      assertOwner();
      if (!toolCallId || !ownsUnifi(hookContext?.agentId, configuration)
          || hookContext.sessionId !== context.sessionId || hookContext.sessionKey !== context.sessionKey
          || !hookContext.runId
          || ('getPermissionMode' in hookContext && typeof hookContext.getPermissionMode !== 'function')) denied();
      const effect = Object.freeze(validateChange(domain, params));
      const deadline = now() + WINDOW_MS;
      const assertOwnerCurrent = () => {
        signal?.throwIfAborted();
        assertOwner();
        if (now() >= deadline) denied();
      };
      const assertAllowed = async action => {
        assertOwnerCurrent();
        // Native v2 supplies current invocation authority, not the legacy permission-mode hook.
        if (!('getPermissionMode' in hookContext)) {
          assertOwnerCurrent();
          action?.();
          return;
        }
        let consumed = false;
        const check = mode => {
          if (consumed) denied();
          consumed = true;
          assertOwnerCurrent();
          if (!['guarded', 'full'].includes(mode)) denied();
          action?.();
        };
        if (typeof hookContext.getPermissionMode.withCurrent === 'function') {
          await hookContext.getPermissionMode.withCurrent(check);
        } else {
          const mode = hookContext.getPermissionMode();
          if (mode && typeof mode.then === 'function') {
            Promise.resolve(mode).catch(() => {});
            denied();
          }
          check(mode);
        }
        if (!consumed) denied();
      };
      await assertAllowed();
      prepared.set(effect, { assertAllowed, assertOwnerCurrent, toolCallId, signal });
      return effect;
    },
    finalizeBeforeToolCallParams(params, original) {
      const binding = prepared.get(original);
      prepared.delete(original);
      if (!binding || !same(validateChange(domain, params), original)) denied();
      binding.assertOwnerCurrent();
      const effect = Object.freeze(validateChange(domain, params));
      finalized.set(effect, binding);
      return effect;
    },
    async execute(toolCallId, params, signal) {
      const binding = finalized.get(params);
      finalized.delete(params);
      if (!binding || binding.toolCallId !== toolCallId) denied();
      const assertAllowed = action => {
        signal?.throwIfAborted();
        return binding.assertAllowed(() => {
          signal?.throwIfAborted();
          action?.();
        });
      };
      await assertAllowed();
      const result = await client().change(params, {
        signal: signal && binding.signal ? AbortSignal.any([signal, binding.signal]) : signal || binding.signal,
        assertAllowed,
      });
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    },
  };
}
