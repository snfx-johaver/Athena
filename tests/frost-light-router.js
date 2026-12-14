'use strict';

const assert = require('node:assert/strict');
const { createLightRouter, parseLightCommand, REGISTRY_TTL_MS } = require('../lib/frost/lightRouter');

function light(id, name, extra = {}) {
  return { entity_id: id, state: 'off', attributes: { friendly_name: name, supported_color_modes: ['color_temp', 'rgb'],
    min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500, ...extra } };
}

function fixture() {
  const members = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
  const names = ['Alpha spot 1', 'Alpha spot 2', 'Alpha spot 3', 'Alpha Play 2', 'Alpha Play 3', 'Alpha play 1',
    'Beta play 1', 'Alpha Iris 1', 'Alpha strip'];
  const states = new Map();
  members.forEach((m, i) => states.set(`light.${m}`, light(`light.${m}`, names[i])));
  states.set('light.room_group', light('light.room_group', 'Room Group', { entity_id: members.map(m => `light.${m}`) }));
  states.set('light.hall', light('light.hall', 'Hall lamp'));
  states.set('light.dup1', light('light.dup1', 'Twin'));
  states.set('light.dup2', light('light.dup2', 'Twin'));
  states.set('switch.plug', { entity_id: 'switch.plug', state: 'off', attributes: { friendly_name: 'Plug' } });
  states.set('climate.heat', { entity_id: 'climate.heat', state: 'heat', attributes: { friendly_name: 'Heat' } });
  states.set('scene.good', { entity_id: 'scene.good', state: 'unknown',
    attributes: { friendly_name: 'Good', entity_id: ['light.a', 'light.b'] } });
  states.set('scene.risky', { entity_id: 'scene.risky', state: 'unknown',
    attributes: { friendly_name: 'Risky', entity_id: ['light.a', 'climate.heat'] } });
  states.set('scene.opaque', { entity_id: 'scene.opaque', state: 'unknown', attributes: { friendly_name: 'Opaque' } });
  const calls = [];
  let registryLoads = 0;
  const ha = {
    async loadRegistry() {
      registryLoads += 1;
      return { states: [...states.values()], aliasesAvailable: true,
        entityRegistry: [{ entity_id: 'light.room_group', area_id: 'room', aliases: ['The Big Room'] },
          ...members.map(m => ({ entity_id: `light.${m}`, area_id: 'room', aliases: [] })),
          { entity_id: 'light.hall', area_id: 'hallway', aliases: [] }],
        areaRegistry: [{ area_id: 'room', name: 'Room', aliases: [] }, { area_id: 'hallway', name: 'Hallway', aliases: [] }] };
    },
    async states() { return [...states.values()]; },
    async callService(domain, service, data) {
      calls.push({ domain, service, data });
      const ids = [].concat(data.entity_id);
      const leaves = id => (states.get(id).attributes.entity_id && domain === 'light'
        ? states.get(id).attributes.entity_id.flatMap(leaves) : [id]);
      for (const id of ids) for (const leaf of [id, ...leaves(id)]) {
        const s = states.get(leaf);
        if (!s || domain === 'scene') continue;
        if (service === 'turn_off') s.state = 'off';
        else if (service === 'turn_on') {
          s.state = 'on';
          if (data.brightness_pct) s.attributes.brightness = Math.round(data.brightness_pct * 255 / 100);
          if (data.color_temp_kelvin) Object.assign(s.attributes, { color_temp_kelvin: data.color_temp_kelvin, color_mode: 'color_temp' });
        }
      }
      if (domain === 'scene') for (const id of states.get(ids[0]).attributes.entity_id || []) states.get(id).state = 'on';
    },
  };
  return { ha, states, calls, loads: () => registryLoads };
}

const fast = { verifyAttempts: 1, verifyDelayMs: 0, sleep: async () => {} };

