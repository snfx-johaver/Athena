'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const { deviceSettings, publicSettings, createInfrastructureDevices, requestJson,
  nativeDreamWalls, nativeDevice, updateReading } = require('../lib/infrastructureDevices');

const now = Date.now();
const at = new Date(now).toISOString();
const device = overrides => ({ id: 'nas-one', name: 'Archive', type: 'unraid', source: 'unraid-api',
  apiUrl: 'https://nas.invalid/', consoleUrl: 'https://nas.invalid/Tools/Update', token: 'fixture-key', ...overrides });
const configure = input => deviceSettings(input, [], { encrypt: value => 'encrypted:' + value });
const response = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
function service(devices, extra = {}) {
  return createInfrastructureDevices({ settings: () => devices, decrypt: value => value.replace(/^encrypted:/, ''),
    homeEnabled: () => true, readStates: async () => new Map(), callNative: async () => { throw Error('unexpected native call'); },
    fetchImpl: async () => { throw Error('unexpected API request'); }, onError() {}, now: () => now, ...extra });
}
test('named devices are optional, repeatable and credentials stay encrypted, retained only for the same connection', () => {
  assert.deepEqual(configure([]), []);
  const saved = configure([device(), device({ id: 'nas-two', name: 'Second NAS' })]);
  assert.equal(saved[1].name, 'Second NAS');
  assert.equal(saved[0].tokenEncrypted, 'encrypted:fixture-key');
  const publicValue = publicSettings(saved);
  assert.equal(publicValue[0].tokenEncrypted, undefined);
  assert.equal(publicValue[0].tokenConfigured, true);
  const input = { ...publicValue[0], name: 'Renamed' };
  delete input.tokenConfigured;
  delete input.passwordConfigured;
  const renamed = deviceSettings([input], saved);
  assert.equal(renamed[0].tokenEncrypted, saved[0].tokenEncrypted);
  assert.equal(deviceSettings([{ ...input, apiUrl: 'https://other.invalid/' }], saved)[0].tokenEncrypted, '');
  assert.equal(deviceSettings([{ ...input, clearCredentials: true }], saved)[0].tokenEncrypted, '');
  assert.throws(() => deviceSettings([device()]), /encryption/);
  for (const bad of [device({ id: '' }), device({ name: '' }), device({ source: 'shell' }),
    device({ apiUrl: 'http://nas.invalid/' }), device({ apiUrl: 'https://user:pass@nas.invalid/' }),
    device({ consoleUrl: 'javascript:alert(1)' }), device({ mapping: { cpuPercent: 'script.run' } }),
    device({ updateEntity: 'sensor.cpu' }), device({ clearCredentials: 'yes' }), device({ source: 'unifi-native' }),
    device({ source: 'home-assistant', mapping: {} })]) {
    assert.throws(() => configure([bad]), /./);
  }
  assert.throws(() => configure([device(), device()]), /unique/);
  assert.throws(() => configure(Array(13).fill(device())), /12/);
});

test('shipped infrastructure routes persist named settings and require auth/CSRF without returning credentials', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  let settings = { frostWidgets: { enabled: ['infrastructure'], unrelated: 'retained' } };
  const routes = new Map(), writes = [];
  const requireAuth = () => {}, verifyCsrf = () => {};
  const context = vm.createContext({
    app: Object.fromEntries(['get', 'put'].map(method => [method, (url, ...handlers) => routes.set(method + url, handlers)])),
    requireAuth, verifyCsrf, publicInfrastructureSettings: publicSettings, infrastructureDeviceSettings: deviceSettings,
    configuredInfrastructureDevices: () => settings.frostWidgets.infrastructureDevices || [],
    normalizeSettingsStore: value => ({ settings: value }), readJSON: () => structuredClone(settings),
    encrypt: value => 'encrypted:' + value, logger: { warn() {} }, dal: { audit: { log() {} } },
    persistSettingsForRequest: async (_req, _res, value) => { settings = structuredClone(value); writes.push(value); return true; },
  });
  for (const method of ['get', 'put']) {
    const start = source.indexOf(`app.${method}('/api/admin/frost/infrastructure',`);
    const end = source.indexOf('\n});', start);
    assert(start >= 0 && end > start);
    vm.runInContext(source.slice(start, end + 4), context);
  }
  const result = () => ({ statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; } });
  const put = routes.get('put/api/admin/frost/infrastructure');
  assert.equal(put[0], requireAuth);
  assert.equal(put[1], verifyCsrf);
  const saved = result();
  await put.at(-1)({ body: { devices: [device()] }, session: { username: 'fixture' } }, saved);
  assert.equal(saved.statusCode, 200);
  assert.equal(settings.frostWidgets.unrelated, 'retained');
  assert.equal(settings.frostWidgets.infrastructureDevices[0].tokenEncrypted, 'encrypted:fixture-key');
  assert.doesNotMatch(JSON.stringify(saved.body), /fixture-key|tokenEncrypted/);
  const get = routes.get('get/api/admin/frost/infrastructure');
  assert.equal(get[0], requireAuth);
  const loaded = result();
  get.at(-1)({}, loaded);
  assert.equal(loaded.body.devices[0].name, 'Archive');
  const invalid = result();
  await put.at(-1)({ body: { devices: [device({ consoleUrl: 'javascript:alert(1)' })] } }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(writes.length, 1, 'Invalid configuration cannot overwrite saved devices');
});

