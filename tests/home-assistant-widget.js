'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const mdi = require('@mdi/js');
const { buildHomeSnapshot, loadHomeAssistantSnapshot, loadHomeAssistantStates } = require('../lib/homeAssistantWidget');
const { validateHomeAssistantWidgetConfig, configuredEntityIds } = require('../lib/homeAssistantWidgetConfig');
const { resolveHomeAssistantTelemetryConfig } = require('../lib/homeAssistantTelemetryConfig');
const { homeAssistant } = require('../lib/widgetData');

const mapping = {
  badges: [
    { entity: 'light.example', name: 'Lights', icon: 'mdi:lightbulb-group', path: '/dashboard-lights' },
    { entity: 'sensor.energy', name: 'Energy', units: ['W', 'kW'], path: '/energy' },
    { entity: 'weather.example', name: 'Weather', fields: ['temperature', 'state'] },
    { entity: 'binary_sensor.door', name: 'Door', not: 'off', fields: ['state', 'last_updated'], alert: true },
    { entity: 'sensor.birthday', hideName: true, conditionEntity: 'sensor.condition', not: 'none' },
  ],
  temperatureEntity: 'sensor.temperature',
  shoppingListEntity: 'todo.shopping',
  trashTodayEntity: 'sensor.trash_today',
  trashTomorrowEntity: 'sensor.trash_tomorrow',
  securityEntity: 'alarm_control_panel.example',
};
const options = { connected: true, checkedAt: '2026-10-24T16:00:00Z', url: 'https://home.example.test/', mapping };
function fixture() {
  const config = validateHomeAssistantWidgetConfig(mapping);
  const states = new Map(configuredEntityIds(config).map(id => [id, {
    entity_id: id, state: 'on', attributes: { friendly_name: id, secret: 'PRIVATE_ATTRIBUTE' },
    last_updated: '2026-10-24T15:59:00Z',
  }]));
  states.get('sensor.energy').state = '-120';
  states.get('sensor.energy').attributes.unit_of_measurement = 'W';
  states.get('weather.example').state = 'cloudy';
  states.get('weather.example').attributes = { temperature: 10.5, temperature_unit: '°C' };
  states.get('sensor.temperature').state = '21.5';
  states.get('sensor.temperature').attributes.unit_of_measurement = '°C';
  states.get('todo.shopping').state = '2';
  states.get('sensor.trash_today').state = 'geen';
  states.get('sensor.trash_tomorrow').state = 'paper';
  states.get('alarm_control_panel.example').state = 'armed_home';
  return states;
}
const badge = (snapshot, id) => snapshot.badges.find(item => item.id === id);