(async () => {
  // Parser: control vs non-control.
  assert.equal(parseLightCommand('how much energy did we use last week'), null);
  assert.equal(parseLightCommand('Unlock the front door'), null);
  assert.equal(parseLightCommand('Turn on the thermostat'), null);
  assert.equal(parseLightCommand('Make the office warm white').action, 'color_temp');
  assert.equal(parseLightCommand('Set Room Group to 40 percent').value, 40);
  const { ruleIntent } = require('../lib/frost/intentRouter');
  for (const text of ['Make the office warm white', 'Turn on Hue play 1', 'Set Office Joris to 40 percent', 'Turn on the office light']) {
    assert.equal(ruleIntent(text).lights, true, text);
  }
  assert.notEqual(ruleIntent('how much energy did we use last week').category, 'device');
  assert.equal(ruleIntent('Turn on the lights and unlock the door').protected, true);

  // Dutch light control uses the same parser and registry path.
  const nl = (text) => parseLightCommand(text);
  assert.deepEqual([nl('Zet de lamp aan').action, nl('Zet de lamp aan').phrases[0]], ['on', []]);
  assert.equal(nl('Zet de hall lamp uit').action, 'off');
  assert.deepEqual([nl('Zet Room Group op 40%').action, nl('Zet Room Group op 40%').value], ['brightness', 40]);
  assert.deepEqual([nl('Maak de woonkamer warm wit').action, nl('Maak de woonkamer warm wit').value], ['color_temp', 2700]);
  assert.deepEqual([nl('Maak de lamp rood').action, nl('Zet de lamp op blauw').action], ['color', 'color']);
  assert.equal(nl('Schakel de kantoorverlichting in').action, 'on');
  assert.deepEqual(nl('Zet de kantoorverlichting aan').phrases[0], ['kantoor']);
  assert.equal(nl('Zet de thermostaat op 20 graden'), null);
  assert.equal(nl('Zet de tv aan'), null);
  assert.equal(nl('Ontgrendel de deur'), null);
  assert.equal(ruleIntent('Zet de lamp aan').lights, true);
  assert.notEqual(ruleIntent('Zet de thermostaat op 20 graden').lights, true);
  assert.notEqual(ruleIntent('Als ik thuiskom, zet de lamp aan').lights, true);
  const nlf = fixture(); const nlRouter = createLightRouter({ ha: nlf.ha, ...fast });
  let nlr = await nlRouter.handle('Zet Hall lamp aan');
  assert.equal(nlr.status, 'verified');
  assert.equal([].concat(nlf.calls[0].data.entity_id).join(), 'light.hall');
  nlr = await nlRouter.handle('Zet twin aan');
  assert.equal(nlr.status, 'needs_clarification');
  nlr = await nlRouter.handle('Zet de eenhoorn lamp aan');
  assert.equal(nlr.status, 'not_found');
  assert.equal(nlf.calls.length, 1);
  // Group name targets the group entity only, punctuation/case insensitive.
  let f = fixture();
  let router = createLightRouter({ ha: f.ha, ...fast });
  let r = await router.handle('set room, group to 40 percent');
  assert.equal(r.status, 'verified');
  assert.equal(f.calls.length, 1);
  assert.equal([].concat(f.calls[0].data.entity_id).join(), 'light.room_group');
  assert.equal(f.calls[0].data.brightness_pct, 40);

  // Alias and area resolve to the group, not each member.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  r = await router.handle('Turn on the big room');
  assert.equal([].concat(f.calls[0].data.entity_id).join(), 'light.room_group');
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  r = await router.handle('Make the room warm white');
  assert.equal(f.calls.length, 1);
  assert.equal([].concat(f.calls[0].data.entity_id).join(), 'light.room_group');
  assert.ok(f.calls[0].data.color_temp_kelvin < 3200);

  // A single member only; others unchanged.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  r = await router.handle('Turn on beta PLAY 1');
  assert.equal(r.status, 'verified');
  assert.equal([].concat(f.calls[0].data.entity_id).join(), 'light.g');
  assert.equal([...f.states.values()].filter(s => s.entity_id.startsWith('light.') && s.state === 'on').length, 1);

  // Ambiguity and no match: no device calls.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  r = await router.handle('Turn on twin');
  assert.equal(r.status, 'needs_clarification');
  assert.equal(r.noChange, true);
  r = await router.handle('Turn on the unicorn light');
  assert.equal(r.status, 'not_found');
  assert.match(r.answer, /can't find that light/i);
  assert.equal(f.calls.length, 0);

  // Out-of-domain / non-light prompts never actuate.
  r = await router.handle('Turn on the thermostat');
  assert.equal(r.handled, false);
  assert.equal(f.calls.length, 0);

  // Scenes: verified effects allowed; unsafe or opaque fail closed before dispatch.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  r = await router.handle('Activate the good scene');
  assert.equal(f.calls.length, 1);
  for (const scene of ['risky', 'opaque']) {
    f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
    r = await router.handle(`Activate the ${scene} scene`);
    assert.equal(r.status, 'scene_unverified');
    assert.equal(r.noChange, true);
    assert.equal(f.calls.length, 0);
  }

  // Registry failure is explicit and non-actuating.
  f = fixture();
  router = createLightRouter({ ha: { ...f.ha, async loadRegistry() { throw new Error('down'); } }, ...fast });
  r = await router.handle('Turn on hall lamp');
  assert.equal(r.noChange, true);
  assert.equal(f.calls.length, 0);

  // Cache: reused within TTL, refreshed on miss and after expiry.
  f = fixture(); let clock = 1000;
  router = createLightRouter({ ha: f.ha, now: () => clock, ...fast });
  await router.handle('Turn on hall lamp');
  await router.handle('Turn off hall lamp');
  assert.equal(f.loads(), 1);
  await router.handle('Turn on the unicorn light');
  assert.equal(f.loads(), 2);
  clock += REGISTRY_TTL_MS + 1;
  await router.handle('Turn on hall lamp');
  assert.equal(f.loads(), 3);

  // Dispatch failure is reported, never silent success.
  f = fixture();
  router = createLightRouter({ ha: { ...f.ha, async callService() { throw new Error('boom'); } }, ...fast });
  r = await router.handle('Turn on hall lamp');
  assert.notEqual(r.status, 'verified');
  assert.notEqual(r.verified, true);

  // Group intent beats the area: an extra light in the area stays untouched.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  f.states.set('light.extra', light('light.extra', 'Reading corner'));
  const baseLoad = f.ha.loadRegistry;
  f.ha.loadRegistry = async () => {
    const raw = await baseLoad();
    raw.entityRegistry.push({ entity_id: 'light.extra', area_id: 'room', aliases: [] });
    return raw;
  };
  r = await router.handle('Turn on the room light');
  assert.equal(f.calls.length, 1);
  assert.equal([].concat(f.calls[0].data.entity_id).join(), 'light.room_group');
  assert.equal(f.states.get('light.extra').state, 'off');

  // Plural/area requests keep area targeting; a bare area name is unsafe to guess.
  f.calls.length = 0;
  r = await router.handle('Turn on the room lights');
  assert.equal(r.status, 'verified');
  assert.equal(f.states.get('light.extra').state, 'on');
  assert(f.calls.some(c => [].concat(c.data.entity_id).includes('light.extra')) || f.calls.some(c => c.data.area_id === 'room'));
  f.calls.length = 0;
  r = await router.handle('Turn off the room');
  assert.equal(r.status, 'needs_clarification');
  assert.equal(f.calls.length, 0);

  // Two groups naming the same area at equal score clarify.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  f.states.set('light.room_two', light('light.room_two', 'Room Group', { entity_id: ['light.a'] }));
  r = await router.handle('Turn on the room');
  assert.equal(r.status, 'needs_clarification');
  assert.equal(f.calls.length, 0);

  // Only exact ties are ambiguous: a lower-scoring partial match does not tie.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  f.states.set('light.desk', light('light.desk', 'Desk'));
  f.states.set('light.desk_wide', light('light.desk_wide', 'Desk lamp left wide'));
  r = await router.handle('Turn on desk');
  assert.equal(r.status, 'verified');
  assert.equal([].concat(f.calls[0].data.entity_id).join(), 'light.desk');

  // Non-Latin names survive normalisation.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  f.states.set('light.cn', light('light.cn', '客厅灯'));
  f.states.set('light.ru', light('light.ru', 'Спальня'));
  await router.handle('Turn on 客厅灯');
  await router.handle('turn on, СПАЛЬНЯ!');
  assert.deepEqual(f.calls.map(c => [].concat(c.data.entity_id).join()), ['light.cn', 'light.ru']);

  // Aliases unreadable: fail closed, no calls.
  f = fixture();
  router = createLightRouter({ ha: { ...f.ha, async loadRegistry() { return { ...(await f.ha.loadRegistry()), aliasesAvailable: false }; } }, ...fast });
  r = await router.handle('Turn on hall lamp');
  assert.equal(r.status, 'registry_unavailable');
  assert.equal(f.calls.length, 0);

  // Missing or malformed per-entry aliases (older HA shape) fail closed too.
  for (const [key, mutate] of [
    ['entity missing', raw => delete raw.entityRegistry[1].aliases],
    ['entity malformed', raw => { raw.entityRegistry[1].aliases = 'x'; }],
    ['area missing', raw => delete raw.areaRegistry[0].aliases],
    ['area malformed', raw => { raw.areaRegistry[0].aliases = null; }],
  ]) {
    f = fixture();
    router = createLightRouter({ ha: { ...f.ha, async loadRegistry() { const raw = await f.ha.loadRegistry(); mutate(raw); return raw; } }, ...fast });
    r = await router.handle('Turn on hall lamp');
    assert.equal(r.status, 'registry_unavailable', key);
    assert.equal(f.calls.length, 0, key);
  }

  // Group membership outside the light domain fails closed.
  f = fixture(); router = createLightRouter({ ha: f.ha, ...fast });
  f.states.get('light.room_group').attributes.entity_id.push('climate.heat');
  r = await router.handle('Turn on room group');
  assert.equal(r.noChange, true);
  assert.equal(f.calls.length, 0);

  // Client: no registry fallback, and scene effects come from read-only HA data.
  const { createHaLightClient } = require('../lib/frost/haLightClient');
  const requested = [];
  const fetchImpl = async (url, options) => {
    requested.push(`${options.method} ${new URL(url).pathname}`);
    const body = String(url).includes('/api/states') ? [] : { entities: { 'light.a': {}, 'switch.plug': {} } };
    return { ok: true, text: async () => JSON.stringify(body) };
  };
  class FailingSocket { on(event, fn) { if (event === 'error') setImmediate(() => fn(new Error('denied'))); } close() {} send() {} }
  const client = createHaLightClient({ connection: () => ({ url: 'http://ha.test/', authorization: 'Bearer x' }),
    fetchImpl, WebSocketImpl: FailingSocket, timeoutMs: 500 });
  await assert.rejects(client.loadRegistry());
  assert.deepEqual(await client.sceneEffects({ attributes: { id: 'abc123' } }), ['light.a', 'switch.plug']);
  assert.equal(await client.sceneEffects({ attributes: {} }), null);
  assert.ok(requested.includes('GET /api/config/scene/config/abc123'));
  assert.ok(requested.every(entry => !entry.includes('/api/template')));

  // Stock HA shape: list entries are partial (no aliases); only get_entries is extended.
  const listEntries = [
    { entity_id: 'light.a', area_id: 'room', name: null },
    { entity_id: 'light.b', area_id: 'room', name: null },
    { entity_id: 'sensor.t', area_id: null },
  ];
  const makeSocket = ({ extendedFor }) => class FakeSocket {
    constructor() { this.handlers = {}; this.sent = []; FakeSocket.last = this; setImmediate(() => this.emit('message', { type: 'auth_required' })); }
    on(event, fn) { this.handlers[event] = fn; }
    emit(event, payload) { this.handlers[event]?.(event === 'message' ? JSON.stringify(payload) : payload); }
    close() {}
    send(text) {
      const msg = JSON.parse(text); this.sent.push(msg);
      setImmediate(() => {
        if (msg.type === 'auth') return this.emit('message', { type: 'auth_ok' });
        const results = { 'config/entity_registry/list': () => listEntries, 'config/area_registry/list': () => [{ area_id: 'room', name: 'Room', aliases: [] }],
          'config/device_registry/list': () => [], 'config/entity_registry/get_entries': () => extendedFor(msg) };
        this.emit('message', { id: msg.id, type: 'result', success: true, result: results[msg.type]() });
      });
    }
  };
  const registryClient = Socket => createHaLightClient({ connection: () => ({ url: 'http://ha.test/', authorization: 'Bearer x' }),
    fetchImpl: async () => ({ ok: true, text: async () => '[]' }), WebSocketImpl: Socket, timeoutMs: 500 });
  const Good = makeSocket({ extendedFor: msg => Object.fromEntries(msg.entity_ids.map(id =>
    [id, { entity_id: id, aliases: id === 'light.a' ? ['Reading lamp', null] : [] }])) });
  const loaded = await registryClient(Good).loadRegistry();
  assert.deepEqual(loaded.entityRegistry.find(item => item.entity_id === 'light.a').aliases, ['Reading lamp']);
  assert.ok(Good.last.sent.some(msg => msg.type === 'config/entity_registry/get_entries'
    && msg.entity_ids.join() === 'light.a,light.b'));
  assert.equal(loaded.entityRegistry.find(item => item.entity_id === 'sensor.t').aliases, undefined);
  // The merged inventory builds a registry; the alias resolves the entity.
  const merged = createLightRouter({ ha: { loadRegistry: async () => loaded, states: async () => [], callService: async () => {} }, ...fast });
  assert.notEqual((await merged.handle('Turn on Reading lamp')).status, 'registry_unavailable');
  // Missing or null extended entries fail closed.
  await assert.rejects(registryClient(makeSocket({ extendedFor: () => ({ 'light.a': null }) })).loadRegistry());
  await assert.rejects(registryClient(makeSocket({ extendedFor: () => ({ 'light.a': { aliases: [] } }) })).loadRegistry());

  // Older HA: get_entries is unknown, so each entity is fetched with config/entity_registry/get.
  const makeLegacy = (bulkError) => class LegacySocket {
    constructor() { this.handlers = {}; this.sent = []; LegacySocket.last = this; setImmediate(() => this.emit('message', { type: 'auth_required' })); }
    on(event, fn) { this.handlers[event] = fn; }
    emit(event, payload) { this.handlers[event]?.(event === 'message' ? JSON.stringify(payload) : payload); }
    close() {}
    send(text) {
      const msg = JSON.parse(text); this.sent.push(msg);
      setImmediate(() => {
        if (msg.type === 'auth') return this.emit('message', { type: 'auth_ok' });
        const lists = { 'config/entity_registry/list': listEntries, 'config/area_registry/list': [{ area_id: 'room', name: 'Room', aliases: [] }],
          'config/device_registry/list': [] };
        if (lists[msg.type]) return this.emit('message', { id: msg.id, type: 'result', success: true, result: lists[msg.type] });
        if (msg.type === 'config/entity_registry/get_entries') {
          return this.emit('message', { id: msg.id, type: 'result', success: false, error: bulkError });
        }
        this.emit('message', { id: msg.id, type: 'result', success: true,
          result: { entity_id: msg.entity_id, aliases: msg.entity_id === 'light.a' ? ['Reading lamp'] : [] } });
      });
    }
  };
  const Legacy = makeLegacy({ code: 'unknown_command', message: 'Unknown command.' });
  const legacyLoaded = await registryClient(Legacy).loadRegistry();
  assert.deepEqual(legacyLoaded.entityRegistry.find(item => item.entity_id === 'light.a').aliases, ['Reading lamp']);
  assert.deepEqual(Legacy.last.sent.filter(msg => msg.type === 'config/entity_registry/get').map(msg => msg.entity_id).sort(), ['light.a', 'light.b']);
  assert.ok(!Legacy.last.sent.some(msg => msg.type === 'config/entity_registry/get' && msg.entity_ids));
  // Other bulk failures (auth, transport, unauthorized) never trigger the fallback.
  const Denied = makeLegacy({ code: 'unauthorized', message: 'Unauthorized' });
  await assert.rejects(registryClient(Denied).loadRegistry());
  assert.ok(!Denied.last.sent.some(msg => msg.type === 'config/entity_registry/get'));

  // Large inventories: >50 independent lights in an area are dispatched in bounded batches.
  const big = fixture();
  const manyIds = Array.from({ length: 120 }, (_, i) => `light.big${i}`);
  manyIds.forEach((id, i) => big.states.set(id, light(id, `Big bulb ${i}`)));
  const bigLoad = big.ha.loadRegistry;
  big.ha.loadRegistry = async () => {
    const base = await bigLoad();
    return { ...base, entityRegistry: [...base.entityRegistry, ...manyIds.map(id => ({ entity_id: id, area_id: 'warehouse', aliases: [] }))],
      areaRegistry: [...base.areaRegistry, { area_id: 'warehouse', name: 'Warehouse', aliases: [] }] };
  };
  const bigRouter = createLightRouter({ ha: big.ha, ...fast });
  const bigResult = await bigRouter.handle('Turn on all warehouse lights');
  assert.equal(bigResult.status, 'verified');
  assert.deepEqual(big.calls.map(call => call.data.entity_id.length), [50, 50, 20]);
  assert.equal(new Set(big.calls.flatMap(call => call.data.entity_id)).size, 120);
  assert.ok(manyIds.every(id => big.states.get(id).state === 'on'));
  // A failing later batch is reported truthfully, not as success.
  const partial = fixture();
  partial.states.clear();
  manyIds.forEach((id, i) => partial.states.set(id, light(id, `Big bulb ${i}`)));
  const partialBase = partial.ha.callService;
  let batches = 0;
  partial.ha.callService = async (...args) => { batches += 1; if (batches === 2) throw new Error('boom'); return partialBase(...args); };
  partial.ha.loadRegistry = async () => ({ states: [...partial.states.values()], aliasesAvailable: true,
    entityRegistry: manyIds.map(id => ({ entity_id: id, area_id: 'warehouse', aliases: [] })),
    areaRegistry: [{ area_id: 'warehouse', name: 'Warehouse', aliases: [] }] });
  const partialResult = await createLightRouter({ ha: partial.ha, ...fast }).handle('Turn on all warehouse lights');
  assert.notEqual(partialResult.status, 'verified');
  assert.equal(partialResult.verified, false);

  // Fallback with more than 1000 entities still completes in bounded in-flight windows.
  const bulkEntries = Array.from({ length: 1500 }, (_, i) => ({ entity_id: `light.n${i}`, area_id: null }));
  const BulkLegacy = class {
    constructor() { this.handlers = {}; this.inFlight = 0; this.maxInFlight = 0; this.gets = 0; BulkLegacy.last = this; setImmediate(() => this.emit('message', { type: 'auth_required' })); }
    on(event, fn) { this.handlers[event] = fn; }
    emit(event, payload) { this.handlers[event]?.(event === 'message' ? JSON.stringify(payload) : payload); }
    close() {}
    send(text) {
      const msg = JSON.parse(text);
      const reply = (success, result, error) => this.emit('message', { id: msg.id, type: 'result', success, result, error });
      if (msg.type === 'auth') return setImmediate(() => this.emit('message', { type: 'auth_ok' }));
      if (msg.type === 'config/entity_registry/get') {
        this.inFlight += 1; this.gets += 1; this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
        return setImmediate(() => { this.inFlight -= 1; reply(true, { entity_id: msg.entity_id, aliases: [] }); });
      }
      setImmediate(() => {
        if (msg.type === 'config/entity_registry/list') reply(true, bulkEntries);
        else if (msg.type === 'config/entity_registry/get_entries') reply(false, undefined, { code: 'unknown_command' });
        else reply(true, []);
      });
    }
  };
  const bulkLoaded = await registryClient(BulkLegacy).loadRegistry();
  assert.equal(bulkLoaded.entityRegistry.length, 1500);
  assert.equal(BulkLegacy.last.gets, 1500);
  assert.ok(BulkLegacy.last.maxInFlight <= 20);

  // Hue scenes: scope comes from the grouped light on the same registry device, never from names.
  const hueRun = async (mutate = () => {}, phrase = 'Activate the Hue evening scene') => {
    const h = fixture();
    const hueIds = ['light.hue1', 'light.hue2'];
    hueIds.forEach((id, i) => h.states.set(id, light(id, `Hue bulb ${i}`)));
    h.states.set('light.hue_room', light('light.hue_room', 'Living room', { is_hue_group: true, hue_type: 'room',
      lights: ['Hue bulb 0', 'Hue bulb 1'], entity_id: hueIds }));
    h.states.set('scene.hue_evening', { entity_id: 'scene.hue_evening', state: 'unknown',
      attributes: { friendly_name: 'Hue evening', group_name: 'Living room', group_type: 'room' } });
    const entries = [
      { entity_id: 'scene.hue_evening', platform: 'hue', device_id: 'dev-room', aliases: [] },
      { entity_id: 'light.hue_room', platform: 'hue', device_id: 'dev-room', aliases: [] },
      ...hueIds.map((id, i) => ({ entity_id: id, platform: 'hue', device_id: `dev-${i}`, aliases: [] })),
    ];
    const base = h.ha.callService;
    h.ha.callService = async (domain, service, data) => {
      await base(domain, service, data);
      if (domain === 'scene') {
        h.states.get(data.entity_id[0]).state = '2026-12-14T15:00:00+00:00';
        hueIds.forEach(id => { h.states.get(id).state = 'on'; });
      }
    };
    h.ha.states = async () => structuredClone([...h.states.values()]);
    h.ha.loadRegistry = async () => ({ states: structuredClone([...h.states.values()]), aliasesAvailable: true, entityRegistry: entries, areaRegistry: [] });
    mutate(h, entries);
    const result = await createLightRouter({ ha: h.ha, ...fast }).handle(phrase);
    return { result, calls: h.calls };
  };
  let hue = await hueRun();
  assert.equal(hue.result.status, 'verified');
  assert.deepEqual(hue.calls.map(call => call.domain), ['scene']);
  assert.equal(hue.result.unexpectedChanges?.length || 0, 0);
  // Fail closed whenever the group linkage or completeness cannot be proven.
  const unproven = {
    'not a hue platform': (_, entries) => { entries[0].platform = 'other'; },
    'no shared device': (_, entries) => { entries[0].device_id = 'dev-other'; },
    'group not flagged': (h) => { delete h.states.get('light.hue_room').attributes.is_hue_group; },
    'group unavailable': (h) => { h.states.get('light.hue_room').state = 'unavailable'; },
    'unregistered member omitted': (h) => { h.states.get('light.hue_room').attributes.entity_id = ['light.hue1']; },
    'non-light member': (h) => { h.states.get('light.hue_room').attributes.entity_id = ['light.hue1', 'switch.plug']; },
    'two groups': (h, entries) => {
      h.states.set('light.hue_room2', light('light.hue_room2', 'Other', { is_hue_group: true, lights: ['x'], entity_id: ['light.hue1'] }));
      entries.push({ entity_id: 'light.hue_room2', platform: 'hue', device_id: 'dev-room', aliases: [] });
    },
  };
  for (const [label, mutate] of Object.entries(unproven)) {
    hue = await hueRun(mutate);
    assert.equal(hue.result.status, 'scene_unverified', label);
    assert.equal(hue.calls.length, 0, label);
  }

  console.log('frost-light-router: ok');
})().catch(error => { console.error(error); process.exit(1); });