test('direct Unraid and DSM use bounded read-only requests, real zeroes and no synthetic storage readings', async () => {
  const calls = [];
  const devices = configure([device(), device({ id: 'dsm', name: 'Backups', type: 'synology', source: 'synology-api',
    apiUrl: 'https://dsm.invalid/', token: '', username: 'fixture-user', password: 'fixture-password' })]);
  const reader = service(devices, { fetchImpl: async (target, options) => {
    calls.push({ target: String(target), options });
    assert.equal(options.redirect, 'error');
    assert(options.signal);
    if (String(target).endsWith('/graphql')) {
      assert.equal(options.headers['x-api-key'], 'fixture-key');
      assert.doesNotMatch(JSON.parse(options.body).query, /mutation/);
      return response({ data: { metrics: { cpu: { percentTotal: 0 }, memory: { percentTotal: 44 } },
        array: { capacity: { kilobytes: { used: '40', total: '100' } } } } });
    }
    const form = new URLSearchParams(options.body);
    if (form.get('method') === 'login') return response({ success: true, data: { sid: 'fixture-sid' } });
    assert.equal(form.get('_sid'), 'fixture-sid');
    if (form.get('method') === 'logout') return response({ success: true });
    assert.equal(form.get('api'), 'SYNO.Core.System.Utilization');
    return response({ success: true, data: { cpu: { user_load: 3, system_load: 5 }, memory: { real_usage: 42 } } });
  } });
  const result = await reader.snapshot();
  assert.equal(result[0].cpuPercent, 0);
  assert.equal(result[0].diskPercent, 40);
  assert.equal(result[1].cpuPercent, 8);
  assert.equal(result[1].memoryPercent, 42);
  assert.equal(result[1].diskPercent, null);
  assert.equal(result[0].update.state, 'unknown');
  assert.doesNotMatch(JSON.stringify(result), /fixture-key|fixture-password|fixture-sid/);
  assert.equal(calls.length, 4);
  await reader.snapshot();
  assert.equal(calls.length, 4, '45-second cache avoids repeated DSM login sessions');
});

test('direct NAS update links follow the current device origin unless explicitly overridden', async () => {
  const first = configure([device({ consoleUrl: '' })]);
  assert.equal(first[0].consoleUrl, '', 'An inherited origin is not copied into the saved settings');
  const changed = deviceSettings([device({ apiUrl: 'https://replacement.invalid/?private=example#session', consoleUrl: '' })],
    first, { encrypt: value => 'encrypted:' + value });
  const explicit = configure([device({ id: 'custom', consoleUrl: 'https://updates.invalid/os' })]);
  const synology = configure([device({ id: 'dsm', name: 'Backups', type: 'synology', source: 'synology-api',
    apiUrl: 'https://dsm.invalid/', consoleUrl: '', token: '', username: 'fixture', password: 'fixture' })]);
  const adapter = configure([device({ id: 'adapter', source: 'metrics-json',
    apiUrl: 'https://metrics.invalid/', consoleUrl: '' })]);
  const fetchImpl = async (target, options) => {
    if (String(target).endsWith('/graphql')) {
      return response({ data: { metrics: { cpu: { percentTotal: 2 }, memory: { percentTotal: 4 } } } });
    }
    if (String(target).endsWith('/webapi/entry.cgi')) {
      const method = new URLSearchParams(options.body).get('method');
      return response(method === 'login' ? { success: true, data: { sid: 'fixture' } }
        : method === 'logout' ? { success: true }
          : { success: true, data: { cpu: { user_load: 1, system_load: 1 }, memory: { real_usage: 4 } } });
    }
    return response({ checkedAt: at, cpuPercent: 5 });
  };
  const result = await service([...changed, ...explicit, ...synology, ...adapter], { fetchImpl }).snapshot();
  assert.deepEqual(result.map(item => item.consoleUrl),
    ['https://replacement.invalid/', 'https://updates.invalid/os', 'https://dsm.invalid/', '']);
  assert(result.every(item => !item.error));
  assert(result.every(item => item.update.state === 'unknown'));
});

