import fs from 'node:fs';

fs.writeFileSync('/work/state/openclaw.json', JSON.stringify({
  gateway: { mode: 'local', bind: 'loopback', port: 18789,
    auth: { mode: 'password', password: 'fixture-operator-password-0123456789abcdef' } },
  agents: { defaults: { workspace: '/work/workspace' } },
  plugins: {
    load: { paths: ['/plugin', '/fx/probe'] }, allow: ['snfx-keeper-native', 'keeper-operator-probe'],
    entries: {
      'snfx-keeper-native': { enabled: true, config: { endpoint: 'https://localhost:8443/api/frost/keeper-native' } },
      'memory-core': { enabled: false },
      'keeper-operator-probe': { enabled: true },
    },
  },
  tools: { profile: 'full', alsoAllow: ['snfx-keeper-native', 'keeper-operator-probe'], exec: { security: 'deny' },
    elevated: { enabled: false } },
}));