async function heartSectionContract() {
  class Element {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.dataset = {};
      this.style = {};
      this.listeners = {};
      this.classList = { toggle() {} };
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute() {}
    addEventListener(name, callback) { this.listeners[name] = callback; }
    removeAttribute() {}
    scrollIntoView() { this.scrolled = true; }
    querySelector(selector) {
      return this.children.find(node => selector === node.tagName
        || selector === '.' + node.className) || null;
    }
    focus() { this.focused = true; }
  }
  const doc = { createElement: tag => new Element(tag), hidden: false };
  let widget;
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'heart.js'), 'utf8');
  const declarations = source.slice(0, source.indexOf('const heart = createHeartSections();'))
    .replace(/^import .*;\r?\n/gm, '').replace(/\bexport /g, '');
  const { createHeartSection, createHeartSections } = new Function('document', 'createHomeAssistantWidget', 'createHomeAutomationHeart',
    declarations + '\nreturn { createHeartSection, createHeartSections };')(doc, () => {
    widget = { element: new Element('section'), start() {}, stop() {} };
    return widget;
  }, () => ({ element: new Element('div'), open() {}, start() {}, stop() {} }));
  const view = createHeartSection();
  assert.equal(view.element.querySelector('h2').textContent, 'Home');
  widget.onSnapshot(buildHomeSnapshot(fixture(), options));
  const signals = view.element.querySelector('.heart-signals');
  const values = () => signals.children.map(row => row.children.map(cell => cell.textContent));
  assert.ok(values().some(([name, value]) => name === 'Door' && value === 'Active'));
  assert.ok(values().some(([name, value]) => name === 'Configured room temperature' && value === '21.5 °C'));
  assert.ok(values().some(([name, value]) => name === 'Security' && value === 'armed home'));
  widget.onSnapshot({ connected: true, alertSignals: [{ label: '<script>private</script>', state: null }] });
  assert.deepEqual(values(), [['Security', 'Unavailable or not mapped'], ['<script>private</script>', 'Unavailable']]);
  widget.onSnapshot({ connected: false });
  assert.deepEqual(values(), [['Security', 'Unavailable or not mapped']], 'Disconnected state must clear private signals');

  const section = new Element('section');
  section.id = 'operator-selected-heart';
  const host = new Element('div');
  host.closest = () => section;
  host.querySelector = () => null;
  let selected = [host], started = 0, stopped = 0, created = 0, replaced;
  doc.querySelectorAll = () => selected;
  doc.querySelector = () => null;
  const win = {
    SNFXAuthenticated: true, navigator: { onLine: true },
    mountRelocatedBoard(panel, id) { this.lastBoard = { panel, id, url: new URL(this.location.href) }; },
    location: { href: 'https://athena.example.test/?frostTab=hearth&frostBoard=openclaw-hearth-presentation-household-pulse#old-boards',
      search: '?frostTab=hearth&frostBoard=openclaw-hearth-presentation-household-pulse' },
    history: {
      replaceState(_state, _title, url) { replaced = new URL(url); win.location.href = replaced.href; win.location.search = replaced.search; },
      pushState(_state, _title, url) { replaced = new URL(url); win.location.href = replaced.href; win.location.search = replaced.search; },
    },
  };
  const controller = createHeartSections({ doc, win, create() {
    created++;
    return { element: new Element('div'), start() { started++; }, stop() { stopped++; } };
  } });
  controller.load();
  assert.equal(replaced.hash, '#operator-selected-heart');
  assert.equal(replaced.search, '');
  assert.equal(section.scrolled, true);
  assert.equal(created, 1, 'Repeated section sync reuses the mounted view');
  doc.hidden = true;
  controller.sync();
  assert.equal(stopped, 1);
  doc.hidden = false;
  win.navigator.onLine = false;
  controller.sync();
  assert.equal(stopped, 2);
  win.navigator.onLine = true;
  controller.sync();
  assert.ok(started >= 2);
  win.SNFXProductModules = { 'home-automation': { enabled: false } };
  controller.sync();
  assert.equal(host.children.length, 0, 'Disabling Home removes household data even before the next content read');
  assert.match(controller.open().error, /Home Automation is disabled/);
  win.SNFXProductModules['home-automation'].enabled = true;
  assert.equal(controller.open().ok, true, 'Re-enabling Home restores the retained section');
  assert.equal(controller.open('wellbeing', 'history').ok, true);
  assert.equal(win.lastBoard.id, 'wellbeing');
  assert.equal(replaced.searchParams.get('heartView'), 'wellbeing');
  assert.equal(replaced.searchParams.get('heartBoardView'), 'history');
  host.children[0].children[0].children.find(button => button.textContent === 'AI Spend').listeners.click();
  assert.equal(win.lastBoard.id, 'ai-spend');
  assert.equal(win.lastBoard.url.searchParams.get('heartView'), 'ai-spend');
  assert.equal(win.lastBoard.url.searchParams.has('heartBoardView'), false,
    'switching boards clears the previous report view before mounting the next board');
  assert.equal(controller.open('unknown').ok, false);
  win.SNFXAuthenticated = false;
  controller.sync();
  assert.equal(host.children.length, 0, 'Logout removes the private household DOM');
  assert.equal(controller.open().ok, false);
  win.SNFXAuthenticated = true;
  section.style.display = 'none';
  assert.equal(controller.open().ok, false, 'Hidden Home must not be a navigation destination');
  section.style.display = '';
  selected = [host, host];
  assert.equal(controller.open().ok, false, 'Ambiguous Home sections must not be guessed');
  selected = [];
  assert.equal(controller.open().ok, false);

  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const reloadStart = app.indexOf('  async function reloadSections()');
  const reloadEnd = app.indexOf('  // ---- FROST COMMAND CENTER ----', reloadStart);
  assert(reloadStart > 0 && reloadEnd > reloadStart);
  const listeners = new Map();
  let resets = 0, renders = 0;
  const site = { SNFXProductModules: { 'home-automation': { enabled: true } },
    resetHeart() { resets++; }, addEventListener(name, callback) { listeners.set(name, callback); } };
  new Function('window', 'fetch', 'renderSections', 'frostStandalonePage', app.slice(reloadStart, reloadEnd))(
    site, async () => ({ ok: true, json: async () => ({ sections: [] }) }), () => { renders++; }, false);
  assert.equal(typeof listeners.get('snfx:product-modules'), 'function', 'Module listener must register outside the reload function');
  const publish = async enabled => {
    listeners.get('snfx:product-modules')({ detail: { 'home-automation': { enabled } } });
    await new Promise(resolve => setImmediate(resolve));
  };
  await publish(false);
  assert.equal(resets, 1, 'Catalog disable immediately clears household presentation');
  assert.equal(renders, 1, 'Disable reloads filtered site sections');
  await publish(false);
  assert.equal(renders, 1, 'Unchanged availability must not rebuild sections every poll');
  await publish(true);
  assert.equal(renders, 2, 'Re-enable restores retained site sections');

  let resolveRead, aborted = false, snapshots = 0;
  const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'homeAssistantWidget.js'), 'utf8');
  const realWidget = new Function('document', 'window', 'fetch', client.replace('export function', 'function')
    + '\nreturn createHomeAssistantWidget();')(doc, {}, (_url, init) => {
    init.signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(resolve => { resolveRead = resolve; });
  });
  realWidget.onSnapshot = () => { snapshots++; };
  realWidget.start();
  realWidget.stop();
  assert.equal(aborted, true);
  const before = snapshots;
  resolveRead({ ok: true, json: async () => ({ connected: true, summary: 'PRIVATE LATE READING' }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snapshots, before, 'A response arriving after section stop must not repaint private data');
}

function clientLifecycleContract() {
  const read = file => fs.readFileSync(path.join(__dirname, '..', ...file.split('/')), 'utf8');
  const client = read('public/js/frost/homeAssistantWidget.js');
  const frost = read('public/js/frost/Frost.js');
  assert.match(client, /'Auto-refresh'/);
  assert.match(client, /let refreshDelay = 10000/);
  assert.match(client, /refreshDelay = 30000/);
  assert.match(client, /setTimeout\(refresh, refreshDelay\)/);
  assert.match(client, /setTimeout\(\(\) => request\.abort\(\), 25000\)/);
  assert.match(client, /current !== generation/);
  assert.match(client, /controller\.abort\(\)/);
  assert.doesNotMatch(client, /new EventSource|innerHTML|HOME_ASSISTANT_TOKEN/);
  const start = frost.indexOf('    function syncHomeAssistant()');
  const end = frost.indexOf('    let catalog =', start);
  const connectedStart = frost.indexOf('    function widgetConnected(panel)');
  const connectedEnd = frost.indexOf('    function visibleWidgetColumnCount(', connectedStart);
  assert.ok(start > 0 && end > start && connectedStart > 0 && connectedEnd > connectedStart);
  const makeRail = () => ({ contains(panel) {
    for (let node = panel; node; node = node.parentNode) if (node === this) return true;
    return false;
  } });
  const left = makeRail();
  const right = makeRail();
  const panel = { parentNode: left, classList: { contains: () => false } };
  const security = { parentNode: null, classList: { contains: () => false } };
  const run = new Function('homeAssistantRequested', 'homeAssistantPanel', 'securityPanel',
    'railLeft', 'railRight', 'document', 'navigator', 'homeAssistantWidget', 'floatingWidgets',
    frost.slice(connectedStart, connectedEnd) + frost.slice(start, end) + ';syncHomeAssistant();');
  let action;
  const invoke = (requested = true, hidden = false, online = true) => {
    run(requested, panel, security, left, right, { hidden }, { onLine: online },
      { start: () => { action = 'start'; }, stop: () => { action = 'stop'; } },
      { contains: () => false });
    return action;
  };
  assert.equal(invoke(), 'start');
  panel.parentNode = { parentNode: left };
  assert.equal(invoke(), 'start');
  assert.equal(invoke(false), 'stop');
  assert.equal(invoke(true, true), 'stop');
  assert.equal(invoke(true, false, false), 'stop');
  panel.parentNode = null;
  assert.equal(invoke(), 'stop');
  security.parentNode = right;
  assert.equal(invoke(), 'stop', 'Native Home Security owns its Companion lifecycle, not legacy Home polling');
  security.classList.contains = () => true;
  assert.equal(invoke(), 'stop');
  const server = read('server.js');
  assert.match(server, /app\.get\('\/api\/frost\/widgets\/home-assistant', requireAuth/);
  assert.match(server, /app\.put\('\/api\/admin\/frost\/widgets', requireAuth, verifyCsrf/);
  assert.match(server, /homeAssistantMcpUrlEncrypted: homeAssistantMcpUrl \? encrypt/);
  assert.match(server, /homeAssistantMcpTokenEncrypted: homeAssistantMcpToken \? encrypt/);
  const css = read('public/ui/styles/frost-command-center.css');
  assert.match(client, /header\.append\(title\)/);
  assert.match(client, /footer\.append\(status, updated, link\)/);
  assert.match(css, /@media \(pointer: coarse\)\s*\{\s*\.frost-cc-ha-badge \{ height: 44px; \}/);
}

async function unconfiguredContract(load = loadHomeAssistantSnapshot) {
  let calls = 0;
  const never = () => { calls++; throw new Error('Unconfigured mapping must not call MCP'); };
  const empty = await load({ servers: [], listTools: never, callTool: never });
  assert.equal(calls, 0);
  assert.equal(empty.connected, false);
  assert.match(empty.summary, /mapping is not configured/);
  assert.deepEqual(empty.badges, []);
  assert.deepEqual(empty.alertSignals, []);
  assert.equal(empty.security, null);
  const aggregate = await homeAssistant({ servers: [], listTools: never, callTool: never });
  assert.equal(aggregate.status, 'Not configured');
  assert.equal(calls, 0, 'Aggregate infrastructure telemetry must not query guessed personal entities either');
}

async function main() {
  clientLifecycleContract();
  await heartSectionContract();
  await unconfiguredContract();
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const homeReader = serverSource.match(/async function homeAssistantWidgetSnapshot\([^]*?\n\}/);
  assert(homeReader, 'actual mapped Home Assistant reader');
  let homeEnabled = true, reads = 0;
  const scopedRead = new Function('readJSON', 'normalizeSettingsStore', 'resolveHomeAssistantTelemetryConfig',
    'decrypt', 'resolveMcpServers', 'loadHomeAssistantSnapshot', 'listMcpToolsCached', 'callMcpTool', 'logger', 'productModules', 'homeAutomation',
    `${homeReader[0]}; return homeAssistantWidgetSnapshot;`)(
    () => ({}), settings => ({ settings }), () => ({ mapping }),
    () => {}, () => [], input => { reads++; return input; }, () => {}, () => {}, { warn() {} },
    { isEnabled: () => homeEnabled }, { provider: async () => 'legacy' });
  assert.deepEqual((await scopedRead({ environmentOnly: true })).mapping, { temperatureEntity: mapping.temperatureEntity });
  assert.deepEqual((await scopedRead()).mapping, mapping);
  homeEnabled = false;
  const disabledHome = await scopedRead();
  assert.equal(disabledHome.connected, false);
  assert.match(disabledHome.summary, /Home Automation is disabled/);
  assert.equal(reads, 2, 'Pulse and shared consumers must not contact Home Assistant while disabled');
  homeEnabled = true;
  assert.deepEqual((await scopedRead()).mapping, mapping, 'saved mappings are restored without reconfiguration');
  const never = () => { throw new Error('Disabled direct credentials must not be read'); };
  const validated = validateHomeAssistantWidgetConfig(mapping);
  for (const [key, value] of Object.entries(mapping)) assert.deepEqual(validated[key], value);
  const groupedMapping = {
    ...mapping,
    badges: [...mapping.badges, { entity: 'light.segment', name: 'Lightstrip segment' }],
    physicalLightGroups: [['light.example', 'light.segment']],
  };
  const groupedConfig = validateHomeAssistantWidgetConfig(groupedMapping);
  assert.deepEqual(groupedConfig.physicalLightGroups, groupedMapping.physicalLightGroups);
  assert.ok(configuredEntityIds(groupedConfig).includes('light.segment'));
  for (const invalid of [
    null, [], { token: 'not a mapping' }, { badges: Array(31).fill({}) },
    { badges: [{ entity: 'light.example', user: 'a-private-user-id' }] },
    { badges: [{ entity: 'light.example', path: '//external.example/' }] },
    { badges: [{ entity: 'light.example', fields: ['secret'] }] },
    { badges: [{ entity: 'light.example', conditionEntity: 'invalid' }] },
    { badges: [mapping.badges[0], mapping.badges[0]] },
    { shoppingListEntity: 'invalid' },
    { ...groupedMapping, physicalLightGroups: [['light.example']] },
    { ...groupedMapping, physicalLightGroups: [['light.example', 'light.example']] },
    { ...groupedMapping, physicalLightGroups: [['light.example', 'switch.example']] },
    { ...mapping, physicalLightGroups: [['light.example', 'light.unmapped']] },
  ]) assert.throws(() => validateHomeAssistantWidgetConfig(invalid));

  let states = fixture();
  let snapshot = buildHomeSnapshot(states, options);
  assert.equal(badge(snapshot, 'light.example').href, 'https://home.example.test/dashboard-lights');
  assert.equal(badge(snapshot, 'light.example').icon, mdi.mdiLightbulbGroup);
  assert.deepEqual(badge(snapshot, 'sensor.energy').values, [{ text: '-120 W' }]);
  assert.deepEqual(badge(snapshot, 'weather.example').values, [{ text: '10.5°C' }, { text: 'cloudy' }]);
  assert.equal(badge(snapshot, 'weather.example').icon, mdi.mdiWeatherCloudy);
  assert.equal(badge(snapshot, 'sensor.birthday').name, '');
  assert.match(snapshot.summary, /21.5°C/);
  assert.match(snapshot.summary, /2 items/);
  assert.match(snapshot.summary, /trash tomorrow is paper/);
  assert.doesNotMatch(snapshot.summary, /trash today is geen/);
  assert.equal(snapshot.security, 'armed home');
  assert.deepEqual(snapshot.measurements, [{
    id: 'configured-room-temperature', label: 'Configured room temperature',
    value: 21.5, unit: '°C', observed_at: options.checkedAt, source_updated_at: '2026-10-24T15:59:00Z',
  }]);
  states.get('sensor.temperature').state = '0';
  assert.equal(buildHomeSnapshot(states, options).measurements[0].value, 0);
  states.get('sensor.temperature').state = '21.5';
  assert.equal(badge(snapshot, 'binary_sensor.door').values[1].time, '2026-10-24T15:59:00Z');
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_ATTRIBUTE/);
  for (const state of ['unknown', 'unavailable', ' ', '', 'ON', 'broken', null, {}]) {
    states.get('light.example').state = state;
    assert.equal(badge(buildHomeSnapshot(states, options), 'light.example').unavailable, true);
  }
  states = fixture();
  states.get('sensor.energy').attributes.unit_of_measurement = 'bananas';
  states.get('weather.example').attributes.temperature_unit = '';
  states.get('sensor.temperature').state = ' ';
  states.get('todo.shopping').state = 'unavailable';
  states.get('binary_sensor.door').state = 'off';
  states.get('sensor.condition').state = 'none';
  snapshot = buildHomeSnapshot(states, options);
  assert.equal(badge(snapshot, 'sensor.energy').unavailable, true);
  assert.equal(badge(snapshot, 'weather.example').unavailable, true);
  assert.equal(badge(snapshot, 'binary_sensor.door'), undefined);
  assert.equal(badge(snapshot, 'sensor.birthday'), undefined);
  assert.equal(snapshot.alertSignals[0].state, 'off', 'Hidden alert badge must retain explicit inactive signal');
  assert.match(snapshot.summary, /temperature is unavailable/);
  assert.deepEqual(snapshot.measurements, []);
  assert.match(snapshot.summary, /Shopping list is unavailable/);
  states.delete('binary_sensor.door');
  assert.equal(buildHomeSnapshot(states, options).alertSignals[0].state, null);
  for (const url of ['', 'javascript:alert(1)', 'https://user:password@home.example.test']) {
    const result = buildHomeSnapshot(fixture(), { ...options, url });
    assert.equal(result.url, null);
    assert.ok(result.badges.every(item => item.href === null));
  }
  assert.deepEqual(buildHomeSnapshot(fixture(), { ...options, connected: false }).badges, []);

  states = fixture();
  const requested = [];
  const errors = [];
  const config = {
    servers: [{ id: 'fixture', url: 'https://mcp.example.test' }], mapping,
    homeUrl: options.url, mcpToken: 'fixture-token',
    listTools: async (_servers, opts) => {
      assert.equal(opts.bearerToken, 'fixture-token');
      return { ok: true, routes: { ha_get_state: {} } };
    },
    callTool: async (_route, name, args, opts) => {
      assert.equal(name, 'ha_get_state');
      assert.equal(opts.bearerToken, 'fixture-token');
      assert.equal(opts.timeoutMs, 4000);
      assert.deepEqual(args.fields, ['entity_id', 'state', 'attributes', 'last_changed', 'last_updated', 'last_reported']);
      requested.push(args.entity_id);
      return { ok: true, text: JSON.stringify({ data: { states: Object.fromEntries(states) } }) };
    },
    onError: message => errors.push(message),
  };
  snapshot = await loadHomeAssistantSnapshot(config);
  assert.equal(snapshot.connected, true);
  assert.deepEqual(requested[0], configuredEntityIds(validated), 'Only exact explicitly mapped entities are requested');
  assert.equal(errors.length, 0);
  const firstPartyIds = [];
  const firstParty = {
    ...config,
    listTools: async () => ({ ok: true, routes: { homeassistant__render_template: {}, ha_get_state: {} } }),
    callTool: async (_route, name, args) => {
      assert.equal(name, 'homeassistant__render_template', 'Prefer HA first-party read tool when configured');
      assert(args.variables.entity_ids.length <= 10);
      assert.match(args.template, /states\[id\]/);
      assert.match(args.template, /last_updated\.isoformat\(\)/);
      assert.match(args.template, /"last_reported": \(entity\.last_reported if entity\.last_reported is defined and entity\.last_reported is not none else entity\.last_updated\)\.isoformat\(\)/);
      assert.doesNotMatch(args.template, /latitude|longitude|call_service|states\s*\|/);
      firstPartyIds.push(...args.variables.entity_ids);
      return { ok: true, text: JSON.stringify({ result: JSON.stringify(args.variables.entity_ids.map(id => states.get(id))) }) };
    },
  };
  const firstPartySnapshot = await loadHomeAssistantSnapshot(firstParty);
  assert.equal(firstPartySnapshot.connected, true);
  assert.equal(firstPartySnapshot.security, 'armed home');
  assert.equal(firstPartySnapshot.securityObservedAt, '2026-10-24T15:59:00Z');
  assert.deepEqual(firstPartyIds, configuredEntityIds(validated));
  assert.doesNotMatch(JSON.stringify(firstPartySnapshot), /PRIVATE_ATTRIBUTE/);
  const energySnapshot = buildHomeSnapshot(states, { ...options, mapping: { ...mapping, energyEntity: 'sensor.energy' } });
  assert.equal(energySnapshot.measurements.find(item => item.id === 'configured-energy').value, -120);
  const readVehicle = await loadHomeAssistantStates(firstParty, ['sensor.temperature']);
  assert.equal(readVehicle.get('sensor.temperature').state, '21.5');
  for (const result of ['not JSON', '{}', JSON.stringify([{ entity_id: 'sensor.foreign', state: 'on' }])]) {
    const invalid = { ...firstParty, callTool: async () => ({ ok: true, text: JSON.stringify({ result }) }) };
    await assert.rejects(loadHomeAssistantStates(invalid, ['sensor.temperature']), /unavailable/);
  }
  await assert.rejects(loadHomeAssistantStates({ ...firstParty, callTool: async () => ({ ok: false }) }, ['sensor.temperature']), /unavailable/);
  const legacyIds = [];
  const legacy = {
    ...config,
    listTools: async () => ({ ok: true, routes: { homeassistant__get_entity: {} } }),
    callTool: async (_route, name, args) => {
      assert.equal(name, 'homeassistant__get_entity');
      assert.equal(args.detailed, true);
      legacyIds.push(args.entity_id);
      return { ok: true, text: JSON.stringify(states.get(args.entity_id)) };
    },
  };
  assert.equal((await loadHomeAssistantSnapshot(legacy)).connected, true);
  assert.deepEqual(new Set(legacyIds), new Set(configuredEntityIds(validated)));
  states.get('sensor.temperature').last_reported = '2026-10-24T16:00:00Z';
  for (const connector of [config, firstParty, legacy]) {
    const readings = await loadHomeAssistantStates(connector, ['sensor.temperature']);
    assert.equal(readings.get('sensor.temperature').last_reported, '2026-10-24T16:00:00Z');
    assert.equal(readings.get('sensor.temperature').last_updated, '2026-10-24T15:59:00Z');
  }
  requested.length = 0;
  const [first, second] = await Promise.all([
    loadHomeAssistantSnapshot(config),
    loadHomeAssistantSnapshot({ ...config, homeUrl: 'https://other.example.test' }),
  ]);
  assert.equal(requested.length, 1, 'Same mapping and credentials coalesce only in-flight work');
  assert.equal(first.url, options.url);
  assert.equal(second.url, 'https://other.example.test/');
  requested.length = 0;
  await Promise.all([
    loadHomeAssistantSnapshot(config),
    loadHomeAssistantSnapshot({ ...config, mapping: { shoppingListEntity: 'todo.other' } }),
  ]);
  assert.equal(requested.length, 2, 'Different mappings never share readings');
  const failed = await loadHomeAssistantSnapshot({ ...config, callTool: async () => ({ ok: false }) });
  assert.equal(failed.connected, false);
  assert.deepEqual(failed.badges, []);
  assert.ok(errors.length > 0);
  for (const text of ['not JSON', JSON.stringify({ data: { states: {
    'light.example': { entity_id: 'light.foreign', state: 'on' },
  } } }), JSON.stringify({ data: { states: { 'light.example': { entity_id: 'light.example', state: null } } } })]) {
    const invalid = await loadHomeAssistantSnapshot({ ...config, callTool: async () => ({ ok: true, text }) });
    assert.equal(invalid.connected, false);
    assert.deepEqual(invalid.badges, [], 'Malformed and foreign entities cannot become current readings');
  }
  const tokens = [];
  const tokenOptions = {
    ...config,
    listTools: async () => ({ ok: true, routes: { ha_get_state: {} } }),
    callTool: async (_route, _name, _args, opts) => {
      tokens.push(opts.bearerToken);
      return { ok: true, text: JSON.stringify({ data: { states: Object.fromEntries(states) } }) };
    },
  };
  await Promise.all([
    loadHomeAssistantSnapshot({ ...tokenOptions, mcpToken: 'first-account' }),
    loadHomeAssistantSnapshot({ ...tokenOptions, mcpToken: 'second-account' }),
  ]);
  assert.deepEqual(new Set(tokens), new Set(['first-account', 'second-account']), 'Credential changes never share in-flight work');
  const missing = await loadHomeAssistantSnapshot({ ...config, listTools: async () => ({ ok: false }) });
  assert.equal(missing.connected, false);
  assert.match(missing.summary, /tool is unavailable/);
  await assert.rejects(loadHomeAssistantSnapshot({ ...config, listTools: async () => { throw Error('upstream'); } }), /upstream/);
  assert.equal((await loadHomeAssistantSnapshot(config)).connected, true);

  const resolved = resolveHomeAssistantTelemetryConfig({
    settings: { frostWidgets: { homeAssistantMapping: mapping, homeAssistantMcpUrlEncrypted: 'url',
      homeAssistantMcpTokenEncrypted: 'token', homeAssistantUrl: options.url } },
    env: {}, decrypt: value => value === 'url' ? 'https://direct.example.test/mcp' : 'private-token',
    resolveMcpServers: never,
  });
  assert.deepEqual(resolved.mapping, mapping);
  assert.equal(resolved.mcpToken, 'private-token');
  assert.doesNotMatch(JSON.stringify(resolved.servers), /private-token/);
  const aggregate = [{ id: 'aggregate' }];
  const disabled = resolveHomeAssistantTelemetryConfig({
    settings: { frostWidgets: { homeAssistantMcpDisabled: true, homeAssistantMcpUrlEncrypted: 'url' } },
    env: {}, decrypt: never, resolveMcpServers: () => aggregate,
  });
  assert.equal(disabled.servers, aggregate);
  assert.equal(disabled.mcpToken, '');
  assert.deepEqual(disabled.mapping, {});
  const sourcePath = path.join(__dirname, '..', 'lib', 'homeAssistantWidget.js');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const mutant = source.replace('onError, mapping = {} })', "onError, mapping = { shoppingListEntity: 'todo.personal_default' } })");
  assert.notEqual(mutant, source, 'Old implicit entity mutation must land');
  const isolated = { exports: {} };
  new Function('require', 'module', mutant)(createRequire(sourcePath), isolated);
  await assert.rejects(unconfiguredContract(isolated.exports.loadHomeAssistantSnapshot), /must not call MCP/);
  console.log('Home Assistant: explicit mappings, no-network unconfigured state, private typed values, alerts, read-only transport, credential/mapping isolation and preservation passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
