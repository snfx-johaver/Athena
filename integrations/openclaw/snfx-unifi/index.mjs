import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { createUnifiClient, loadCredentials, OPERATIONS } from './client.mjs';
import { registerCameraWidget, createCameraTransport } from './camera-widget.mjs';
import { approvalForChange, createControlTool, ownsUnifi } from './controls.mjs';
import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';
import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';
import { createSettingsStore, registerSettingsMethods } from './native-settings.mjs';

export default definePluginEntry({
  id: 'snfx-unifi',
  name: 'Athena UniFi',
  description: 'Direct Dream Wall Network and Protect integration with native invocation authority.',
  register(api) {
    const config = api.pluginConfig || {};
    const readSettings = createSettingsStore({
      provider: 'unifi', readFile: readSecretFileSync, writeFile: writePrivateSecretFileAtomic,
      fallback: () => ({ origin: config.origin, site: config.site || 'default',
        certificateSha256: (config.certificateSha256 || '').replace(/:/g, ''),
        ...loadCredentials('network', config.credentialFiles?.network) }),
    });
    registerSettingsMethods(api, 'unifi', readSettings, async assertCurrent => {
      assertCurrent();
      const response = await dispatchGatewayMethod('tools.invoke', {
        name: 'unifi_network__read', args: { operation: 'devices' }, conversationReadOrigin: 'direct-operator',
      }, { timeoutMs: 15000 });
      const receipt = response?.ok === true ? response.payload : null;
      const source = receipt?.output?.structuredContent;
      const observed = Date.parse(source?.observedAt);
      if (receipt?.ok !== true || receipt.toolName !== 'unifi_network__read'
          || source?.source !== 'unifi-direct' || source.domain !== 'network' || source.operation !== 'devices'
          || typeof source.site !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(source.site)
          || source.data?.truncated !== false || !Array.isArray(source.data.items)
          || source.data.count !== source.data.items.length || source.data.items.length > 200
          || source.data.items.some(item => typeof item?._id !== 'string' || !item._id
            || typeof item.name !== 'string' || !item.name)
          || new Set(source.data.items.map(item => item._id)).size !== source.data.count
          || !Number.isFinite(observed) || observed > Date.now() + 60000 || observed < Date.now() - 60000) {
        throw new Error('Native inventory proof is invalid');
      }
      assertCurrent();
      return { ok: true, source: source.source, site: source.site, operation: source.operation,
        observedAt: source.observedAt, count: source.data.count, complete: true };
    });
    const clients = new Map();
    let previewClient;
    registerCameraWidget(api, () => {
      if (!previewClient) previewClient = createUnifiClient({
        domain: 'protect', origin: config.origin, fingerprint: config.certificateSha256,
        ...loadCredentials('protect', config.credentialFiles?.protect),
        request: createCameraTransport(config),
      });
      return previewClient;
    }, { readFile: readSecretFileSync, writeFile: writePrivateSecretFileAtomic });
    let networkReader;
    const client = domain => {
      if (!clients.has(domain)) clients.set(domain, createUnifiClient({
        domain, origin: config.origin, fingerprint: config.certificateSha256,
        ...loadCredentials(domain, config.credentialFiles?.[domain]),
        site: config.site || 'default',
      }));
      return clients.get(domain);
    };
    api.on('before_tool_call', (event, context) =>
      approvalForChange(event, context, config.enableWrites === true, config));
    for (const domain of Object.keys(OPERATIONS)) {
      const readName = `unifi_${domain}__read`;
      api.registerTool({
        contextVersion: 2,
        create: context => ({
          name: readName,
          description: `Read live UniFi ${domain === 'network' ? 'Network health, devices, clients or networks' : 'Protect recorder health or camera status'} directly from the console. No MCP hub, images, recordings or mutations.`,
          parameters: {
            type: 'object', additionalProperties: false,
            properties: { operation: { type: 'string', enum: OPERATIONS[domain] } },
            required: ['operation'],
          },
          async execute(_id, params, signal) {
            if (!params || Object.keys(params).some(key => key !== 'operation')
                || !OPERATIONS[domain].includes(params.operation)) throw new Error('Invalid UniFi read operation');
            let revision = null;
            const assertOwner = () => {
              signal?.throwIfAborted();
              if (!ownsUnifi(context?.agentId, config)
                  || typeof context.sessionId !== 'string' || !context.sessionId.trim()
                  || typeof context.sessionKey !== 'string' || !context.sessionKey.trim()
                  || typeof context.assertInvocationCurrent !== 'function') {
                throw new Error('UniFi read requires current native owning invocation authority');
              }
              context.assertInvocationCurrent();
              if (revision !== null && readSettings.revision() !== revision) {
                throw new Error('Native read configuration changed during invocation');
              }
            };
            assertOwner();
            if (domain === 'network') revision = readSettings.revision();
            // Read overrides never redirect the separately approved write tools.
            const reader = domain === 'network' ? (() => {
              if (!networkReader || networkReader.revision !== revision) {
                const settings = readSettings.effective();
                networkReader = { revision, client: createUnifiClient({
                  domain, ...settings, fingerprint: settings.certificateSha256,
                }) };
              }
              return networkReader.client;
            })() : client(domain);
            const result = await reader.read(params.operation, { signal, assertCurrent: assertOwner });
            assertOwner();
            return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
          },
        }),
      }, { optional: true, names: [readName] });
      api.registerTool({
        contextVersion: 2,
        create: context => createControlTool({ domain, context, client: () => client(domain),
          enabled: config.enableWrites === true, configuration: config }),
      }, { optional: true, names: [domain === 'network' ? 'unifi_network__manage' : 'unifi_protect__configure'] });
    }
  },
});
