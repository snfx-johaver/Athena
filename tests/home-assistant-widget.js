'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mdi = require('@mdi/js');
const { BADGES, buildHomeSnapshot, loadHomeAssistantSnapshot } = require('../lib/homeAssistantWidget');
const { resolveHomeAssistantTelemetryConfig } = require('../lib/homeAssistantTelemetryConfig');

let checks = 0;
async function check(label, fn) {
  await fn();
  checks++;
  console.log('  ok  ' + label);
}

function fixture() {
  const states = new Map(BADGES.map(spec => [spec.entity, {
    entity_id: spec.entity, state: 'on',
    attributes: { friendly_name: spec.name || spec.entity, secret: 'NEVER_EXPOSE', icon: 'mdi:home' },
    last_changed: '2026-09-25T09:00:00Z', last_updated: '2026-09-25T09:01:00Z',
  }]));
  const set = (id, state, attributes = {}) => states.set(id, { ...states.get(id), entity_id: id, state, attributes });
  set('sensor.sabnzbd_speed', '12.4', { unit_of_measurement: 'MB/s' });
  set('sensor.p1_meter_5c2faf1124ce_active_power', '-120', { unit_of_measurement: 'W' });
  set('sensor.count_person_home', '3');
  set('weather.buienradar', 'cloudy', { temperature: 10.5, temperature_unit: '°C' });
  set('sensor.living_room_temperature', '21.5', { unit_of_measurement: '°C' });
  set('todo.joristodo_haverkort_boodschappen', '2');
  set('sensor.afvalinfo_home_trash_type_today', 'geen');
  set('sensor.afvalinfo_home_trash_type_tomorrow', 'papier');
  set('sensor.birthday_today', 'A birthday');
  set('sensor.birthday_tomorrow', 'Another birthday');
  set('alarm_control_panel.alarm', 'armed_home');
  return states;
}
const options = { connected: true, checkedAt: '2026-09-25T09:02:00Z', url: 'https://ha.example.test/' };
const badge = (snapshot, id) => snapshot.badges.find(item => item.id === id);
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