test('adapter and native failures remain unavailable, never healthy zeroes or known-current firmware', async () => {
  const devices = configure([device({ source: 'metrics-json' })]);
  const observedAt = new Date(now - 60000).toISOString();
  const [available] = await service(devices, { fetchImpl: async () => response({
    checkedAt: observedAt, cpuPercent: 55, update: { scope: 'os', available: true, checkedAt: at },
  }) }).snapshot();
  assert.equal(available.cpuPercent, 55);
  assert.equal(available.checkedAt, observedAt, 'Receipt time must not launder an older source timestamp');
  assert.equal(available.update.state, 'available');
  for (const payload of [{}, { checkedAt: at, cpuPercent: null }, { checkedAt: new Date(now - 300000).toISOString(), cpuPercent: 1 }]) {
    const [result] = await service(devices, { fetchImpl: async () => response(payload) }).snapshot();
    assert.equal(result.cpuPercent, null);
    assert(result.error);
    assert.equal(result.checkedAt, null);
    assert.equal(result.update.state, 'unknown');
  }
  const [failed] = await service(devices).snapshot();
  assert.match(failed.error, /unavailable/);
  await assert.rejects(requestJson(async () => response({ padding: 'x'.repeat(270000) }), 'https://fixture.invalid'), /limit/);
  await assert.rejects(requestJson(async () => new Response('<html>login</html>'), 'https://fixture.invalid'), /JSON|Unexpected/);
  assert.equal(updateReading({ scope: 'app', available: true, checkedAt: at }, now).state, 'unknown');
  assert.equal(updateReading({ scope: 'os', available: true, checkedAt: at }, now).state, 'available');
  assert.equal(updateReading({ scope: 'os', available: false, checkedAt: at }, now).state, 'current');
  assert.equal(updateReading({ scope: 'os', available: true, checkedAt: new Date(now - 400000).toISOString() }, now).state, 'unknown');
});

test('Home Assistant OS evidence is independent from metrics, with disabled modules and wrong units failing closed', async () => {
  const devices = configure([device({ source: 'home-assistant', apiUrl: '', token: '',
    mapping: { cpuPercent: 'sensor.nas_cpu', memoryPercent: 'sensor.nas_memory' }, updateEntity: 'update.nas_os' })]);
  const states = new Map([
    ['sensor.nas_cpu', { state: '0', attributes: { unit_of_measurement: '%' } }],
    ['sensor.nas_memory', { state: '12', attributes: { unit_of_measurement: 'GB' } }],
    ['update.nas_os', { state: 'on', attributes: { installed_version: '1', latest_version: '2' } }],
  ]);
  let [result] = await service(devices, { readStates: async () => states }).snapshot();
  assert.equal(result.cpuPercent, 0);
  assert.equal(result.memoryPercent, null);
  assert.equal(result.update.state, 'available');
  assert.equal(result.update.latest, '2');
  states.get('update.nas_os').attributes.in_progress = 50;
  [result] = await service(devices, { readStates: async () => states }).snapshot();
  assert.equal(result.update.state, 'installing', 'Numeric native installation progress disables the updater link too');
  states.delete('update.nas_os');
  [result] = await service(devices, { readStates: async () => states }).snapshot();
  assert.equal(result.cpuPercent, 0, 'An unknown update does not erase resource readings');
  assert.match(result.error, /Mapped Home Assistant resources unavailable/);
  assert.equal(result.update.state, 'unknown');
  assert(result.updateError);
  [result] = await service(devices, { homeEnabled: () => false, readStates: async () => assert.fail('disabled module must not read') }).snapshot();
  assert.equal(result.cpuPercent, null);
  assert.equal(result.update.state, 'unknown');
});

