'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { createGoogleProvider, decodePolyline } = require('../integrations/openclaw/snfx-navigator/provider.cjs');
const { createJourneyEngine, projectToolReceipt, validateInput, leaveBy, acceptedCommitments, vehicleReadiness, weatherContext } =
  require('../integrations/openclaw/snfx-navigator/journey.cjs');
const { createJourneyStore } = require('../integrations/openclaw/snfx-navigator/store.cjs');
const { createNavigator, createNavigatorRouter, projectReceipt, projectNavigatorSettings, projectNavigatorLookup, projectNavigatorVehicle } = require('../lib/navigator');
const { createNavigatorSettings } = require('../integrations/openclaw/snfx-navigator/settings.cjs');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const at = Date.parse('2026-11-14T12:00:00Z');
const origin = { name: 'Origin', coordinates: { latitude: 52, longitude: 4 } };
const destination = { name: 'Destination', coordinates: { latitude: 53, longitude: 5 } };
test('car map configuration uses an authenticated bounded read without conversation or private data', async () => {
  const { requireAuth } = require('../lib/sessionGuard');
  const { EventEmitter } = require('node:events');
  let enabled = true, connected = 0, stopped = 0, methods = ['snfx.navigator.mapConfiguration'];
  let payload = { provider: 'google', configured: true, browserKey: 'fixture_browser_key_123456789',
    vectorMapId: 'vector-id', attribution: 'Google Maps', serverKey: 'server-tripwire', savedPlaces: ['place-tripwire'] };
  const router = createNavigatorRouter({ navigator: { execute() { throw Error('journey tripwire'); } },
    mapEnabled: () => enabled, onError() {}, connectMap: async () => {
      connected++;
      return { methods, stop() { stopped++; }, async request(method, input) {
        assert.equal(method, 'snfx.navigator.mapConfiguration'); assert.deepEqual(input, {}); return payload;
      } };
    } });
  const request = (body, auth = true, query = {}) => new Promise((resolve, reject) => {
    const req = { method: 'POST', url: '/map-configuration', query, body,
      session: auth ? { authenticated: true } : {}, headers: {} };
    const res = new EventEmitter();
    res.statusCode = 200; res.headers = {};
    res.set = headers => { Object.assign(res.headers, headers); return res; };
    res.status = status => { res.statusCode = status; return res; };
    res.json = value => { res.writableEnded = true; resolve({ status: res.statusCode, body: value, headers: res.headers }); return res; };
    requireAuth(req, res, () => router.handle(req, res, error => reject(error || Error('Router did not respond'))));
  });
  assert.equal((await request({}, false)).status, 401);
  for (const body of [[], null, { sessionId: 'x' }, { operation: 'snapshot' }]) {
    assert.equal((await request(body)).status, 400);
  }
  assert.equal((await request({}, true, { sessionId: 'x' })).status, 400);
  enabled = false; assert.equal((await request({})).status, 403); assert.equal(connected, 0);
  enabled = true; methods = [];
  const unsupported = await request({}); assert.equal(unsupported.status, 503);
  assert.match(unsupported.body.message, /activate.*plugin/);
  methods = ['snfx.navigator.mapConfiguration'];
  const response = await request({});
  assert.equal(response.status, 200); assert.match(response.headers['Cache-Control'], /no-store/);
  assert.deepEqual(response.body, { provider: 'google', configured: true, browserKey: 'fixture_browser_key_123456789',
    vectorMapId: 'vector-id', attribution: 'Google Maps' });
  payload = { ...payload, configured: false };
  assert.equal((await request({})).status, 502);
  assert.equal(connected, stopped);
  const serverSource = await fs.readFile(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(serverSource, /app\.use\('\/api\/frost\/navigator', requireAuth, verifyCsrfUnsafe, createNavigatorRouter/);
});
test('native car map method rejects non-read or revoked authority and projects only browser configuration', async () => {
  const folder = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-navigator');
  let source = (await fs.readFile(path.join(folder, 'index.mjs'), 'utf8'))
    .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;')
    .replace("import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';",
      `const readSecretFileSync = () => JSON.stringify({ version: 1, values: { serverKey: 'server_key_tripwire_123456789', browserKey: 'browser_key_fixture_123456789', vectorMapId: 'vector-id', savedPlaces: [{ name: 'Home', address: 'private-place-tripwire' }] } }); const writePrivateSecretFileAtomic = () => { throw Error('write tripwire'); };`)
    .replace("import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';",
      "const dispatchGatewayMethod = () => { throw Error('session tripwire'); };");
  for (const file of ['provider.cjs', 'journey.cjs', 'store.cjs', 'settings.cjs']) {
    source = source.replace("'./" + file + "'", JSON.stringify(pathToFileURL(path.join(folder, file)).href));
  }
  const loaded = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const methods = new Map(), scopes = new Map();
  loaded.default.register({ pluginConfig: {}, registerTool() {}, logger: { warn() {} },
    registerGatewayMethod(name, handler, options) { methods.set(name, handler); scopes.set(name, options.scope); } });
  const method = methods.get('snfx.navigator.mapConfiguration');
  assert.equal(scopes.get('snfx.navigator.mapConfiguration'), 'operator.read');
  async function invoke(params, role, scopes, current) {
    let response;
    await method({ params, client: { connect: { role, scopes } }, hasCurrentClientAuthority: () => current,
      respond: (...args) => { response = args; } });
    return response;
  }
  for (const args of [[{}, 'node', ['operator.read'], true], [{}, 'operator', ['operator.write'], true],
    [{}, 'operator', ['operator.read'], false], [[], 'operator', ['operator.read'], true],
    [{ sessionId: 'x' }, 'operator', ['operator.read'], true]]) {
    assert.equal((await invoke(...args))[0], false);
  }
  const result = await invoke({}, 'operator', ['operator.read'], true);
  assert.equal(result[0], true);
  assert.deepEqual(result[1], { provider: 'google', configured: true, browserKey: 'browser_key_fixture_123456789',
    vectorMapId: 'vector-id', attribution: 'Google Maps' });
  assert.doesNotMatch(JSON.stringify(result), /server_key_tripwire|private-place-tripwire|journey|session/);
});
function fixture({ savedPlaces = [], symbolicPlaces = {} } = {}) {
  let state = null;
  let now = at;
  let routeCalls = 0;
  const provider = {
    getMapConfiguration: () => ({ provider: 'google', configured: false, browserKey: '' }),
    async searchPlaces(query) { return ['a', 'b'].map(id => ({
      id, name: query + id, coordinates: origin.coordinates, source: 'isolated-test-fixture',
    })); },
    async geocode(query) { return this.searchPlaces(query); },
    async calculateRoutes(from, to, options) {
      routeCalls++;
      if (options.avoidArea) throw Object.assign(new Error('unsupported'), { code: 'unsupported-route-constraint' });
      return [1800, 2160].map((duration, index) => ({
        id: options.mode + '-' + routeCalls + '-' + index, origin: from, destination: to, waypoints: options.waypoints || [],
        mode: options.mode || 'driving', distanceMeters: 20000, expectedDurationSeconds: duration,
        typicalDurationSeconds: duration - 300, liveTrafficAvailable: true, trafficKind: 'test fixture only',
        confidence: 'isolated fixture', name: 'Fixture route', geometry: [from.coordinates, to.coordinates],
        dataFreshness: { checkedAt: new Date(now).toISOString(), validUntil: new Date(now + 300000).toISOString() },
        departureTime: new Date(now).toISOString(), arrivalTime: new Date(now + duration * 1000).toISOString(),
      }));
    },
  };
  const identity = { sessionId: 'fixture-session', sessionKey: 'agent:main:fixture', assertCurrent() {} };
  const engine = createJourneyEngine({ provider, savedPlaces, symbolicPlaces, now: () => now, read: async () => state,
    write: async (next, revision) => {
      if (state && state.revision !== revision) throw new Error('conflict');
      state = structuredClone(next);
    } });
  const execute = input => engine.execute(input, { ...identity,
    ...(input.operation !== 'snapshot' ? { requireRevision: true } : {}) });
  const change = input => execute({ ...input, ...(state ? { expectedRevision: state.revision } : {}) });
  return { execute, change, engine, identity, provider, state: () => state, routes: () => routeCalls,
    advance(ms) { now += ms; } };
}
test('model receipts exclude geometry, credentials and repeated state while preserving decisions and exact IDs', async () => {
  const f = fixture();
  const raw = await f.change({ operation: 'compare-travel-modes', origin, destination });
  const geometry = Array.from({ length: 1500 }, (_, index) => ({
    latitude: 52 + index / 2000, longitude: 4 + index / 2000,
  }));
  raw.mapConfiguration = { provider: 'google', configured: true, browserKey: 'credential-tripwire', vectorMapId: 'fixture-vector' };
  for (const route of raw.state.journey.routeOptions) {
    route.geometry = geometry;
    route.disruptions = Array(10).fill('Warning '.repeat(62));
  }
  raw.state.journey.leaveBy = leaveBy('2026-11-14T14:00:00Z', raw.state.journey.routeOptions[0], { parking: 600 });
  raw.state.pendingReference = { kind: 'place', candidates: ['a', 'b'],
    input: { origin: { coordinates: origin.coordinates } }, field: 'destination' };
  const before = structuredClone(raw);
  const compact = projectToolReceipt(raw);
  assert.deepEqual(raw, before, 'the widget receipt must retain its complete render geometry');
  assert.equal(compact.state.revision, raw.state.revision);
  assert.equal(compact.state.journey.selectedRouteId, raw.state.journey.selectedRouteId);
  assert.deepEqual(compact.state.journey.leaveBy, raw.state.journey.leaveBy);
  assert.deepEqual(compact.state.pendingReference.candidates, ['a', 'b']);
  assert.equal(compact.state.pendingReference.field, 'destination');
  assert.equal(compact.mapConfiguration.vectorMapConfigured, true);
  assert.equal(compact.result, null, 'journey facts must occur only in state, not twice');
  assert.doesNotMatch(JSON.stringify(compact), /geometry|coordinates|credential-tripwire/);
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < 12000, 'six maximum-size routes must fit a bounded model receipt');
  assert.ok(Buffer.byteLength(JSON.stringify(raw)) > 500000, 'the input control must actually exercise an overflowing receipt');
  assert.equal(compact.state.journey.routeOptions[0].disruptionCount, 10);
  assert.equal(compact.state.journey.routeOptions[0].disruptionsTruncated, true);
  const handoff = await f.change({ operation: 'handoff-navigation' });
  assert.deepEqual(projectToolReceipt(handoff).result, handoff.result, 'explicitly requested handoff retains its reviewed URL');
  const clarification = await f.change({ operation: 'calculate-route', origin: 'Ambiguous', destination });
  assert.equal(projectToolReceipt(clarification).result.clarificationRequired, true);
  assert.equal(projectToolReceipt(clarification).state.places.length, 2);
});
test('map energy rejects invalid geometry and stops at the real freshness boundary', async () => {
  const source = await fs.readFile(path.join(__dirname, '..', 'public', 'js', 'frost', 'navigatorVisuals.js'), 'utf8');
  const { navigatorRouteVisual } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const f = fixture();
  const result = await f.change({ operation: 'calculate-route', origin, destination });
  const route = result.state.journey.routeOptions[0];
  const visual = navigatorRouteVisual(route, at);
  assert.equal(visual.fresh, true);
  assert.equal(visual.lengths[0], 0);
  assert.equal(visual.lengths.at(-1), 1);
  assert.equal(navigatorRouteVisual(route, at + 299999).fresh, true);
  assert.equal(navigatorRouteVisual(route, at + 300000).fresh, false);
  assert.equal(navigatorRouteVisual({ ...route, dataFreshness: { checkedAt: new Date(at + 60001).toISOString(),
    validUntil: new Date(at + 300000).toISOString() } }, at).fresh, false);
  assert.throws(() => navigatorRouteVisual({ ...route, geometry: Array(1501).fill(origin.coordinates) }, at), /geometry/);
  assert.throws(() => navigatorRouteVisual({ ...route, geometry: [{ latitude: NaN, longitude: 0 }, destination.coordinates] }, at), /geometry/);
  assert.equal(navigatorRouteVisual({ ...route, geometry: [] }, at), null);
  const dateline = navigatorRouteVisual({ ...route, geometry: [
    { latitude: 0, longitude: 179 }, { latitude: 0, longitude: 180 }, { latitude: 0, longitude: -179 },
  ] }, at);
  assert.ok(Math.abs(dateline.lengths[1] - .5) < .00001, 'arclength must not take the long way around the dateline');
});
test('orb morph preserves every projected route vertex and rejects unrenderable geometry', () => {
  const dom = fixtureDom();
  const { navigatorMorphPaths } = dom.load('navigatorWidget.js', ['navigatorMorphPaths']);
  const projection = { id: 'route', points: [{ x: 10, y: 10 }, { x: 100, y: 60 }, { x: 320, y: 180 }],
    rect: { left: 20, top: 90, width: 350, height: 220 } };
  const orb = { left: 10, top: 10, width: 28, height: 28 };
  const panel = { left: 0, top: 0, width: 400, height: 400 };
  const paths = navigatorMorphPaths(projection, orb, panel);
  assert.equal(paths.points, 25);
  assert.equal((paths.compact.match(/[ML]/g) || []).length, paths.points);
  assert.equal((paths.expanded.match(/[ML]/g) || []).length, paths.points);
  assert.ok(paths.expanded.includes('L120.00,150.00'), 'densification must not cut across an original route bend');
  assert.deepEqual(paths.expandedEnd, { x: 340, y: 270 });
  assert.equal(navigatorMorphPaths({ ...projection, points: [{ x: NaN, y: 0 }, { x: 1, y: 1 }] }, orb, panel), null);
  assert.equal(navigatorMorphPaths({ ...projection, points: [{ x: -1, y: 0 }, { x: 1, y: 1 }] }, orb, panel), null);
  assert.equal(navigatorMorphPaths({ ...projection, points: Array(1501).fill({ x: 1, y: 1 }) }, orb, panel), null);
  assert.equal(navigatorMorphPaths(projection, orb, { ...panel, width: 0 }), null);
  assert.equal(navigatorMorphPaths(projection, { ...orb, top: -20 }, panel), null, 'a scrolled-out orb must not fly in from outside');
});
test('orb morph coordinates real path, destination, map and controls, reverses and cleans up on interruption', () => {
  const dom = fixtureDom(), animations = [], motion = { matches: false, addEventListener() {}, removeEventListener() {} };
  dom.globals.window.CSS = { supports: () => true };
  dom.globals.window.matchMedia = () => motion;
  const { createNavigatorMorph } = dom.load('navigatorWidget.js', ['createNavigatorMorph']);
  const panel = dom.document.createElement('section'), orb = dom.document.createElement('button');
  const map = dom.document.createElement('div'), control = dom.document.createElement('button');
  panel.append(orb, map, control);
  panel.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400 });
  const morph = createNavigatorMorph(panel, orb, map, [control]);
  orb.querySelector('svg').getBoundingClientRect = () => ({ left: 10, top: 10, width: 28, height: 28 });
  panel.querySelectorAll('svg')[1].getBoundingClientRect = panel.getBoundingClientRect;
  for (const element of panel.querySelectorAll('path,circle,button,div')) element.animate = (frames, options) => {
    const animation = { frames, options, element, cancelled: false, cancel() { this.cancelled = true; } };
    animations.push(animation); return animation;
  };
  const projection = { id: 'route', fresh: true, points: [{ x: 10, y: 10 }, { x: 320, y: 180 }],
    rect: { left: 20, top: 90, width: 350, height: 220 } };
  let closed = 0;
  assert.equal(morph.run('expanding', projection), true);
  assert.equal(morph.metrics().durationMilliseconds, 780);
  assert.equal(morph.running(), true);
  assert.equal(control.inert, true, 'faded controls must not receive invisible pointer or keyboard actions');
  const expanded = animations[0].frames.at(-1).d, collapsed = animations[0].frames[0].d;
  assert.notEqual(expanded, collapsed, 'the route shape must change; an opacity-only crossfade is not a morph');
  assert.equal(animations.find(row => row.element === control).frames[1].offset, .7, 'controls resolve last');
  assert.equal(animations.find(row => row.element === map).frames[1].offset, .3);
  assert.ok(animations.every(row => row.options.duration >= 600 && row.options.duration <= 900));
  animations[0].onfinish();
  assert.equal(morph.running(), false); assert.equal(dom.timers.size, 0);
  assert.equal(control.inert, false);
  assert.ok(animations.every(row => row.cancelled));
  const start = animations.length;
  assert.equal(morph.run('collapsing', projection, () => { closed++; }), true);
  assert.equal(animations[start].frames[0].d, expanded);
  assert.equal(animations[start].frames.at(-1).d, collapsed);
  assert.equal(closed, 0, 'map disposal must wait for the fold');
  map.fire('pointerdown');
  assert.equal(closed, 1, 'user map input interrupts without losing local lifecycle completion');
  assert.equal(morph.running(), false);
  morph.cancel(); assert.equal(closed, 1);
  motion.matches = true;
  const count = animations.length;
  assert.equal(morph.run('expanding', projection), false);
  assert.equal(morph.metrics().reason, 'reduced-motion');
  assert.equal(animations.length, count);
  motion.matches = false;
  morph.run('collapsing', projection, () => { closed++; });
  morph.update({ id: 'different-route' }, false);
  assert.equal(closed, 2, 'a new selected route must not inherit the previous animation');
  assert.equal(morph.running(), false); assert.equal(dom.timers.size, 0);
  morph.destroy();
});
test('Admin Google setup preserves private keys, refuses stale saves and requires exact readback', async () => {
  const configured = { serverKeyFile: 'private-fixture-file', browserKey: 'browser-key-fixture-value', vectorMapId: 'fixture-vector' };
  let saved = null, dropWrites = false;
  const setup = createNavigatorSettings({ rootDir: path.join(os.tmpdir(), 'navigator-settings-fixture'), config: configured,
    readFile(file) {
      if (file === configured.serverKeyFile) return 'server-key-fixture-value';
      if (saved) return saved;
      throw Object.assign(Error('not found'), { code: 'ENOENT' });
    },
    async writeFile({ content, durable }) {
      assert.equal(durable, true);
      if (!dropWrites) saved = content;
    },
  });
  const initial = await setup.settings('get', {}, () => {});
  assert.equal(initial.configured, true);
  assert.doesNotMatch(JSON.stringify(initial), /server-key-fixture|browser-key-fixture/);
  const updated = await setup.settings('update', { expectedRevision: initial.revision,
    values: { serverKey: '', browserKey: '', vectorMapId: 'new-map' } }, () => {});
  assert.equal(setup.read().serverKey, 'server-key-fixture-value', 'blank preserves existing private configuration');
  assert.equal(updated.vectorMapId, 'new-map');
  assert.doesNotMatch(JSON.stringify(projectNavigatorSettings({ ...updated, serverKey: 'secret-tripwire' })), /secret-tripwire/);
  await assert.rejects(setup.settings('update', { expectedRevision: initial.revision, values: {} }, () => {}), /changed/);
  await assert.rejects(setup.settings('update', { expectedRevision: updated.revision,
    values: { vectorMapId: 'https://not-a-map-id.invalid' } }, () => {}), /valid vector/);
  await assert.rejects(setup.settings('update', { expectedRevision: updated.revision, values: {} }, () => { throw Error('revoked'); }), /revoked/);
  dropWrites = true;
  await assert.rejects(setup.settings('update', { expectedRevision: updated.revision,
    values: { vectorMapId: 'noop-tripwire' } }, () => {}), /readback/);
  dropWrites = false;
  const removed = await setup.settings('update', { expectedRevision: updated.revision, values: {}, clearKeys: true }, () => {});
  assert.equal(removed.configured, false);
  assert.equal(setup.read().serverKey, '', 'removed keys must not fall back to the previous native key file');
});
test('shared saved locations migrate key-only settings, preserve keys and reject invalid or stale replacements', async () => {
  let saved = JSON.stringify({ version: 1, values: { serverKey: 'fixture-private-server', browserKey: 'fixture-private-browser', vectorMapId: '' } });
  const setup = createNavigatorSettings({ rootDir: path.join(os.tmpdir(), 'navigator-places-fixture'),
    readFile: () => saved, async writeFile({ content }) { saved = content; } });
  const initial = await setup.settings('get', {}, () => {});
  assert.deepEqual(initial.savedPlaces, []);
  const locations = [{ name: 'Home', address: 'Example Street 1, Example City' },
    { name: 'Work', address: 'Example Avenue 2, Example City' }, { name: 'Gym', address: 'Example Road 3' }];
  const updated = await setup.settings('update', { expectedRevision: initial.revision, values: { savedPlaces: locations } }, () => {});
  assert.deepEqual(projectNavigatorSettings(updated).savedPlaces, locations);
  assert.equal(setup.read().serverKey, 'fixture-private-server');
  assert.doesNotMatch(JSON.stringify(updated), /fixture-private-server|fixture-private-browser/);
  for (const places of [[locations[0], { ...locations[1], name: 'HOME' }], [{ name: 'Current location', address: 'Example Road' }],
    [{ name: 'Home', address: '' }], Array(21).fill(locations[0]), [{ name: 'Home', address: 'Example Road', extra: true }]]) {
    await assert.rejects(setup.settings('update', { expectedRevision: updated.revision, values: { savedPlaces: places } }, () => {}), /location|address/i);
  }
  await assert.rejects(setup.settings('update', { expectedRevision: initial.revision, values: { savedPlaces: [] } }, () => {}), /changed/);
  assert.deepEqual(setup.read().savedPlaces, locations);
  const removed = await setup.settings('update', { expectedRevision: updated.revision, values: { savedPlaces: [] } }, () => {});
  assert.deepEqual(removed.savedPlaces, []);
  assert.equal(removed.serverKeyConfigured, true);
});
test('saved names resolve privately, preserve legacy aliases and keep ambiguous destinations in the original request', async () => {
  const f = fixture({ savedPlaces: [{ name: 'Home', address: 'Example Street 1' }],
    symbolicPlaces: { WORK: destination.coordinates, HOME: destination.coordinates } });
  f.provider.geocode = async query => {
    assert.equal(query, 'Example Street 1', 'only the exact private saved address reaches geocoding');
    return [{ ...destination, id: 'resolved-home', formattedAddress: 'Example Street 1' }];
  };
  const result = await f.change({ operation: 'calculate-route', origin, destination: 'my home' });
  assert.equal(result.state.journey.destination.symbolicName, 'Home');
  const snapshot = projectToolReceipt(await f.execute({ operation: 'snapshot' }));
  assert.deepEqual(snapshot.savedPlaceNames, ['Home', 'WORK']);
  const work = await f.change({ operation: 'calculate-route', origin, destination: 'WORK' });
  assert.equal(work.state.journey.destination.source, 'private configuration');
  f.provider.geocode = async () => [{ ...origin, id: 'first-home' }, { ...destination, id: 'second-home' }];
  const ambiguous = await f.change({ operation: 'calculate-route', origin, destination: 'Home' });
  assert.equal(ambiguous.result.clarificationRequired, true);
  const selected = await f.change({ operation: 'select-place', placeId: 'second-home' });
  assert.deepEqual(selected.state.journey.destination.coordinates, destination.coordinates);
  const empty = fixture();
  await assert.rejects(empty.change({ operation: 'calculate-route', origin, destination: 'HOME' }), /not configured/);
  assert.equal(empty.routes(), 0);
});
test('Admin lookup is read-only, revision-bound and persists exact selected coordinates for routes without geocoding', async () => {
  let saved = JSON.stringify({ version: 1, values: { serverKey: 'fixture-private-server', browserKey: '', vectorMapId: '' } });
  let writes = 0, lookupCalls = 0, duringLookup = async () => {};
  const setup = createNavigatorSettings({ rootDir: path.join(os.tmpdir(), 'navigator-lookup-fixture'),
    readFile: () => saved, async writeFile({ content }) { writes++; saved = content; },
    createProvider: ({ readKey }) => ({ async searchPlaces(query, bounds, preferences, signal, assertCurrent) {
      lookupCalls++; assertCurrent(); signal?.throwIfAborted();
      assert.equal(readKey(), 'fixture-private-server');
      assert.equal(query, 'Example Street'); assert.equal(bounds, null); assert.deepEqual(preferences, {});
      await duringLookup();
      return [{ id: 'chosen-google-place', name: 'Example house', formattedAddress: 'Example Street 1',
        coordinates: destination.coordinates }];
    } }),
  });
  const initial = await setup.settings('get', {}, () => {});
  const input = { query: 'Example Street', expectedRevision: initial.revision };
  const lookup = projectNavigatorLookup({ ...await setup.settings('lookup', input, () => {}), serverKey: 'secret-tripwire' }, input);
  assert.equal(writes, 0, 'looking up an address must not save settings or mutate a journey');
  assert.equal(lookup.revision, initial.revision);
  assert.doesNotMatch(JSON.stringify(lookup), /fixture-private-server|secret-tripwire/);
  assert.throws(() => projectNavigatorLookup({ ...lookup, query: 'wrong search' }, input), /could not be confirmed/);
  assert.throws(() => projectNavigatorLookup({ ...lookup, places: [{ ...lookup.places[0], coordinates: { latitude: 91, longitude: 0 } }] }, input), /latitude/);
  const pin = { name: 'Home', address: lookup.places[0].address, placeId: lookup.places[0].placeId,
    coordinates: lookup.places[0].coordinates };
  const updated = await setup.settings('update', { expectedRevision: initial.revision, values: { savedPlaces: [pin] } }, () => {});
  assert.deepEqual(projectNavigatorSettings(updated).savedPlaces, [pin]);
  assert.deepEqual(setup.read().savedPlaces, [pin], 'private settings readback retains exact coordinates and Google place ID');
  const f = fixture({ savedPlaces: setup.read().savedPlaces });
  f.provider.geocode = async () => { throw Error('saved coordinates must bypass geocoding'); };
  const route = await f.change({ operation: 'calculate-route', origin, destination: 'Home' });
  assert.deepEqual(route.state.journey.destination.coordinates, destination.coordinates);
  assert.equal(route.state.journey.destination.providerRef, 'chosen-google-place');
  await assert.rejects(setup.settings('lookup', input, () => {}), /changed/);
  assert.equal(lookupCalls, 1, 'stale setup is rejected before contacting Google');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(setup.settings('lookup', { ...input, expectedRevision: updated.revision }, () => {}, controller.signal), /abort/i);
  duringLookup = () => setup.settings('update', { expectedRevision: updated.revision, values: { savedPlaces: [] } }, () => {});
  await assert.rejects(setup.settings('lookup', { ...input, expectedRevision: updated.revision }, () => {}), /changed/);
  const current = await setup.settings('get', {}, () => {});
  for (const invalid of [{ ...pin, coordinates: undefined }, { ...pin, coordinates: { latitude: 99, longitude: 0 } },
    { name: 'Home', address: pin.address, placeId: pin.placeId }, { ...pin, placeId: '' }]) {
    await assert.rejects(setup.settings('update', { expectedRevision: current.revision, values: { savedPlaces: [invalid] } }, () => {}), /location|coordinate|latitude|place ID/i);
  }
});
test('current location requires a recent explicit observation and never aliases Home or enters model coordinates', async () => {
  const f = fixture();
  await f.execute({ operation: 'snapshot' });
  await assert.rejects(f.change({ operation: 'calculate-route', origin: 'CURRENT_LOCATION', destination }), /Use my location/);
  const position = { coordinates: origin.coordinates, observedAt: new Date(at).toISOString() };
  const selected = await f.change({ operation: 'update-journey', currentLocation: position });
  assert.equal(selected.currentLocation.available, true);
  assert.equal(selected.state.journey, null, 'consent does not plan a route');
  const projected = projectToolReceipt(selected);
  assert.equal(projected.currentLocation.observedAt, position.observedAt);
  assert.doesNotMatch(JSON.stringify(projected), /coordinates|latitude|longitude/);
  await assert.rejects(f.change({ operation: 'calculate-route', origin: 'HOME', destination }), /not configured/);
  const route = await f.change({ operation: 'calculate-route', origin: 'CURRENT_LOCATION', destination });
  assert.deepEqual(route.state.journey.origin.coordinates, origin.coordinates);
  f.advance(900000);
  assert.equal((await f.execute({ operation: 'snapshot' })).currentLocation.available, false);
  await assert.rejects(f.change({ operation: 'calculate-route', origin: 'CURRENT_LOCATION', destination }), /Use my location/);
  await assert.rejects(f.change({ operation: 'update-journey', currentLocation: position }), /expired/);
  await assert.rejects(f.change({ operation: 'update-journey', currentLocation: { ...position,
    observedAt: new Date(at + 960001).toISOString() } }), /expired/);
  const cleared = await f.change({ operation: 'clear' });
  assert.equal(cleared.currentLocation.available, false);
  assert.equal(cleared.state.currentLocation, null);
});
test('new destinations default to current position while explicit origins and route-only follow-ups are preserved', async () => {
  const f = fixture();
  await assert.rejects(f.change({ operation: 'calculate-route', destination }), /Use my location/);
  assert.equal(f.routes(), 0, 'missing browser consent cannot request a provider route');
  await f.change({ operation: 'update-journey', currentLocation: {
    coordinates: origin.coordinates, observedAt: new Date(at).toISOString(),
  } });
  let receipt = await f.change({ operation: 'calculate-route', destination });
  assert.equal(receipt.state.journey.origin.id, 'CURRENT_LOCATION');
  assert.deepEqual(receipt.state.journey.origin.coordinates, origin.coordinates);
  const explicit = { name: 'Explicit from', coordinates: { latitude: 51, longitude: 3 } };
  receipt = await f.change({ operation: 'calculate-route', origin: explicit, destination });
  assert.equal(receipt.state.journey.origin.name, explicit.name);
  receipt = await f.change({ operation: 'compare-route-options' });
  assert.equal(receipt.state.journey.origin.name, explicit.name, 'route-only changes must not replace an explicit origin');
  receipt = await f.change({ operation: 'calculate-route', destination: origin });
  assert.equal(receipt.state.journey.origin.id, 'CURRENT_LOCATION', 'a new destination must not inherit the previous explicit origin');
  const latest = { latitude: 50, longitude: 2 };
  await f.change({ operation: 'update-journey', currentLocation: {
    coordinates: latest, observedAt: new Date(at).toISOString(),
  } });
  receipt = await f.change({ operation: 'compare-route-options' });
  assert.deepEqual(receipt.state.journey.origin.coordinates, latest, 'current-position follow-ups use the newest observation');
  f.advance(900000);
  await assert.rejects(f.change({ operation: 'compare-route-options' }), /Use my location/);
  await assert.rejects(f.change({ operation: 'calculate-route', destination }), /Use my location/);
  receipt = await f.change({ operation: 'calculate-route', origin: explicit, destination });
  assert.equal(receipt.state.journey.origin.name, explicit.name, 'from-to routes do not require browser positioning');
});
test('Navigator Admin icon controls save through the real contract without rendering saved keys', async () => {
  const dom = fixtureDom();
  const form = dom.document.createElement('div'); form.setAttribute('data-navigator-admin', '');
  const fields = {};
  for (const name of ['serverKey', 'browserKey', 'vectorMapId', 'clearKeys']) {
    fields[name] = dom.document.createElement('input'); fields[name].setAttribute('name', name); form.append(fields[name]);
  }
  const controls = dom.document.createElement('div'); controls.setAttribute('data-navigator-admin-controls', '');
  const status = dom.document.createElement('p'); status.setAttribute('role', 'status');
  const places = dom.document.createElement('div'); places.setAttribute('data-navigator-saved-places', '');
  const addPlace = dom.document.createElement('button'); addPlace.setAttribute('data-navigator-add-place', '');
  form.append(places, addPlace, controls, status); dom.document.body.append(form);
  let saved = JSON.stringify({ version: 1, values: { serverKey: 'fixture-admin-server-key', browserKey: '', vectorMapId: '' } });
  const setup = createNavigatorSettings({ rootDir: path.join(os.tmpdir(), 'navigator-admin-fixture'),
    readFile() { if (!saved) throw Object.assign(Error('missing'), { code: 'ENOENT' }); return saved; },
    async writeFile({ content }) { saved = content; },
    createProvider: () => ({ async searchPlaces(query) {
      return [{ id: 'fixture-place-id', name: 'Example house', formattedAddress: query + ' 1', coordinates: origin.coordinates }];
    } }),
  });
  let calls = 0, rejectSave = false, holdLookup = false, releaseLookup;
  dom.globals.fetch = async (url, request) => {
    calls++;
    const action = url.split('/').pop();
    assert.equal(request.cache, 'no-store'); assert.equal(request.credentials, 'same-origin');
    if (action === 'update' && rejectSave) return { ok: false, json: async () => ({ message: 'Setup changed; reload before saving.' }) };
    if (action === 'lookup' && holdLookup) await new Promise(resolve => { releaseLookup = resolve; });
    return { ok: true, json: async () => setup.settings(action, JSON.parse(request.body), () => {}) };
  };
  dom.globals.AbortSignal = AbortSignal;
  const { mountNavigatorAdmin } = dom.load('navigatorAdmin.js', ['mountNavigatorAdmin']);
  mountNavigatorAdmin(dom.document.body, async () => ({ 'Content-Type': 'application/json' })); await settle();
  assert.equal(calls, 1);
  assert.match(status.textContent, /not configured/);
  addPlace.fire('click');
  const [name, address] = places.querySelectorAll('input');
  name.value = 'Home'; address.value = 'Old Street'; address.fire('input');
  holdLookup = true;
  const debounce = [...dom.timers.values()].find(timer => timer.delay === 400);
  assert.ok(debounce, 'typing schedules a bounded debounced lookup');
  debounce.callback(); await settle();
  address.value = 'Example Street'; address.fire('input');
  releaseLookup(); holdLookup = false; await settle();
  assert.equal(places.querySelector('.navigator-location-results').children.length, 0, 'late results for the old input are ignored');
  dom.button(places, 'Look up saved location').fire('click'); await settle();
  assert.equal(places.querySelector('.navigator-location-results').children.length, 1);
  places.querySelector('.navigator-location-results').querySelector('button').fire('click');
  fields.serverKey.value = 'fixture-admin-server-key'; fields.browserKey.value = 'fixture-admin-browser-key';
  fields.vectorMapId.value = 'fixture-map';
  const save = dom.button(form, 'Save Navigator setup');
  assert.ok(save.querySelector('svg'));
  save.fire('click'); await settle();
  assert.equal(setup.read().vectorMapId, 'fixture-map');
  assert.deepEqual(setup.read().savedPlaces, [{ name: 'Home', address: 'Example Street 1',
    placeId: 'fixture-place-id', coordinates: origin.coordinates }]);
  assert.equal(fields.serverKey.value, ''); assert.equal(fields.browserKey.value, '');
  assert.doesNotMatch(form.textContent, /fixture-admin-server-key|fixture-admin-browser-key/);
  rejectSave = true; fields.vectorMapId.value = 'unsaved-draft';
  places.querySelectorAll('input')[0].value = 'My Home';
  save.fire('click'); await settle();
  assert.match(status.textContent, /changed/);
  assert.equal(fields.vectorMapId.value, 'unsaved-draft');
  assert.equal(places.querySelectorAll('input')[0].value, 'My Home');
  const count = calls;
  places.querySelectorAll('input')[1].value = 'Unsaved address'; places.querySelectorAll('input')[1].fire('input');
  save.fire('click'); await settle();
  assert.match(status.textContent, /Choose a lookup result/);
  assert.equal(calls, count, 'editing an address invalidates the previously pinned coordinates');
  assert.equal(places.querySelectorAll('input')[1].value, 'Unsaved address');
  dom.button(places, 'Remove saved location').fire('click');
  assert.equal(places.children.length, 0);
  mountNavigatorAdmin(dom.document.body, async () => ({}));
  assert.equal(calls, count, 'repeated mounting must not duplicate requests or event handlers');
});
function mapDom() {
  const dom = fixtureDom();
  const createElement = dom.document.createElement;
  dom.document.createElement = tag => {
    const element = createElement(tag);
    Object.defineProperty(element, 'parentElement', { get: () => element.parent });
    element.size = { width: 640, height: 400 };
    element.getBoundingClientRect = () => element.className === 'frost-navigator-map-viewport'
      ? element.parent?.getBoundingClientRect() || { width: 0, height: 0 } : element.size;
    element.checkVisibility = () => {
      for (let node = element; node; node = node.parent) {
        if (node.hidden || node.style.display === 'none' || node.style.visibility === 'hidden' || node.style.opacity === '0') return false;
      }
      return true;
    };
    return element;
  };
  const observers = new Set();
  dom.document.defaultView = {
    addEventListener: dom.globals.window.addEventListener,
    removeEventListener: dom.globals.window.removeEventListener,
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; observers.add(this); }
      observe(target) { this.target = target; }
      disconnect() { observers.delete(this); }
    },
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback; observers.add(this); }
      observe(target) { this.target = target; }
      disconnect() { observers.delete(this); }
    },
  };
  dom.observers = observers;
  dom.globals.console = { ...console };
  dom.layout = () => { for (const observer of [...observers]) observer.callback(); };
  dom.host = () => {
    const host = dom.document.createElement('div');
    dom.document.body.append(host);
    return host;
  };
  dom.document.head = dom.document.createElement('head');
  dom.document.querySelectorAll = selector => [...dom.document.head.querySelectorAll(selector), ...dom.document.body.querySelectorAll(selector)];
  return dom;
}
test('retired mapdebug flags cannot change map behavior or create repeated diagnostic timers', async () => {
  for (const flag of ['', 'baseline', 'novisuals', 'nomarkers', 'nocss', 'nocarmap', 'noloader',
    'unknown', 'novisuals&mapdebug=nomarkers']) {
    const dom = mapDom(), libraries = [], logs = [], instances = [];
    let visualCalls = 0;
    const maps = {
      importLibrary: async name => {
        libraries.push(name);
        return { ColorScheme: { DARK: 'DARK' }, RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } };
      },
      Map: class {
        constructor(viewport, options) { this.rendering = options.renderingType; instances.push(this); this.viewport = viewport; }
        getRenderingType() { return this.rendering; }
        getMapCapabilities() { return { isWebGLOverlayViewAvailable: true, isAdvancedMarkersAvailable: false }; }
        addListener(name, callback) { this[name] = callback; return { remove() {} }; }
        unbindAll() {}
      },
      event: { clearInstanceListeners() {} },
    };
    dom.globals.globalThis = { location: { search: flag ? '?mapdebug=' + flag : '' }, google: { maps } };
    dom.globals.console = { log: line => logs.push(line), warn() {}, error() {} };
    dom.globals.createNavigatorVisuals = async () => {
      visualCalls++;
      return { destroy() {}, quality() {}, activity() {}, visible() {} };
    };
    const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
    const host = dom.host();
    host.style.filter = 'blur(1px)'; host.style.opacity = '.7';
    const pending = createNavigatorMap(host, { configured: true, browserKey: 'secret-key-tripwire', vectorMapId: 'private-id-tripwire' });
    const script = dom.document.head.querySelector('script');
    const url = new URL(script.src);
    assert.equal(url.searchParams.get('v'), 'quarterly');
    dom.globals.globalThis[url.searchParams.get('callback')]();
    const api = await pending;
    await settle();
    assert.equal(libraries.includes('marker'), true, flag);
    assert.equal(visualCalls, 0, 'a provisional VECTOR/capability report must wait for first idle');
    instances[0].idle();
    await settle();
    assert.equal(visualCalls, 1, flag);
    assert.equal(host.style.filter, 'blur(1px)'); assert.equal(host.style.opacity, '.7');
    assert.deepEqual(logs, ['[Frost] map Navigator VECTOR']);
    assert.doesNotMatch(logs.join('\n'), /secret-key-tripwire|private-id-tripwire/);
    api.destroy();
    assert.equal(dom.timers.size, 0);
    assert.equal(dom.observers.size, 0);
  }
});
test('one map per role survives refresh, rehosting and stale release; quota stops all further creation', async () => {
  const dom = mapDom(), instances = [], statuses = [], logs = [], forwarded = [];
  dom.globals.console = { log: line => logs.push(line), warn() {}, error: (...args) => forwarded.push(args) };
  const maps = {
    importLibrary: async () => ({ ColorScheme: { DARK: 'DARK' }, RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } }),
    Map: class {
      constructor(viewport, options) { this.viewport = viewport; this.options = options; this.listeners = new Map(); instances.push(this); }
      getRenderingType() { return this.options.renderingType; }
      getMapCapabilities() { return {}; }
      addListener(name, callback) { this.listeners.set(name, callback); return { remove() {} }; }
      getZoom() { return 7; }
      setZoom() { assert.fail('quota must stop map operations'); }
    },
    event: { clearInstanceListeners() { assert.fail('consumer release must retain the document-owned map'); } },
  };
  dom.globals.globalThis = { google: { maps } };
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
  const config = { configured: true, browserKey: 'key-tripwire', vectorMapId: 'id-tripwire' };
  const firstHost = dom.host();
  const firstPending = createNavigatorMap(firstHost, config);
  const script = dom.document.head.querySelector('script');
  dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
  const first = await firstPending, viewport = firstHost.children[0];
  const nextHost = dom.host();
  const next = await createNavigatorMap(nextHost, config, { onVisualStatus: value => statuses.push(value) });
  assert.equal(firstHost.children.length, 0);
  assert.equal(nextHost.children[0], viewport, 'reuse must move the actual Google viewport, not a new empty div');
  first.destroy();
  assert.equal(nextHost.children[0], viewport, 'an obsolete widget cannot detach the current map consumer');
  next.destroy();
  const refreshed = await createNavigatorMap(firstHost, config, { onVisualStatus: value => statuses.push(value) });
  assert.equal(firstHost.children[0], viewport);
  const car = await createNavigatorMap(dom.host(), config, { enhanced: false });
  assert.equal(instances.length, 2);
  assert.equal(instances[1].options.renderingType, 'RASTER');
  assert.equal(dom.document.head.querySelectorAll('script').length, 1);
  dom.globals.console.error('An unrelated OverQuotaMapError quotation');
  assert.notEqual(statuses.at(-1), 'quota', 'only the actual SDK error record can latch quota');
  dom.globals.console.error('Google Maps JavaScript API error: OverQuotaMapError\nhttps://developers.google.com/maps/documentation/javascript/error-messages');
  assert.equal(statuses.at(-1), 'quota');
  assert.equal(forwarded.length, 2, 'observing quota cannot suppress the original console errors');
  refreshed.zoom(1);
  await assert.rejects(createNavigatorMap(dom.host(), config), /Map quota reached/);
  await assert.rejects(createNavigatorMap(dom.host(), config, { enhanced: false }), /Map quota reached/);
  assert.equal(instances.length, 2);
  assert.deepEqual(logs, ['[Frost] map Navigator VECTOR', '[Frost] map Car RASTER']);
  assert.doesNotMatch(logs.join('\n'), /key-tripwire|id-tripwire/);
  refreshed.destroy(); car.destroy();
  assert.equal(dom.timers.size, 0); assert.equal(dom.observers.size, 0);
});
for (const phase of ['sdk', 'viewport']) {
  test(`active waiter takes over a map cancelled before ${phase} readiness without another map load`, async () => {
    const dom = mapDom(), instances = [];
    let active = true;
    dom.globals.globalThis = { google: { maps: {
      importLibrary: async () => ({ ColorScheme: { DARK: 'DARK' }, RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } }),
      Map: class {
        constructor(viewport, options) { this.viewport = viewport; this.options = options; instances.push(this); }
        getRenderingType() { return this.options.renderingType; }
        getMapCapabilities() { return {}; }
        addListener() { return { remove() {} }; }
      },
    } } };
    const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
    const configuration = { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' };
    const firstHost = dom.host(), secondHost = dom.host();
    firstHost.size = { width: 0, height: 0 };
    const first = createNavigatorMap(firstHost, configuration, { shouldMount: () => active });
    const script = dom.document.head.querySelector('script');
    const ready = dom.globals.globalThis[new URL(script.src).searchParams.get('callback')];
    if (phase === 'viewport') {
      ready(); await settle();
      assert.equal(dom.observers.size, 2, 'the first caller must actually be waiting for viewport readiness');
    }
    const second = createNavigatorMap(secondHost, configuration, { shouldMount: () => true });
    active = false;
    if (phase === 'sdk') ready();
    else dom.layout();
    assert.equal(await first, null);
    const map = await second;
    assert.ok(map, `${phase}: an active waiter must not inherit the cancelled owner's null result`);
    assert.equal(instances.length, 1, 'handoff before construction consumes only the eventual active map load');
    assert.equal(instances[0].viewport.parentElement, secondHost);
    assert.equal(firstHost.children.length, 0);
    assert.equal(dom.document.head.querySelectorAll('script').length, 1);
    map.destroy();
    assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
  });
}
test('joined callers cannot retry SDK or constructor errors after a pending slot rejects', async () => {
  for (const phase of ['sdk', 'constructor']) {
    const dom = mapDom();
    let constructions = 0, imports = 0;
    dom.globals.globalThis = { google: { maps: {
      importLibrary: async () => {
        imports++;
        if (phase === 'sdk') throw new Error('SDK tripwire');
        return { ColorScheme: { DARK: 'DARK' }, RenderingType: { VECTOR: 'VECTOR' } };
      },
      Map: class { constructor() { constructions++; throw new Error('constructor tripwire'); } },
    } } };
    const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
    const configuration = { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' };
    const first = createNavigatorMap(dom.host(), configuration);
    const second = createNavigatorMap(dom.host(), configuration);
    const settled = Promise.allSettled([first, second]);
    const script = dom.document.head.querySelector('script');
    dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
    for (const result of await settled) {
      assert.equal(result.status, 'rejected');
      assert.match(result.reason.message, /tripwire/);
    }
    const originalImports = imports;
    await assert.rejects(createNavigatorMap(dom.host(), configuration), /tripwire/);
    assert.equal(imports, originalImports, 'a rejected SDK/constructor slot cannot be retried');
    assert.equal(constructions, phase === 'sdk' ? 0 : 1);
    assert.equal(dom.document.head.querySelectorAll('script').length, 1);
    assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
  }
});
test('standard and vector maps initialize with the stock dark color scheme', async () => {
  for (const [vectorMapId, enhanced, renderer] of [
    ['', true, 'fixture-raster-rendering'],
    ['fixture-vector', true, 'fixture-vector-rendering'],
    ['fixture-vector', false, 'fixture-raster-rendering'],
  ]) {
  const dom = mapDom();
  const constructed = [], libraries = [];
  dom.globals.globalThis = { google: { maps: {
    importLibrary: async name => {
      libraries.push(name);
      return name === 'core' ? { ColorScheme: { DARK: 'fixture-dark-scheme' } }
        : name === 'maps' ? { RenderingType: { VECTOR: 'fixture-vector-rendering', RASTER: 'fixture-raster-rendering' } } : {};
    },
    Map: class {
      constructor(_host, options) { constructed.push(options); }
      addListener() { return { remove() {} }; }
      getRenderingType() { return 'fixture-vector-rendering'; }
      getMapCapabilities() { return { isWebGLOverlayViewAvailable: true }; }
      unbindAll() {}
    },
    event: { clearInstanceListeners() {} },
  } } };
  dom.globals.createNavigatorVisuals = async (_map, _maps, options) => {
    options.onStatus('unavailable');
    return { destroy() {}, quality() {}, activity() {} };
  };
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
    const host = dom.host();
    const pending = createNavigatorMap(host, { configured: true, browserKey: 'fixture-key', vectorMapId }, { enhanced });
    if (!constructed.length) {
      const script = dom.document.head.querySelector('script');
      const callback = new URL(script.src).searchParams.get('callback');
      await settle();
      assert.equal(constructed.length, 0, 'script download is not asynchronous SDK readiness');
      dom.globals.globalThis[callback]();
      assert.equal(dom.globals.globalThis[callback], undefined, 'readiness callback must be removed');
    }
    const map = await pending;
    assert.equal(constructed.at(-1).center, undefined, 'missing location must not invent a 0,0 center');
    assert.equal(constructed.at(-1).zoom, undefined, 'missing location must not select world zoom');
    assert.equal(constructed.at(-1).colorScheme, 'fixture-dark-scheme',
      'the color scheme must be set at construction; changing it later has no effect');
    assert.equal(constructed.at(-1).mapId, vectorMapId || undefined);
    assert.equal(constructed.at(-1).renderingType, renderer);
    map.destroy();
    assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
  const obsoleteHost = dom.document.createElement('div');
  assert.equal(await createNavigatorMap(obsoleteHost,
    { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' },
    { shouldMount: () => false }), null);
  assert.equal(constructed.length, 1, 'cancelled mounts must never construct a Google map');
  assert.ok(libraries.includes('core'));
  }
});
test('map construction waits for attached visible non-zero layout and cancels or times out cleanly', async () => {
  const dom = mapDom(), constructed = [];
  dom.globals.globalThis = { google: { maps: {
    importLibrary: async () => ({ ColorScheme: { DARK: 'DARK' }, RenderingType: { RASTER: 'RASTER' } }),
    Map: class {
      constructor(viewport) {
        assert.equal(viewport.isConnected, true); assert.equal(viewport.checkVisibility(), true);
        assert.ok(viewport.getBoundingClientRect().width > 0 && viewport.getBoundingClientRect().height > 0);
        constructed.push(this);
      }
      addListener() { return { remove() {} }; }
      getRenderingType() { return 'RASTER'; }
      getMapCapabilities() { return {}; }
      unbindAll() {}
    },
    event: { clearInstanceListeners() {} },
  } } };
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
  const create = (host, shouldMount = () => true, enhanced = false) => createNavigatorMap(host,
    { configured: true, browserKey: 'fixture-key' }, { enhanced, shouldMount });
  const host = dom.host();
  host.remove(); host.size.width = 0; host.size.height = 0; host.hidden = true;
  const pending = create(host);
  const script = dom.document.head.querySelector('script');
  dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
  await settle();
  assert.equal(constructed.length, 0); assert.equal(dom.observers.size, 2);
  dom.document.body.append(host); dom.layout(); await settle();
  assert.equal(constructed.length, 0, 'attachment alone is not a layout control');
  host.size = { width: 600, height: 400 }; dom.layout(); await settle();
  assert.equal(constructed.length, 0, 'non-zero dimensions cannot authorize a hidden viewport');
  host.hidden = false; host.style.visibility = 'hidden'; dom.layout(); await settle();
  assert.equal(constructed.length, 0);
  host.style.visibility = 'visible'; host.style.opacity = '0'; dom.layout(); await settle();
  assert.equal(constructed.length, 0, 'transparent ancestors are not visible');
  host.style.opacity = '1';
  const poll = [...dom.timers.values()].find(timer => timer.delay === 100);
  poll.callback();
  const map = await pending;
  assert.equal(constructed.length, 1); assert.equal(dom.observers.size, 0);
  assert.equal(dom.timers.size, 0, 'the resolving poll must not reschedule itself');
  map.destroy();
  let mounted = true;
  const cancelled = dom.host(); cancelled.size.width = 0;
  const obsolete = create(cancelled, () => mounted, true);
  await settle(); mounted = false; dom.layout();
  assert.equal(await obsolete, null); assert.equal(cancelled.children.length, 0);
  assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
  const hidden = dom.host(); hidden.style.display = 'none';
  const timedOut = create(hidden, () => true, true);
  const rejected = assert.rejects(timedOut, /viewport did not become visible/);
  await settle();
  [...dom.timers.values()].find(timer => timer.delay === 10000).callback();
  await rejected;
  assert.equal(hidden.children.length, 0); assert.equal(constructed.length, 1);
  assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
});
test('initial vector fallback retains a usable raster map without constructing a destructive retry', async () => {
    const dom = mapDom(), statuses = [], instances = [], released = [], selections = [], markers = [], lines = [];
    const host = dom.host();
    dom.globals.globalThis = { google: { maps: {
      importLibrary: async () => ({ ColorScheme: { DARK: 'DARK' }, RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } }),
      Map: class {
        constructor(viewport, options) {
          assert.equal(options.renderingType, 'VECTOR'); assert.equal(options.colorScheme, 'DARK');
          assert.equal(viewport.isConnected, true); assert.ok(viewport.getBoundingClientRect().width > 0);
          this.rendering = 'RASTER'; this.listeners = new Map(); instances.push(this);
        }
        getRenderingType() { return this.rendering; }
        getMapCapabilities() { return {}; }
        addListener(name, callback) { this.listeners.set(name, callback); return { remove: () => this.listeners.delete(name) }; }
        unbindAll() { this.unbound = true; }
        fitBounds() {}
        getZoom() { return this.zoom || 10; }
        setZoom(value) { this.zoom = value; }
        setOptions(options) { this.options = options; }
      },
      LatLngBounds: class { extend() {} isEmpty() { return false; } },
      LatLng: class {},
      OverlayView: fallbackMarkerFixture({ append(button) { markers.push(button); } }),
      Polyline: class {
        constructor(options) { this.options = options; lines.push(this); }
        addListener() {}
        setMap(value) { this.map = value; }
      },
      event: { clearInstanceListeners(map) { released.push(map); } },
    } } };
    dom.globals.createNavigatorVisuals = () => assert.fail('raster must not initialize WebGL overlays');
    const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
    const pending = createNavigatorMap(host, { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' },
      { onSelect: value => selections.push(value), onVisualStatus: value => statuses.push(value) });
    const script = dom.document.head.querySelector('script');
    dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
    const map = await pending;
    assert.equal(instances.length, 1); assert.equal(statuses.at(-1), 'raster');
    assert.equal(host.children.length, 1); assert.equal(released.length, 0);
    const f = fixture();
    await f.change({ operation: 'calculate-route', origin, destination });
    map.update(f.state().journey);
    assert.ok(lines.length > 0); assert.equal(markers.length, 2);
    markers[0].fire('click');
    assert.equal(selections[0].kind, 'place');
    map.zoom(2); assert.equal(instances[0].zoom, 12);
    map.drivingSafe(true); assert.equal(instances[0].options.gestureHandling, 'none');
    map.drivingSafe(false); assert.equal(instances[0].options.gestureHandling, 'cooperative');
    map.quality(0); map.activity('checking');
    instances[0].listeners.get('renderingtype_changed')();
    instances[0].listeners.get('mapcapabilities_changed')();
    await settle();
    assert.equal(instances.length, 1); assert.equal(host.children.length, 1);
    assert.equal(statuses.at(-1), 'raster');
    map.destroy(); map.destroy();
    assert.equal(released.filter(value => value === instances[0]).length, 0,
      'releasing a widget lease retains its one document-owned Google map');
    assert.ok(instances.every(instance => instance.listeners.size > 0 && !instance.unbound));
    assert.equal(host.children.length, 0);
    assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
    assert.ok(Object.values(host.listeners).every(listeners => listeners.length === 0));
});
test('late raster fallback preserves the map and releases only enhanced graphics', async () => {
  const dom = mapDom();
  let overlayAvailable = true, instances = 0, disposed = 0, visualOptions;
  const maps = [], statuses = [], released = [];
  dom.globals.globalThis = { google: { maps: {
    importLibrary: async name => name === 'core' ? { ColorScheme: { DARK: 'DARK' } }
      : name === 'maps' ? { RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } } : {},
    Map: class {
      constructor(_host, options) { this.rendering = options.renderingType; this.listeners = new Map(); maps.push(this); }
      getRenderingType() { return this.rendering; }
      getMapCapabilities() { return { isWebGLOverlayViewAvailable: overlayAvailable }; }
      unbindAll() {}
      addListener(name, callback) {
        this.listeners.set(name, callback);
        return { remove: () => this.listeners.delete(name) };
      }
    },
    event: { clearInstanceListeners(map) { released.push(map); } },
  } } };
  dom.globals.createNavigatorVisuals = async (_map, _maps, options) => {
    instances++; visualOptions = options;
    options.onStatus('ready');
    return { destroy() { disposed++; }, quality() {}, activity() {} };
  };
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
  const create = () => {
    const host = dom.host();
    return { host, pending: createNavigatorMap(host, { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' },
      { onVisualStatus: status => statuses.push(status) }) };
  };
  const { host, pending } = create();
  const script = dom.document.head.querySelector('script');
  dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
  const rasterMap = await pending;
  maps[0].listeners.get('idle')();
  await settle();
  maps[0].rendering = 'RASTER'; maps[0].listeners.get('renderingtype_changed')();
  await settle();
  assert.equal(maps.length, 1);
  assert.equal(statuses.at(-1), 'raster');
  assert.equal(host.children.length, 1, 'vector fallback must retain the usable raster viewport');
  assert.equal(released.length, 0);
  assert.equal(disposed, 1);
  const count = statuses.length;
  visualOptions.onStatus('ready'); await settle();
  assert.equal(statuses.length, count, 'a late WebGL callback must not overwrite raster status');
  rasterMap.destroy();
  assert.equal(released.length, 0); assert.ok(maps[0].listeners.size > 0);
  assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
  overlayAvailable = false;
  const { host: nextHost, pending: vectorPending } = create();
  const vectorMap = await vectorPending;
  assert.equal(maps.length, 1, 'another mount must reuse the original Google map');
  assert.equal(nextHost.children.length, 1);
  maps[0].rendering = 'VECTOR'; maps[0].listeners.get('renderingtype_changed')();
  assert.equal(statuses.at(-1), 'unavailable');
  const before = instances;
  overlayAvailable = true; maps.at(-1).listeners.get('mapcapabilities_changed')();
  await settle();
  maps[0].listeners.get('idle')(); await settle();
  assert.equal(instances, before, 'a retired layer must not enter an automatic attachment loop');
  vectorMap.destroy();
  assert.equal(disposed, instances);
  assert.ok(maps.at(-1).listeners.size > 0);
});
test('deferred map rendering does not attach an overlay before the renderer resolves', async () => {
  const dom = mapDom();
  const listeners = new Map(), statuses = [];
  let rendering = 'UNINITIALIZED', destroyed = 0, visualStatus;
  dom.globals.globalThis = { google: { maps: {
    importLibrary: async name => name === 'core' ? { ColorScheme: { DARK: 'dark' } }
      : name === 'maps' ? { RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } } : {},
    Map: class {
      getRenderingType() { return rendering; }
      getMapCapabilities() { return { isWebGLOverlayViewAvailable: true }; }
      unbindAll() {}
      addListener(name, callback) {
        listeners.set(name, callback);
        return { remove() { listeners.delete(name); } };
      }
    },
    event: { clearInstanceListeners() {} },
  } } };
  dom.globals.createNavigatorVisuals = async (_map, _maps, options) => {
    visualStatus = options.onStatus;
    return { destroy() { destroyed++; }, quality() {}, activity() {} };
  };
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
  const host = dom.host();
  const pending = createNavigatorMap(host,
    { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' },
    { onVisualStatus: value => statuses.push(value) });
  const script = dom.document.head.querySelector('script');
  dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
  const map = await pending;
  assert.equal(destroyed, 0);
  assert.equal(visualStatus, undefined, 'an uninitialized Google map does not yet own a usable vector context');
  assert.equal(dom.timers.size, 0, 'an off-screen map must not lose its overlay to an initialization deadline');
  assert.equal(statuses.at(-1), 'initializing');
  rendering = 'VECTOR'; listeners.get('renderingtype_changed')();
  assert.equal(visualStatus, undefined, 'VECTOR alone cannot authorize early overlay attachment');
  listeners.get('idle')(); visualStatus('ready'); await settle();
  assert.equal(statuses.at(-1), 'ready');
  const lateStatus = visualStatus;
  rendering = 'RASTER'; listeners.get('renderingtype_changed')();
  assert.equal(statuses.at(-1), 'raster');
  assert.equal(destroyed, 1);
  assert.equal(host.children.length, 1, 'raster fallback preserves the same viewport');
  lateStatus('ready');
  assert.equal(statuses.at(-1), 'raster');
  map.destroy();
  await settle();
  assert.equal(destroyed, 1);
  assert.ok(listeners.size > 0, 'document owns the one reusable map until page teardown');
  assert.equal(host.children.length, 0); assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
});
function fallbackMarkerFixture(pane) {
  return class {
    static preventMapHitsAndGesturesFrom() {}
    getPanes() { return { overlayMouseTarget: pane }; }
    getProjection() { return { fromLatLngToDivPixel: () => ({ x: 10, y: 10 }) }; }
    setMap(map) { if (map) { this.onAdd(); this.draw(); } else this.onRemove(); }
  };
}
test('renderer changes retain the map and reject obsolete pending overlays without attachment loops', async () => {
  const dom = mapDom();
  const instances = [], statuses = [], pendingVisuals = [], updates = [], qualities = [], activities = [], released = [];
  let destroyed = 0;
  class Overlay {
    addListener() {}
    setMap() {}
    setOpacity() {}
  }
  dom.globals.globalThis = { google: { maps: {
    importLibrary: async name => name === 'core' ? { ColorScheme: { DARK: 'DARK' } }
      : name === 'maps' ? { RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } } : {},
    Map: class {
      constructor(viewport, options) {
        this.options = options; this.viewport = viewport; this.rendering = 'VECTOR'; this.listeners = new Map(); instances.push(this);
      }
      getRenderingType() { return this.rendering; }
      getMapCapabilities() { return { isWebGLOverlayViewAvailable: true }; }
      unbindAll() {}
      setOptions() {}
      fitBounds() {}
      getZoom() { return 12; }
      getCenter() { return { lat: 52, lng: 4 }; }
      addListener(name, callback) { this.listeners.set(name, callback); return { remove: () => this.listeners.delete(name) }; }
    },
    LatLngBounds: class {
      constructor() { this.points = []; }
      extend(point) { this.points.push(point); }
      isEmpty() { return !this.points.length; }
    },
    Polyline: Overlay, OverlayView: fallbackMarkerFixture(dom.document.createElement('div')), LatLng: class {},
    event: { clearInstanceListeners(map) { released.push(map); } },
  } } };
  dom.globals.createNavigatorVisuals = (_map, _maps, options) => new Promise(resolve => {
    pendingVisuals.push({ options, resolve: () => {
      options.onStatus('ready');
      resolve({ destroy() { destroyed++; }, update: route => updates.push(route?.id),
        quality: value => qualities.push(value), activity: value => activities.push(value) });
    } });
  });
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
  const host = dom.host();
  const pending = createNavigatorMap(host, { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' },
    { onVisualStatus: value => statuses.push(value) });
  const script = dom.document.head.querySelector('script');
  dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
  const map = await pending, f = fixture();
  instances[0].listeners.get('idle')();
  await f.change({ operation: 'calculate-route', origin, destination });
  map.update(f.state().journey); map.quality(1); map.drivingSafe(true, 1); map.activity('checking');
  const original = instances[0], lateMapEvent = original.listeners.get('mapcapabilities_changed');
  original.rendering = 'RASTER'; original.listeners.get('renderingtype_changed')();
  assert.equal(original.viewport.isConnected, true);
  assert.equal(released.includes(original), false);
  map.drivingSafe(false, 2); map.drivingSafe(true, 1); map.activity('refreshing');
  map.update(null, [destination]);
  assert.equal(instances.length, 1);
  original.rendering = 'VECTOR'; original.listeners.get('renderingtype_changed')();
  original.listeners.get('idle')();
  assert.equal(pendingVisuals.length, 1, 'renderer recovery must not retry a retired overlay');
  lateMapEvent();
  const statusCount = statuses.length;
  pendingVisuals[0].resolve(); await settle();
  assert.equal(destroyed, 1);
  assert.equal(statuses.length, statusCount, 'an obsolete overlay cannot report ready even after a newer vector switch');
  assert.equal(updates.length, 0, 'an obsolete overlay cannot consume the old or latest journey');
  map.update(f.state().journey);
  map.drivingSafe(false, 1);
  const current = instances[0], lateRendering = current.listeners.get('renderingtype_changed');
  current.rendering = 'RASTER'; lateRendering();
  assert.equal(statuses.at(-1), 'raster');
  map.destroy();
  const beforeLate = statuses.length;
  lateRendering(); lateMapEvent(); await settle();
  assert.equal(destroyed, 1, 'only the obsolete overlay was created and released');
  assert.equal(statuses.length, beforeLate);
  assert.ok(current.listeners.size > 0); assert.equal(host.children.length, 0);
  assert.equal(dom.observers.size, 0); assert.equal(dom.timers.size, 0);
});
test('location-only maps start at zoom13, retain manual viewport on refresh and recenter without a new map', async () => {
  const dom = mapDom(), instances = [], centers = [], zooms = [];
  dom.globals.globalThis = { google: { maps: {
    importLibrary: async () => ({ ColorScheme: { DARK: 'DARK' }, RenderingType: { VECTOR: 'VECTOR', RASTER: 'RASTER' } }),
    Map: class {
      constructor(_host, options) { this.options = options; instances.push(this); }
      getRenderingType() { return 'RASTER'; }
      getMapCapabilities() { return {}; }
      addListener() { return { remove() {} }; }
      setCenter(value) { centers.push(value); }
      setZoom(value) { zooms.push(value); }
      setOptions() {}
    },
    LatLngBounds: class { extend() { this.point = true; } isEmpty() { return !this.point; } },
    LatLng: class {},
    OverlayView: fallbackMarkerFixture({ append() {} }),
    event: { clearInstanceListeners() {} },
  } } };
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
  const pending = createNavigatorMap(dom.host(), { configured: true, browserKey: 'fixture-key' },
    { enhanced: false, initialCenter: origin.coordinates });
  const script = dom.document.head.querySelector('script');
  dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
  const map = await pending;
  assert.deepEqual(instances[0].options.center, { lat: 52, lng: 4 });
  assert.equal(instances[0].options.zoom, 13);
  map.update(null);
  assert.deepEqual(centers, [{ lat: 52, lng: 4 }]);
  assert.deepEqual(zooms, [13]);
  map.update(null);
  assert.equal(centers.length, 1, 'polling must preserve a user-adjusted viewport');
  map.recenter();
  assert.equal(centers.length, 2);
  map.update(null, [{ ...origin, id: 'home', symbolicName: 'HOME' }]);
  assert.equal(centers.length, 3);
  assert.equal(zooms.at(-1), 13, 'a single resolved Home must not zoom to street-level bounds');
  map.drivingSafe(true);
  map.update(null, [], { center: destination.coordinates });
  assert.equal(centers.length, 3, 'driving-safe presentation must defer the camera change');
  map.drivingSafe(false);
  assert.deepEqual(centers.at(-1), { lat: 53, lng: 5 });
  assert.equal(zooms.at(-1), 13);
  assert.throws(() => map.update(null, [], { center: { latitude: 91, longitude: 4 } }), /Invalid map center/);
  assert.equal(instances.length, 1);
  map.destroy();
  assert.equal(dom.timers.size, 0);
});
for (const webgl2 of [false, true]) test(`shared WebGL${webgl2 ? 2 : 1} visuals draw, restore basemap state and release only owned resources`, async () => {
  const source = await fs.readFile(path.join(__dirname, '..', 'public', 'js', 'frost', 'navigatorVisuals.js'), 'utf8');
  const { createNavigatorVisuals } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const resources = new Set(), statuses = [], projections = [];
  let overlay, shaderFailure = false, rendererCount = 0, rendererDisposals = 0;
  let bufferReleases = 0, constructorFailure = false, drawFailure = false, linkFailure = false, reducedMotion = true;
  let detached = 0, deferAdd = true;
  let clock = 100, drawCost = 0;
  class Resource {
    constructor() { resources.add(this); this.listeners = new Set(); }
    dispose() {
      resources.delete(this);
      for (const listener of [...this.listeners]) listener();
    }
  }
  class Attribute {
    constructor(array, size) { this.array = array; this.itemSize = size; }
    set(index, ...values) { this.array.set(values, index * this.itemSize); }
    setX(index, x) { this.set(index, x); }
    setXY(index, x, y) { this.set(index, x, y); }
    setXYZ(index, x, y, z) { this.set(index, x, y, z); }
    setXYZW(index, x, y, z, w) { this.set(index, x, y, z, w); }
  }
  class Geometry extends Resource {
    constructor() { super(); this.attributes = {}; }
    setAttribute(name, value) { this.attributes[name] = value; }
    getAttribute(name) { return this.attributes[name]; }
    setDrawRange(start, count) { this.drawRange = { start, count }; }
  }
  class Material extends Resource {
    constructor(options) { super(); Object.assign(this, options); }
  }
  class Mesh {
    constructor(geometry, material) { Object.assign(this, { geometry, material }); }
  }
  class Color {
    constructor(value) { this.isColor = true; this.set(value); }
    set(value) {
      const hex = Number.parseInt(value.slice(1), 16);
      this.r = (hex >> 16) / 255; this.g = (hex >> 8 & 255) / 255; this.b = (hex & 255) / 255;
    }
    copy(value) { Object.assign(this, value); }
  }
  class Vector2 {
    constructor(x, y) { this.isVector2 = true; this.set(x, y); }
    set(x, y) { this.x = x; this.y = y; }
  }
  const THREE = { Scene: class { constructor() { this.meshes = []; } add(mesh) { this.meshes.push(mesh); } },
    Color, Vector2,
    BufferGeometry: Geometry, BufferAttribute: Attribute, ShaderMaterial: Material,
    Mesh, Points: Mesh, WebGLRenderer: class { constructor() { assert.fail('Three must never own the GPU context'); } } };
  const doc = { hidden: false, defaultView: { matchMedia: () => ({
    get matches() { return reducedMotion; }, addEventListener() {}, removeEventListener() {},
  }) }, addEventListener() {}, removeEventListener() {} };
  const create = () => createNavigatorVisuals({}, { WebGLOverlayView: class {
    constructor() { overlay = this; }
    setMap(value) { if (value === null) { detached++; this.onRemove(); } else if (!deferAdd) this.onAdd(); }
    requestRedraw() {}
  } }, { document: doc, loadThree: async () => THREE, onStatus: value => statuses.push(value), wallNow: () => at, now: () => clock });
  const visual = await create();
  assert.equal(visual.metrics().quality, 'Cinematic');
  const parameters = new Map([['DEPTH_FUNC', 'map-depth'], ['TEXTURE_BINDING_2D', 'map-texture'],
    ['CURRENT_PROGRAM', 'map-program'], ['ARRAY_BUFFER_BINDING', 'map-buffer'], ['VERTEX_ARRAY_BINDING', 'map-vao'],
    ['VIEWPORT', [5, 6, 750, 350]], ['DEPTH_WRITEMASK', true], ['COLOR_WRITEMASK', [false, true, false, true]],
    ['BLEND_EQUATION_RGB', 'rgb-equation'], ['BLEND_EQUATION_ALPHA', 'alpha-equation'],
    ['BLEND_SRC_RGB', 'rgb-source'], ['BLEND_DST_RGB', 'rgb-dest'],
    ['BLEND_SRC_ALPHA', 'alpha-source'], ['BLEND_DST_ALPHA', 'alpha-dest']]);
  const originalParameters = structuredClone(parameters);
  const capabilities = new Set(['DEPTH_TEST', 'CULL_FACE', 'SCISSOR_TEST', 'STENCIL_TEST', 'POLYGON_OFFSET_FILL',
    ...(webgl2 ? ['RASTERIZER_DISCARD'] : [])]);
  const originalCapabilities = new Set(capabilities), gpu = new Set(), draws = [], uploads = [];
  const canvasListeners = new Set(), initTextures = new Set();
  const canvas = { clientWidth: 800, getBoundingClientRect: () => ({ left: 12, top: 30, width: 800, height: 400 }),
    addEventListener(_name, listener) { canvasListeners.add(listener); },
    removeEventListener(_name, listener) { canvasListeners.delete(listener); },
    getContext() { assert.fail('the layer must never create its own context'); },
  };
  for (const name of ['width', 'height']) Object.defineProperty(canvas, name, {
    get: () => name === 'width' ? 800 : 400,
    set() { assert.fail('the layer must never resize the shared canvas'); },
  });
  const allocate = kind => { const value = { kind, generation: gl.generation }; gpu.add(value); return value; };
  const release = value => {
    assert.ok(gl.lost || value.generation === gl.generation, 'resources belong to the released context generation');
    assert.equal(gpu.delete(value), true, 'each owned GPU resource is deleted exactly once');
  };
  const createVao = () => { rendererCount++; return allocate('vao'); };
  const bindVao = value => parameters.set('VERTEX_ARRAY_BINDING', value);
  const deleteVao = value => { rendererDisposals++; release(value); };
  const gl = new Proxy({ canvas,
    generation: 0, lost: false, drawingBufferWidth: 800, drawingBufferHeight: 400, getContextAttributes: () => ({}),
    createVertexArray: webgl2 ? createVao : undefined,
    bindVertexArray: webgl2 ? bindVao : undefined,
    deleteVertexArray: webgl2 ? deleteVao : undefined,
    getExtension(name) {
      assert.equal(name, 'OES_vertex_array_object');
      return { createVertexArrayOES: createVao, bindVertexArrayOES: bindVao,
        deleteVertexArrayOES: deleteVao, VERTEX_ARRAY_BINDING_OES: 'VERTEX_ARRAY_BINDING' };
    },
    getParameter: name => parameters.get(name) ?? null,
    isEnabled: capability => capabilities.has(capability),
    enable: capability => capabilities.add(capability), disable: capability => capabilities.delete(capability),
    depthFunc: value => parameters.set('DEPTH_FUNC', value),
    depthMask: value => parameters.set('DEPTH_WRITEMASK', value),
    colorMask: (...values) => parameters.set('COLOR_WRITEMASK', values),
    viewport: (...values) => parameters.set('VIEWPORT', values),
    useProgram: value => parameters.set('CURRENT_PROGRAM', value),
    blendEquationSeparate(rgb, alpha) { parameters.set('BLEND_EQUATION_RGB', rgb); parameters.set('BLEND_EQUATION_ALPHA', alpha); },
    blendFuncSeparate(...values) {
      for (const [index, name] of ['BLEND_SRC_RGB', 'BLEND_DST_RGB', 'BLEND_SRC_ALPHA', 'BLEND_DST_ALPHA'].entries()) {
        parameters.set(name, values[index]);
      }
    },
    bindBuffer(target, value) { assert.equal(target, 'ARRAY_BUFFER'); parameters.set('ARRAY_BUFFER_BINDING', value); },
    createBuffer() { return constructorFailure ? null : allocate('buffer'); },
    deleteBuffer(value) { bufferReleases++; release(value); },
    createShader: () => allocate('shader'), deleteShader: release,
    shaderSource(_handle, text) {
      assert.equal(text.startsWith('#version 300 es'), webgl2);
      assert.ok(!text.includes('sampler2D'), 'particles must not require float/vertex texture support');
    },
    getShaderParameter: () => !shaderFailure,
    createProgram: () => allocate('program'), deleteProgram: release,
    getProgramParameter: () => !linkFailure,
    getAttribLocation: (_program, name) => ['aPath', 'aNormal', 'aSide', 'aClipW', 'aParticle', 'aClip'].indexOf(name),
    getUniformLocation: (_program, name) => name,
    bufferData(_target, data) {
      assert.ok([...data].every(Number.isFinite), 'all uploaded geometry must be finite');
      uploads.push([...data]);
    },
    drawArrays(mode, start, count) {
      if (drawFailure) throw new Error('draw tripwire');
      clock += drawCost; drawCost = 0;
      assert.ok(count > 0); assert.equal(start, 0); draws.push({ mode, count });
    },
    bindTexture: (target, value) => parameters.set('TEXTURE_BINDING_' + target.slice('TEXTURE_'.length), value),
    createTexture() { const texture = {}; initTextures.add(texture); return texture; },
    deleteTexture: texture => initTextures.delete(texture),
  }, { get(target, key) {
    if (key in target) return target[key];
    return typeof key === 'string' && key === key.toUpperCase() ? key : () => {};
  } });
  const transformer = { fromLatLngAltitude(value) {
    projections.push({ ...value });
    const matrix = new Float64Array(16);
    matrix[12] = value.lng; matrix[13] = value.lat; matrix[15] = 1;
    return matrix;
  } };
  const f = fixture();
  const receipt = await f.change({ operation: 'calculate-route', origin, destination });
  assert.equal(rendererCount, 0, 'onAdd must not access the GL renderer');
  assert.doesNotThrow(() => {
    visual.quality(0); visual.activity('checking');
    visual.update(receipt.state.journey.routeOptions[0], [destination.coordinates]);
    visual.quality(2); visual.activity('idle');
  }, 'initial quality/activity/route replay must work before deferred onAdd');
  const cpuResources = resources.size;
  assert.ok(cpuResources > 0, 'CPU meshes must exist before the lifecycle callback');
  overlay.onAdd();
  assert.equal(resources.size, cpuResources, 'onAdd must not recreate CPU resources');
  deferAdd = false;
  overlay.onContextRestored({ gl });
  visual.update(receipt.state.journey.routeOptions[0], [destination.coordinates]);
  assert.equal(visual.screenRoute(), null, 'pending geometry must never borrow a previous projection');
  overlay.onDraw({ gl, transformer });
  assert.ok(draws.some(draw => draw.mode === 'TRIANGLES'), 'the shared context draws the route ribbons');
  assert.ok(draws.some(draw => draw.mode === 'POINTS'), 'the shared context draws place nodes');
  assert.deepEqual(parameters, originalParameters, 'successful drawing restores every changed basemap binding/state');
  assert.deepEqual(capabilities, originalCapabilities);
  assert.equal(visual.metrics().ready, true);
  assert.equal(visual.metrics().particles, 0, 'reduced motion must not render flowing particles');
  assert.equal(visual.screenRoute().id, receipt.state.journey.selectedRouteId);
  assert.equal(visual.screenRoute().points[0].x, (origin.coordinates.longitude + 1) * 400);
  assert.equal(visual.screenRoute().fresh, true);
  reducedMotion = false;
  overlay.onDraw({ gl, transformer });
  assert.ok(draws.some(draw => draw.mode === 'POINTS' && draw.count === 256), 'flowing particles are actually drawn');
  assert.ok(uploads.some(data => data.length === 256 * 4 && data.some(value => value !== 0)));
  reducedMotion = true;
  assert.ok(projections.some(point => point.lat === destination.coordinates.latitude && point.lng === destination.coordinates.longitude));
  let frameAt = clock;
  const draw = (cost, spacing = 250) => {
    frameAt += spacing; clock = frameAt; drawCost = cost;
    overlay.onDraw({ gl, transformer });
    assert.equal(visual.metrics().overlayCpuMilliseconds, cost, 'measure actual overlay work, not the callback interval');
  };
  const runFrames = (duration, cost, spacing = 250) => {
    for (let elapsed = 0; elapsed < duration; elapsed += spacing) draw(cost, spacing);
  };
  reducedMotion = false;
  visual.activity('checking');
  runFrames(6000, 1, 200);
  assert.equal(visual.metrics().quality, 'Cinematic', 'late callbacks from other canvases must not lower quality');
  assert.equal(visual.metrics().overlayCpuP95Milliseconds, 1);
  runFrames(3000, 33, 50);
  draw(80, 50);
  runFrames(3000, 33, 50);
  assert.equal(visual.metrics().quality, 'Cinematic', '33ms and isolated CPU spikes must not degrade the theme');
  visual.quality(1); visual.quality(2);
  draw(40);
  runFrames(2750, 40);
  assert.equal(visual.metrics().quality, 'Cinematic', 'a full three-second window is required');
  draw(40);
  assert.equal(visual.metrics().quality, 'Balanced');
  assert.equal(visual.metrics().selectedQuality, 'Cinematic');
  assert.equal(visual.metrics().overlayCpuP95Milliseconds, 40);
  assert.equal(statuses.at(-1), 'quality:Balanced');
  runFrames(6000, 40);
  assert.equal(visual.metrics().quality, 'Balanced', 'continued overload must never push Cinematic to Eco');
  visual.quality(2);
  assert.equal(visual.metrics().quality, 'Balanced', 'routine replay of the selected theme must not bypass the governor');
  draw(10);
  runFrames(9750, 10);
  assert.equal(visual.metrics().quality, 'Balanced', 'recovery needs ten complete seconds of stable frames');
  draw(10);
  assert.equal(visual.metrics().quality, 'Cinematic');
  assert.equal(statuses.at(-1), 'quality:Cinematic');
  draw(40); runFrames(3000, 40);
  assert.equal(visual.metrics().quality, 'Balanced');
  overlay.onContextRestored({ gl });
  draw(1);
  assert.equal(statuses.at(-1), 'quality:Balanced', 'context restoration must retain the reduced-theme label');
  draw(1, 20000);
  assert.equal(visual.metrics().quality, 'Balanced', 'a suspended callback is not ten seconds of stable frames');
  assert.equal(visual.metrics().overlayCpuP95Milliseconds, null);
  visual.quality(1);
  runFrames(6000, 50);
  assert.equal(visual.metrics().quality, 'Balanced', 'Balanced must never automatically reduce to Eco');
  visual.quality(0); runFrames(4000, 1);
  assert.equal(visual.metrics().quality, 'Eco', 'an explicit Eco choice must remain Eco');
  assert.equal(visual.metrics().selectedQuality, 'Eco');
  visual.activity('idle'); reducedMotion = true; visual.quality(2);
  for (let cycle = 0; cycle < 3; cycle++) {
    gl.lost = true; overlay.onContextLost();
    assert.equal(visual.metrics().ready, false);
    assert.equal(visual.screenRoute(), null);
    const released = bufferReleases, created = rendererCount;
    overlay.onContextLost();
    assert.equal(bufferReleases, released, 'repeated loss must not release a generation twice');
    const updatedRoute = { ...receipt.state.journey.routeOptions[0], id: 'restored-' + cycle, mode: 'cycling' };
    visual.update(updatedRoute, [destination.coordinates]);
    visual.quality(1); visual.activity('checking');
    gl.generation++; gl.lost = false;
    overlay.onContextRestored({ gl });
    assert.equal(rendererCount, created + 1);
    overlay.onDraw({ gl, transformer });
    assert.equal(visual.metrics().ready, true);
    assert.equal(visual.screenRoute().id, updatedRoute.id, 'restoration must retain updates received while lost');
    assert.equal(visual.metrics().quality, 'Balanced');
  }
  overlay.onContextRestored({ gl });
  overlay.onDraw({ gl, transformer });
  assert.equal(visual.metrics().ready, true, 'a repeated restoration without loss must remain usable');
  drawFailure = true;
  const warnings = [], originalWarn = console.warn;
  try {
    console.warn = (...args) => warnings.push(args);
    overlay.onDraw({ gl, transformer });
  } finally { console.warn = originalWarn; }
  assert.ok(warnings.some(args => args.includes('draw tripwire')
    && args.some(value => typeof value === 'string' && value.includes('Error: draw tripwire'))),
  'visual failures must include their actual message and stack');
  assert.equal(visual.metrics().ready, false, 'a failed shader must not retain an earlier ready signal');
  assert.equal(visual.screenRoute(), null, 'an unavailable map context cannot supply morph geometry');
  assert.equal(statuses.at(-1), 'unavailable');
  assert.deepEqual(parameters, originalParameters, 'failed drawing must restore the basemap state');
  assert.deepEqual(capabilities, originalCapabilities);
  visual.destroy();
  visual.destroy();
  assert.equal(resources.size, 0);
  assert.equal(visual.metrics().ready, false);
  assert.ok(bufferReleases > 0, 'the context-generation control must actually release allocated resources');
  assert.equal(rendererDisposals, rendererCount);
  drawFailure = false;
  for (const beforeRestore of [false, true]) {
    const next = await create();
    if (!beforeRestore) {
      next.update(receipt.state.journey.routeOptions[0], [destination.coordinates]);
      overlay.onContextRestored({ gl }); overlay.onDraw({ gl, transformer });
      gl.lost = true; overlay.onContextLost();
    }
    next.destroy(); next.destroy();
    const created = rendererCount, statusCount = statuses.length, released = bufferReleases;
    gl.generation++; gl.lost = false;
    overlay.onContextRestored({ gl }); overlay.onContextLost(); overlay.onDraw({ gl, transformer });
    assert.equal(rendererCount, created, 'late callbacks must not recreate a destroyed renderer');
    assert.equal(statuses.length, statusCount, 'late callbacks must not publish stale status');
    assert.equal(bufferReleases, released, 'destroy while lost must not release the same GPU generation twice');
    assert.equal(resources.size, 0);
    assert.equal(next.metrics().ready, false);
  }
  assert.equal(rendererDisposals, rendererCount);
  for (const failure of ['constructor', 'shader', 'link', 'draw']) {
    const next = await create();
    const before = detached;
    constructorFailure = failure === 'constructor';
    shaderFailure = failure === 'shader';
    linkFailure = failure === 'link';
    next.update(receipt.state.journey.routeOptions[0], [destination.coordinates]);
    assert.doesNotThrow(() => overlay.onContextRestored({ gl }));
    drawFailure = failure === 'draw';
    assert.doesNotThrow(() => overlay.onDraw({ gl, transformer }));
    constructorFailure = drawFailure = shaderFailure = linkFailure = false;
    assert.equal(detached, before + 1, 'failure must remove only the overlay');
    assert.equal(next.metrics().ready, false);
    assert.equal(statuses.at(-1), 'unavailable');
    assert.equal(parameters.get('DEPTH_FUNC'), 'map-depth', 'partial constructor GL changes must be restored without a renderer');
    assert.equal(parameters.get('TEXTURE_BINDING_2D'), 'map-texture');
    assert.deepEqual(parameters, originalParameters);
    assert.deepEqual(capabilities, originalCapabilities);
    assert.equal(capabilities.has('DEPTH_TEST'), true);
    assert.equal(canvasListeners.size, 0, 'partial constructor listeners must not survive on Google canvas');
    assert.equal(initTextures.size, 0, 'partial constructor textures must not leak');
    assert.equal(resources.size, 0);
    assert.equal(gpu.size, 0, 'partial allocation and drawing failures must release every owned GPU resource');
    next.destroy();
  }
});
test('day map selection uses supplied geometry, preserves uncertain status and sends no route selection', async () => {
  const dom = mapDom();
  const lines = [], markers = [], fits = [], selections = [];
  const markerPane = dom.document.createElement('div'), listeners = new Map();
  let capability = false;
  class Overlay {
    constructor(options) { Object.assign(this, options); this.listeners = {}; }
    addListener(event, callback) { this.listeners[event] = callback; }
    setMap(value) { this.map = value; }
  }
  dom.globals.globalThis = { google: { maps: {
    importLibrary: async () => ({ ColorScheme: { DARK: 'dark' }, RenderingType: { RASTER: 'RASTER' },
      AdvancedMarkerElement: class extends Overlay {
        constructor(options) { super(options); this.events = new EventTarget(); markers.push(this); }
        append(content) { this.content = content; }
        addListener() { assert.fail('advanced markers must use a single DOM activation event'); }
        addEventListener(...args) { this.events.addEventListener(...args); }
        removeEventListener(...args) { this.events.removeEventListener(...args); }
        activate() { this.events.dispatchEvent(new Event('gmp-click')); }
      } }),
    Map: class {
      addListener(name, callback) { listeners.set(name, callback); return { remove() { listeners.delete(name); } }; }
      getRenderingType() { return 'RASTER'; }
      getMapCapabilities() { return { isAdvancedMarkersAvailable: capability }; }
      unbindAll() {}
      fitBounds(bounds) { fits.push(bounds.points); }
    },
    LatLngBounds: class {
      constructor() { this.points = []; }
      extend(point) { this.points.push(point); }
      isEmpty() { return !this.points.length; }
    },
    Polyline: class extends Overlay { constructor(options) { super(options); lines.push(this); } },
    OverlayView: fallbackMarkerFixture(markerPane), LatLng: class {}, event: { clearInstanceListeners() {} },
  } } };
  const { createNavigatorMap } = dom.load('navigatorMap.js', ['createNavigatorMap']);
  const host = dom.host();
  const pending = createNavigatorMap(host, { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture' },
    { enhanced: false, onSelect: value => selections.push(value) });
  const script = dom.document.head.querySelector('script');
  dom.globals.globalThis[new URL(script.src).searchParams.get('callback')]();
  const map = await pending;
  const f = fixture();
  const response = await f.change({ operation: 'build-day-path', events: [
    { id: 'one', response: 'accepted', location: origin, start: '2026-11-15T09:00:00Z', end: '2026-11-15T10:00:00Z' },
    { id: 'two', response: 'accepted', location: destination, start: '2026-11-15T10:10:00Z', end: '2026-11-15T11:00:00Z' },
  ] });
  const dayPath = response.state.dayPath;
  dayPath[1].route.dataFreshness = { checkedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 300000).toISOString() };
  map.update(null, [], { dayPath, selectedDayEventId: 'two' });
  assert.equal(lines.length, 1, 'a real routed transition is drawn, not a fabricated straight line');
  assert.equal(lines[0].strokeColor, '#ff8b89', 'an impossible transition must not be colored feasible');
  assert.equal(lines[0].strokeWeight, 5);
  lines[0].listeners.click();
  assert.equal(markers.length, 0);
  assert.equal(markerPane.children.length, 2, 'fallback markers remain interactive before Google enables advanced markers');
  const fallback = markerPane.children[0];
  fallback.fire('click');
  capability = true; listeners.get('mapcapabilities_changed')();
  assert.equal(markerPane.children.length, 0, 'advanced markers replace rather than duplicate projectable fallback buttons');
  const afterFallback = selections.length;
  fallback.fire('click');
  assert.equal(selections.length, afterFallback, 'removed fallback markers no longer select');
  assert.equal(markers[0].gmpClickable, true, 'Google must enable keyboard navigation and activation');
  markers[0].activate();
  assert.deepEqual(selections, [{ kind: 'day-event', id: 'two' }, { kind: 'day-event', id: 'one' }, { kind: 'day-event', id: 'one' }]);
  assert.ok(markers[1].title.includes('impossible'));
  map.update(null, [], { dayPath, selectedDayEventId: 'one' });
  const afterReplacement = selections.length;
  markers[0].activate();
  assert.equal(selections.length, afterReplacement, 'replaced markers must no longer select anything');
  markers.at(-1).activate();
  assert.equal(selections.length, afterReplacement + 1, 'one keyboard or mouse activation must select once');
  assert.deepEqual(fits.at(-1), [{ lat: origin.coordinates.latitude, lng: origin.coordinates.longitude }]);
  dayPath[1].route.dataFreshness.validUntil = new Date(Date.now() - 1).toISOString();
  map.update(null, [], { dayPath, selectedDayEventId: 'two' });
  assert.equal(lines.at(-1).strokeColor, '#8396a5');
  assert.equal(lines.at(-1).strokeOpacity, .3);
  assert.equal(f.routes(), 1, 'map preview must not recalculate anything');
  const previousLines = lines.length, previousMarkers = markers.length;
  const parked = { id: 'vehicle', name: 'Vehicle', coordinates: { latitude: 52, longitude: 5 } };
  map.update(null, [parked], { history: [{ latitude: 52, longitude: 5 }] });
  assert.equal(lines.length, previousLines, 'One recorded history point must not produce a line');
  assert.equal(markers.length, previousMarkers + 1, 'The vehicle marker remains visible');
  map.update(null, [parked], { history: [{ latitude: 52, longitude: 5 }, { latitude: 52.1, longitude: 5.1 }] });
  assert.equal(lines.length, previousLines + 1, 'Two recorded points produce a history line');
  map.destroy();
  assert.ok(lines.every(line => line.map === null) && markers.every(marker => marker.map === null));
});
test('route calculation, follow-ups, alternatives, modes and inspectable leave-by use the same journey', async () => {
  const f = fixture();
  await f.execute({ operation: 'snapshot' });
  const first = await f.change({ operation: 'calculate-route', origin, destination,
    appointmentStart: '2026-11-15T09:00:00+01:00', buffers: { arrival: 600, walk: 240, parking: 300, uncertainty: 180 } });
  assert.equal(first.state.journey.leaveBy.recommendedDeparture, '2026-11-15T07:08:00.000Z');
  const id = first.state.journey.id;
  const alternative = first.state.journey.routeOptions[1];
  await f.change({ operation: 'select-route', routeId: alternative.id });
  assert.equal(f.state().journey.leaveBy.recommendedDeparture, '2026-11-15T07:02:00.000Z');
  assert.equal(f.state().journey.id, id);
  await f.change({ operation: 'calculate-route', mode: 'transit' });
  assert.equal(f.state().journey.id, id);
  assert.deepEqual(f.state().journey.origin.coordinates, origin.coordinates);
  await f.change({ operation: 'compare-travel-modes' });
  assert.deepEqual([...new Set(f.state().journey.routeOptions.map(route => route.mode))], ['driving', 'transit', 'walking']);
  assert.equal(f.state().journey.id, id);
  const beforeHandoff = structuredClone(f.state());
  const handoff = await f.change({ operation: 'handoff-navigation' });
  assert.equal(handoff.result.requiresUserGesture, true);
  assert.deepEqual(f.state(), beforeHandoff, 'reviewing navigation must not mutate the journey revision');
});
test('missing data and unsupported constraints cannot return healthy success; stale revisions cannot act', async () => {
  const f = fixture();
  await assert.rejects(f.change({ operation: 'calculate-route' }), /origin and destination/);
  await f.change({ operation: 'calculate-route', origin, destination });
  const before = f.state();
  await assert.rejects(f.execute({ operation: 'select-route', routeId: before.journey.selectedRouteId,
    expectedRevision: 'stale' }), /journey changed/i);
  await assert.rejects(f.change({ operation: 'calculate-route', avoidArea: 'City' }), /unsupported/);
  assert.deepEqual(f.state(), before);
  assert.throws(() => validateInput({ operation: 'snapshot', origin }), /Unsupported fields/);
  assert.throws(() => validateInput({ operation: 'calculate-route', query: 'ignored' }), /Unsupported fields/);
  await assert.rejects(f.change({ operation: 'update-journey' }), { code: 'invalid-navigator-request' });
  assert.throws(() => leaveBy('tomorrow', { expectedDurationSeconds: 30 }), /timezone offset/);
  assert.throws(() => leaveBy('2026-11-15T09:00:00Z', { expectedDurationSeconds: 30 }, { parking: -1 }), /parking/);
});
test('one ambiguous reference is retained and selecting a visible place resumes the original command', async () => {
  const f = fixture();
  const response = await f.change({ operation: 'calculate-route', origin, destination: 'Airport' });
  assert.equal(response.result.clarificationRequired, true);
  assert.equal(response.state.pendingReference.field, 'destination');
  assert.equal(f.routes(), 0);
  const resumed = await f.change({ operation: 'select-place', placeId: 'b' });
  assert.equal(resumed.capability, 'select-place', 'resuming a route must retain the requested receipt operation');
  assert.equal(resumed.state.selectedPlaceId, 'b');
  assert.equal(resumed.state.journey.destination.name, 'Airportb');
  assert.equal(resumed.state.pendingReference, null);
  assert.deepEqual(resumed.state.journey.origin.coordinates, origin.coordinates);
});
test('display states preserve the journey; clear deletes temporary context and selected places', async () => {
  const f = fixture();
  await f.change({ operation: 'calculate-route', origin, destination });
  const journey = f.state().journey;
  for (const displayState of ['expanded', 'focused', 'collapsed', 'minimized', 'closed']) {
    await f.change({ operation: 'update-journey', displayState });
    assert.deepEqual(f.state().journey, journey);
  }
  await f.change({ operation: 'create-journey', persistent: true });
  assert.equal(f.state().persistent, true);
  await f.change({ operation: 'clear' });
  assert.equal(f.state().journey, null);
  assert.equal(f.state().persistent, false);
  assert.deepEqual(f.state().places, []);
});
test('arrival weather uses the containing UTC interval and cannot turn gaps or stale readings into all-clear', () => {
  const snapshot = { enabled: true, timezone: 'Etc/UTC', fetchedAt: new Date(at).toISOString(),
    refreshMinutes: 30, current: { condition: 'Clear' }, hours: [
      { time: '2026-11-14T12:00', precipitationPercent: 80, temperatureC: 9, condition: 'Rain' },
      { time: '2026-11-14T13:00', precipitationPercent: 0, temperatureC: 11, condition: 'Clear' },
    ] };
  const rain = weatherContext(snapshot, '2026-11-14T13:30:00+01:00', true, at);
  assert.equal(rain.status, 'available');
  assert.equal(rain.precipitationProbability, 80);
  assert.equal(rain.forecastWindow.start, '2026-11-14T12:00:00Z');
  assert.equal(weatherContext(snapshot, '2026-11-14T13:00:00Z', true, at).precipitationProbability, 0);
  for (const arrival of ['2026-11-14T14:00:00Z', '2026-11-14T12:30:00', 'invalid']) {
    assert.equal(weatherContext(snapshot, arrival, true, at).status, 'partial');
  }
  assert.equal(weatherContext(snapshot, '2026-11-14T12:30:00Z', false, at).status, 'unavailable');
  assert.equal(weatherContext({ ...snapshot, timezone: 'Europe/Amsterdam' },
    '2026-11-14T12:30:00Z', true, at).status, 'partial');
  assert.equal(weatherContext(snapshot, '2026-11-14T12:30:00Z', true, at + 1800000).status, 'stale');
  assert.equal(weatherContext({ ...snapshot, fetchedAt: new Date(at + 120000).toISOString() },
    '2026-11-14T12:30:00Z', true, at).status, 'unavailable');
  assert.equal(weatherContext({ ...snapshot, hours: [{ ...snapshot.hours[0], precipitationPercent: NaN }] },
    '2026-11-14T12:30:00Z', true, at).status, 'unavailable');
});
test('destination forecasts reuse the existing Weather owner without evicting the configured widget or bypassing disablement', async () => {
  const weather = require('../lib/weather');
  const vm = require('node:vm');
  const server = await fs.readFile(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = server.indexOf('const weatherForecastCache = new Map();');
  const end = server.indexOf("\napp.get('/api/frost/weather'", start);
  assert.ok(start > 0 && end > start);
  let enabled = true;
  const requests = [];
  const load = vm.runInNewContext(server.slice(start, end) + '\nloadWeatherForecast;', {
    Date, Map, AbortSignal,
    readJSON: () => ({}), normalizeSettingsStore: () => ({ settings: {} }),
    defaultIntegrations: () => ({ weatherEnabled: enabled, weatherLocation: 'Configured location',
      weatherLatitude: 52, weatherLongitude: 4, weatherTimezone: 'Europe/Amsterdam' }),
    ...weather,
    normalizeForecastPayload: (_payload, config, fetchedAt, options) => ({ enabled: true, ...config, fetchedAt, options }),
    fetch: async (url, options) => { requests.push({ url: new URL(url), options }); return { ok: true, json: async () => ({}) }; },
    logger: { warn() { assert.fail('Unexpected forecast failure'); } },
  });
  const baseline = await load();
  const destinationForecast = await load(undefined, destination.coordinates);
  assert.equal(destinationForecast.timezone, 'Etc/UTC');
  assert.equal(destinationForecast.latitude, destination.coordinates.latitude);
  assert.equal(destinationForecast.options.includeCurrentHour, true);
  assert.equal(requests[1].url.hostname, 'api.open-meteo.com');
  assert.equal(requests[1].url.searchParams.get('timezone'), 'Etc/UTC');
  assert.equal(requests[1].url.searchParams.get('latitude'), String(destination.coordinates.latitude));
  assert.equal((await load()).fetchedAt, baseline.fetchedAt);
  await load(undefined, destination.coordinates);
  assert.equal(requests.length, 2, 'both configured-location and destination forecasts must remain cached');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(load(undefined, { latitude: 0, longitude: 0 }, controller.signal), { name: 'AbortError' });
  await assert.rejects(load(undefined, { latitude: 91, longitude: 0 }), /valid destination coordinates/);
  assert.equal(requests.length, 2);
  for (let longitude = 10; longitude < 27; longitude++) await load(undefined, { latitude: 0, longitude });
  await load(undefined, destination.coordinates);
  assert.equal(requests.length, 20, 'bounded cache must evict old destination entries');
  enabled = false;
  assert.equal((await load(undefined, destination.coordinates)).enabled, false);
  assert.equal(requests.length, 20, 'disabled Weather must not expose cached data or contact its provider');
});
test('arrival-weather callback requires a current route before and after the source read and propagates cancellation', async () => {
  const vm = require('node:vm');
  const source = await fs.readFile(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = source.indexOf('readWeather: async (destination, signal, route) => {');
  const end = source.indexOf('\n    },\n  }),', start);
  assert.ok(start > 0 && end > start);
  let now = at, calls = 0, mode = 'normal';
  const warnings = [];
  const route = { arrivalTime: '2026-11-14T12:30:00Z',
    dataFreshness: { checkedAt: new Date(at).toISOString(), validUntil: new Date(at + 300000).toISOString() } };
  const controller = new AbortController();
  const read = vm.runInNewContext('(' + source.slice(start + 'readWeather: '.length, end + 6) + ')', {
    Date: class extends Date { static now() { return now; } },
    navigatorWeatherContext: (forecast, arrival, matches) => weatherContext(forecast, arrival, matches, now),
    logger: { warn: (...args) => warnings.push(args) },
    loadWeatherForecast: async (_ip, coordinates, signal) => {
      calls++;
      assert.deepEqual(coordinates, destination.coordinates);
      if (mode === 'expire') now = at + 300000;
      if (mode === 'cancel') { assert.equal(signal, controller.signal); controller.abort(); }
      if (mode === 'fail') throw new Error('upstream detail must not be logged');
      return { enabled: true, timezone: 'Etc/UTC', fetchedAt: new Date(at).toISOString(), refreshMinutes: 30,
        hours: [{ time: '2026-11-14T12:00', precipitationPercent: 80, temperatureC: 9, condition: 'Rain' }] };
    },
  });
  assert.equal((await read({}, undefined, route)).status, 'unavailable');
  assert.equal((await read(destination, undefined, {})).status, 'unavailable');
  assert.equal(calls, 0);
  assert.equal((await read(destination, undefined, route)).status, 'available');
  mode = 'expire'; now = at + 299999;
  assert.equal((await read(destination, undefined, route)).status, 'unavailable');
  mode = 'fail'; now = at;
  assert.equal((await read(destination, undefined, route)).status, 'unavailable');
  assert.equal(warnings.length, 1);
  assert.equal(JSON.stringify(warnings).includes('upstream detail'), false);
  mode = 'cancel';
  await assert.rejects(read(destination, controller.signal, route), { name: 'AbortError' });
  assert.equal(warnings.length, 1, 'cancellation must not be disguised as an ordinary Weather failure');
});
test('calendar analysis excludes cancelled/private commitments and retains full source IDs while detecting impossible travel', async () => {
  const base = { start: '2026-11-15T09:00:00+01:00', end: '2026-11-15T10:00:00+01:00', response: 'accepted', location: 'Place' };
  const events = [
    { ...base, id: 'private', private: true }, { ...base, id: 'online', online: true },
    { ...base, id: 'declined', response: 'declined' }, { ...base, id: 'tentative', response: 'tentative' },
    { ...base, id: 'all-day', allDay: true }, { ...base, id: 'missing', location: null },
    { ...base, id: 'cancelled', cancelled: true },
  ];
  assert(acceptedCommitments(events).every(event => event.skipped && event.location === null));
  const f = fixture();
  f.provider.geocode = async () => { throw Error('A cancelled commitment must never reach mapping'); };
  const response = await f.change({ operation: 'build-day-path', events: [
    { ...base, id: 'x'.repeat(512), location: origin },
    { ...base, id: 'cancelled', cancelled: true, location: 'Must not reach the provider',
      start: '2026-11-15T09:20:00+01:00', end: '2026-11-15T09:40:00+01:00' },
    { ...base, id: 'second', start: '2026-11-15T10:10:00+01:00', end: '2026-11-15T11:00:00+01:00', location: destination },
  ] });
  assert.equal(response.result[0].id, 'x'.repeat(512));
  assert.equal(response.result[1].status, 'cancelled event');
  assert.equal(response.result[1].place, undefined);
  assert.equal(response.result[2].status, 'impossible');
  assert.equal(response.result[2].slackSeconds, -1200);
  assert.deepEqual(response.result[0].place.coordinates, origin.coordinates);
  assert.deepEqual(response.result[2].place.coordinates, destination.coordinates);
  assert.equal(f.routes(), 1);
});
test('malformed calendar privacy/status flags fail the whole calculation before any routing or state write', async () => {
  const f = fixture();
  const base = { id: 'event', start: '2026-11-15T09:00:00Z', end: '2026-11-15T10:00:00Z',
    response: 'accepted', location: origin };
  for (const change of [{ id: 'x'.repeat(513) }, { response: undefined },
    ...['private', 'cancelled', 'allDay', 'online', 'outOfOffice'].map(key => ({ [key]: 'true' }))]) {
    await assert.rejects(f.change({ operation: 'build-day-path', events: [base, { ...base, ...change }] }),
      { code: 'invalid-calendar-event' });
    assert.equal(f.state(), null);
    assert.equal(f.routes(), 0);
  }
});
test('range sufficiency never becomes vehicle readiness and stale state cannot confirm range', () => {
  const snapshot = { connectivity: 'connected', estimatedRangeKm: 100, batterySoc: 70,
    dataFreshness: { checkedAt: new Date(at).toISOString() } };
  assert.equal(vehicleReadiness(null, { distanceMeters: 10 }, at).status, 'unavailable');
  assert.equal(vehicleReadiness(snapshot, { distanceMeters: 150000 }, at).status, 'insufficient-range');
  assert.equal(vehicleReadiness(snapshot, { distanceMeters: 50000 }, at).status, 'range-sufficient');
  assert.equal(vehicleReadiness(snapshot, { distanceMeters: 50000 }, at + 16 * 60000).status, 'stale');
  const observed = { estimatedRangeKm: 100, batterySoc: 70, secret: 'fixture-private-tripwire',
    freshness: { observedAt: new Date(at).toISOString(), state: 'current' } };
  const route = { distanceMeters: 150000, dataFreshness: { validUntil: new Date(at + 300000).toISOString() } };
  const context = projectNavigatorVehicle(observed, route, at);
  assert.equal(context.status, 'insufficient-range');
  assert.equal(context.readinessConfirmed, false);
  assert.equal(context.sourceRef, 'existing-audi-widget-home-assistant');
  assert.doesNotMatch(JSON.stringify(context), /fixture-private-tripwire/);
  assert.equal(projectNavigatorVehicle(observed, route, at + 900000).status, 'unavailable');
  assert.equal(projectNavigatorVehicle({ ...observed, estimatedRangeKm: -1 }, route, at).estimatedRangeKm, null);
  assert.equal(projectNavigatorVehicle(observed, { ...route, distanceMeters: 50000 }, at).readinessConfirmed, false);
  assert.equal(projectNavigatorVehicle({ ...observed, freshness: { state: 'stale', observedAt: new Date(at).toISOString() } }, route, at).status, 'unavailable');
});
test('Google requests are bounded and coordinate-only; no calendar titles or provider credentials enter receipts', async () => {
  const calls = [];
  const provider = createGoogleProvider({ readKey: () => 'fixture-key-not-live', now: () => at,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ routes: [{ distanceMeters: 1000, duration: '600s', staticDuration: '500s',
        polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' } }] }));
    } });
  const route = await provider.calculateRoutes({ ...origin, name: 'Confidential meeting' }, destination, { mode: 'driving', avoidTolls: true });
  assert.deepEqual(JSON.parse(calls[0].init.body).origin.location.latLng, origin.coordinates);
  assert.doesNotMatch(calls[0].init.body, /Confidential meeting|name|subject/);
  assert.equal(calls[0].init.headers['X-Goog-Api-Key'], 'fixture-key-not-live');
  assert.equal(JSON.parse(calls[0].init.body).routeModifiers.avoidTolls, true);
  assert.equal(route[0].expectedDurationSeconds, 600);
  assert.equal(route[0].geometry.length, 3);
  await assert.rejects(provider.calculateRoutes(origin, destination, { avoidArea: 'City' }), /not supported/);
  assert.equal(calls.length, 1);
  await assert.rejects(createGoogleProvider({ readKey: () => '' }).calculateRoutes(origin, destination), /credentials/);
  assert.throws(() => decodePolyline('abc'), /geometry/);
  const longGeometry = decodePolyline('_p~iF~ps|U' + 'AC'.repeat(2999));
  assert.equal(longGeometry.length, 1500, 'provider geometry must fit the actual map vertex ceiling');
  assert.deepEqual(longGeometry[0], { latitude: 38.5, longitude: -120.2 });
  assert.deepEqual(longGeometry.at(-1), { latitude: 38.52999, longitude: -120.14002 });
});
test('provider HTTP failures, overflow and cancellation do not produce route receipts', async () => {
  for (const status of [429, 500]) {
    const provider = createGoogleProvider({ readKey: () => 'fixture-key',
      fetchImpl: async () => new Response('{}', { status }) });
    await assert.rejects(provider.calculateRoutes(origin, destination), status === 429 ? /quota/ : /could not complete/);
  }
  const oversized = createGoogleProvider({ readKey: () => 'fixture-key', fetchImpl: async () => new Response(' '.repeat(1024 * 1024 + 1)) });
  await assert.rejects(oversized.calculateRoutes(origin, destination), /exceeded/);
  const controller = new AbortController(); controller.abort();
  const provider = createGoogleProvider({ readKey: () => 'fixture-key', fetchImpl: async () => new Response('{}') });
  await assert.rejects(provider.calculateRoutes(origin, destination, {}, controller.signal));
});
test('private saved journeys read back exactly, expire route data and do not leak across sessions', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-navigator-'));
  let now = at;
  try {
    const identity = { agentId: 'main', sessionId: 'one', sessionKey: 'agent:main:one' };
    const store = createJourneyStore({ root, now: () => now });
    const bound = store.bind(identity);
    const state = { schemaVersion: 1, sessionId: 'one', revision: 'one', persistent: true,
      lastUpdated: new Date(now).toISOString(), journey: { lastUpdated: new Date(now).toISOString(), routeOptions: [{ id: 'route' }], leaveBy: {} },
      currentLocation: { coordinates: origin.coordinates, observedAt: new Date(now).toISOString() },
      dayPath: [{ id: 'event', status: 'feasible', slackSeconds: 600, leaveBy: {},
        route: { dataFreshness: { validUntil: new Date(now + 300000).toISOString() } } }] };
    await bound.write(state, null, undefined, () => {});
    const saved = await createJourneyStore({ root, now: () => now }).bind(identity).read();
    assert.equal(saved.revision, state.revision);
    assert.deepEqual(saved.journey.routeOptions, []);
    assert.equal(saved.journey.leaveBy, null);
    assert.equal(saved.currentLocation, undefined, 'saving a journey does not persist the separate browser position');
    assert.deepEqual(await bound.read(), state);
    assert.equal(await store.bind({ ...identity, sessionId: 'two' }).read(), null);
    now += 300001;
    assert.equal((await bound.read()).journey.status, 'stale');
    assert.deepEqual((await bound.read()).journey.routeOptions, []);
    assert.deepEqual((await bound.read()).dayPath, [{ id: 'event', status: 'stale' }]);
    await assert.rejects(bound.write({ ...state, revision: 'two' }, 'wrong', undefined, () => {}), /changed/);
    now += 86400000;
    assert.equal(await bound.read(), null);
    assert.deepEqual(await fs.readdir(root), []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('owned native conversation binding is checked before and after execution and connections are stopped', async () => {
  const id = randomUUID();
  let metadata = { mode: 'agent', provider: 'openclaw', native_agent_id: 'main',
    native_session_id: 'fixture-session', native_session_key: 'agent:main:fixture' };
  let stopped = 0, calls = 0, vehicleReads = 0, retireDuringWeather = false, retireDuringVehicle = false;
  const f = fixture();
  const bridge = createNavigator({ readConversation: async owner => owner === 'owner' ? metadata : null,
    readWeather: async (place, _signal, route) => {
      assert.deepEqual(place.coordinates, destination.coordinates);
      assert.equal(route.arrivalTime, f.state().journey.routeOptions.find(row => row.id === f.state().journey.selectedRouteId).arrivalTime);
      assert.ok(route.dataFreshness);
      if (retireDuringWeather) metadata = { ...metadata, native_session_id: 'retired-session' };
      return { status: 'unavailable' };
    },
    readVehicle: async owner => {
      assert.equal(owner, 'owner');
      vehicleReads++;
      if (retireDuringVehicle) metadata = { ...metadata, native_session_id: 'retired-session' };
      return { estimatedRangeKm: 100, batterySoc: 70,
        freshness: { observedAt: new Date().toISOString(), state: 'current' } };
    },
    connect: async () => ({ methods: ['sessions.describe', 'snfx.navigator.execute'], stop() { stopped++; },
      async request(method, params) {
        calls++;
        if (method === 'sessions.describe') return { session: { key: 'agent:main:fixture', sessionId: 'fixture-session' } };
        const result = await f.execute(params.input);
        result.completedAt = new Date().toISOString();
        return result;
      } }),
  });
  await assert.rejects(bridge.execute('other-owner', id, { operation: 'snapshot' }), /not found/);
  assert.equal(calls, 0);
  const receipt = await bridge.execute('owner', id, { operation: 'snapshot' });
  assert.equal(receipt.conversationId, id); assert.equal(stopped, 1);
  assert.equal(vehicleReads, 0, 'an empty journey must not read the vehicle source');
  assert.throws(() => projectReceipt({ ...receipt, sessionId: 'different' },
    { sessionId: 'fixture-session', sessionKey: 'agent:main:fixture' }, 'snapshot'), /current journey receipt/);
  await f.change({ operation: 'calculate-route', origin, destination });
  const driving = await bridge.execute('owner', id, { operation: 'snapshot' });
  assert.equal(driving.journeyVehicle.status, 'observed');
  assert.equal(driving.journeyVehicle.readinessConfirmed, false);
  retireDuringWeather = true;
  await assert.rejects(bridge.execute('owner', id, { operation: 'snapshot' }), /conversation changed/);
  assert.equal(stopped, 3, 'retirement during Weather must still close the gateway connection');
  retireDuringWeather = false;
  retireDuringVehicle = true;
  metadata = { ...metadata, native_session_id: 'fixture-session' };
  await assert.rejects(bridge.execute('owner', id, { operation: 'snapshot' }), /conversation changed/);
  assert.equal(stopped, 4, 'retirement during Audi loading must still close the gateway connection');
  metadata = { ...metadata, provider: 'local' };
  await assert.rejects(bridge.execute('owner', id, { operation: 'snapshot' }), /OpenClaw/);
});
test('Navigator materializes only owned unbound missing native sessions without starting a turn', async () => {
  const { nativeConversationBinding } = require('../lib/nativeAgentMode');
  const id = randomUUID(), f = fixture();
  let metadata = { mode: 'agent', provider: 'openclaw' };
  const readConversation = async owner => owner === 'owner' ? metadata : null;
  const binding = await nativeConversationBinding(id, 'owner', readConversation);
  let session = null, created = null, malformed = false, mismatch = false, retire = false, abort = null, stopped = 0;
  const calls = [];
  const bridge = createNavigator({ readConversation, connect: async () => ({
    methods: ['sessions.describe', 'sessions.create', 'snfx.navigator.execute'],
    stop() { stopped++; },
    async request(method, params) {
      calls.push(method);
      if (method === 'sessions.describe') return { session };
      if (method === 'sessions.create') {
        assert.deepEqual(params, { key: binding.sessionKey, agentId: 'frost' });
        created = { ok: true, key: params.key, sessionId: 'fixture-session', runStarted: malformed };
        session = { key: params.key, sessionId: mismatch ? 'other-session' : created.sessionId };
        if (retire) metadata = null;
        abort?.abort();
        return created;
      }
      const result = await f.execute(params.input);
      return { ...result, sessionId: params.sessionId, completedAt: new Date().toISOString(),
        state: { ...result.state, sessionKey: params.sessionKey } };
    },
  }) });
  const snapshot = { operation: 'snapshot' };
  await assert.rejects(bridge.execute('other', id, snapshot), /not found/);
  assert.deepEqual(calls, []);
  await bridge.execute('owner', id, snapshot);
  assert.deepEqual(calls, ['sessions.describe', 'sessions.create', 'sessions.describe', 'snfx.navigator.execute']);
  calls.length = 0;
  await bridge.execute('owner', id, snapshot);
  assert.deepEqual(calls, ['sessions.describe', 'snfx.navigator.execute']);
  metadata = { ...metadata, native_agent_id: 'frost', native_session_key: binding.sessionKey, native_session_id: 'fixture-session' };
  session = null; calls.length = 0;
  await assert.rejects(bridge.execute('owner', id, snapshot), /removed/);
  assert.deepEqual(calls, ['sessions.describe'], 'an explicit removed native binding must never be recreated');
  metadata = { mode: 'agent', provider: 'openclaw' };
  session = undefined; calls.length = 0;
  await assert.rejects(bridge.execute('owner', id, snapshot), /unavailable/);
  assert.deepEqual(calls, ['sessions.describe'], 'only an explicit null permits creation');
  for (const scenario of ['malformed', 'mismatch', 'retire', 'abort']) {
    metadata = { mode: 'agent', provider: 'openclaw' }; session = null; calls.length = 0;
    malformed = scenario === 'malformed'; mismatch = scenario === 'mismatch'; retire = scenario === 'retire';
    abort = scenario === 'abort' ? new AbortController() : null;
    await assert.rejects(bridge.execute('owner', id, snapshot, abort?.signal),
      /not confirmed|changed during creation|conversation changed|aborted/);
    assert.ok(!calls.includes('snfx.navigator.execute'), scenario + ' must not execute a journey operation');
  }
  assert.equal(stopped, 8);
});
test('fresh Navigator uses metadata-only conversation creation and snapshots before the first interactive route', async () => {
  const vm = require('node:vm');
  const source = await fs.readFile(path.join(__dirname, '../public/js/app.js'), 'utf8');
  const dom = fixtureDom(), f = fixture();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const requests = [], metadata = [];
  let widget, releaseHistory;
  const context = {
    window: { snfxCsrfFetch: async (url, init) => {
      assert.equal(url, '/metadata-only');
      metadata.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ conversation: { id: 'fresh-navigator' } }));
    } },
    currentConversationId: '', browserConversationGeneration: 0, mcpAccountScope: 'owner',
    historyClearing: false, historyReady: new Promise(resolve => { releaseHistory = resolve; }),
    nativeConversationMode: true, nativeHistoryLoadError: false, experience: 'chat',
    interactionMode: 'agent', currentProvider: 'openclaw', selectedOpenclawModel: 'selected-model',
    currentNativeAgentId: 'main', pendingConversationCreation: null, pendingConversationCreates: new Set(),
    conversationApi: () => '/metadata-only', historyHeaders: () => ({}), createNativeTurnId: () => 'creation-id',
    rememberExperienceSession() {}, activeConversationStore: { write() {} },
    refreshConversationList: async () => {},
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('      window._frostEnsureNavigatorConversation ='),
    source.indexOf('      var nativeBrowserView =')), context);
  vm.runInContext(source.slice(source.indexOf('      function ensureConversation(firstContent)'),
    source.indexOf('      function persistDurableMessage(')), context);
  context.window._frostNavigatorConversationChanged = () => widget.conversationChanged();
  f.provider.geocode = async query => [{ ...(query === 'Origin' ? origin : destination), id: query }];
  widget = createNavigatorWidget({ document: dom.document,
    conversation: () => ({ id: context.currentConversationId }),
    ensureConversation: isCurrent => context.window._frostEnsureNavigatorConversation(isCurrent),
    fetch: async (url, init) => {
      assert.equal(url, '/api/frost/navigator/conversations/fresh-navigator');
      const input = JSON.parse(init.body); requests.push(input);
      return new Response(JSON.stringify({ ...await f.execute(input), conversationId: context.currentConversationId }));
    } });
  try {
    widget.start(); await settle();
    assert.equal(metadata.length, 0, 'wait for history restoration before selecting a fresh conversation');
    releaseHistory(); await settle();
    assert.equal(metadata.length, 1);
    assert.deepEqual(metadata[0], { title: 'Navigator', experience: 'chat', mode: 'agent', provider: 'openclaw',
      model: 'selected-model', agentId: 'main', creationId: 'creation-id' });
    assert.deepEqual(requests, [{ operation: 'snapshot' }]);
    const revision = f.state().revision;
    const from = widget.element.querySelector('[aria-label="Journey origin"]');
    from.value = 'Origin'; from.fire('input');
    widget.element.querySelector('[aria-label="Journey destination"]').value = 'Destination';
    widget.element.querySelector('form').fire('submit'); await settle();
    assert.equal(requests[1].operation, 'calculate-route');
    assert.equal(requests[1].expectedRevision, revision);
    assert.equal(widget.context('fresh-navigator').activeJourneyId, f.state().journey.id);
    await widget.refresh();
    assert.equal(metadata.length, 1, 'existing sessions are reused without changing experience or agent');
    const selected = context.currentConversationId;
    context.currentConversationId = '';
    let resume;
    context.historyReady = new Promise(resolve => { resume = resolve; });
    const stale = context.window._frostEnsureNavigatorConversation();
    context.browserConversationGeneration++; context.currentConversationId = selected; resume();
    assert.equal(await stale, null);
    assert.equal(metadata.length, 1, 'a context switch while waiting must not create another session');
    widget.stop(); context.currentConversationId = '';
    context.historyReady = new Promise(resolve => { resume = resolve; });
    widget.start(); widget.stop(); resume(); await settle();
    assert.equal(requests.length, 3, 'stopped initialization must not send a Navigator request');
    assert.equal(metadata.length, 1, 'stopped initialization must not select or create a conversation after history loads');
  } finally { widget.destroy(); }
});
test('Navigator snapshot polling honors HTTP-date 429 across refresh and conversation changes', async () => {
  const dom = fixtureDom(), f = fixture();
  let now = Date.parse('2026-12-28T12:00:00Z');
  dom.globals.Date = class extends Date { static now() { return now; } };
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const requests = [];
  let throttled = true;
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'conversation' }),
    fetch: async (_url, init) => {
      const input = JSON.parse(init.body); requests.push(input.operation);
      if (throttled) return new Response(JSON.stringify({ error: 'Too many requests' }),
        { status: 429, headers: { 'Retry-After': 'Mon, 28 Dec 2026 12:02:00 GMT' } });
      return new Response(JSON.stringify({ ...await f.execute(input), conversationId: 'conversation' }));
    } });
  widget.start(); await settle();
  assert.deepEqual(requests, ['snapshot']);
  assert.match(widget.element.textContent, /Too many requests/);
  assert.ok([...dom.timers.values()].some(timer => timer.delay === 120000));
  await widget.refresh(); widget.conversationChanged(); await settle();
  assert.deepEqual(requests, ['snapshot']);
  throttled = false; now += 120000;
  const timer = [...dom.timers.values()].find(entry => entry.delay === 120000);
  assert.ok(timer); timer.callback(); await settle();
  assert.deepEqual(requests, ['snapshot', 'snapshot']);
  assert.ok([...dom.timers.values()].some(entry => entry.delay === 10000));
  widget.destroy();
});
test('Navigator reports unreadable 429 responses and falls back to a bounded delay', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'conversation' }),
    fetch: async () => new Response('unavailable', { status: 429 }) });
  widget.start(); await settle();
  assert.match(widget.element.textContent, /HTTP 429/);
  assert.ok([...dom.timers.values()].some(timer => timer.delay > 59000 && timer.delay <= 60000));
  widget.destroy();
});
test('browser location consent reaches native state without prompt coordinates and ignores late or denied callbacks', async () => {
  const dom = fixtureDom();
  let success, failure, options;
  dom.globals.window.navigator = { geolocation: { getCurrentPosition(accepted, rejected, input) {
    success = accepted; failure = rejected; options = input;
  } } };
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const f = fixture();
  await f.change({ operation: 'calculate-route', origin, destination });
  let id = 'location-conversation';
  const requests = [];
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id }),
    fetch: async (_url, init) => {
      const input = JSON.parse(init.body); requests.push(input);
      return new Response(JSON.stringify({ ...await f.execute(input), conversationId: id }));
    } });
  dom.document.body.append(widget.element);
  widget.start(); await settle();
  const location = dom.button(widget.element, 'Use my location');
  assert.equal(location.disabled, true, 'opening Navigator automatically requests permission');
  assert.equal(f.state().currentLocation, undefined, 'asking permission alone shares nothing');
  success({ coords: origin.coordinates, timestamp: at }); await settle();
  assert.equal(widget.element.querySelector('[aria-label="Journey origin"]').value, 'Origin',
    'automatic sharing must preserve the existing explicit journey origin');
  location.fire('click');
  assert.equal(location.disabled, true);
  assert.equal(options.maximumAge, 0);
  await success({ coords: origin.coordinates, timestamp: at });
  await settle();
  assert.equal(f.state().currentLocation.coordinates.latitude, origin.coordinates.latitude);
  assert.equal(widget.context(id).currentLocation.available, true);
  assert.doesNotMatch(JSON.stringify(widget.context(id)), /coordinates|latitude|longitude/);
  await widget.refresh();
  assert.equal(widget.element.querySelector('[aria-label="Journey origin"]').value, 'Current location');
  assert.equal(requests.filter(input => input.operation === 'calculate-route').length, 0);
  location.fire('click'); failure({ code: 1 });
  assert.match(widget.element.textContent, /permission denied/);
  assert.equal(location.disabled, false);
  location.fire('click'); const beforeClear = success;
  dom.button(widget.element, 'Clear journey').fire('click'); await settle();
  const afterClear = requests.length;
  await beforeClear({ coords: destination.coordinates, timestamp: at }); await settle();
  assert.equal(requests.length, afterClear, 'Clear also retires a pending permission request');
  assert.equal(f.state().currentLocation, null);
  location.fire('click'); const lateSuccess = success, lateFailure = failure;
  id = 'other-conversation'; widget.conversationChanged(); await settle();
  const before = requests.length, text = widget.element.textContent;
  await lateSuccess({ coords: destination.coordinates, timestamp: at });
  lateFailure({ code: 1 }); await settle();
  assert.equal(requests.length, before, 'a retired permission prompt cannot mutate another conversation');
  assert.equal(widget.element.textContent, text);
  location.fire('click'); const beforeStop = success;
  widget.stop(); widget.start(); await settle();
  const afterRestart = requests.length;
  await beforeStop({ coords: destination.coordinates, timestamp: at }); await settle();
  assert.equal(requests.length, afterRestart, 'stop/restart also invalidates a permission prompt');
  widget.destroy();
});
test('automatic position waits for in-flight snapshots, preserves typed origins and defaults destination-only form requests', async () => {
  const dom = fixtureDom(), f = fixture();
  let accepted, prompts = 0, holdSnapshot = false, releaseSnapshot;
  dom.globals.window.navigator = { geolocation: { getCurrentPosition(success) { prompts++; accepted = success; } } };
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const requests = [];
  f.provider.geocode = async query => [query === destination.name ? destination : origin];
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'default-location' }),
    fetch: async (_url, init) => {
      const input = JSON.parse(init.body); requests.push(input);
      if (holdSnapshot && input.operation === 'snapshot') await new Promise(resolve => { releaseSnapshot = resolve; });
      return new Response(JSON.stringify({ ...await f.execute(input), conversationId: 'default-location' }));
    } });
  dom.document.body.append(widget.element);
  assert.equal(prompts, 0, 'an inactive widget cannot ask for location');
  widget.start(); await settle(); assert.equal(prompts, 1);
  const originInput = widget.element.querySelector('[aria-label="Journey origin"]');
  originInput.value = 'Explicit typed origin'; originInput.fire('input');
  holdSnapshot = true; const refresh = widget.refresh(); await settle();
  accepted({ coords: origin.coordinates, timestamp: at }); await settle();
  assert.equal(requests.filter(input => input.currentLocation).length, 0, 'position must wait rather than be dropped while busy');
  holdSnapshot = false; releaseSnapshot(); await refresh; await settle();
  assert.equal(requests.filter(input => input.currentLocation).length, 1);
  assert.equal(originInput.value, 'Explicit typed origin', 'automatic positioning never overwrites a typed from-to origin');
  await widget.refresh(); assert.equal(prompts, 1, 'polling cannot repeat the permission request');
  originInput.value = ''; originInput.fire('input');
  widget.element.querySelector('[aria-label="Journey destination"]').value = destination.name;
  widget.element.querySelector('.frost-navigator-plan').fire('submit'); await settle();
  assert.equal(requests.find(input => input.operation === 'calculate-route').origin, 'CURRENT_LOCATION');
  assert.equal(f.state().journey.origin.id, 'CURRENT_LOCATION');
  originInput.value = 'Explicit from-to'; originInput.fire('input');
  widget.element.querySelector('.frost-navigator-plan').fire('submit'); await settle();
  assert.equal(requests.filter(input => input.operation === 'calculate-route').at(-1).origin, 'Explicit from-to');
  widget.element.querySelector('[aria-label="Journey destination"]').value = 'New destination';
  widget.element.querySelector('.frost-navigator-plan').fire('submit'); await settle();
  assert.equal(requests.filter(input => input.operation === 'calculate-route').at(-1).origin, 'CURRENT_LOCATION',
    'a new destination must not silently reuse the previous from-to origin');
  widget.destroy();
});
test('missing browser position explains the required origin without a route request or private native error text', async () => {
  const { EventEmitter } = require('node:events');
  const dom = fixtureDom(), f = fixture(), requests = [];
  let accept, deny;
  dom.globals.window.navigator = { geolocation: { getCurrentPosition(success, failure) { accept = success; deny = failure; } } };
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  f.provider.geocode = async query => [query === destination.name ? destination : origin];
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'missing-position' }),
    fetch: async (_url, init) => {
      const input = JSON.parse(init.body); requests.push(input);
      return new Response(JSON.stringify({ ...await f.execute(input), conversationId: 'missing-position' }));
    } });
  try {
    widget.start(); await settle();
    const form = widget.element.querySelector('.frost-navigator-plan');
    widget.element.querySelector('[aria-label="Journey destination"]').value = destination.name;
    form.fire('submit'); await settle();
    assert.deepEqual(requests.map(input => input.operation), ['snapshot'], 'pending consent is not a shared position');
    assert.match(widget.element.textContent, /Use my location or enter an origin/);
    deny({ code: 1 }); form.fire('submit'); await settle();
    assert.equal(requests.length, 1, 'denied positioning must not send an invalid route request');
    const from = widget.element.querySelector('[aria-label="Journey origin"]');
    from.value = 'Explicit from-to'; from.fire('input');
    form.fire('submit'); await settle();
    assert.equal(requests.at(-1).origin, 'Explicit from-to', 'a typed origin must work without location consent');
    dom.button(widget.element, 'Use my location').fire('click');
    accept({ coords: origin.coordinates, timestamp: at }); await settle();
    from.value = ''; from.fire('input');
    form.fire('submit'); await settle();
    assert.equal(requests.at(-1).origin, 'CURRENT_LOCATION', 'only a confirmed position enables a current-location route');
  } finally { widget.destroy(); }
  const errors = [];
  const router = createNavigatorRouter({ navigator: { execute() { throw Error('current-location-required private-provider-tripwire'); } },
    onError: error => errors.push(error) });
  const response = await new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.set = () => res;
    res.status = status => { res.statusCode = status; return res; };
    res.json = body => { res.writableEnded = true; resolve({ status: res.statusCode, body }); };
    router.handle({ method: 'POST', url: '/conversations/' + randomUUID(), session: { username: 'owner' }, body: {} },
      res, error => reject(error || Error('Router did not respond')));
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.code, 'current-location-required');
  assert.match(response.body.message, /Use my location or enter an origin/);
  assert.doesNotMatch(JSON.stringify(response), /private-provider-tripwire/);
  assert.deepEqual(errors, [{ code: 'current-location-required' }]);
});
test('automatic permission denial is not repeated on polling and manual retry still defaults an empty origin', async () => {
  const dom = fixtureDom(), f = fixture();
  let accepted, rejected, prompts = 0;
  dom.globals.window.navigator = { geolocation: { getCurrentPosition(success, failure) {
    prompts++; accepted = success; rejected = failure;
  } } };
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'denied-location' }),
    fetch: async (_url, init) => new Response(JSON.stringify({
      ...await f.execute(JSON.parse(init.body)), conversationId: 'denied-location',
    })) });
  dom.document.body.append(widget.element); widget.start(); await settle();
  rejected({ code: 1 });
  assert.match(widget.element.textContent, /permission denied/);
  await widget.refresh(); await widget.refresh();
  widget.setDisplay('collapsed'); widget.setDisplay('expanded'); await settle();
  assert.equal(prompts, 1);
  assert.equal(f.state().currentLocation, undefined);
  dom.button(widget.element, 'Use my location').fire('click');
  accepted({ coords: origin.coordinates, timestamp: at }); await settle();
  assert.equal(prompts, 2);
  assert.equal(widget.element.querySelector('[aria-label="Journey origin"]').value, 'Current location');
  assert.equal(f.state().journey, null, 'permission alone must not plan a route');
  widget.destroy();
});
test('day time scrubbing is local, exposes bounded plan references and clears in driving-safe mode or another conversation', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const f = fixture();
  await f.change({ operation: 'build-day-path', events: [
    { id: 'one', response: 'accepted', location: origin, start: '2026-11-15T09:00:00Z', end: '2026-11-15T10:00:00Z' },
    { id: 'two', response: 'accepted', location: destination, start: '2026-11-15T10:10:00Z', end: '2026-11-15T11:00:00Z' },
    { id: 'private', response: 'unknown', private: true, location: 'Never reveal this', start: '2026-11-15T12:00:00Z', end: '2026-11-15T13:00:00Z' },
  ] });
  let requests = 0, id = 'day-conversation';
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id }),
    fetch: async (_url, init) => {
      requests++;
      return new Response(JSON.stringify({ ...await f.execute(JSON.parse(init.body)), conversationId: id }));
    } });
  dom.document.body.append(widget.element);
  widget.start(); await settle(); widget.setDisplay('expanded');
  const timeline = widget.element.querySelector('.frost-navigator-timeline');
  const scrubber = timeline.querySelector('input');
  scrubber.value = String(Date.parse('2026-11-15T10:05:00Z') / 1000);
  scrubber.fire('input');
  assert.equal(widget.context(id).selectedDayEventId, 'two', 'the travel gap previews the next commitment');
  assert.equal(widget.context(id).previewTime, '2026-11-15T10:05:00.000Z');
  assert.equal(requests, 1, 'scrubbing must not execute a task, calendar read or traffic refresh');
  assert.equal(f.routes(), 1);
  assert.deepEqual(widget.context(id).visibleDayEventIds, ['one', 'two']);
  assert.equal(JSON.stringify(widget.context(id)).includes('Never reveal this'), false);
  assert.equal(JSON.stringify(widget.context(id)).includes('coordinates'), false);
  assert.match(timeline.querySelector('output').textContent, /plan preview, not live travel/);
  const dayButtons = widget.element.querySelector('.frost-navigator-day').querySelectorAll('button');
  dayButtons[0].fire('click');
  assert.equal(widget.context(id).selectedDayEventId, 'one');
  assert.equal(dayButtons[0].getAttribute('aria-pressed'), 'true');
  timeline.querySelector('button').fire('click');
  assert.equal(widget.context(id).selectedDayEventId, null);
  dayButtons[1].fire('click');
  dom.button(widget.element, 'Driving-safe presentation').fire('click'); await settle();
  assert.equal(timeline.hidden, true);
  assert.equal(widget.context(id).selectedDayEventId, null);
  scrubber.fire('input');
  assert.equal(widget.context(id).previewTime, null);
  id = 'other-conversation'; widget.conversationChanged();
  assert.equal(widget.context(id), null);
  widget.destroy();
  await settle();
  assert.equal(dom.timers.size, 0);
});
test('native request controls preserve composer drafts, bind current journey identity and never execute effects', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget, draftNavigatorRequest } = dom.load('navigatorWidget.js',
    ['createNavigatorWidget', 'draftNavigatorRequest']);
  const composer = dom.document.createElement('input');
  dom.document.body.append(composer);
  const f = fixture();
  let id = 'native-request-conversation', requests = 0, proposals = 0, pause = false, release, calendarAvailable = false;
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id }),
    calendarAvailable: () => calendarAvailable,
    propose(text) { proposals++; return draftNavigatorRequest(composer, text); },
    fetch: async (_url, init) => {
      requests++;
      if (pause) await new Promise(resolve => { release = resolve; });
      return new Response(JSON.stringify({ ...await f.execute(JSON.parse(init.body)), conversationId: id }));
    } });
  dom.document.body.append(widget.element);
  const click = label => dom.button(widget.element, label).fire('click');
  const reference = () => JSON.parse(composer.value.split('\n').at(-1));
  click('Ask Frost to monitor');
  assert.equal(proposals, 0, 'an inactive widget must not draft against an old conversation');
  widget.start(); await settle();
  click('Ask Frost to monitor');
  assert.equal(proposals, 0, 'monitoring requires a journey');
  assert.equal(dom.button(widget.element, "Build today's Day Path through Frost").hidden, true);
  click("Build today's Day Path through Frost");
  assert.equal(proposals, 0, 'a disabled module cannot prepare calendar requests');
  calendarAvailable = true;
  await widget.refresh();
  click("Build today's Day Path through Frost");
  assert.equal(proposals, 1, 'source retrieval can be requested before there is a journey');
  assert.match(composer.value, /existing authorized native Calendar/);
  assert.match(composer.value, /Google, Microsoft or Apple/);
  assert.equal(reference().journeyId, null);
  assert.equal(requests, 2, 'a draft must not fetch calendar data or execute a tool');
  const saved = composer.value;
  click("Build today's Day Path through Frost");
  assert.equal(composer.value, saved, 'the existing user draft must survive a second request');
  assert.match(widget.element.querySelector('[role="status"]').textContent, /was not drafted/);
  await f.change({ operation: 'calculate-route', origin, destination });
  await widget.refresh();
  const before = requests;
  for (const label of ['Prepare car through Frost', 'Ask Frost to monitor']) {
    composer.value = ''; click(label);
    assert.deepEqual(reference(), { conversationId: id, sessionId: f.state().sessionId,
      widgetInstanceId: f.state().widgetInstanceId, revision: f.state().revision,
      journeyId: f.state().journey.id, routeId: f.state().journey.selectedRouteId });
    assert.doesNotMatch(composer.value, /latitude|longitude/);
    assert.equal(requests, before, 'native effects and scheduling remain behind the reviewed Frost send');
  }
  const count = proposals;
  composer.value = ''; click('Review calendar travel block');
  assert.equal(proposals, count, 'a travel block needs an actual leave-by calculation');
  await f.change({ operation: 'calculate-leave-by', appointmentStart: '2026-11-14T15:00:00Z' });
  await widget.refresh();
  click('Review calendar travel block');
  assert.match(composer.value, /proposal for this journey, not a calendar write/);
  assert.equal(reference().revision, f.state().revision);
  pause = true;
  const refreshing = widget.refresh();
  await settle();
  const synchronizedCount = proposals;
  click('Prepare car through Frost');
  assert.equal(proposals, synchronizedCount, 'pending synchronization must not draft stale effects');
  assert.equal(typeof release, 'function');
  release(); await refreshing;
  id = 'different-conversation';
  click('Prepare car through Frost');
  assert.equal(proposals, synchronizedCount, 'a conversation switch invalidates all old action references');
  widget.destroy();
  assert.equal(dom.timers.size, 0);
});
test('place clarification shows provider addresses and survives polling, voice and explicit refresh', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const f = fixture(), id = 'clarification-conversation';
  f.provider.searchPlaces = async () => ['First Square 1', 'Second Square 2'].map((formattedAddress, index) => ({
    id: 'station-' + index, name: 'Central Station', formattedAddress, coordinates: destination.coordinates,
  }));
  await f.change({ operation: 'calculate-route', origin, destination: 'Central Station' });
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id }),
    fetch: async (_url, init) => new Response(JSON.stringify({
      ...await f.execute(JSON.parse(init.body)), conversationId: id,
    })) });
  dom.document.body.append(widget.element);
  widget.start(); await settle();
  const status = widget.element.querySelector('[role="status"]');
  assert.match(status.textContent, /Choose one of the highlighted places/);
  const choices = widget.element.querySelector('.frost-navigator-places').querySelectorAll('button');
  assert.match(choices[0].textContent, /Central Station.*First Square 1/);
  assert.match(choices[1].textContent, /Central Station.*Second Square 2/);
  const clarification = status.textContent;
  widget.voiceState('listening'); await widget.refresh();
  assert.equal(status.textContent, clarification);
  dom.button(widget.element, 'Refresh journey').fire('click'); await settle();
  assert.equal(status.textContent, clarification);
  choices[1].fire('click'); await settle();
  assert.equal(f.state().selectedPlaceId, 'station-1');
  dom.button(widget.element, 'Review calendar travel block').fire('click');
  const error = status.textContent;
  assert.equal(status.dataset.state, 'error');
  widget.voiceState('degraded'); await widget.refresh();
  assert.equal(status.textContent, error);
  assert.equal(status.dataset.state, 'error');
  assert.match(dom.button(widget.element, 'Collapse Navigator journey orb').getAttribute('aria-description'),
    /Microphone unavailable/);
  dom.button(widget.element, 'Refresh journey').fire('click'); await settle();
  assert.equal(status.dataset.state, 'ready');
  assert.match(status.textContent, /Journey synchronized/);
  widget.destroy();
  assert.equal(dom.timers.size, 0);
});
test('empty Navigator waits for a location without loading a world map, then starts at the shared position', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const f = fixture(), centers = [];
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'center-fixture' }),
    loadMapModule: async () => ({ createNavigatorMap: async (_host, _configuration, options) => {
      centers.push(options.initialCenter);
      return { update() {}, destroy() {}, drivingSafe() {}, activity() {} };
    } }),
    fetch: async (_url, init) => new Response(JSON.stringify({
      ...await f.execute(JSON.parse(init.body)), conversationId: 'center-fixture',
      mapConfiguration: { provider: 'google', configured: true, browserKey: 'fixture-key' },
    })) });
  dom.document.body.append(widget.element);
  widget.start(); await settle();
  assert.equal(centers.length, 0, 'missing consented coordinates must not initialize a world map');
  assert.match(widget.element.textContent, /Use my location or select a place to center/);
  await f.change({ operation: 'update-journey', currentLocation: {
    coordinates: origin.coordinates, observedAt: new Date(at).toISOString(),
  } });
  await widget.refresh();
  assert.deepEqual(centers, [origin.coordinates]);
  assert.equal(f.state().journey, null, 'centering must not create a journey');
  widget.destroy();
});
test('no-journey camera prefers shared location over configured Home and falls back when consent expires', async () => {
  for (const savedPlaces of [[], [{ name: 'Home', address: 'Fixture home', placeId: 'fixture-home',
    coordinates: destination.coordinates }]]) {
    const dom = fixtureDom();
    const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
    const f = fixture({ savedPlaces, symbolicPlaces: { HOME: savedPlaces.length ? origin.coordinates : destination.coordinates } });
    const home = await f.execute({ operation: 'snapshot' });
    assert.deepEqual(home.homeCoordinates, destination.coordinates, 'pinned Admin Home takes precedence over legacy configuration');
    assert.equal(projectToolReceipt(home).homeCoordinates, undefined, 'private camera coordinates never enter the model receipt');
    let loads = 0;
    const centers = [];
    const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'home-center-fixture' }),
      loadMapModule: async () => ({ createNavigatorMap: async (_host, _configuration, options) => {
        loads++;
        assert.deepEqual(options.initialCenter, destination.coordinates);
        return { update(_journey, _places, { center }) { centers.push(center); }, destroy() {}, drivingSafe() {}, activity() {} };
      } }),
      fetch: async (_url, init) => new Response(JSON.stringify({
        ...await f.execute(JSON.parse(init.body)), conversationId: 'home-center-fixture',
        mapConfiguration: { provider: 'google', configured: true, browserKey: 'fixture-key' },
      })) });
    dom.document.body.append(widget.element);
    widget.start(); await settle();
    assert.deepEqual(centers.at(-1), destination.coordinates, 'an empty journey can center on configured Home without creating a route');
    await f.change({ operation: 'update-journey', currentLocation: {
      coordinates: origin.coordinates, observedAt: new Date(at).toISOString(),
    } });
    await widget.refresh();
    assert.deepEqual(centers.at(-1), origin.coordinates, 'available shared location outranks Home');
    f.advance(900000);
    await widget.refresh();
    assert.deepEqual(centers.at(-1), destination.coordinates, 'expired consent must fall back to Home');
    assert.equal(loads, 1, 'location changes reuse the existing map');
    assert.equal(f.state().journey, null);
    widget.destroy();
  }
});
test('enabled Navigator opens and loads the configured map automatically, preserving explicit collapse and conversation isolation', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const f = fixture(), other = fixture();
  for (const context of [f, other]) await context.change({ operation: 'update-journey', currentLocation: {
    coordinates: origin.coordinates, observedAt: new Date(at).toISOString(),
  } });
  let id = 'one', loads = 0, destroyed = 0;
  const shown = [];
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id }),
    loadMapModule: async () => ({ createNavigatorMap: async (_host, configuration) => {
      assert.equal(configuration.browserKey, 'fixture-key');
      loads++;
      return { update: journey => shown.push(journey?.id || null), destroy() { destroyed++; },
        drivingSafe() {}, activity() {}, screenRoute() { return null; } };
    } }),
    fetch: async (_url, init) => {
      const receipt = await (id === 'one' ? f : other).execute(JSON.parse(init.body));
      return new Response(JSON.stringify({ ...receipt, conversationId: id,
        mapConfiguration: { provider: 'google', configured: true, browserKey: 'fixture-key' } }));
    } });
  dom.document.body.append(widget.element);
  assert.equal(widget.element.querySelector('.frost-navigator-content').hidden, false);
  widget.start(); await settle();
  assert.equal(loads, 1, 'an established empty Navigator must show its map without an extra click');
  await f.change({ operation: 'calculate-route', origin, destination });
  await widget.refresh();
  assert.equal(loads, 1, 'routine snapshots reuse the map');
  assert.equal(shown.at(-1), f.state().journey.id);
  widget.setDisplay('collapsed');
  await widget.refresh();
  assert.equal(widget.context(id).displayState, 'collapsed');
  assert.equal(destroyed, 1);
  assert.equal(loads, 1, 'unchanged snapshots must not reopen an explicitly collapsed map');
  widget.setDisplay('expanded'); await settle();
  assert.equal(loads, 2);
  id = 'two'; widget.conversationChanged(); await settle();
  assert.equal(destroyed, 2);
  assert.equal(loads, 3);
  assert.equal(shown.at(-1), null, 'a new conversation must not draw the old route');
  widget.destroy();
  assert.equal(destroyed, 3);
});
test('desktop and mobile use the shared visual mode and preserve driving-safe overrides', async () => {
  for (const mobile of [false, true]) {
    const dom = fixtureDom();
    dom.globals.window.matchMedia = query => ({ matches: query === '(max-width: 700px)' && mobile });
    const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
    const f = fixture(), qualities = [], safeModes = [];
    await f.change({ operation: 'update-journey', currentLocation: {
      coordinates: origin.coordinates, observedAt: new Date(at).toISOString(),
    } });
    const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'quality-fixture' }),
      loadMapModule: async () => ({ createNavigatorMap: async (_host, _configuration, options) => {
        qualities.push(options.quality);
        return { update() {}, destroy() {}, activity() {}, screenRoute() { return null; },
          quality: value => qualities.push(value), drivingSafe: (...values) => safeModes.push(values) };
      } }),
      fetch: async (_url, init) => new Response(JSON.stringify({
        ...await f.execute(JSON.parse(init.body)), conversationId: 'quality-fixture',
        mapConfiguration: { provider: 'google', configured: true, browserKey: 'fixture-key' },
      })) });
    dom.document.body.append(widget.element);
    widget.start(); await settle();
    assert.equal(qualities[0], 2, `${mobile ? 'mobile' : 'desktop'} must initialize the actual map in Cinematic`);
    assert.equal(dom.button(widget.element, 'Cinematic map visuals'), null,
      'visual quality is controlled by the shared Theme & Visuals widget');
    dom.button(widget.element, 'Driving-safe presentation').fire('click'); await settle();
    assert.equal(widget.element.querySelector('.frost-navigator-quality-label').hidden, true);
    assert.deepEqual(safeModes.at(-1), [true, 2], 'driving-safe override must still reach the map');
    dom.button(widget.element, 'Driving-safe presentation').fire('click'); await settle();
    assert.deepEqual(safeModes.at(-1), [false, 2], 'leaving driving-safe mode restores the selected quality');
    dom.setVisualMode('eco');
    assert.equal(qualities.at(-1), 0);
    widget.setDisplay('collapsed'); widget.setDisplay('expanded'); await settle();
    assert.equal(qualities.at(-1), 0, 'reopening must retain the shared visual mode');
    widget.destroy();
  }
});
test('orb toggles the real panel and exits card minimization with synchronized controls', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const f = fixture(), displays = [];
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'orb-fixture' }),
    onDisplayChange: value => displays.push(value),
    fetch: async (_url, init) => new Response(JSON.stringify({
      ...await f.execute(JSON.parse(init.body)), conversationId: 'orb-fixture',
    })) });
  const chrome = dom.document.createElement('button');
  chrome.setAttribute('data-widget-action', 'toggle');
  widget.element.append(chrome); dom.document.body.append(widget.element);
  widget.start(); await settle();
  const heading = widget.element.querySelector('.frost-navigator-heading');
  assert.equal(heading.children[0].textContent, 'Navigator', 'the title keeps the leading header position');
  const orb = dom.button(widget.element, 'Collapse Navigator journey orb');
  assert.equal(orb.getAttribute('aria-expanded'), 'true');
  orb.fire('click'); await settle();
  assert.equal(widget.element.querySelector('.frost-navigator-content').hidden, true);
  assert.equal(orb.getAttribute('aria-label'), 'Expand Navigator journey orb');
  assert.equal(dom.button(widget.element, 'Collapse Navigator').getAttribute('aria-pressed'), 'true');
  orb.fire('click'); await settle();
  assert.equal(widget.element.querySelector('.frost-navigator-content').hidden, false);
  dom.button(widget.element, 'Minimize Navigator').fire('click'); await settle();
  assert.equal(widget.element.classList.contains('is-minimized'), true);
  assert.equal(chrome.getAttribute('aria-expanded'), 'false');
  orb.fire('click'); await settle();
  assert.equal(widget.element.classList.contains('is-minimized'), false);
  assert.equal(chrome.getAttribute('aria-expanded'), 'true');
  assert.equal(widget.context('orb-fixture').displayState, 'expanded');
  assert.deepEqual(displays.slice(-2), ['minimized', 'expanded']);
  widget.destroy();
});
test('raster fallback stays usable and recentering never recreates its map', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget } = dom.load('navigatorWidget.js', ['createNavigatorWidget']);
  const f = fixture();
  await f.change({ operation: 'update-journey', currentLocation: {
    coordinates: origin.coordinates, observedAt: new Date(at).toISOString(),
  } });
  let loads = 0, destroyed = 0, recentered = 0, report;
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id: 'fallback-fixture' }),
    loadMapModule: async () => ({ createNavigatorMap: async (_host, _configuration, options) => {
      loads++; report = options.onVisualStatus; report('raster');
      return { update() {}, recenter() { recentered++; }, destroy() { destroyed++; }, activity() {}, drivingSafe() {}, quality() {} };
    } }),
    fetch: async (_url, init) => new Response(JSON.stringify({
      ...await f.execute(JSON.parse(init.body)), conversationId: 'fallback-fixture',
      mapConfiguration: { configured: true, browserKey: 'fixture-key', vectorMapId: 'fixture-vector' },
    })) });
  dom.document.body.append(widget.element); widget.start(); await settle();
  assert.equal(dom.button(widget.element, 'Eco map visuals'), null);
  assert.match(widget.element.querySelector('.frost-navigator-quality-label').textContent, /Standard map only/);
  assert.match(widget.element.querySelector('.frost-navigator-map').parent.textContent, /Routes and controls remain available/);
  assert.equal(dom.button(widget.element, 'Reload map'), null);
  assert.doesNotMatch(widget.element.textContent, /Map unavailable/);
  dom.setVisualMode('cinematic');
  dom.setVisualMode('balanced'); await settle();
  assert.equal(loads, 1); assert.equal(destroyed, 0);
  assert.match(widget.element.querySelector('.frost-navigator-quality-label').textContent, /Standard map only/,
    'a raster map must not claim enhanced visuals after a global mode change');
  dom.button(widget.element, 'Recenter map').fire('click'); await settle();
  assert.equal(recentered, 1); assert.equal(loads, 1); assert.equal(destroyed, 0);
  dom.button(widget.element, 'Clear journey').fire('click'); await settle();
  assert.equal(loads, 1, 'clearing a journey updates overlays without constructing another Google map');
  assert.equal(destroyed, 0);
  report('ready');
  assert.match(widget.element.querySelector('.frost-navigator-quality-label').textContent, /Balanced/);
  report('quality:Balanced');
  assert.equal(widget.element.querySelector('.frost-navigator-quality-label').textContent, 'Map visuals: Balanced');
  dom.setVisualMode('cinematic');
  report('quality:Balanced');
  assert.equal(widget.element.querySelector('.frost-navigator-quality-label').textContent, 'Map visuals: Cinematic (reduced)');
  report('quality:Cinematic');
  assert.equal(widget.element.querySelector('.frost-navigator-quality-label').textContent, 'Map visuals: Cinematic');
  assert.match(widget.element.textContent, /restored after stable overlay rendering/);
  widget.destroy();
});
test('real widget retains selected context, renders routes, clears on conversation switches and cleans up', async () => {
  const dom = fixtureDom();
  const { createNavigatorWidget, navigatorPresentationIntent } = dom.load('navigatorWidget.js',
    ['createNavigatorWidget', 'navigatorPresentationIntent']);
  assert.equal(navigatorPresentationIntent('Show me the route'), true);
  assert.equal(navigatorPresentationIntent('plan a route to the airport'), true);
  assert.equal(navigatorPresentationIntent('Is New York in the USA?'), false);
  assert.equal(navigatorPresentationIntent('Do not open Navigator'), false);
  const f = fixture();
  const unrelated = fixture();
  let id = 'conversation-one', focusExits = 0;
  const openedWidgets = [], proposals = [];
  await f.change({ operation: 'calculate-route', origin, destination });
  f.provider.geocode = async query => {
    const place = [origin, destination].find(place => place.name === query);
    assert.ok(place, 'the route form must resolve its explicit fixture address');
    return [{ ...place, id: place.name.toLowerCase() }];
  };
  const widget = createNavigatorWidget({ document: dom.document, conversation: () => ({ id }),
    openWidget: value => openedWidgets.push(value),
    propose: value => { proposals.push(value); return true; },
    onFocusExit: () => { focusExits++; dom.document.body.focus(); },
    fetch: async (_url, init) => new Response(JSON.stringify({ ...await (id === 'conversation-one' ? f : unrelated)
      .execute(JSON.parse(init.body)), conversationId: id })) });
  dom.document.body.append(widget.element);
  widget.start();
  widget.setDisplay('focused');
  await settle();
  assert.equal(widget.context(id).displayState, 'focused', 'the first snapshot must preserve the requested presentation');
  widget.setDisplay('expanded');
  assert.equal(widget.context(id).activeJourneyId, f.state().journey.id);
  for (const control of widget.element.querySelectorAll('.frost-native-icon-button')) {
    assert.ok(control.querySelector('svg'), 'Navigator actions must render an icon');
    assert.ok(control.getAttribute('aria-label') && control.title, 'icon-only actions keep accessible names and tooltips');
    assert.equal(control.textContent, '', 'action buttons must not become text-heavy again');
  }
  dom.button(widget.element, 'Open Home Assistant widget').fire('click');
  dom.button(widget.element, 'Open car widget').fire('click');
  dom.button(widget.element, 'Prepare car through Frost').fire('click');
  assert.deepEqual(openedWidgets, ['home-assistant', 'audi']);
  assert.equal(proposals.length, 1);
  assert.match(proposals[0], /existing Home Assistant integration/);
  assert.match(proposals[0], /verify the requested effect/);
  dom.button(widget.element, 'Travel mode: transit').fire('click');
  assert.equal(dom.button(widget.element, 'Travel mode: transit').getAttribute('aria-pressed'), 'true');
  assert.equal(dom.button(widget.element, 'Travel mode: driving').getAttribute('aria-pressed'), 'false');
  widget.element.querySelector('form').fire('submit');
  await settle();
  assert.equal(f.state().journey.mode, 'transit', 'icon mode selection must reach the actual route calculation');
  const routeButtons = widget.element.querySelector('.frost-navigator-routes').querySelectorAll('button');
  assert.equal(routeButtons.length, 2);
  routeButtons[1].fire('click'); await settle();
  assert.equal(widget.context(id).selectedRouteId, f.state().journey.routeOptions[1].id);
  widget.setDisplay('minimized');
  assert.equal(widget.context(id).activeJourneyId, f.state().journey.id);
  await widget.refresh();
  assert.equal(widget.context(id).displayState, 'minimized', 'an unchanged snapshot must preserve local chrome state');
  const input = widget.element.querySelector('input');
  input.focus();
  widget.setDisplay('expanded');
  await widget.refresh();
  assert.equal(dom.document.activeElement, input, 'routine refresh must not move keyboard focus');
  assert.equal(focusExits, 0);
  widget.setDisplay('focused');
  widget.element.fire('keydown', { key: 'Escape' });
  await settle();
  assert.equal(widget.context(id).displayState, 'expanded');
  assert.equal(focusExits, 1, 'Escape restores the existing Frost composer focus once');
  dom.button(widget.element, 'Driving-safe presentation').fire('click'); await settle();
  assert.equal(f.state().drivingSafe, true);
  assert.equal(widget.context(id).drivingSafe, true);
  assert.equal(widget.element.querySelector('form').hidden, true, 'driving-safe mode must suppress complex planning');
  assert.equal(widget.element.querySelector('.frost-navigator-routes').hidden, true);
  assert.equal(dom.button(widget.element, 'Prepare car through Frost').hidden, true);
  assert.equal(dom.button(widget.element, 'Review navigation handoff').hidden, false);
  dom.button(widget.element, 'Review navigation handoff').fire('click');
  await settle();
  assert.equal(widget.element.querySelectorAll('a').length, 1);
  assert.equal(widget.context('unrelated'), null);
  id = 'conversation-two'; widget.conversationChanged(); await settle();
  assert.equal(widget.context('conversation-one'), null);
  assert.equal(widget.context(id).activeJourneyId, null);
  assert.equal(widget.context(id).drivingSafe, false, 'a different conversation must not inherit presentation state');
  assert.equal(widget.element.querySelectorAll('a').length, 0, 'conversation switches remove previous navigation coordinates');
  widget.clear();
  assert.equal(widget.context(id), null, 'account reset must clear Navigator observations');
  widget.stop(); widget.destroy();
  assert.equal(widget.element.isConnected, false);
});
test('isolated Chat and Talk widget sessions share only the current owned conversation', async () => {
  const { nativeAgentContext } = require('../lib/nativeAgentMode');
  const { createWidgetSessionBinding } = require('../lib/widgetSessionBinding');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-widget-binding-'));
  const folder = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-navigator');
  const previousEndpoint = process.env.SNFX_BOARD_INGEST_URL;
  const previousToken = process.env.SNFX_FROST_ACTION_TOKEN;
  const originalFetch = globalThis.__widgetSessionFixtureFetch;
  const originalProvider = globalThis.__widgetSessionFixtureProvider;
  const conversations = new Map(), tasks = new Map(), sessions = new Map();
  let duringCalculation;
  const owner = 'alice', conversationId = randomUUID();
  const target = { agentId: 'frost', sessionKey: 'agent:frost:owned', sessionId: 'owned-native' };
  const metadata = identity => ({ mode: 'agent', provider: 'openclaw', native_agent_id: identity.agentId,
    native_session_key: identity.sessionKey, native_session_id: identity.sessionId });
  conversations.set(`${owner}:${conversationId}`, metadata(target));
  sessions.set(target.sessionKey, target.sessionId);
  const readConversation = async (actor, id) => conversations.get(`${actor}:${id}`) || null;
  const repository = { async getNativeSourceTask(key, runId) {
    const task = tasks.get(runId);
    return task?.status === 'running' && task.repository_context.nativeAgent.sessionKey === key ? task : null;
  } };
  const resolver = createWidgetSessionBinding({ repository, readConversation, connect: async () => ({
    methods: ['sessions.describe'], stop() {},
    async request(_method, { key }) {
      return { session: sessions.has(key) ? { key, sessionId: sessions.get(key) } : null };
    },
  }) });
  process.env.SNFX_BOARD_INGEST_URL = 'https://athena.invalid/api/frost/boards';
  process.env.SNFX_FROST_ACTION_TOKEN = 'fixture-token'.padEnd(32, 'x');
  globalThis.__widgetSessionFixtureFetch = async (_url, init) => {
    try { return new Response(JSON.stringify({ version: 1, identity: await resolver.resolve(JSON.parse(init.body)) })); }
    catch (error) {
      assert.equal(error.code, 'widget-session-unavailable');
      return new Response('{}', { status: 409 });
    }
  };
  globalThis.__widgetSessionFixtureProvider = () => {
    const provider = fixture().provider;
    const calculate = provider.calculateRoutes.bind(provider);
    provider.calculateRoutes = async (...args) => {
      const routes = await calculate(...args);
      duringCalculation?.();
      return routes.map(route => ({ ...route, dataFreshness: { checkedAt: new Date().toISOString(),
        validUntil: new Date(Date.now() + 300000).toISOString() } }));
    };
    return provider;
  };
  try {
    let source = (await fs.readFile(path.join(folder, 'index.mjs'), 'utf8'))
      .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;')
      .replace("import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';",
        "const readSecretFileSync = () => { throw Object.assign(Error('missing'), { code: 'ENOENT' }); }; const writePrivateSecretFileAtomic = () => { throw Error('write tripwire'); };")
      .replace("import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';",
        "const dispatchGatewayMethod = async (_method, params) => ({ ok: true, payload: { session: { key: params.key, sessionId: 'owned-native' } } });")
      .replace('await fetch(url,', 'await globalThis.__widgetSessionFixtureFetch(url,')
      .replace('const provider = providers.createGoogleProvider({', 'const provider = globalThis.__widgetSessionFixtureProvider({')
      .replace("process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw')", JSON.stringify(root));
    for (const file of ['provider.cjs', 'journey.cjs', 'store.cjs', 'settings.cjs']) {
      source = source.replace("'./" + file + "'", JSON.stringify(pathToFileURL(path.join(folder, file)).href));
    }
    const plugin = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
    const tools = [], methods = new Map();
    plugin.register({ pluginConfig: {}, registerTool: tool => tools.push(tool),
      registerGatewayMethod: (name, callback) => methods.set(name, callback), logger: { warn() {} } });
    async function turn(actor, id, surface) {
      const { context } = await nativeAgentContext({ turnId: randomUUID(), conversationId: id,
        mode: 'agent', experience: 'chat', surface, objective: 'show the route' }, actor, readConversation);
      const native = context.nativeAgent;
      const task = { id: randomUUID(), owner: actor, status: 'running', repository_context: context };
      tasks.set(native.runId, task);
      const invocation = { agentId: 'frost', sessionKey: native.sessionKey, sessionId: randomUUID(),
        assertInvocationCurrent() { if (task.status !== 'running') throw Error('revoked'); } };
      sessions.set(invocation.sessionKey, invocation.sessionId);
      const tool = tools[0].create(invocation);
      async function invoke(input) {
        const id = randomUUID();
        const prepared = tool.prepareBeforeToolCallParams(input, { toolCallId: id,
          hookContext: { ...invocation, runId: native.runId } });
        return tool.execute(id, tool.finalizeBeforeToolCallParams(prepared, prepared));
      }
      return { task, native, invocation, tool, invoke };
    }
    const chat = await turn(owner, conversationId, 'chat');
    const snapshot = await chat.invoke({ operation: 'snapshot' });
    const changed = await chat.invoke({ operation: 'update-journey', drivingSafe: true,
      expectedRevision: snapshot.structuredContent.state.revision });
    assert.equal(changed.structuredContent.state.drivingSafe, true);
    const route = await chat.invoke({ operation: 'calculate-route', origin, destination,
      expectedRevision: changed.structuredContent.state.revision });
    assert.equal(route.structuredContent.state.journey.routeOptions.length, 2);
    const talk = await turn(owner, conversationId, 'voice');
    assert.notEqual(talk.invocation.sessionKey, chat.invocation.sessionKey);
    const continued = await talk.invoke({ operation: 'snapshot' });
    assert.equal(continued.structuredContent.state.drivingSafe, true);
    assert.equal(continued.structuredContent.state.journey.routeOptions.length, 2);
    const talkSource = { agentId: 'frost', sessionKey: talk.invocation.sessionKey,
      sessionId: talk.invocation.sessionId, runId: talk.native.runId };
    assert.deepEqual(await resolver.resolve(talkSource), target);
    let gatewayResult;
    await methods.get('snfx.navigator.execute')({ params: { ...target, input: { operation: 'snapshot' } },
      client: { connect: { role: 'operator', scopes: ['operator.write'] } }, hasCurrentClientAuthority: () => true,
      respond: (...args) => { gatewayResult = args; } });
    assert.equal(gatewayResult[0], true);
    assert.equal(gatewayResult[1].state.drivingSafe, true);
    assert.equal(gatewayResult[1].state.journey.routeOptions.length, 2);
    assert.deepEqual(gatewayResult[1].state.journey.destination.coordinates, destination.coordinates);
    const otherId = randomUUID();
    const other = { agentId: 'frost', sessionKey: 'agent:frost:other', sessionId: 'other-native' };
    conversations.set(`bob:${otherId}`, metadata(other)); sessions.set(other.sessionKey, other.sessionId);
    const otherTurn = await turn('bob', otherId, 'chat');
    assert.equal((await otherTurn.invoke({ operation: 'snapshot' })).structuredContent.state.drivingSafe, false);
    const legacyId = randomUUID();
    conversations.set(`${owner}:${legacyId}`, { mode: 'agent', provider: 'openclaw' });
    const legacy = await turn(owner, legacyId, 'chat');
    assert.equal((await legacy.invoke({ operation: 'snapshot' })).structuredContent.code, 'widget-session-unavailable');
    await assert.rejects(resolver.resolve({ ...talkSource, sessionKey: chat.invocation.sessionKey }), /widget-session-unavailable/);
    await assert.rejects(resolver.resolve({ ...talkSource, sessionId: chat.invocation.sessionId }), /widget-session-unavailable/);
    talk.task.owner = 'bob';
    await assert.rejects(resolver.resolve(talkSource), /widget-session-unavailable/);
    talk.task.owner = owner;
    sessions.set(target.sessionKey, 'replacement-native');
    await assert.rejects(resolver.resolve(talkSource), /widget-session-unavailable/);
    sessions.set(target.sessionKey, target.sessionId);
    duringCalculation = () => sessions.set(target.sessionKey, 'replacement-native');
    const interrupted = await talk.invoke({ operation: 'calculate-route', origin,
      destination: { name: 'Another destination', coordinates: { latitude: 54, longitude: 6 } },
      expectedRevision: continued.structuredContent.state.revision });
    assert.equal(interrupted.structuredContent.code, 'widget-session-unavailable');
    duringCalculation = null;
    sessions.set(target.sessionKey, target.sessionId);
    const stillCurrent = await talk.invoke({ operation: 'snapshot' });
    assert.equal(stillCurrent.structuredContent.state.journey.destination.name, destination.name);
    const id = randomUUID();
    const prepared = talk.tool.prepareBeforeToolCallParams({ operation: 'snapshot' }, {
      toolCallId: id, hookContext: { ...talk.invocation, runId: talk.native.runId },
    });
    const finalized = talk.tool.finalizeBeforeToolCallParams(prepared, prepared);
    finalized.operation = 'clear';
    await assert.rejects(talk.tool.execute(id, finalized), /widget-session-invocation-required/);
    chat.task.status = 'completed';
    await assert.rejects(chat.invoke({ operation: 'snapshot' }), /revoked/);
    conversations.set(`${owner}:${conversationId}`, metadata(other));
    const retired = await talk.invoke({ operation: 'snapshot' });
    assert.equal(retired.structuredContent.code, 'widget-session-unavailable');
    assert.equal(retired.isError, true);
  } finally {
    if (previousEndpoint === undefined) delete process.env.SNFX_BOARD_INGEST_URL;
    else process.env.SNFX_BOARD_INGEST_URL = previousEndpoint;
    if (previousToken === undefined) delete process.env.SNFX_FROST_ACTION_TOKEN;
    else process.env.SNFX_FROST_ACTION_TOKEN = previousToken;
    if (originalFetch === undefined) delete globalThis.__widgetSessionFixtureFetch;
    else globalThis.__widgetSessionFixtureFetch = originalFetch;
    if (originalProvider === undefined) delete globalThis.__widgetSessionFixtureProvider;
    else globalThis.__widgetSessionFixtureProvider = originalProvider;
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('native tool and gateway require current invocation/operator authority and cannot expose provider secrets', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-navigator-native-'));
  try {
    const folder = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-navigator');
    let source = (await fs.readFile(path.join(folder, 'index.mjs'), 'utf8'))
      .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;')
      .replace("import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';",
        "const readSecretFileSync = () => { throw Object.assign(Error('missing private fixture'), { code: 'ENOENT' }); }; const writePrivateSecretFileAtomic = () => { throw Error('secret write tripwire'); };")
      .replace("import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';",
        "let authenticatedRequest = false; export function allowGatewayDispatch() { authenticatedRequest = true; } const dispatchGatewayMethod = async (_method, params) => { if (!authenticatedRequest) throw Error('Gateway dispatch requires authenticated RPC scope'); return { ok: true, payload: { session: { key: params.key, sessionId: 'fixture-native' } } }; };")
      .replace("process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw')", JSON.stringify(root));
    for (const file of ['provider.cjs', 'journey.cjs', 'store.cjs', 'settings.cjs']) {
      source = source.replace("'./" + file + "'", JSON.stringify(pathToFileURL(path.join(folder, file)).href));
    }
    const loaded = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    const plugin = loaded.default;
    const tools = [], methods = new Map();
    plugin.register({ pluginConfig: {}, registerTool: tool => tools.push(tool),
      registerGatewayMethod: (name, callback) => methods.set(name, callback), logger: { warn() {} } });
    await assert.rejects(tools[0].create({}).execute('call', { operation: 'snapshot' }), /invocation-required/);
    const identity = { agentId: 'main', sessionId: 'fixture-native', sessionKey: 'agent:main:native-fixture' };
    const tool = tools[0].create({ ...identity, assertInvocationCurrent() {} });
    assert.equal(tool.catalogMode, 'direct-only', 'an authorized Navigator must be visible without a search');
    const receipt = await tool.execute('call', { operation: 'snapshot' });
    assert.equal(receipt.structuredContent.state.sessionId, identity.sessionId);
    assert.equal(receipt.structuredContent.mapConfiguration.configured, false);
    assert.equal(receipt.structuredContent.mapConfiguration.browserKey, undefined);
    assert.equal(receipt.structuredContent.result, null);
    assert.deepEqual(JSON.parse(receipt.content[0].text), receipt.structuredContent);
    const missing = await tool.execute('missing-revision', { operation: 'update-journey', drivingSafe: true });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent.status, 'rejected');
    assert.match(missing.structuredContent.message, /Missing expectedRevision.*snapshot/);
    const stale = await tool.execute('stale-revision', { operation: 'update-journey', drivingSafe: true,
      expectedRevision: 'invented-revision' });
    assert.equal(stale.isError, true);
    assert.match(stale.structuredContent.message, /Never reuse session/);
    const recovered = await tool.execute('read-current', { operation: 'snapshot' });
    assert.equal(recovered.structuredContent.state.drivingSafe, false, 'revision errors did not execute either mutation');
    const updated = await tool.execute('correct-revision', { operation: 'update-journey', drivingSafe: true,
      expectedRevision: recovered.structuredContent.state.revision });
    assert.equal(updated.structuredContent.state.drivingSafe, true);
    const spoofed = await tool.execute('fake-browser-position', { operation: 'update-journey',
      expectedRevision: updated.structuredContent.state.revision,
      currentLocation: { coordinates: origin.coordinates, observedAt: new Date().toISOString() } });
    assert.equal(spoofed.isError, true);
    assert.equal(spoofed.structuredContent.code, 'browser-location-required');
    await assert.rejects(tools[0].create({ ...identity, assertInvocationCurrent() { throw Error('revoked'); } })
      .execute('call', { operation: 'snapshot' }), /revoked/);
    loaded.allowGatewayDispatch();
    const gateway = methods.get('snfx.navigator.execute');
    for (const authority of [
      { role: 'operator', scopes: ['operator.read'], current: true },
      { role: 'operator', scopes: ['operator.write'], current: false },
      { role: 'node', scopes: ['operator.write'], current: true },
    ]) {
      let response;
      await gateway({ params: { ...identity, input: { operation: 'snapshot' } },
        client: { connect: authority }, hasCurrentClientAuthority: () => authority.current,
        respond: (...args) => { response = args; } });
      assert.equal(response[0], false);
      assert.doesNotMatch(JSON.stringify(response), /secret tripwire/);
    }
    let response;
    await gateway({ params: { ...identity, input: { operation: 'snapshot' } },
      client: { connect: { role: 'operator', scopes: ['operator.write'] } }, hasCurrentClientAuthority: () => true,
      respond: (...args) => { response = args; } });
    assert.equal(response[0], true);
    assert.equal(response[1].state.sessionId, identity.sessionId);
    assert.equal(response[1].mapConfiguration.browserKey, '', 'authenticated widget RPC retains map configuration');
    const settingsMethod = methods.get('snfx.navigator.settings.get');
    await settingsMethod({ params: {}, client: { connect: { role: 'operator', scopes: ['operator.write'] } },
      hasCurrentClientAuthority: () => true, respond: (...args) => { response = args; } });
    assert.equal(response[0], false, 'setup requires operator.admin, not ordinary journey authority');
    await settingsMethod({ params: {}, client: { connect: { role: 'operator', scopes: ['operator.admin'] } },
      hasCurrentClientAuthority: () => true, respond: (...args) => { response = args; } });
    assert.equal(response[0], true);
    assert.equal(response[1].configured, false);
    const lookupMethod = methods.get('snfx.navigator.settings.lookup');
    assert.ok(lookupMethod);
    const lookupInput = { query: 'Example Street', expectedRevision: response[1].revision };
    for (const authority of [
      { role: 'operator', scopes: ['operator.write'], current: true },
      { role: 'operator', scopes: ['operator.admin'], current: false },
      { role: 'node', scopes: ['operator.admin'], current: true },
    ]) {
      await lookupMethod({ params: lookupInput, client: { connect: authority },
        hasCurrentClientAuthority: () => authority.current, respond: (...args) => { response = args; } });
      assert.equal(response[0], false);
      assert.equal(response[2].message, 'native-navigator-settings-unavailable');
    }
    await lookupMethod({ params: lookupInput, client: { connect: { role: 'operator', scopes: ['operator.admin'] } },
      hasCurrentClientAuthority: () => true, respond: (...args) => { response = args; } });
    assert.equal(response[0], false, 'missing private keys must not yield success-shaped empty lookup results');
    assert.equal(response[2].message, 'provider-unconfigured');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
