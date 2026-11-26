import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';
import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';
import { createSettingsStore, registerSettingsMethods } from '../snfx-unifi/native-settings.mjs';
import { createPortainerClient } from './client.mjs';

export default definePluginEntry({
  id: 'snfx-portainer', name: 'Athena Portainer inventory',
  description: 'Authenticated bounded container inventory; no Docker actions or application-health claims.',
  register(api) {
    const store = createSettingsStore({ provider: 'portainer',
      readFile: readSecretFileSync, writeFile: writePrivateSecretFileAtomic,
      fallback: () => ({ origin: '', certificateSha256: '', apiKey: '' }),
    });
    registerSettingsMethods(api, 'portainer', store, async assertCurrent => {
      const response = await dispatchGatewayMethod('tools.invoke', {
        name: 'portainer_inventory__read', args: { operation: 'containers' },
        conversationReadOrigin: 'direct-operator',
      }, { timeoutMs: 15000 });
      const receipt = response?.ok === true ? response.payload : null;
      const result = receipt?.output?.structuredContent;
      const observed = Date.parse(result?.observedAt);
      if (receipt?.ok !== true || receipt.toolName !== 'portainer_inventory__read'
          || receipt.source !== 'plugin' || receipt.output.isError === true
          || result?.source !== 'portainer-native' || result.complete !== true || result.truncated !== false
          || result.operation !== 'containers' || result.scope !== 'authorized-docker-endpoints'
          || !Array.isArray(result.items) || result.count !== result.items.length || result.count > 200
          || !Number.isInteger(result.endpointCount) || result.endpointCount < 0 || result.endpointCount > 20
          || !Number.isFinite(observed) || observed > Date.now() + 60000 || observed < Date.now() - 60000) {
        throw new Error('Invalid inventory proof');
      }
      assertCurrent();
      return { ok: true, source: result.source, observedAt: result.observedAt, complete: true,
        count: result.count, endpointCount: result.endpointCount, scope: result.scope };
    });
    api.registerTool({ contextVersion: 2, create: context => ({
      name: 'portainer_inventory__read',
      description: 'Read containers visible to the configured Portainer account. Running state is not application health.',
      parameters: { type: 'object', additionalProperties: false,
        properties: { operation: { type: 'string', enum: ['containers'] } }, required: ['operation'] },
      async execute(_id, params, signal) {
        if (params?.operation !== 'containers' || Object.keys(params).length !== 1) throw new Error('Invalid read operation');
        let revision = null;
        const assertCurrent = () => {
          signal?.throwIfAborted();
          if (!context?.agentId || !context.sessionId || !context.sessionKey
              || typeof context.assertInvocationCurrent !== 'function'
              || revision !== null && store.revision() !== revision) {
            throw new Error('Current native Portainer invocation required');
          }
          context.assertInvocationCurrent();
        };
        assertCurrent();
        revision = store.revision();
        const result = await createPortainerClient(store.effective()).read({ signal, assertCurrent });
        assertCurrent();
        return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      },
    }) }, { optional: true, names: ['portainer_inventory__read'] });
  },
});