test('existing NAS telemetry retains measured host fields and explicit HA supplements without erasing other resources', async () => {
  const devices = configure([device({ source: 'existing', apiUrl: '', token: '',
    mapping: { cpuPercent: 'sensor.nas_cpu', memoryPercent: 'sensor.nas_memory', uptimeSeconds: 'sensor.nas_boot' } })]);
  const legacy = { unraid: { gpuPercent: 0, gpuMemoryPercent: 85, diskPercent: 17 } };
  const states = new Map([
    ['sensor.nas_cpu', { state: '4', attributes: { unit_of_measurement: '%' } }],
    ['sensor.nas_memory', { state: '25', attributes: { unit_of_measurement: '%' } }],
    ['sensor.nas_boot', { state: new Date(now - 3600000).toISOString(), attributes: { device_class: 'timestamp' } }],
  ]);
  const [result] = await service(devices, { readStates: async ids => {
    assert.deepEqual(ids, Object.values(devices[0].mapping));
    return states;
  } }).snapshot(legacy);
  assert.equal(result.cpuPercent, 4);
  assert.equal(result.memoryPercent, 25);
  assert.equal(result.uptimeSeconds, 3600);
  assert.equal(result.gpuPercent, 0);
  assert.equal(result.gpuMemoryPercent, 85);
  assert.equal(result.diskPercent, 17);
  assert.equal(result.error, '');
  assert.equal(result.checkedAt, at);
  const [direct] = await service(configure([device({ source: 'existing', apiUrl: '', token: '' })]))
    .snapshot({ unraid: { cpuPercent: 3, memoryPercent: 20, uptimeSeconds: 100 } });
  assert.equal(direct.cpuPercent, 3);
  assert.equal(direct.memoryPercent, 20);
  assert.equal(direct.uptimeSeconds, 100);
  const [bootClass] = await service(devices, { readStates: async () => new Map([...states, ['sensor.nas_boot', {
    state: new Date(now - 3600000).toISOString(), attributes: { device_class: 'uptime' },
  }]]) }).snapshot(legacy);
  assert.equal(bootClass.uptimeSeconds, 3600);
  const [unmapped] = await service(configure([device({ source: 'existing', apiUrl: '', token: '' })])).snapshot(legacy);
  assert.equal(unmapped.cpuPercent, null);
  assert.equal(unmapped.memoryPercent, null);
  assert.equal(unmapped.uptimeSeconds, null);
  for (const extra of [
    { readStates: async () => { throw Error('unavailable'); } },
    { homeEnabled: () => false, readStates: async () => assert.fail('Disabled HA cannot be read') },
    { readStates: async () => new Map([...states, ['sensor.nas_boot', {
      state: new Date(now + 60000).toISOString(), attributes: { device_class: 'timestamp' },
    }]]) },
  ]) {
    const [partial] = await service(devices, extra).snapshot(legacy);
    assert.equal(partial.gpuMemoryPercent, 85);
    assert.equal(partial.uptimeSeconds, null);
    assert.equal(partial.checkedAt, at, 'A partial mapping failure must not hide valid independent readings');
    assert.match(partial.error, /unavailable/);
    assert.equal(partial.updateError, '', 'A metric read failure is not a failed OS update check');
  }
});

