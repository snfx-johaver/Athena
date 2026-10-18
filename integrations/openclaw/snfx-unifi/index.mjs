import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { createUnifiClient, loadCredentials, OPERATIONS } from './client.mjs';

export default definePluginEntry({
  id: 'snfx-unifi',
  name: 'SNFX UniFi',
  description: 'Direct Dream Wall Network and Protect integration owned by GRID.',
  register(api) {
    const config = api.pluginConfig || {};
    const clients = new Map();
    for (const domain of Object.keys(OPERATIONS)) {
      api.registerTool({
        name: `unifi_${domain}__read`,
        description: `Read live UniFi ${domain === 'network' ? 'Network health, devices, clients or networks' : 'Protect recorder health or camera status'} directly from the console. No MCP hub, images, recordings or mutations.`,
        parameters: {
          type: 'object', additionalProperties: false,
          properties: { operation: { type: 'string', enum: OPERATIONS[domain] } },
          required: ['operation'],
        },
        async execute(_id, params) {
          if (!params || Object.keys(params).some(key => key !== 'operation')
              || !OPERATIONS[domain].includes(params.operation)) throw new Error('Invalid UniFi read operation');
          if (!clients.has(domain)) {
            clients.set(domain, createUnifiClient({
              domain, origin: config.origin, fingerprint: config.certificateSha256,
              ...loadCredentials(domain, config.credentialFiles?.[domain]),
              site: config.site || 'default',
            }));
          }
          const result = await clients.get(domain).read(params.operation);
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
        },
      }, { optional: true });
    }
  },
});
