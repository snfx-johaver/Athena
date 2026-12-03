'use strict';

const assert = require('node:assert/strict');
const { projectSnapshot, validateAction, createCompanionClient } = require('../lib/homeAutomationCompanion');
const { createHomeAutomationService } = require('../lib/homeAutomationService');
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

  let stored = null, active = true, calls = 0, actionCalls = 0, nativeCalls = 0;
  let remote = fixture(), rejectAuthorization = false;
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
  remote = fixture();
  remote.revision = 'revision2';
  await assert.rejects(service.action(request('turn_on')), /reconfigured/);
  assert.equal(actionCalls, 1, 'exposure changes must block stale controls');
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
  for (const path of ['/api/frost/home-automation/snapshot', '/api/frost/home-automation/actions', '/api/admin/home-automation/pair']) {
    assert.deepEqual(routeRequirement({ path, method: 'GET' }), { id: 'home-automation' });
  }
  assert.equal(routeRequirement({ path: '/api/ai/chat', method: 'POST' }), null, 'OpenClaw reasoning path stays independent');
  console.log('Home Automation projections, bounded controls, pairing, privacy and optional-module checks passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