test('Dream Wall reuses exact, complete native device evidence and excludes sensitive device fields', async () => {
  const { projectNetwork } = await import('../integrations/openclaw/snfx-unifi/client.mjs');
  const id = 'a'.repeat(24);
  const projected = projectNetwork('devices', { meta: { rc: 'ok' }, data: [
    { _id: id, name: 'Gateway', model: 'UDW', adopted: true, state: 1, uptime: 123,
      'system-stats': { cpu: '0', mem: '28' }, passwords: 'excluded' },
  ] });
  assert.equal(projected.items[0].cpuPercent, 0);
  assert.equal(projected.items[0].memoryPercent, 28);
  assert.doesNotMatch(JSON.stringify(projected), /password|system-stats/);
  const receipt = { ok: true, toolName: 'unifi_network__read', output: { structuredContent: {
    source: 'unifi-direct', domain: 'network', operation: 'devices', observedAt: at, data: projected,
  } } };
  assert.equal(nativeDevice(receipt, id, now).uptimeSeconds, 123);
  const config = configure([device({ type: 'dream-wall', source: 'unifi-native', apiUrl: '', token: '', deviceId: id })]);
  const [result] = await service(config, { callNative: async () => receipt }).snapshot();
  assert.equal(result.memoryPercent, 28);
  assert.equal(result.update.state, 'unknown', 'Network device versions do not prove UniFi OS update availability');
  const [supplemented] = await service(configure([device({ type: 'dream-wall', source: 'unifi-native',
    apiUrl: '', token: '', deviceId: id, mapping: { diskPercent: 'sensor.gateway_storage' } })]), {
    callNative: async () => receipt,
    readStates: async () => new Map([['sensor.gateway_storage', { state: '97.9', attributes: { unit_of_measurement: '%' } }]]),
  }).snapshot();
  assert.equal(supplemented.cpuPercent, 0);
  assert.equal(supplemented.memoryPercent, 28);
  assert.equal(supplemented.diskPercent, 97.9);
  assert.equal(supplemented.uptimeSeconds, 123);
  assert.equal(supplemented.error, '');
  for (const bad of [{}, { ...receipt, ok: false }, { ...receipt, toolName: 'other' }]) {
    assert.throws(() => nativeDevice(bad, id, now), /evidence/);
  }
  receipt.output.structuredContent.data.truncated = true;
  assert.throws(() => nativeDevice(receipt, id, now), /evidence/);
});

test('Dream Wall discovery and settings preserve opaque native IDs through telemetry reads', async () => {
  const uuid = '12345678-9abc-4def-8123-456789abcdef';
  const legacyId = 'a'.repeat(24);
  const longId = 'x'.repeat(160);
  const items = [uuid, legacyId, longId].map((id, index) => ({
    _id: id, name: `Gateway ${index}`, model: 'UDW', adopted: true, state: 1, uptime: 123,
  }));
  items.push({ _id: 'switch', name: 'Switch', model: 'USW', adopted: true, state: 1 });
  items.push({ _id: 'x'.repeat(161), name: 'Too long', model: 'UDW' });
  items.push({ _id: 'invalid\nid', name: 'Invalid', model: 'UDW' });
  const receipt = { ok: true, toolName: 'unifi_network__read', output: { structuredContent: {
    source: 'unifi-direct', domain: 'network', operation: 'devices', observedAt: at,
    data: { count: items.length, items, truncated: false },
  } } };

  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = source.indexOf("app.get('/api/admin/frost/infrastructure/unifi',");
  const end = source.indexOf('\n});', start);
  assert(start >= 0 && end > start);
  let handler;
  const context = vm.createContext({
    app: { get: (_url, ...handlers) => { handler = handlers.at(-1); } },
    requireAuth() {}, require: () => ({ callNative: async () => receipt }),
    infrastructureDreamWalls: nativeDreamWalls, getGatewayEnv: () => ({}), DATA_DIR: '',
    logger: { warn() {} },
  });
  vm.runInContext(source.slice(start, end + 4), context);
  const reply = { set() {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; } };
  await handler({}, reply);
  assert.deepEqual(Array.from(reply.body.devices, item => item.id), [uuid, legacyId, longId]);

  for (const id of [uuid, legacyId, longId]) {
    const config = configure([device({ type: 'dream-wall', source: 'unifi-native', apiUrl: '', token: '', deviceId: id })]);
    assert.equal(config[0].deviceId, id);
    const [result] = await service(config, { callNative: async () => receipt }).snapshot();
    assert.equal(result.uptimeSeconds, 123);
    assert.equal(result.error, '');
  }
  for (const id of ['', ' leading-space', 'trailing-space ', 'invalid\nid', 'x'.repeat(161), 123]) {
    assert.throws(() => configure([device({ type: 'dream-wall', source: 'unifi-native', apiUrl: '', token: '', deviceId: id })]),
      /exact native Dream Wall/);
  }
  assert.throws(() => nativeDevice(receipt, 'switch', now), /not connected/);
  items[0].adopted = false;
  assert.throws(() => nativeDevice(receipt, uuid, now), /not connected/);
});

