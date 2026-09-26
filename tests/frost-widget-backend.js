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
  assert.strictEqual(normalizeHttpUrl('https://home.example.com/' + 'x'.repeat(500)), '');
});

check('metric helpers preserve unavailable values rather than inventing zero', () => {
  assert.strictEqual(finite(undefined), null);
  assert.strictEqual(finite(null), null);
  assert.strictEqual(finite(''), null);
  assert.strictEqual(finite('not-a-number'), null);
  assert.strictEqual(finite(false), null);
  assert.strictEqual(finite('  '), null);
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
    'homeassistant__search_entities_tool:living room temperature': JSON.stringify({ results: [{ state: '21.5', attributes: { unit_of_measurement: '°C' } }] }),
    'homeassistant__search_entities_tool:total power': JSON.stringify({ results: [{ state: '482', unit_of_measurement: 'W' }] }),
    homeassistant__list_entities: JSON.stringify([{ state: 'cloudy' }]),
    'homeassistant__search_entities_tool:download speed': JSON.stringify({ results: [{ state: '930', unit_of_measurement: 'Mbps' }] }),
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
  const homeOptions = {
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
  };
  const result = await homeAssistant(homeOptions);
  check('Home Assistant aggregation preserves measured zeroes and NAS metrics', () => {
    assert.strictEqual(result.status, 'Connected');
    assert.strictEqual(result.lightsOn, 3);
    assert.strictEqual(result.windowsOpen, 1);
    assert.strictEqual(result.livingRoomTemperature, 21.5);
    assert.strictEqual(result.energyWatts, 482);
    assert.strictEqual(result.downloadsMbps, 930);
    assert.strictEqual(result.infrastructure.synology.cpuPercent, 12);
    assert.strictEqual(result.infrastructure.synology.diskPercent, 56.8);
    assert.ok(result.infrastructure.synology.uptimeSeconds >= 3500);
  });
  delete result.infrastructure;
  const cached = await homeAssistant(homeOptions);
  check('mutating one response cannot erase the cached NAS metrics', () => {
    assert.strictEqual(cached.infrastructure.synology.cpuPercent, 12);
  });

  for (const [distribution, expected] of [
    [{}, null],
    [{ unavailable: 1 }, null],
    [{ armed_home: 1, unavailable: 1 }, null],
    [{ triggered: 1 }, 'Triggered'],
    [{ disarmed: 1 }, 'Disarmed'],
  ]) {
    responses['homeassistant__domain_summary_tool:alarm_control_panel'] = JSON.stringify({ state_distribution: distribution });
    responses['homeassistant__search_entities_tool:window'] = '{}';
    const unavailable = await homeAssistant({ ...homeOptions, homeUrl: `https://home.example.com/${checks}` });
    check(`alarm states ${JSON.stringify(distribution)} are not fabricated as safe`, () => {
      assert.strictEqual(unavailable.security, expected);
      assert.strictEqual(unavailable.windowsOpen, null);
    });
  }

  responses['homeassistant__search_entities_tool:living room temperature'] = JSON.stringify({ results: [{ state: '68', unit_of_measurement: '°F' }] });
  responses['homeassistant__search_entities_tool:total power'] = JSON.stringify({ results: [{ state: '2', unit_of_measurement: 'kW' }] });
  responses['homeassistant__search_entities_tool:download speed'] = JSON.stringify({ results: [{ state: '10', unit_of_measurement: 'MB/s' }] });
  const converted = await homeAssistant({ ...homeOptions, homeUrl: 'https://home.example.com/converted' });
  check('sensor values are converted from reported units, not relabelled', () => {
    assert.strictEqual(converted.livingRoomTemperature, 20);
    assert.strictEqual(converted.energyWatts, 2000);
    assert.strictEqual(converted.downloadsMbps, 80);
    assert.strictEqual(converted.url, 'https://home.example.com/converted');
  });
  responses['homeassistant__search_entities_tool:total power'] = JSON.stringify({ results: [{ state: '2', unit_of_measurement: 'kWh' }] });
  responses['homeassistant__search_entities_tool:download speed'] = JSON.stringify({ results: [{ state: '10' }] });
  responses['homeassistant__domain_summary_tool:person'] = JSON.stringify({ state_distribution: { unavailable: 1 } });
  const unknownUnits = await homeAssistant({ ...homeOptions, homeUrl: 'https://home.example.com/unknown-units' });
  check('unknown units and unavailable people remain unavailable', () => {
    assert.strictEqual(unknownUnits.energyWatts, null);
    assert.strictEqual(unknownUnits.downloadsMbps, null);
    assert.strictEqual(unknownUnits.people, null);
  });

  const moduleSource = fs.readFileSync(path.join(root, 'lib', 'widgetData.js'), 'utf8');
  const isolated = { exports: {} };
  const requested = [];
  let complete = true;
  const fakeFetch = async (url) => {
    requested.push(url);
    const data = url === 'https://metrics.example.com' ? { cpuPercent: 9, memoryPercent: 21, diskPercent: 42, uptimeSeconds: 60 }
      : url.includes('/search/issues?') ? { total_count: url.includes('is%3Apr') ? 123 : 456, incomplete_results: !complete }
        : url.includes('/repos/') ? { full_name: 'owner/repo', workflow_runs: [{ conclusion: 'success' }] }
          : { status: { description: 'Operational' } };
    return { ok: true, text: async () => JSON.stringify(data), json: async () => data };
  };
  new Function('require', 'module', 'fetch', moduleSource)(
    name => name === '../social/db'
      ? { getPool: () => ({ query: async () => ({ rows: [{ status: 'scheduled', count: 2 }] }) }) }
      : name === './widgetCatalog' ? require('../lib/widgetCatalog') : require(name),
    isolated, fakeFetch
  );
  const options = {
    env: { GITHUB_WIDGET_REPOSITORY: 'owner/repo', SYNOLOGY_METRICS_URL: 'https://metrics.example.com' },
    username: 'widget-test',
    dal: { posts: { list: async () => [{ published: true }, { published: false }] } },
    homeAssistant: {
      ...homeOptions,
      servers: [{ url: 'http://no-tools' }],
      listTools: async () => ({ ok: true, routes: {} }),
    },
  };
  const first = await isolated.exports.buildWidgetData(options);
  const second = await isolated.exports.buildWidgetData(options);
  check('repeated aggregate polls preserve external NAS values when MCP has no metrics', () => {
    assert.deepStrictEqual(first.infrastructure.synology, second.infrastructure.synology);
    assert.strictEqual(second.infrastructure.synology.cpuPercent, 9);
    assert.strictEqual(second.infrastructure.synology.diskPercent, 42);
  });
  check('GitHub totals count beyond a first page and keep issue and PR counts separate', () => {
    assert.strictEqual(second.github.openPullRequests, 123);
    assert.strictEqual(second.github.openIssues, 456);
    assert.ok(requested.some(url => url.includes('is%3Aissue')));
    assert.ok(requested.some(url => url.includes('is%3Apr')));
  });
  check('section metrics retain measured zeroes and actual blog counts', () => {
    assert.deepStrictEqual(second.sections[0].metrics.map(item => item.value), [2, 0, 0]);
    assert.deepStrictEqual(second.sections[1].metrics.map(item => item.value), [1, 1, 2]);
  });
  complete = false;
  const changedConfig = await isolated.exports.buildWidgetData({
    ...options, env: { ...options.env, GITHUB_WIDGET_REPOSITORY: 'owner/changed' },
  });
  check('changed configuration bypasses cache and incomplete GitHub searches are unavailable', () => {
    assert.strictEqual(changedConfig.github.openPullRequests, null);
    assert.strictEqual(changedConfig.github.openIssues, null);
    assert.ok(requested.some(url => url.includes('owner%2Fchanged')));
  });
  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
