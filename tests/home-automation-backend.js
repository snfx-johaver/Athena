'use strict';

const assert = require('node:assert/strict');
const { projectSnapshot, validateAction, createCompanionClient } = require('../lib/homeAutomationCompanion');
const { createHomeAutomationService, createHomeAutomationRouter } = require('../lib/homeAutomationService');
const { routeRequirement } = require('../lib/productModuleRoutes');
const { homeSummary } = require('../lib/homeAutomationLegacy');
const now = Date.parse('2026-12-03T00:00:00Z');
const stamp = new Date(now).toISOString();
const light = {
  id: 'opaque-light', kind: 'light.member', label: 'Selected light', available: true, observedAt: stamp,
  state: 'on', unit: null, attributes: { stale: false, brightness: 128 },
  controls: [
    { action: 'turn_on', parameters: {} }, { action: 'turn_off', parameters: {} },
    { action: 'set_brightness', parameters: { brightness: { type: 'integer', min: 0, max: 255 } } },
    { action: 'set_rgb_color', parameters: { rgb_color: { type: 'array', length: 3, items: { type: 'integer', min: 0, max: 255 } } } },
    { action: 'set_color_temperature', parameters: { color_temp_kelvin: { type: 'integer', min: 2200, max: 6000 } } },
  ],
};
function fixture() {
  return {
    version: 1, companionVersion: '1.0.0', generatedAt: stamp, revision: 'revision1',
    capabilities: [structuredClone(light)],
    groups: { home: [], lights: [light.id], energy: [], vehicles: [], security: [], environment: [] },
    coverage: { lights: { configured: 1, available: 1, total: 1, complete: true } },
  };
}
const request = (action, parameters = {}) => ({ capabilityId: light.id, action, parameters, expectedRevision: 'revision1' });
const cipher = {
  encrypt: text => 'enc:' + Buffer.from(text).toString('base64'),
  decrypt: text => Buffer.from(text.slice(4), 'base64').toString(),
  isEncrypted: text => text.startsWith('enc:'),
};