test('device DOM preserves animated rings without history lines and warns before leaving for an updater', () => {
  const dom = fixtureDom();
  const { createInfrastructureRenderer, safeConsoleUrl } = dom.load('infrastructureWidget.js',
    ['createInfrastructureRenderer', 'safeConsoleUrl']);
  const root = dom.document.createElement('div');
  let attachments = 0;
  const append = root.append.bind(root);
  root.append = (...children) => { attachments += children.length; append(...children); };
  dom.document.body.append(root);
  const render = createInfrastructureRenderer(root, seconds => `${seconds}s`);
  const first = { id: 'one', name: 'Archive', type: 'unraid', cpuPercent: 0, memoryPercent: null, diskPercent: 30,
    checkedAt: at, consoleUrl: 'https://nas.invalid/Tools/Update', update: { state: 'available', latest: '2', checkedAt: at } };
  render({ devices: [first] });
  assert.match(root.textContent, /ArchiveUnraid/);
  const consoleLink = root.querySelector('.frost-infra-console');
  assert.equal(consoleLink.href, first.consoleUrl);
  assert.equal(consoleLink.target, '_blank');
  assert.equal(consoleLink.rel, 'noopener noreferrer');
  assert.match(root.querySelector('.frost-infra-details').textContent, /Unavailable: Memory, GPU, VRAM/);
  const ring = root.querySelector('[class="frost-infra-arc"]');
  assert.equal(ring.style.strokeDashoffset, '100');
  assert.equal(root.querySelector('.frost-infra-history'), null);
  render({ devices: [first] });
  assert.equal(attachments, 1, 'A refresh must not reattach the card and cancel its CSS transitions');
  assert.equal(root.querySelector('[class="frost-infra-arc"]'), ring, 'Existing ring nodes interpolate between measured values');
  render({ devices: [{ ...first, cpuPercent: 20, checkedAt: new Date(now + 1000).toISOString() }] });
  assert.equal(ring.style.strokeDashoffset, '80');
  assert.equal(root.querySelector('.frost-infra-history'), null);
  const update = root.querySelector('.frost-infra-update');
  update.fire('click');
  const dialog = dom.document.body.querySelector('dialog');
  assert(dialog.open);
  assert.match(dialog.textContent, /NAS may reboot/);
  assert.match(dialog.textContent, /Nothing is installed by Athena/);
  assert.match(dialog.textContent, /device console/);
  assert.equal(dialog.querySelector('a').textContent, 'Open device page');
  assert.equal(dialog.querySelector('a').href, first.consoleUrl);
  assert.equal(dialog.querySelector('a').rel, 'noopener noreferrer');
  assert.equal(dom.document.activeElement.textContent, 'Cancel');
  dialog.querySelector('.frost-dialog-footer').querySelector('button').fire('click');
  assert.equal(dom.document.body.querySelector('dialog'), null);
  assert.equal(dom.document.activeElement, update);
  assert.equal(safeConsoleUrl('javascript:alert(1)'), '');
  assert.equal(safeConsoleUrl('https://user:pass@host.invalid/'), '');
  render({ devices: [{ ...first, type: 'dream-wall', update: { state: 'unknown' }, consoleUrl: '' }] });
  assert.equal(update.disabled, true);
  assert.equal(update.dataset.state, 'unknown');
  assert.equal(root.querySelectorAll('.frost-infra-resource').filter(item => item.hidden).length, 2);
  assert.equal(root.querySelector('.frost-infra-console'), null);
  assert.match(root.querySelector('.frost-infra-details').textContent, /OS update status unknown/);
  assert.match(root.querySelector('.frost-infra-details').textContent, /Console link not configured/);
  render({ devices: [{ ...first, consoleUrl: 'javascript:alert(1)' }] });
  assert.equal(root.querySelector('.frost-infra-console'), null);
  render({ devices: [{ ...first, consoleUrl: 'https://replacement.invalid/', update: {
    state: 'current', installed: '7.0', latest: '7.0', checkedAt: at,
  } }] });
  assert.equal(root.querySelector('.frost-infra-console').href, 'https://replacement.invalid/');
  assert.doesNotMatch(root.querySelector('.frost-infra-details').textContent, /OS is current|Installed:|Latest:/);
  assert.match(root.querySelector('.frost-infra-details').textContent, /Unavailable: Memory, GPU, VRAM/);
  assert.equal(update.dataset.state, 'current');
  assert.match(update.getAttribute('aria-label'), /OS\/firmware is current/);
  const healthy = { ...first, type: 'dream-wall', memoryPercent: 25,
    update: { state: 'current', installed: '7.0', latest: '7.0', checkedAt: at } };
  render({ devices: [healthy] });
  assert.equal(root.querySelector('.frost-infra-details').textContent, '');
  assert.equal(root.querySelector('.frost-infra-details').hidden, true);
  render({ devices: [{ ...healthy, update: { ...healthy.update, state: 'available', latest: '8.0' } }] });
  assert.equal(root.querySelector('.frost-infra-details').hidden, false);
  assert.match(root.querySelector('.frost-infra-details').textContent, /OS update available. Installed: 7.0. Latest: 8.0/);
  render({ devices: [] });
  assert.match(root.textContent, /Add devices in Admin/);
  render({});
  assert.match(root.textContent, /Infrastructure unavailable/);
  assert.doesNotMatch(root.textContent, /Add devices/);
});

