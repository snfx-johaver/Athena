import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { createUnifiClient, loadCredentials, OPERATIONS } from './client.mjs';
import { approvalForChange, createControlTool, ownsUnifi } from './controls.mjs';

export default definePluginEntry({
  id: 'snfx-unifi',
  name: 'SNFX UniFi',
  description: 'Direct Dream Wall Network and Protect integration with native invocation authority.',
  register(api) {
    const config = api.pluginConfig || {};
    const clients = new Map();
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
            const assertOwner = () => {
              signal?.throwIfAborted();
              if (!ownsUnifi(context?.agentId, config)
                  || typeof context.sessionId !== 'string' || !context.sessionId.trim()
                  || typeof context.sessionKey !== 'string' || !context.sessionKey.trim()
                  || typeof context.assertInvocationCurrent !== 'function') {
                throw new Error('UniFi read requires current native owning invocation authority');
              }
              context.assertInvocationCurrent();
            };
            assertOwner();
            const result = await client(domain).read(params.operation, { signal });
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