async function main() {
  const snapshot = projectSnapshot(fixture(), now);
  for (const [action, parameters] of [
    ['turn_on', {}], ['turn_off', {}], ['set_brightness', { brightness: 0 }],
    ['set_brightness', { brightness: 255 }], ['set_rgb_color', { rgb_color: [0, 128, 255] }],
    ['set_color_temperature', { color_temp_kelvin: 2200 }],
  ]) assert.equal(validateAction(request(action, parameters), snapshot, now).action, action);
  for (const [action, parameters] of [
    ['turn_on', { entity_id: 'light.not_exposed' }], ['set_brightness', { brightness: 256 }],
    ['set_brightness', { brightness: '128' }], ['set_rgb_color', { rgb_color: [0, 1, -1] }],
    ['set_rgb_color', { rgb_color: [0, 1] }], ['set_color_temperature', { color_temp_kelvin: 6500 }],
    ['unlock', {}], ['alarm_disarm', {}], ['call_service', {}],
  ]) assert.throws(() => validateAction(request(action, parameters), snapshot, now));
  assert.throws(() => validateAction({ ...request('turn_on'), expectedRevision: 'old' }, snapshot, now), /reconfigured/);
  assert.throws(() => validateAction({ ...request('turn_on'), capabilityId: 'unexposed' }, snapshot, now), /unavailable/);
  const stale = projectSnapshot(fixture(), now + 121000);
  assert.throws(() => validateAction(request('turn_on'), stale, now + 121000), /unavailable/);
  const unchanged = structuredClone(snapshot);
  unchanged.capabilities[0].observedAt = '2026-01-01T00:00:00Z';
  assert.equal(validateAction(request('turn_on'), unchanged, now).action, 'turn_on', 'unchanged light is not stale simply because last_updated is old');
  unchanged.capabilities[0].attributes.stale = true;
  assert.throws(() => validateAction(request('turn_on'), unchanged, now), /unavailable/);
  const security = fixture();
  security.capabilities[0].kind = 'security.lock';
  assert.throws(() => validateAction(request('turn_on'), projectSnapshot(security, now), now), /unavailable/);
  const direct = fixture();
  direct.capabilities = [
    { ...structuredClone(light), id: 'lock', kind: 'security.lock', state: 'locked',
      controls: ['lock', 'unlock'].map(action => ({ action, parameters: {} })) },
    { ...structuredClone(light), id: 'alarm', kind: 'security.alarm', state: 'disarmed',
      controls: ['arm_home', 'arm_away', 'arm_night', 'arm_vacation', 'arm_custom_bypass', 'disarm']
        .map(action => ({ action, parameters: {} })) },
    { ...structuredClone(light), id: 'privacy', kind: 'security.camera_privacy',
      controls: ['turn_on', 'turn_off'].map(action => ({ action, parameters: {} })) },
    { ...structuredClone(light), id: 'vehicle-lock', kind: 'vehicle.lock_state',
      controls: ['lock', 'unlock'].map(action => ({ action, parameters: {} })) },
    ...['charging', 'climate'].map(role => ({ ...structuredClone(light), id: role, kind: 'vehicle.' + role,
      controls: ['turn_on', 'turn_off'].map(action => ({ action, parameters: {} })) })),
    { ...structuredClone(light), id: 'command', kind: 'vehicle.command', controls: [{ action: 'press', parameters: {} }] },
  ];
  direct.groups.lights = [];
  direct.groups.security = ['lock', 'alarm', 'privacy'];
  direct.groups.vehicles = ['vehicle-lock', 'charging', 'climate', 'command'];
  const directSnapshot = projectSnapshot(direct, now);
  for (const item of directSnapshot.capabilities) {
    for (const control of item.controls) {
      const input = { ...request(control.action), capabilityId: item.id };
      assert.equal(validateAction(input, directSnapshot, now).action, control.action);
      assert.throws(() => validateAction({ ...input, parameters: { code: '1234' } }, directSnapshot, now), /invalid-parameters/);
      const unavailable = structuredClone(directSnapshot);
      unavailable.capabilities.find(source => source.id === item.id).available = false;
      assert.throws(() => validateAction(input, unavailable, now), /unavailable/);
    }
  }
  assert.throws(() => validateAction({ ...request('unlock'), capabilityId: 'alarm' }, directSnapshot, now), /unavailable/);
  directSnapshot.capabilities[0].controls = [];
  assert.throws(() => validateAction({ ...request('unlock'), capabilityId: 'lock' }, directSnapshot, now), /not-exposed/);
  directSnapshot.groups.vehicles = [];
  assert.throws(() => validateAction({ ...request('press'), capabilityId: 'command' }, directSnapshot, now), /unavailable/);
  const location = fixture();
  location.capabilities[0].attributes.latitude = 50;
  assert.throws(() => projectSnapshot(location, now), /unexpected-location/);
  const privateFields = fixture();
  privateFields.capabilities[0].attributes.entity_id = 'light.private';
  assert.equal(JSON.stringify(projectSnapshot(privateFields, now)).includes('light.private'), false);
  const invalid = fixture();
  invalid.groups.lights.push('unknown-id');
  assert.throws(() => projectSnapshot(invalid, now), /invalid-group/);
  const scene = fixture();
  scene.capabilities[0] = { ...scene.capabilities[0], kind: 'light.scene', controls: [{ action: 'activate_scene', parameters: {} }] };
  assert.equal(validateAction(request('activate_scene'), projectSnapshot(scene, now), now).action, 'activate_scene');
  const home = fixture();
  home.groups.home = [light.id];
  assert.equal(homeSummary(projectSnapshot(home, now)).badges[0].kind, 'light.member',
    'opaque Home badges retain semantic kind for detail-widget navigation');
  home.capabilities.push({ ...structuredClone(light), id: 'opaque-temperature', kind: 'environment.temperature',
    state: null, unit: '°C', controls: [], attributes: {} });
  home.capabilities.push({ ...structuredClone(light), id: 'opaque-alarm', kind: 'security.alarm',
    state: 'disarmed', controls: [], attributes: {} });
  assert.equal(homeSummary(projectSnapshot(home, now)).measurements.length, 0, 'null readings must not become numeric zero');
  assert.equal(homeSummary(projectSnapshot(home, now)).security, 'disarmed', 'alarm state is not a total home security judgment');
  assert.equal(homeSummary(projectSnapshot(home, now)).windowsOpen, null, 'absent openings coverage must not be reported as zero');
  assert.equal(homeSummary(projectSnapshot(home, now), { environmentOnly: true }).security, null);
  const profile = fixture();
  const profileItem = (id, kind, slot, state, controls) => ({
    ...structuredClone(light), id, kind, state, controls, attributes: {
      vehicleId: 'v1', cardProfile: 'vehicle_card_v1', cardSlot: slot,
    },
  });
  profile.capabilities = [
    profileItem('target', 'vehicle.number', 'charge_target', 80,
      [{ action: 'set_value', parameters: { value: { type: 'number', min: 50, max: 100, step: 5 } } }]),
    profileItem('mode', 'vehicle.select', 'charge_mode_select', 'manual',
      [{ action: 'select_option', parameters: { option: { type: 'string', options: ['manual', 'timed'] } } }]),
    profileItem('lock', 'vehicle.lock', 'lock', 'locked', [{ action: 'unlock', parameters: {} }]),
    profileItem('climate', 'vehicle.climate', 'climate_entity', 'heat', []),
    profileItem('command', 'vehicle.command', 'commands', 'unknown',
      [{ action: 'stop_charger', parameters: {} }]),
  ];
  profile.groups.lights = [];
  profile.groups.vehicles = profile.capabilities.map(item => item.id);
  const projectedProfile = projectSnapshot(profile, now);
  const actionFor = (id, action, parameters = {}) => ({ capabilityId: id, action, parameters, expectedRevision: 'revision1' });
  assert.equal(projectedProfile.capabilities.find(item => item.id === 'climate').state, 'heat');
  assert.throws(() => validateAction(actionFor('climate', 'turn_on'), projectedProfile, now), /not-exposed/);
  const invalidClimate = structuredClone(profile);
  invalidClimate.capabilities.find(item => item.id === 'climate').controls.push({ action: 'turn_on', parameters: {} });
  assert.throws(() => projectSnapshot(invalidClimate, now), /invalid-card-profile/);
  invalidClimate.capabilities.find(item => item.id === 'climate').controls = [];
  invalidClimate.capabilities.find(item => item.id === 'climate').kind = 'vehicle.reading';
  assert.throws(() => projectSnapshot(invalidClimate, now), /invalid-card-profile/);
  assert.equal(validateAction(actionFor('target', 'set_value', { value: 85 }), projectedProfile, now).parameters.value, 85);
  for (const value of [49, 101, 82, '85']) assert.throws(() =>
    validateAction(actionFor('target', 'set_value', { value }), projectedProfile, now), /invalid-number/);
  assert.equal(validateAction(actionFor('mode', 'select_option', { option: 'timed' }), projectedProfile, now).parameters.option, 'timed');
  assert.throws(() => validateAction(actionFor('mode', 'select_option', { option: 'other' }), projectedProfile, now), /invalid-option/);
  assert.equal(validateAction(actionFor('lock', 'unlock'), projectedProfile, now).action, 'unlock');
  assert.equal(validateAction(actionFor('command', 'stop_charger'), projectedProfile, now).action, 'stop_charger');
  projectedProfile.capabilities.find(item => item.id === 'lock').state = 'unknown';
  assert.throws(() => validateAction(actionFor('lock', 'unlock'), projectedProfile, now), /unavailable/);
  projectedProfile.capabilities.find(item => item.id === 'target').attributes.cardSlot = 'range';
  assert.throws(() => validateAction(actionFor('target', 'set_value', { value: 85 }), projectedProfile, now), /not-exposed/);

  let stored = null, active = true, calls = 0, actionCalls = 0, nativeCalls = 0;
  const pictureBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYZkAAAAASUVORK5CYII=', 'base64');
  let remote = fixture(), rejectAuthorization = false, pictureReads = 0, afterPicture;
  let historyResponse = { version: 1, capabilityId: 'position', revision: 'revision1',
    from: new Date(now - 12 * 3600000).toISOString(), to: stamp, zone: 'Home',
    samples: [{ observedAt: new Date(now - 3600000).toISOString(), latitude: 52, longitude: 5 },
      { observedAt: stamp, latitude: 52.1, longitude: 5.1 }] };
  const fetchImpl = async (url, options) => {
    calls++;
    assert.equal(options.redirect, 'error');
    assert.equal(url.startsWith('https://home.example.test/api/athena_companion/v1/'), true);
    if (url.endsWith('/pair') && options.method === 'POST') {
      assert.equal(options.headers.Authorization, undefined, 'HA access tokens must never be used for pairing');
      assert.deepEqual(JSON.parse(options.body), { code: 'x'.repeat(32), client_name: 'ATHENA' });
      return Response.json({ version: 1, token: 't'.repeat(40), connection_id: 'connection1', companionVersion: '1.0.0' });
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + 't'.repeat(40));
    if (rejectAuthorization) return Response.json({ error: { code: 'unauthorized' } }, { status: 401 });
    if (url.endsWith('/snapshot')) return Response.json(remote);
    if (url.includes('/vehicle-images/')) {
      pictureReads++;
      assert.equal(url.endsWith('/vehicle-images/picture1?revision=revision1'), true);
      if (afterPicture) afterPicture();
      return new Response(pictureBytes, { headers: { 'Content-Type': 'image/png' } });
    }
    if (url.includes('/vehicle-history/')) return Response.json(historyResponse);
    if (url.endsWith('/actions')) {
      actionCalls++;
      const input = JSON.parse(options.body);
      return Response.json({ version: 1, success: true, capabilityId: input.capabilityId,
        action: input.action, revision: input.expectedRevision });
    }
    if (url.endsWith('/pair') && options.method === 'DELETE') return Response.json({ version: 1, success: true });
    throw new Error('Unexpected mocked endpoint');
  };
  const service = createHomeAutomationService({
    repository: { get: async () => stored, set: async (_scope, _key, value) => { stored = value; } },
    crypto: cipher, enabled: () => active, fetchImpl, now: () => now,
    legacyStatus: () => ({ configured: true }),
    cameraStatus: async () => { nativeCalls++; return { status: 'ready', description: 'Native test status' }; },
  });
  assert.equal((await service.status()).provider, 'legacy');
  assert.equal(calls, 0, 'reading legacy readiness must not call Companion');
  await assert.rejects(service.snapshot(), /not-paired/);
  const paired = await service.pair({ url: 'https://home.example.test', code: 'x'.repeat(32) }, 'operator');
  assert.equal(paired.connection.connected, true);
  assert.equal(paired.readiness.lights, 'ready');
  assert.equal(paired.readiness.energy, 'not-configured');
  assert.equal(JSON.stringify(paired).includes('t'.repeat(40)), false);
  assert.equal(JSON.stringify(stored).includes('t'.repeat(40)), false);
  await assert.rejects(service.pair({ url: 'https://home.example.test', code: 'x'.repeat(32) }), /before-repairing/);
  await service.action(request('set_brightness', { brightness: 100 }));
  assert.equal(actionCalls, 1);
  await assert.rejects(service.action(request('set_brightness', { brightness: 999 })), /invalid-parameters/);
  assert.equal(actionCalls, 1, 'invalid parameters must never reach HA');
  remote = direct;
  await service.action({ ...request('unlock'), capabilityId: 'lock' });
  assert.equal(actionCalls, 2, 'Explicit security commands reach the paired Companion actions endpoint');
  await assert.rejects(service.action({ ...request('disarm'), capabilityId: 'lock' }), /unavailable/);
  assert.equal(actionCalls, 2, 'Wrong-kind actions never reach HA');
  remote = fixture();
  remote.revision = 'revision2';
  await assert.rejects(service.action(request('turn_on')), /reconfigured/);
  assert.equal(actionCalls, 2, 'exposure changes must block stale controls');
  remote = fixture();
  remote.capabilities.push({ id: 'picture1', kind: 'vehicle.image', label: 'Vehicle picture', available: true,
    observedAt: null, state: null, unit: null, attributes: { vehicleId: 'vehicle1', vehicleLabel: 'Vehicle' }, controls: [] });
  remote.groups.vehicles.push('picture1');
  assert.deepEqual((await service.vehicleImage('picture1', 'revision1')).buffer, pictureBytes);
  await assert.rejects(service.vehicleImage('picture1', 'revision2'), /exposure-changed/);
  await assert.rejects(service.vehicleImage(light.id, 'revision1'), /capability-denied/);
  await assert.rejects(service.vehicleImage('../private', 'revision1'), /invalid-image-request/);
  assert.equal(pictureReads, 1, 'Invalid IDs, wrong roles and stale revisions cannot fetch a picture');
  const savedPairing = structuredClone(stored);
  afterPicture = () => { stored = null; };
  await assert.rejects(service.vehicleImage('picture1', 'revision1'), /connection-changed/);
  stored = savedPairing; afterPicture = null;
  remote.capabilities.push({ id: 'position', kind: 'vehicle.location', label: 'Location', available: true,
    observedAt: stamp, state: 'Home', unit: null, attributes: { vehicleId: 'vehicle1',
      cardProfile: 'vehicle_card_v1', cardSlot: 'location', historyEnabled: true, latitude: 52.1, longitude: 5.1 }, controls: [] });
  remote.groups.vehicles.push('position');
  assert.equal((await service.vehicleHistory('position', 'revision1')).samples.length, 2);
  historyResponse = { ...historyResponse, from: '2025-12-31T12:00:00.123456+00:00',
    to: '2026-01-01T00:00:00.123456+00:00', samples: [] };
  await assert.rejects(service.vehicleHistory('position', 'revision1'), /invalid-history/, 'Old history is not current');
  historyResponse = { ...historyResponse, from: '2026-12-02T12:00:00.123456+00:00',
    to: '2026-12-03T00:00:00.123456+00:00', samples: [] };
  assert.equal((await service.vehicleHistory('position', 'revision1')).samples.length, 0,
    'HA UTC offsets and microsecond timestamps are accepted');
  historyResponse = { ...historyResponse, from: new Date(now - 12 * 3600000).toISOString(), to: stamp,
    samples: [{ observedAt: stamp, latitude: 52.1, longitude: 5.1 },
      { observedAt: new Date(now - 3600000).toISOString(), latitude: 52, longitude: 5 }] };
  await assert.rejects(service.vehicleHistory('position', 'revision1'), /invalid-history/);
  remote.capabilities.find(item => item.id === 'position').attributes.historyEnabled = false;
  await assert.rejects(service.vehicleHistory('position', 'revision1'), /capability-denied/);
  if (process.argv.includes('--integration')) {
    const express = require('express');
    const app = express();
    app.use('/api/frost/home-automation', (req, res, next) => req.headers['x-fixture-session'] === 'valid'
      ? next() : res.sendStatus(401), createHomeAutomationRouter({ service }));
    const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/frost/home-automation/vehicle-images/picture1?revision=revision1`;
      assert.equal((await fetch(url)).status, 401);
      const response = await fetch(url, { headers: { 'x-fixture-session': 'valid' } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/png');
      assert.equal(response.headers.get('cache-control'), 'no-store, private');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), pictureBytes);
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
  await service.selectProvider({ provider: 'legacy' });
  assert.equal(await service.provider(), 'legacy');
  await assert.rejects(service.snapshot(), /not-paired/);
  await service.selectProvider({ provider: 'companion' });
  rejectAuthorization = true;
  const revoked = await service.status({ refresh: true });
  assert.equal(revoked.connection.connected, false);
  assert.equal(revoked.connection.error, 'companion-pairing-revoked');
  assert.equal(revoked.readiness.lights, 'unavailable', 'a recent cached success cannot mask revocation');
  active = false;
  const before = calls, nativeBefore = nativeCalls;
  await assert.rejects(service.snapshot(), /disabled/);
  await assert.rejects(service.action(request('turn_on')), /disabled/);
  assert.equal((await service.status({ refresh: true })).readiness.home, 'disabled');
  assert.equal(calls, before);
  assert.equal(nativeCalls, nativeBefore);
  active = true;
  await service.disconnect('operator');
  assert.equal(await service.provider(), 'legacy');
  assert.equal((await service.status()).legacy.retained, true);

  const client = createCompanionClient({ fetchImpl: async () => new Response('<html>login</html>', {
    headers: { 'Content-Type': 'text/html' },
  }) });
  await assert.rejects(client.request({ url: 'https://home.example.test', token: 'x' }, 'snapshot'), /content-type/);
  for (const [body, type, message] of [
    ['<script>not a picture</script>', 'image/png', /invalid-image/],
    [pictureBytes, 'image/svg+xml', /content-type/],
    [Buffer.alloc(5 * 1024 * 1024 + 1), 'image/png', /too-large/],
  ]) {
    const invalidImage = createCompanionClient({ fetchImpl: async () => new Response(body, { headers: { 'Content-Type': type } }) });
    await assert.rejects(invalidImage.request({ url: 'https://home.example.test', token: 'x' }, 'vehicle-images/picture1', { image: true }), message);
  }
  for (const path of ['/api/frost/home-automation/snapshot', '/api/frost/home-automation/actions',
    '/api/frost/home-automation/vehicle-images/picture1', '/api/admin/home-automation/pair']) {
    assert.deepEqual(routeRequirement({ path, method: 'GET' }), { id: 'home-automation' });
  }
  assert.equal(routeRequirement({ path: '/api/ai/chat', method: 'POST' }), null, 'OpenClaw reasoning path stays independent');
  console.log('Home Automation projections, bounded controls, pairing, privacy and optional-module checks passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
