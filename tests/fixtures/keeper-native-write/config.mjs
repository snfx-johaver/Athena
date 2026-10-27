import fs from 'node:fs';

fs.writeFileSync('/work/state/openclaw.json', JSON.stringify({
  gateway: { mode: 'local', bind: 'loopback', port: 18789,
    auth: { mode: 'password', password: 'acceptance-token-0123456789abcdef0123456789' } },
  models: { providers: { mock: {
    baseUrl: 'http://127.0.0.1:9101/v1', apiKey: 'fixture-not-a-secret', api: 'openai-completions',
    models: [{ id: 'mock', name: 'mock', reasoning: false, input: ['text'], contextWindow: 32000,
      maxTokens: 2000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } },
  agents: { defaults: { model: { primary: 'mock/mock' } } },
  plugins: {
    load: { paths: ['/plugin', '/fx/substitute'] },
    allow: ['snfx-keeper-native', 'keeper-write-substitute'],
    entries: {
      'snfx-keeper-native': { enabled: true, config: { endpoint: 'https://localhost:8443/api/frost/keeper-native' } },
      'keeper-write-substitute': { enabled: true },
      'memory-core': { enabled: false },
    },
  },
  tools: { profile: 'full', alsoAllow: ['snfx-keeper-native'], exec: { security: 'deny' },
    elevated: { enabled: false } },
}));