test('Admin setup loads, renames, saves and removes devices through its independent CSRF-protected save', async () => {
  const dom = fixtureDom();
  const create = dom.document.createElement;
  dom.document.createElement = tag => {
    const item = create(tag);
    Object.defineProperty(item, 'parentElement', { get() { return this.parent; } });
    return item;
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'infrastructureAdmin.js'), 'utf8');
  const requests = [];
  const initial = publicSettings(configure([device()]));
  const fetchFixture = async (target, options) => {
    requests.push({ target, options });
    return response({ devices: options.method === 'PUT' ? JSON.parse(options.body).devices : initial });
  };
  const { mountInfrastructureAdmin } = new Function('document', 'fetch', 'crypto', source.replace(/^export /gm, '')
    + '\nreturn { mountInfrastructureAdmin };')(dom.document, fetchFixture, { randomUUID: () => 'new-device' });
  const root = dom.document.createElement('div');
  await mountInfrastructureAdmin(root, async () => ({ 'X-CSRF-Token': 'fixture-csrf' }));
  const name = root.querySelectorAll('label').find(label => label.textContent === 'Device name').parent.querySelector('input');
  name.value = 'Renamed NAS';
  name.fire('input');
  assert.match(root.querySelector('summary').textContent, /Renamed NAS/);
  const save = root.querySelectorAll('button').find(button => button.textContent === 'Save devices');
  save.fire('click');
  await settle();
  assert.equal(requests[1].options.headers['X-CSRF-Token'], 'fixture-csrf');
  assert.equal(JSON.parse(requests[1].options.body).devices[0].name, 'Renamed NAS');
  assert.equal(JSON.parse(requests[1].options.body).devices[0].token, '', 'Saved secrets are never copied into browser fields');
  root.querySelectorAll('button').find(button => button.textContent === 'Remove device').fire('click');
  save.fire('click');
  await settle();
  assert.deepEqual(JSON.parse(requests[2].options.body), { devices: [] });
});

test('Admin setup identifies the existing UniFi connection without asking for device credentials', async () => {
  const dom = fixtureDom();
  const create = dom.document.createElement;
  dom.document.createElement = tag => {
    const item = create(tag);
    Object.defineProperty(item, 'parentElement', { get() { return this.parent; } });
    return item;
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'infrastructureAdmin.js'), 'utf8');
  const { mountInfrastructureAdmin } = new Function('document', 'fetch', 'crypto', source.replace(/^export /gm, '')
    + '\nreturn { mountInfrastructureAdmin };')(dom.document, async () => response({ devices: [] }),
    { randomUUID: () => 'new-device' });
  const root = dom.document.createElement('div');
  await mountInfrastructureAdmin(root, async () => ({}));
  root.querySelectorAll('button').find(button => button.textContent === 'Add device').fire('click');
  const inputFor = label => root.querySelectorAll('label').find(item => item.textContent === label).parent;
  const type = inputFor('Device type').querySelector('select');
  type.value = 'dream-wall';
  type.fire('change');
  assert.match(root.textContent, /Uses the UniFi connection already configured in Admin/);
  assert.equal(inputFor('DSM username').hidden, true);
  assert.equal(inputFor('DSM password (blank keeps saved)').hidden, true);
  assert.equal(inputFor('Unraid API key / adapter bearer token (blank keeps saved)').hidden, true);
  assert.equal(root.querySelectorAll('button').find(button => button.textContent === 'Find Dream Wall').hidden, false);
  type.value = 'unraid';
  type.fire('change');
  assert.equal(inputFor('Home Assistant CPU (%) entity').hidden, false);
  assert.match(root.textContent, /supplement or replace individual readings/);
});
