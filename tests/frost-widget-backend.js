'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  DEFAULT_ENABLED,
  normalizeHttpUrl,
  normalizeEnabled,
  publicCatalog,
} = require('../lib/widgetCatalog');
const { finite, homeAssistant, parseJson, percent } = require('../lib/widgetData');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nfrost widget backend');

check('unknown and duplicate widget ids cannot be persisted', () => {
  assert.deepStrictEqual(normalizeEnabled(['clock', 'unknown', 'clock', 'github']), ['clock', 'github']);
  assert.deepStrictEqual(normalizeEnabled(null), [...DEFAULT_ENABLED]);
});

check('catalogue enabled flags are derived from the normalized server list', () => {
  const catalog = publicCatalog(['clock']);
  assert.strictEqual(catalog.find((item) => item.id === 'clock').enabled, true);
  assert.strictEqual(catalog.find((item) => item.id === 'github').enabled, false);
  assert.ok(catalog.some((item) => item.id === 'section-metrics'));
});

check('widget navigation URLs accept only credential-free HTTP origins', () => {
  assert.strictEqual(normalizeHttpUrl('javascript:alert(1)'), '');
  assert.strictEqual(normalizeHttpUrl('https://user:pass@example.com'), '');
  assert.strictEqual(normalizeHttpUrl('https://home.example.com'), 'https://home.example.com/');
});

check('metric helpers preserve unavailable values rather than inventing zero', () => {
  assert.strictEqual(finite(undefined), null);
  assert.strictEqual(finite(null), null);
  assert.strictEqual(finite(''), null);
  assert.strictEqual(finite('not-a-number'), null);
  assert.strictEqual(percent(undefined), null);
  assert.strictEqual(percent(120), 100);
  assert.strictEqual(parseJson('not json'), null);
});

check('widget routes are authenticated and widget writes are CSRF protected', () => {
  assert.match(server, /app\.get\('\/api\/frost\/widgets', requireAuth,/);
  assert.match(server, /app\.get\('\/api\/frost\/widgets\/data', requireAuth,/);
  assert.match(server, /app\.put\('\/api\/admin\/frost\/widgets', requireAuth, verifyCsrf,/);
  assert.match(server, /Unknown widget id:/);
  assert.match(server, /Home Assistant URL must be an HTTP or HTTPS URL/);
});

check('browser routes are separate from chat and preserve request-scoped providers', () => {
  const limiterDefinition = server.indexOf('const browserTaskLimiter = rateLimit({');
  const browserRoute = server.indexOf("app.post('/api/frost/browser/tasks', browserTaskLimiter, requireAuth, verifyCsrf,");
  assert.ok(limiterDefinition >= 0, 'browser task limiter must be defined');
  assert.ok(browserRoute > limiterDefinition, 'browser task limiter must be initialized before route registration');
  assert.match(server, /app\.post\('\/api\/ai\/chat', aiLimiter, requireAuth,/);
  assert.match(server, /let provider;\s*if \('provider' in req\.body\)/);
});

(async () => {
  const responses = {
    homeassistant__get_version: '"2026.9.2"',
    'homeassistant__domain_summary_tool:light': JSON.stringify({ state_distribution: { on: 3, off: 7 } }),
    'homeassistant__domain_summary_tool:person': JSON.stringify({ state_distribution: { home: 2, not_home: 1 } }),
    'homeassistant__domain_summary_tool:alarm_control_panel': JSON.stringify({ state_distribution: { armed_home: 1 } }),
    'homeassistant__domain_summary_tool:media_player': JSON.stringify({ state_distribution: { playing: 1 } }),
    'homeassistant__search_entities_tool:window': JSON.stringify({ results: [{ state: 'on' }, { state: 'off' }] }),
    'homeassistant__search_entities_tool:living room temperature': JSON.stringify({ results: [{ state: '21.5' }] }),
    'homeassistant__search_entities_tool:total power': JSON.stringify({ results: [{ state: '482' }] }),
    homeassistant__list_entities: JSON.stringify([{ state: 'cloudy' }]),
    'homeassistant__search_entities_tool:download speed': JSON.stringify({ results: [{ state: '930' }] }),
    'homeassistant__search_entities_tool:synology': JSON.stringify({
      results: [
        { entity_id: 'sensor.hcn_nas_cpu_utilization_total', state: '12' },
        { entity_id: 'sensor.hcn_nas_memory_usage_real', state: '34' },
        { entity_id: 'sensor.hcn_nas_volume_2_volume_used', state: '56.8' },
      ],
    }),
    'homeassistant__search_entities_tool:HN-NAS uptime': JSON.stringify({
      results: [{ state: new Date(Date.now() - 3600_000).toISOString() }],
    }),
  };
  const names = [
    'homeassistant__get_version',
    'homeassistant__domain_summary_tool',
    'homeassistant__search_entities_tool',
    'homeassistant__list_entities',
  ];
  const result = await homeAssistant({
    servers: [{ enabled: true, url: 'http://hub' }],
    listTools: async () => ({
      ok: true,
      routes: Object.fromEntries(names.map((name) => [name, { url: 'http://hub' }])),
    }),
    callTool: async (_route, name, args) => {
      const key = name + (args.domain ? ':' + args.domain : args.query ? ':' + args.query : '');
      return { ok: true, text: responses[key] || responses[name] || '{}' };
    },
    homeUrl: 'https://home.example.com/',
  });
  check('Home Assistant aggregation preserves measured zeroes and NAS metrics', () => {
    assert.strictEqual(result.status, 'Connected');
    assert.strictEqual(result.lightsOn, 3);
    assert.strictEqual(result.windowsOpen, 1);
    assert.strictEqual(result.infrastructure.synology.cpuPercent, 12);
    assert.strictEqual(result.infrastructure.synology.diskPercent, 56.8);
    assert.ok(result.infrastructure.synology.uptimeSeconds >= 3500);
  });
  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