async function main() {
  await check('all 20 YAML entities are unique and user-restricted Admin data is never projected', () => {
    assert.equal(BADGES.length, 20);
    assert.equal(new Set(BADGES.map(item => item.entity)).size, 20);
    const snapshot = buildHomeSnapshot(fixture(), { ...options, homeAssistantUserId: BADGES.find(item => item.user).user });
    assert.equal(snapshot.badges.length, 19);
    assert.equal(badge(snapshot, 'binary_sensor.hcn_nas_security_status'), undefined);
    assert.ok(!JSON.stringify(snapshot).includes('NEVER_EXPOSE'));
  });
  await check('badge navigation matches dashboard routes and cannot contain credentials', () => {
    const snapshot = buildHomeSnapshot(fixture(), options);
    for (const spec of BADGES.filter(item => !item.user)) {
      assert.equal(badge(snapshot, spec.entity).href, 'https://ha.example.test' + spec.path);
    }
    for (const url of ['', 'javascript:alert(1)', 'https://user:password@ha.example.test', 'https://ha.test/' + 'a'.repeat(500)]) {
      const invalid = buildHomeSnapshot(fixture(), { ...options, url });
      assert.equal(invalid.url, null);
      assert.ok(invalid.badges.every(item => item.href === null));
    }
  });
  await check('SABnzbd, signed energy and weather retain exact values and explicit HA units', () => {
    const snapshot = buildHomeSnapshot(fixture(), options);
    assert.deepEqual(badge(snapshot, 'sensor.sabnzbd_speed').values, [{ text: '12.4 MB/s' }]);
    assert.deepEqual(badge(snapshot, 'sensor.p1_meter_5c2faf1124ce_active_power').values, [{ text: '-120 W' }]);
    assert.deepEqual(badge(snapshot, 'weather.buienradar').values, [{ text: '10.5°C' }, { text: 'cloudy' }]);
    assert.match(snapshot.summary, /🌡️21.5°C/);
    assert.match(snapshot.summary, /2 items on your 🛒 shopping list/);
    assert.match(snapshot.summary, /trash tomorrow is papier/);
    assert.doesNotMatch(snapshot.summary, /trash today is geen/);
  });
  await check('unknown units and states are unavailable rather than fabricated degrees or rates', () => {
    const states = fixture();
    states.get('weather.buienradar').attributes.temperature_unit = undefined;
    states.get('sensor.sabnzbd_speed').attributes.unit_of_measurement = 'bananas';
    states.get('sensor.living_room_temperature').state = ' ';
    states.get('input_boolean.mode_home').state = 'unavailable';
    const snapshot = buildHomeSnapshot(states, options);
    for (const id of ['weather.buienradar', 'sensor.sabnzbd_speed', 'input_boolean.mode_home']) {
      assert.equal(badge(snapshot, id).unavailable, true);
      assert.equal(badge(snapshot, id).values[0].text, 'Unavailable');
    }
    assert.match(snapshot.summary, /living room temperature is unavailable/);
  });
  await check('Lights shows the reported group state without inventing member counts', () => {
    const states = fixture();
    states.get('light.all_lights').attributes.entity_id = ['light.kitchen'];
    states.set('light.kitchen', { entity_id: 'light.kitchen', state: 'on' });
    for (const state of ['on', 'off']) {
      states.get('light.all_lights').state = state;
      const lights = badge(buildHomeSnapshot(states, options), 'light.all_lights');
      assert.deepEqual(lights.values, [{ text: state }]);
      assert.equal(lights.unavailable, false);
      assert.equal(lights.reason, null);
      assert.equal(lights.href, 'https://ha.example.test/dashboard-lights');
    }
    const snapshot = buildHomeSnapshot(states, options);
    assert.equal(snapshot.windowsOpen, null);
    assert.doesNotMatch(snapshot.summary, /counts are unavailable|MCP hub|template expansion/);
    assert.doesNotMatch(snapshot.summary, /lights.*are off|lights.*on in \d/);
    assert.equal(snapshot.greeting, undefined);
  });
  await check('Lights remains unavailable for unknown, malformed and missing readings', () => {
    const states = fixture();
    for (const state of ['unknown', 'unavailable', '', ' ', 'broken', 'ON', null, 0, {}, []]) {
      states.get('light.all_lights').state = state;
      const lights = badge(buildHomeSnapshot(states, options), 'light.all_lights');
      assert.deepEqual(lights.values, [{ text: 'Unavailable' }]);
      assert.equal(lights.unavailable, true);
    }
    states.delete('light.all_lights');
    const lights = badge(buildHomeSnapshot(states, options), 'light.all_lights');
    assert.deepEqual(lights.values, [{ text: 'Unavailable' }]);
    assert.equal(lights.unavailable, true);
  });
  await check('conditional badges preserve literal tomorrow-birthday dependency', () => {
    const states = fixture();
    for (const spec of BADGES) {
      if (spec.not) states.get(spec.conditionEntity || spec.entity).state = spec.not;
      if (spec.is) states.get(spec.entity).state = 'off';
    }
    const snapshot = buildHomeSnapshot(states, options);
    assert.deepEqual(snapshot.badges.map(item => item.id), [
      'input_boolean.mode_home', 'light.all_lights', 'climate.all_thermostats',
      'alarm_control_panel.alarm', 'media_player.living_room_lounge_sonos',
      'sensor.count_person_home', 'sensor.p1_meter_5c2faf1124ce_active_power',
      'weather.buienradar', 'sensor.sabnzbd_speed',
    ]);
    assert.equal(badge(snapshot, 'sensor.birthday_tomorrow'), undefined);
    states.get('sensor.birthday_today').state = 'Today';
    states.get('sensor.birthday_tomorrow').state = 'No Birthdays Today';
    assert.ok(badge(buildHomeSnapshot(states, options), 'sensor.birthday_tomorrow'));
  });
  await check('badges use official MDI paths, state-aware weather icons and exact timestamp fields', () => {
    const snapshot = buildHomeSnapshot(fixture(), options);
    assert.equal(badge(snapshot, 'light.all_lights').icon, mdi.mdiLightbulbGroup);
    assert.equal(badge(snapshot, 'weather.buienradar').icon, mdi.mdiWeatherCloudy);
    assert.equal(badge(snapshot, 'binary_sensor.all_doors').values[1].time, '2026-09-25T09:01:00Z');
    assert.equal(badge(snapshot, 'binary_sensor.all_windows').values[1].time, '2026-09-25T09:00:00Z');
    assert.equal(badge(snapshot, 'sensor.birthday_today').name, '');
  });
  await check('disconnected payloads discard previously valid readings', () => {
    const snapshot = buildHomeSnapshot(fixture(), { ...options, connected: false, reason: 'MCP unavailable' });
    assert.deepEqual(snapshot.badges, []);
    assert.equal(snapshot.checkedAt, null);
    assert.deepEqual(snapshot.alertSignals, []);
    assert.equal(snapshot.security, null);
    assert.equal(snapshot.summary, 'MCP unavailable');
  });
  await check('inactive alert readings remain explicit even when their presentation badges are hidden', () => {
    const states = fixture();
    const ids = ['binary_sensor.all_smoke_sensors', 'binary_sensor.all_water_sensors',
      'binary_sensor.all_doors', 'binary_sensor.all_windows'];
    for (const id of ids) states.get(id).state = 'off';
    const snapshot = buildHomeSnapshot(states, options);
    assert.ok(ids.every(id => !badge(snapshot, id)));
    assert.equal(snapshot.alertSignals.length, 4);
    assert.ok(snapshot.alertSignals.every(signal => signal.state === 'off' && signal.checkedAt === options.checkedAt));
    states.delete(ids[0]);
    states.get(ids[1]).state = 'unknown';
    const partial = buildHomeSnapshot(states, options);
    assert.equal(partial.alertSignals[0].state, null);
    assert.equal(partial.alertSignals[1].state, null);
    assert.ok(!JSON.stringify(partial.alertSignals).includes('NEVER_EXPOSE'));
  });
  const states = fixture();
  const calls = [];
  const errors = [];
  const config = {
    servers: [{ enabled: true, url: 'http://hub.example.test' }],
    homeUrl: options.url,
    listTools: async () => ({ ok: true, routes: { homeassistant__get_entity: { url: 'http://hub.example.test' } } }),
    callTool: async (route, name, args, callOptions) => {
      calls.push(args.entity_id);
      assert.equal(name, 'homeassistant__get_entity');
      assert.equal(args.detailed, true);
      assert.equal(callOptions.timeoutMs, 4000);
      return { ok: true, text: JSON.stringify(states.get(args.entity_id)) };
    },
    onError: message => errors.push(message),
  };
  await check('aggregate calls only exact read-only entities and never fetches restricted Admin data', async () => {
    const snapshot = await loadHomeAssistantSnapshot(config);
    assert.equal(snapshot.connected, true);
    assert.equal(calls.length, 23);
    assert.equal(calls.includes('binary_sensor.hcn_nas_security_status'), false);
    assert.equal(errors.length, 0);
    assert.deepEqual(badge(snapshot, 'light.all_lights').values, [{ text: 'on' }]);
  });
  await check('direct MCP uses one read-only bulk state call with the bearer token', async () => {
    const directCalls = [];
    const direct = await loadHomeAssistantSnapshot({
      servers: [{ enabled: true, url: 'https://ha-mcp.example.test/private' }],
      homeUrl: options.url,
      mcpToken: 'fixture-token',
      listTools: async (servers, callOptions) => {
        assert.equal(callOptions.bearerToken, 'fixture-token');
        return {
          ok: true,
          routes: { ha_get_state: servers[0] },
        };
      },
      callTool: async (route, name, args, callOptions) => {
        directCalls.push({ route, name, args, callOptions });
        return {
          ok: true,
          text: JSON.stringify({
            data: {
              success: true,
              count: args.entity_id.length,
              states: Object.fromEntries(args.entity_id.map(id => [id, states.get(id)])),
            },
          }),
        };
      },
      onError: message => errors.push(message),
    });
    assert.equal(direct.connected, true);
    assert.equal(directCalls.length, 1);
    assert.equal(directCalls[0].name, 'ha_get_state');
    assert.equal(directCalls[0].args.entity_id.length, 23);
    assert.equal(directCalls[0].args.entity_id.includes('binary_sensor.hcn_nas_security_status'), false);
    assert.deepEqual(directCalls[0].args.fields,
      ['entity_id', 'state', 'attributes', 'last_changed', 'last_updated']);
    assert.equal(directCalls[0].callOptions.bearerToken, 'fixture-token');
    assert.deepEqual(badge(direct, 'light.all_lights').values, [{ text: 'on' }]);
  });
  await check('Lights refreshes on to off and clears the state when its entity read fails', async () => {
    states.get('light.all_lights').state = 'off';
    const off = await loadHomeAssistantSnapshot(config);
    assert.deepEqual(badge(off, 'light.all_lights').values, [{ text: 'off' }]);
    assert.equal(badge(off, 'light.all_lights').unavailable, false);
    const failed = await loadHomeAssistantSnapshot({
      ...config,
      callTool: (route, name, args, callOptions) => args.entity_id === 'light.all_lights'
        ? { ok: false } : config.callTool(route, name, args, callOptions),
    });
    assert.equal(failed.connected, true);
    assert.deepEqual(badge(failed, 'light.all_lights').values, [{ text: 'Unavailable' }]);
    assert.equal(badge(failed, 'light.all_lights').unavailable, true);
  });
  await check('concurrent viewers share only in-flight work without sharing navigation settings', async () => {
    calls.length = 0;
    const [first, second] = await Promise.all([
      loadHomeAssistantSnapshot(config),
      loadHomeAssistantSnapshot({ ...config, homeUrl: 'https://other.example.test' }),
    ]);
    assert.equal(calls.length, 23);
    assert.equal(first.url, options.url);
    assert.equal(second.url, 'https://other.example.test/');
  });
  await check('subsequent reads bypass old snapshots and failure clears a prior nonzero value', async () => {
    states.get('sensor.sabnzbd_speed').state = '0.0';
    const zero = await loadHomeAssistantSnapshot(config);
    assert.equal(badge(zero, 'sensor.sabnzbd_speed').values[0].text, '0.0 MB/s');
    const failed = await loadHomeAssistantSnapshot({ ...config, callTool: async () => ({ ok: false }) });
    assert.equal(failed.connected, false);
    assert.deepEqual(failed.badges, []);
    assert.ok(errors.length > 0);
  });
  await check('missing tools, wrong entity responses and malformed JSON cannot pass as real readings', async () => {
    const missing = await loadHomeAssistantSnapshot({ ...config, listTools: async () => ({ ok: false }) });
    assert.equal(missing.connected, false);
    assert.match(missing.summary, /state tool is unavailable/);
    for (const text of ['{bad', JSON.stringify({ entity_id: 'unrelated.entity', state: 'on' })]) {
      const result = await loadHomeAssistantSnapshot({ ...config, callTool: async () => ({ ok: true, text }) });
      assert.equal(result.connected, false);
    }
  });
  await check('unexpected upstream rejection is observable and cannot poison later reads', async () => {
    await assert.rejects(loadHomeAssistantSnapshot({ ...config, listTools: async () => { throw Error('upstream failed'); } }), /upstream failed/);
    assert.equal((await loadHomeAssistantSnapshot(config)).connected, true);
  });
  await check('shared telemetry config selects direct MCP once and does not attach secrets to the server row', () => {
    const encryptedUrl = 'encrypted-url';
    const encryptedToken = 'encrypted-token';
    const decrypted = [];
    const resolved = resolveHomeAssistantTelemetryConfig({
      settings: {
        frostWidgets: {
          homeAssistantMcpUrlEncrypted: encryptedUrl,
          homeAssistantMcpTokenEncrypted: encryptedToken,
          homeAssistantUrl: 'https://home.example.test',
        },
        integrations: { mcpServers: [{ id: 'aggregate' }] },
      },
      env: {},
      decrypt: value => {
        decrypted.push(value);
        return value === encryptedUrl ? 'https://direct.example.test/mcp' : 'fixture-token';
      },
      resolveMcpServers: () => {
        throw new Error('aggregate fallback must not run when direct MCP is configured');
      },
    });
    assert.deepEqual(resolved.servers, [{
      id: 'home-assistant-widget',
      name: 'Home Assistant widget',
      url: 'https://direct.example.test/mcp',
      enabled: true,
    }]);
    assert.equal(resolved.mcpToken, 'fixture-token');
    assert.equal(resolved.homeUrl, 'https://home.example.test');
    assert.deepEqual(decrypted, [encryptedUrl, encryptedToken]);
    assert.doesNotMatch(JSON.stringify(resolved.servers), /fixture-token|encrypted-token/);
  });
  await check('shared telemetry config falls back to aggregate MCP only when direct MCP is absent or disabled', () => {
    const aggregate = [{ id: 'aggregate', enabled: true, url: 'https://hub.example.test' }];
    for (const frostWidgets of [
      {},
      {
        homeAssistantMcpDisabled: true,
        homeAssistantMcpUrlEncrypted: 'encrypted-url',
        homeAssistantMcpTokenEncrypted: 'encrypted-token',
      },
    ]) {
      const decrypted = [];
      const resolved = resolveHomeAssistantTelemetryConfig({
        settings: { frostWidgets, integrations: { homeAssistantUrl: 'https://fallback.example.test' } },
        env: {},
        decrypt: value => {
          decrypted.push(value);
          return value === 'encrypted-url'
            ? 'https://direct.example.test/mcp'
            : 'must-not-reach-aggregate';
        },
        resolveMcpServers: () => aggregate,
      });
      assert.equal(resolved.servers, aggregate);
      assert.equal(resolved.mcpToken, '');
      assert.equal(resolved.homeUrl, 'https://fallback.example.test');
      assert.deepEqual(decrypted, []);
    }
  });
  await check('authenticated no-store aggregate uses encrypted direct MCP settings without exposing secrets', () => {
    const server = source('server.js');
    assert.match(server, /app\.get\('\/api\/frost\/widgets\/home-assistant', requireAuth, async/);
    const section = server.slice(server.indexOf('function homeAssistantWidgetSnapshot'), server.indexOf("app.get('/api/frost/widgets/data'"));
    assert.match(section, /resolveHomeAssistantTelemetryConfig/);
    assert.match(section, /\.\.\.homeAssistant/);
    assert.match(section, /no-store, no-cache, must-revalidate, private/);
    assert.match(section, /res\.status\(503\)/);
    assert.doesNotMatch(section, /access_token|WebSocket|text\/event-stream/);
    const dataSection = server.slice(
      server.indexOf("app.get('/api/frost/widgets/data'"),
      server.indexOf("app.get('/api/frost/widgets/activity'")
    );
    assert.match(dataSection, /resolveHomeAssistantTelemetryConfig/);
    assert.match(dataSection, /homeAssistant:\s*\{\s*\.\.\.homeAssistant,/);
    assert.doesNotMatch(dataSection, /servers:\s*resolveMcpServers/);
    const adminSection = server.slice(server.indexOf("app.get('/api/frost/widgets'"),
      server.indexOf('function homeAssistantWidgetSnapshot'));
    assert.match(adminSection, /homeAssistantMcpUrlConfigured/);
    assert.match(adminSection, /homeAssistantMcpTokenConfigured/);
    assert.match(adminSection, /homeAssistantMcpUrlEncrypted: homeAssistantMcpUrl \? encrypt/);
    assert.match(adminSection, /homeAssistantMcpTokenEncrypted: homeAssistantMcpToken \? encrypt/);
    assert.doesNotMatch(adminSection, /homeAssistantMcpUrl:\s*homeAssistantMcpUrl/);
    assert.doesNotMatch(adminSection, /homeAssistantMcpToken:\s*homeAssistantMcpToken/);
  });
  await check('client polling is bounded, abortable and visibly distinct from event-stream live data', () => {
    const client = source('public/js/frost/homeAssistantWidget.js');
    assert.match(client, /'Auto-refresh'/);
    assert.match(client, /let refreshDelay = 10000/);
    assert.match(client, /refreshDelay = 30000/);
    assert.match(client, /setTimeout\(refresh, refreshDelay\)/);
    assert.match(client, /setTimeout\(\(\) => request\.abort\(\), 25000\)/);
    assert.match(client, /current !== generation/);
    assert.match(client, /controller\.abort\(\)/);
    assert.doesNotMatch(client, /new EventSource|innerHTML|HOME_ASSISTANT_TOKEN/);
    const frost = source('public/js/frost/Frost.js');
    assert.match(frost, /homeAssistantRequested && visible && !document\.hidden/);
    assert.match(frost, /!panel\.classList\.contains\('is-minimized'\)/);
  });
  await check('actual widget lifecycle stops reads for removed/minimized cards, hidden tabs and offline state', () => {
    const frost = source('public/js/frost/Frost.js');
    const start = frost.indexOf('    function syncHomeAssistant()');
    const end = frost.indexOf('    let catalog =', start);
    assert.ok(start > 0 && end > start);
    const makeRail = () => ({ contains(panel) {
      for (let node = panel; node; node = node.parentNode) if (node === this) return true;
      return false;
    } });
    const railLeft = makeRail();
    const railRight = makeRail();
    const panel = { parentNode: railLeft, classList: { contains: () => false } };
    const security = { parentNode: null, classList: { contains: () => false } };
    const connectedStart = frost.indexOf('    function widgetConnected(panel)');
    const connectedEnd = frost.indexOf('    function visibleWidgetColumnCount(', connectedStart);
    assert.ok(connectedStart > 0 && connectedEnd > connectedStart);
    let action;
    const run = new Function('homeAssistantRequested', 'homeAssistantPanel', 'securityPanel',
      'railLeft', 'railRight', 'document', 'navigator', 'homeAssistantWidget',
      frost.slice(connectedStart, connectedEnd) + frost.slice(start, end) + ';syncHomeAssistant();');
    const invoke = (requested = true, hidden = false, online = true) => {
      run(requested, panel, security, railLeft, railRight, { hidden }, { onLine: online },
        { start: () => { action = 'start'; }, stop: () => { action = 'stop'; } });
      return action;
    };
    assert.equal(invoke(), 'start');
    panel.parentNode = { parentNode: railLeft };
    assert.equal(invoke(), 'start', 'nested independent columns must not stop HA reads');
    assert.equal(invoke(false), 'stop');
    assert.equal(invoke(true, true), 'stop');
    assert.equal(invoke(true, false, false), 'stop');
    panel.parentNode = null;
    assert.equal(invoke(), 'stop');
    security.parentNode = railRight;
    assert.equal(invoke(), 'start');
    security.classList.contains = () => true;
    assert.equal(invoke(), 'stop');
  });
  await check('HA heading shares one row with status and compact chips keep touch target sizing', () => {
    const css = source('public/ui/styles/frost-command-center.css');
    const client = source('public/js/frost/homeAssistantWidget.js');
    const frost = source('public/js/frost/Frost.js');
    assert.match(client, /header\.className = 'frost-cc-ha-header'/);
    assert.match(client, /header\.append\(title\)/);
    assert.match(client, /footer\.append\(status, updated, link\)/);
    assert.match(frost, /matches\('\.frost-cc-weather-head, \.frost-cc-ha-header, \.frost-cc-browser-heading'\)/);
    assert.match(css, /\.frost-cc-home-assistant \.frost-cc-ha-header,[^{]+\{[^}]*justify-content:\s*space-between/);
    assert.doesNotMatch(css, /\.frost-cc-home-assistant > \.frost-cc-widget-controls\s*\{[^}]*position:\s*static/);
    assert.match(css, /\.frost-cc-ha-badges\s*\{[^}]*gap:\s*4px/);
    assert.match(css, /\.frost-cc-ha-badge\s*\{[^}]*height:\s*36px;[^}]*padding:\s*2px 6px/);
    assert.match(css, /@media \(max-width: 560px\)\s*\{\s*\.frost-cc-ha-badge \{ height: 44px; \}/);
    assert.match(css, /@media \(pointer: coarse\)\s*\{\s*\.frost-cc-ha-badge \{ height: 44px; \}/);
  });
  console.log(`\n${checks} checks passed`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
