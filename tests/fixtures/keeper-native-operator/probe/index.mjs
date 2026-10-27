import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';

export default definePluginEntry({
  id: 'keeper-operator-probe',
  register(api) {
    api.registerTool({ contextVersion: 2, create: context => ({
      name: 'keeper_operator_probe', description: 'Report synthetic fixture native context shape, never credentials.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        context.assertInvocationCurrent();
        const value = {
          origin: context.conversationReadOrigin, owner: context.senderIsOwner,
          runIdPresent: context.runId !== undefined,
          getRuntimeConfig: typeof context.getRuntimeConfig,
          endpoint: context.getRuntimeConfig?.()?.plugins?.entries?.['snfx-keeper-native']?.config?.endpoint,
        };
        return { content: [{ type: 'text', text: JSON.stringify(value) }] };
      },
    }) }, { names: ['keeper_operator_probe'] });
  },
});
