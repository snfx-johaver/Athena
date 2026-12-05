'use strict';

const assert = require('node:assert/strict');
const widgets = require('../public/js/frost/homeAutomationWidgets');
const now = Date.now();
const capability = (id, kind, state, extra = {}) => ({
  id, kind, state, label: id, available: true, observedAt: new Date(now).toISOString(),
  attributes: {}, controls: [], ...extra,
});
const energy = (role, state, unit = 'kW', attributes = {}) =>
  capability(role, 'energy.' + role, state, { unit, attributes });
const absent = role => energy(role, null, '', { absent: true });
const snapshot = capabilities => ({ revision: 'exposure-1', capabilities });
let checks = 0;
function check(name, run) {
  run();
  checks++;
  console.log('  passed: ' + name);
}

check('portable numeric and light color behavior is preserved', () => {
  assert.equal(widgets.numeric('1,25'), 1.25);
  assert.equal(widgets.numeric(' '), undefined);
  assert.equal(widgets.numeric('1,2,3'), undefined);
  assert.deepEqual(widgets.mushroomLightRgb([0, 0, 0]), [225, 225, 225]);
  assert.deepEqual(widgets.mushroomLightRgb([255, 0, 0]), [255, 0, 0]);
  assert.deepEqual(widgets.mushroomLightRgb([50, 50, 50]), [225, 225, 225]);
  assert.equal(widgets.mushroomLightRgb([256, 0, 0]), undefined);
});
check('widget options validate meaningful limits and retain common presentation', () => {
  assert.equal(widgets.normalizeConfig('lights', { membersPerRow: 0 }).membersPerRow, 4);
  assert.equal(widgets.normalizeConfig('lights', { membersPerRow: 30 }).membersPerRow, 12);
  assert.equal(widgets.normalizeConfig('lights', { membersPerRow: 2.8 }).membersPerRow, 2);
  assert.throws(() => widgets.normalizeConfig('energy', { maxContentWidth: 399 }), /width/);
  assert.throws(() => widgets.normalizeConfig('energy', { maxAgeMinutes: 0 }), /age/);
  assert.throws(() => widgets.normalizeConfig('car', { mapZoom: 14.5 }), /integer/);
  assert.equal(widgets.normalizeConfig('audi', { density: 'compact' }).preset, 'compact');
  assert.equal(widgets.normalizeConfig('car', { sections: [] }).sections.length, 0);
  assert.throws(() => widgets.normalizeConfig('car', { sections: [{ id: 'secret' }] }), /Unknown/);
  assert.throws(() => widgets.normalizeConfig('car', { images: [{ id: 'remote', url: '//tracker.invalid/image' }] }), /same-origin/);
});
check('light members and scene selection use adapter association without raw IDs', () => {
  const group = capability('group', 'light.group', 'on', {
    attributes: { memberIds: ['member', 'member'], sceneIds: ['scene'] },
    controls: [{ action: 'turn_on' }, { action: 'turn_off' }, { action: 'set_brightness' }],
  });
  const member = capability('member', 'light.member', 'off', { controls: [{ action: 'turn_on' }] });
  const scene = capability('scene', 'light.scene', 'ready', { controls: [{ action: 'activate_scene' }] });
  const data = snapshot([group, member, scene]);
  const html = widgets.renderLights(data);
  assert.match(html, /<details class="frost-ha-light" data-ha-light="group" data-state="on">/);
  assert.match(html, /<div class="frost-ha-light-control-header"><h3>Controls<\/h3><div class="frost-ha-light-switches">/);
  assert.match(html, /<summary class="frost-ha-disclosure-title">Members \(1\)<\/summary>/);
  assert.match(html, /<summary class="frost-ha-disclosure-title">Scenes \(1\)<\/summary>/);
  assert.doesNotMatch(html, /<h3>(?:Members|Scenes)<\/h3>/);
  assert.match(widgets.renderLights(data, { membersExpanded: true }), /<details data-ha-disclosure="members" open>/);
  assert.match(widgets.renderLights(data, { sections: [{ id: 'members', label: 'Lamps' }] }),
    /<summary class="frost-ha-disclosure-title">Lamps \(1\)<\/summary>/);
  assert.match(html, /data-ha-action="activate_scene"/);
  assert.equal((html.match(/class="frost-ha-light"/g) || []).length, 1);
  assert.doesNotMatch(widgets.renderLights(data, { sceneItems: [] }), /data-ha-action="activate_scene"/);
  assert.match(widgets.renderLights(data, { sceneItems: [], discoverScenes: true }), /data-ha-action="activate_scene"/);
  assert.doesNotMatch(widgets.renderLights(data, { sections: [] }), /data-ha-action=/);
  assert.doesNotMatch(widgets.renderLights(snapshot([{ ...group, state: 'off' }, member, scene]),
    { fullCollapseControls: true }), /Members|activate_scene|type="range"/);
  assert.match(widgets.renderLights(snapshot([group, scene])), /Coverage is partial/);
});
check('light disclosure state follows the same device and section across refreshes', () => {
  const disclosure = (id, open) => ({ dataset: { haDisclosure: id }, open });
  const light = (id, open, sections) => ({
    dataset: { haLight: id }, open,
    querySelectorAll: selector => selector === '[data-ha-disclosure]' ? sections : [],
  });
  const old = [
    light('one', true, [disclosure('members', true), disclosure('scenes', false)]),
    light('two', false, []),
  ];
  const next = [
    light('two', true, []),
    light('one', false, [disclosure('members', false), disclosure('scenes', true)]),
    light('new', false, []),
  ];
  const staging = {
    childNodes: [],
    querySelectorAll: selector => selector === '[data-ha-light]' ? next : [],
  };
  const root = {
    ownerDocument: { createElement: () => staging },
    querySelectorAll: selector => selector === '[data-ha-light]' ? old : [],
    addEventListener() {}, removeEventListener() {}, replaceChildren() {},
  };
  const cleanup = widgets.bind(root);
  cleanup.render('<section></section>');
  assert.equal(next[0].open, false);
  assert.equal(next[1].open, true);
  assert.deepEqual(next[1].querySelectorAll('[data-ha-disclosure]').map(item => item.open), [true, false]);
  assert.equal(next[2].open, false);
  cleanup();
});
check('stale envelopes and unknown selected lights disable all exposed light controls', () => {
  const data = snapshot([capability('lamp', 'light.member', 'on', {
    attributes: { brightness: 128 }, controls: [{ action: 'set_brightness' }, { action: 'turn_off' }],
  })]);
  assert.match(widgets.renderLights({ ...data, stale: true }), /data-ha-action="set_brightness"[^>]* disabled/);
  const unchanged = widgets.renderLights(snapshot([{ ...data.capabilities[0], observedAt: new Date(now - 48 * 3600000).toISOString() }]));
  assert.doesNotMatch(unchanged, /Stale data source/);
  assert.match(unchanged, /data-ha-action="turn_off"[^>]*>Off/);
  const stale = widgets.renderLights(snapshot([{ ...data.capabilities[0], attributes: { stale: true } }]));
  assert.match(stale, /Stale data source/);
  assert.match(stale, /data-ha-action="turn_off"[^>]* disabled/);
  const scene = capability('scene', 'light.scene', 'unknown', {
    observedAt: new Date(now - 48 * 3600000).toISOString(), controls: [{ action: 'activate_scene' }],
  });
  assert.equal(widgets.health(scene), undefined, 'Never-activated scenes have no meaningful state');
  assert.equal(widgets.health({ ...scene, available: false }), 'Unavailable');
  assert.equal(widgets.health({ ...scene, attributes: { stale: true } }), 'Stale data source');
});
check('Lights expose reference-style percent, hue and kelvin sliders with an optional scene coverflow', () => {
  const data = snapshot([
    capability('room', 'light.group', 'on', { attributes: { brightness: 128, rgb_color: [255, 0, 0], sceneIds: ['scene'] },
      controls: [{ action: 'set_brightness' }, { action: 'set_rgb_color' },
        { action: 'set_color_temperature', parameters: { color_temp_kelvin: { min: 2200, max: 6500 } } }] }),
    capability('scene', 'light.scene', 'unknown', { controls: [{ action: 'activate_scene' }] }),
  ]);
  const html = widgets.renderLights(data, { showColorControl: true, showColorTempControl: true });
  assert.match(html, /min="1" max="100" step="1" value="50" data-ha-percent/);
  assert.match(html, /data-ha-slider-select="color"/);
  assert.match(html, /min="0" max="360" step="1" value="0" data-ha-hue/);
  assert.match(html, /min="2200" max="6500" step="50"/);
  assert.match(html, /frost-ha-scene-coverflow/);
  assert.match(html, /data-ha-action="activate_scene"[^>]*>scene/);
  data.capabilities[0].attributes.rgb_color = [128, 128, 128];
  assert.match(widgets.renderLights(data, { showColorControl: true }), /data-ha-hue data-ha-saturation="0"/);
  assert.doesNotMatch(widgets.renderLights(data, { sceneLayout: 'buttons' }), /frost-ha-scene-coverflow/);
  assert.throws(() => widgets.normalizeConfig('lights', { sceneLayout: 'unknown' }), /scene layout/);
  assert(widgets.fieldsFor('lights').some(field => field.key === 'sceneLayout'));
});
check('signed power units, optional absent equipment and balance calculation match reference', () => {
  const data = snapshot([energy('grid', '-2000', 'W', { gridPositive: 'export' }),
    energy('solar', 1, 'kW'), absent('battery'), absent('ev'),
    energy('home', null, 'kW', { deriveHome: true, homeBoundary: 'excludes_battery_charging' })]);
  const model = widgets.energyModel(data, {}, now);
  assert.equal(model.grid.value, 2);
  assert.equal(model.home.value, 3);
  assert.equal(model.battery.absent, true);
  assert.equal(model.mismatch, false);
  assert.doesNotMatch(widgets.renderEnergy(data, {}, now), /data-flow="battery"|data-flow="ev"/);
  const noSolar = widgets.energyModel(snapshot([energy('grid', 2, 'kW', { gridPositive: 'import' }),
    absent('solar'), absent('battery'), energy('home', 2)]), {}, now);
  assert.equal(noSolar.residual, 0);
  const discharge = widgets.energyModel(snapshot([energy('battery', 1, 'kW', { batteryPositive: 'discharge' })]), {}, now);
  assert.equal(discharge.battery.value, -1);
  assert.equal(widgets.energyReading(energy('solar', .001, 'MW'), now, 15).value, 1);
});
check('missing power is unknown, bad units and unconfirmed directions never become flows', () => {
  assert.equal(widgets.energyReading(undefined, now, 15).error, 'Source missing');
  assert.match(widgets.energyReading(energy('home', 2, 'kWh'), now, 15).error, /Invalid/);
  assert.match(widgets.energyReading(energy('battery_soc', 101, '%'), now, 15, true).error, /Invalid/);
  assert.match(widgets.energyModel(snapshot([energy('grid', 1)]), {}, now).grid.error, /not confirmed/);
  assert.match(widgets.energyModel(snapshot([energy('ev', -1)]), {}, now).ev.error, /Invalid/);
  const stale = energy('grid', 1, 'kW', { gridPositive: 'import' });
  stale.observedAt = new Date(now - 16 * 60000).toISOString();
  assert.match(widgets.energyModel(snapshot([stale]), {}, now).grid.error, /Stale/);
  assert.match(widgets.energyModel(snapshot([energy('home', 1), energy('home', 2)]), {}, now).home.error, /Ambiguous/);
});
check('EV dedicated routes do not change household balance and cannot join absent equipment', () => {
  const common = [energy('solar', 3), energy('grid', 1, 'kW', { gridPositive: 'import' }),
    energy('battery', 1, 'kW', { batteryPositive: 'charge' }), energy('home', 3)];
  const model = widgets.energyModel(snapshot([...common, energy('ev', 2),
    energy('solarToEv', 1.5), energy('batteryToEv', .5)]), {}, now);
  assert.equal(model.residual, 0);
  assert.equal(model.solarToEv.value, 1.5);
  assert.equal(model.batteryToEv.value, .5);
  assert.match(widgets.energyModel(snapshot([absent('solar'), energy('ev', 2), energy('solarToEv', 1)]), {}, now).solarToEv.error, /Not installed/);
  const mismatch = widgets.energyModel(snapshot([...common.filter(item => item.id !== 'home'), energy('home', 8)]), {}, now);
  assert.equal(mismatch.mismatch, true);
});
check('calculated household power requires a verified boundary and no measured home source', () => {
  const common = [energy('solar', 0), energy('grid', 1, 'kW', { gridPositive: 'import' }), absent('battery')];
  assert.match(widgets.energyModel(snapshot([...common, energy('home', null, 'kW', { deriveHome: true })]), {}, now).home.error, /boundary/);
  assert.match(widgets.energyModel(snapshot([...common, energy('home', 2, 'kW',
    { deriveHome: true, homeBoundary: 'excludes_battery_charging' })]), {}, now).home.error, /boundary/);
});
check('generic vehicles stay separate, preserve section order and escape presentation', () => {
  const data = snapshot([
    capability('battery-a', 'vehicle.battery', 55, { unit: '%', attributes: { vehicleId: 'a', vehicleLabel: 'Vehicle A' } }),
    capability('range-a', 'vehicle.range', 250, { unit: 'km', attributes: { vehicleId: 'a' } }),
    capability('battery-b', 'vehicle.battery', 70, { unit: '%', attributes: { vehicleId: 'b', vehicleLabel: 'Vehicle B' } }),
    capability('lock-a', 'vehicle.lock_state', 'locked', { attributes: { vehicleId: 'a' } }),
  ]);
  assert.equal(widgets.vehicleModels(data).length, 2);
  const html = widgets.renderCar(data, { vehicleId: 'a', preset: 'advanced',
    sections: [{ id: 'range_info' }, { id: 'indicators', label: '<script>bad()</script>' }] });
  assert.ok(html.indexOf('data-section="range_info"') < html.indexOf('data-section="indicators"'));
  assert.match(html, /Vehicle A/);
  assert.doesNotMatch(html, /Vehicle B|<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /value="55"/);
  assert.doesNotMatch(html, /data-section="buttons"/);
  assert.match(html, /class="frost-ha-indicator-icon"/);
  assert.doesNotMatch(widgets.renderCar(data, { sections: [] }), /data-section=/);
  assert.ok(widgets.fieldsFor('car', data).some(item => item.key === 'indicatorItems' && item.type === 'items'));
});
check('vehicle readings use concise labels and keep explicit custom labels', () => {
  const attrs = { vehicleId: 'car-a', vehicleLabel: 'Family car' };
  const data = snapshot([
    capability('mileage', 'vehicle.mileage', 12, { label: 'CAR-42 Mileage', attributes: attrs }),
    capability('lock', 'vehicle.lock_state', 'locked', { label: 'CAR-42 Door lock', attributes: attrs }),
    capability('climate', 'vehicle.climate', 'off', { label: 'CAR-42 Climate', attributes: attrs }),
    capability('battery', 'vehicle.battery', 55, { label: 'CAR-42 State of charge', unit: '%', attributes: attrs }),
  ]);
  const html = widgets.renderCar(data, { showHeader: true });
  assert.match(html, /<h2>Family car<\/h2>/);
  assert.match(html, /<dt class="frost-ha-indicator-heading"><svg[^>]*>.*?<\/svg><span>Mileage<\/span><\/dt>/);
  assert.match(html, /aria-label="State of charge"/);
  assert.doesNotMatch(html, /CAR-42/);
  const configured = widgets.renderCar(data, { indicatorItems: [{ id: 'mileage', label: 'Trip distance' }] });
  assert.match(configured, /<span>Trip distance<\/span>/);

  const descriptive = snapshot([
    capability('a', 'vehicle.mileage', 1, { label: 'Battery age', attributes: attrs }),
    capability('b', 'vehicle.range', 2, { label: 'Battery range', attributes: attrs }),
    capability('c', 'vehicle.battery', 3, { label: 'Battery level', attributes: attrs }),
  ]);
  assert.match(widgets.renderCar(descriptive, { preset: 'advanced' }), /<span>Battery range<\/span>/);

  const friendly = snapshot([
    capability('a', 'vehicle.mileage', 1, { label: 'Family car Mileage', attributes: attrs }),
    capability('b', 'vehicle.range', 2, { label: 'Family car Range', attributes: attrs }),
    capability('c', 'vehicle.battery', 3, { label: 'Family car Battery', attributes: attrs }),
  ]);
  assert.match(widgets.renderCar(friendly), /<span>Mileage<\/span>/);
  assert.doesNotMatch(widgets.renderCar(friendly), /<span>Family car Mileage<\/span>/);
});
check('compact car uses the reference summary, one charge pill, and opaque Companion pictures and detail tiles', () => {
  const attrs = { vehicleId: 'opaque-vehicle', vehicleLabel: 'Family car' };
  const data = snapshot([
    capability('mileage', 'vehicle.mileage', 12345, { label: 'Mileage', unit: 'km', attributes: attrs }),
    capability('movement', 'vehicle.movement', 'off', { label: 'Movement', attributes: attrs }),
    capability('lock', 'vehicle.lock_state', 'unlocked', { label: 'Locks', attributes: attrs }),
    capability('charging', 'vehicle.charging', 'on', { label: 'Charging', attributes: attrs }),
    capability('battery', 'vehicle.battery', 60, { label: 'Battery', unit: '%', attributes: attrs }),
    capability('range', 'vehicle.range', 11, { label: 'Range', unit: 'km', attributes: attrs }),
    capability('picture', 'vehicle.image', null, { attributes: attrs }),
  ]);
  const html = widgets.renderCar(data);
  assert.match(html, /class="frost-ha-range-pill" style="--ha-charge:60%"/);
  assert.equal((html.match(/<meter /g) || []).length, 1, 'One compact charge bar, not a stack of redundant range cards');
  assert.match(html, /src="\/api\/frost\/home-automation\/vehicle-images\/picture\?revision=exposure-1"/);
  assert.match(html, /data-ha-detail="charging" data-ha-vehicle-detail="charging"/);
  assert.doesNotMatch(html, /data-ha-action=|<h2>/, 'Information tiles never become inferred vehicle commands');
  const stale = widgets.renderCar({ ...data, stale: true });
  assert.doesNotMatch(stale, /--ha-charge:60%|vehicle-images\/picture/);
  assert.doesNotMatch(widgets.renderCar(data, { vehicleId: 'different' }), /vehicle-images\/picture/);
});
check('vehicle location is checked and images stay same-origin with explicit state selection', () => {
  const location = capability('position', 'vehicle.location', 'Parked', { attributes: { latitude: 52, longitude: 5 } });
  assert.equal(widgets.locationModel(location).latitude, 52);
  assert.equal(widgets.locationModel({ ...location, attributes: { latitude: 91, longitude: 5 } }), null);
  assert.equal(widgets.locationModel({ ...location, available: false }), null);
  const data = snapshot([location, capability('lock', 'vehicle.lock_state', 'locked')]);
  const config = { images: [{ id: 'one', url: '/images/vehicle.png', stateCapabilityId: 'lock', stateValue: 'locked' }] };
  assert.match(widgets.renderCar(data, config), /src="\/images\/vehicle.png"/);
  assert.doesNotMatch(widgets.renderCar(data, { ...config, images: [{ ...config.images[0], stateValue: 'unlocked' }] }), /src="\/images\/vehicle.png"/);
  assert.doesNotMatch(widgets.renderCar(data), /https?:\/\//);
});
check('unchanged parked vehicle readings remain current, but stale sources and snapshots still fail closed', () => {
  const old = new Date(now - 48 * 3600000).toISOString();
  const attrs = { vehicleId: 'parked', vehicleLabel: 'Family car', stale: false };
  const data = snapshot([
    capability('mileage', 'vehicle.mileage', 12345, { unit: 'km', observedAt: old, attributes: attrs }),
    capability('lock', 'vehicle.lock_state', 'locked', { observedAt: old, attributes: attrs }),
    capability('battery', 'vehicle.battery', 60, { unit: '%', observedAt: old, attributes: attrs }),
    capability('range', 'vehicle.range', 200, { unit: 'km', observedAt: old, attributes: attrs }),
    capability('position', 'vehicle.location', 'home',
      { observedAt: old, attributes: { ...attrs, latitude: 52, longitude: 5 } }),
  ]);
  const html = widgets.renderCar(data);
  assert.doesNotMatch(html, /Stale data source/);
  assert.match(html, /12345 km|locked/);
  assert.match(html, /--ha-charge:60%/);
  assert.match(html, /200 km/);
  assert.match(html, /data-ha-map="position"/);
  const stale = widgets.renderCar({ ...data, stale: true });
  assert.match(stale, /Stale data source/);
  assert.doesNotMatch(stale, /--ha-charge:60%|data-ha-map="position"/);
  for (const item of data.capabilities) item.attributes = { ...item.attributes, stale: true };
  assert.match(widgets.renderCar(data), /Stale data source/);
  assert.doesNotMatch(widgets.renderCar(data), /--ha-charge:60%|data-ha-map="position"/);
  data.capabilities[2].attributes.stale = false;
  data.capabilities[2].available = false;
  assert.match(widgets.renderCar(data), /Unavailable/);
  data.capabilities[2].available = true;
  data.capabilities[2].observedAt = new Date(now + 120000).toISOString();
  assert.doesNotMatch(widgets.renderCar(data), /--ha-charge:60%/);
});

async function checkControls() {
  const listeners = new Map(), feedback = { textContent: '' }, errors = [], actions = [];
  const root = {
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
    querySelector: () => feedback, querySelectorAll: () => [], contains: () => true,
  };
  const cleanup = widgets.bind(root, { onAction: async action => { actions.push(action); return { success: true }; }, onError: error => errors.push(error) });
  const input = {
    dataset: { haCapability: 'lamp', haAction: 'set_rgb_color', haRevision: 'exposure-1' },
    value: '#12abef', disabled: false, isConnected: true,
    matches: selector => selector === 'input',
  };
  input.closest = () => input;
  await listeners.get('change')({ type: 'change', target: input, preventDefault() {} });
  assert.deepEqual(actions, [{ capabilityId: 'lamp', action: 'set_rgb_color',
    parameters: { rgb_color: [18, 171, 239] }, expectedRevision: 'exposure-1' }]);
  assert.match(feedback.textContent, /Waiting for confirmed/);
  assert.equal(input.disabled, false);
  assert.equal(errors.length, 0);
  input.dataset.haAction = 'set_brightness';
  input.hasAttribute = name => name === 'data-ha-percent';
  input.value = '50';
  await listeners.get('change')({ type: 'change', target: input, preventDefault() {} });
  assert.deepEqual(actions.at(-1).parameters, { brightness: 128 });
  input.dataset.haAction = 'set_rgb_color';
  input.dataset.haSaturation = '1';
  input.hasAttribute = name => name === 'data-ha-hue';
  input.value = '120';
  await listeners.get('change')({ type: 'change', target: input, preventDefault() {} });
  assert.deepEqual(actions.at(-1).parameters, { rgb_color: [0, 255, 0] });
  input.dataset.haSaturation = '0';
  await listeners.get('change')({ type: 'change', target: input, preventDefault() {} });
  assert.deepEqual(actions.at(-1).parameters, { rgb_color: [255, 255, 255] });
  input.value = 'invalid';
  await listeners.get('change')({ type: 'change', target: input, preventDefault() {} });
  assert.equal(errors.length, 1);
  assert.match(feedback.textContent, /Invalid light color/);
  input.hasAttribute = () => false;
  input.value = '#12abef';
  errors.length = 0;
  cleanup();
  assert.equal(listeners.size, 0);
  const failed = widgets.bind(root, { onAction: async () => { throw new Error('Rejected capability'); }, onError: error => errors.push(error) });
  await listeners.get('change')({ type: 'change', target: input, preventDefault() {} });
  assert.equal(feedback.textContent, 'Rejected capability');
  assert.equal(errors.length, 1);
  failed();
  const missingConfirmation = widgets.bind(root, { onAction: async () => undefined });
  await listeners.get('change')({ type: 'change', target: input, preventDefault() {} });
  assert.match(feedback.textContent, /did not confirm acceptance/);
  missingConfirmation();
  checks++;
  console.log('  passed: delegated controls carry explicit revision and parameter shape; errors remain visible; cleanup removes handlers');
}
async function checkMap() {
  const listeners = new Map(), feedback = { textContent: '' }, calls = [];
  const host = { replaceChildren() { calls.push('clear'); } };
  const root = {
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
    querySelector: () => feedback, querySelectorAll: () => [], contains: () => true,
  };
  const map = {
    update: (journey, places) => calls.push({ journey, places }),
    zoom: delta => calls.push({ zoom: delta }), destroy: () => calls.push('destroy'),
  };
  let stagedTargets = [];
  const document = { createElement: () => {
    const staging = { childNodes: [], querySelectorAll: selector => selector === '[data-ha-map]' ? stagedTargets : [] };
    Object.defineProperty(staging, 'innerHTML', { set: html => {
      stagedTargets = html.includes('data-ha-map="position"') ? [{
        dataset: { haMap: 'position', latitude: '52.1', longitude: '5.1', mapLabel: 'Updated vehicle' },
        parentElement: { querySelector: selector => selector === '.frost-ha-map' ? { replaceWith: value => calls.push({ movedHost: value === host }) } : null },
        hidden: false,
      }] : [];
    } });
    return staging;
  } };
  const cleanup = widgets.bind(root, {
    getMapConfiguration: async () => { calls.push('configuration'); return { provider: 'google', configured: true, browserKey: 'test-only-key' }; },
    loadMapModule: async () => ({ createNavigatorMap: async () => map }),
  });
  assert.equal(calls.length, 0, 'map must not load automatically');
  const target = {
    dataset: { haMap: 'position', latitude: '52', longitude: '5', mapZoom: '14', mapInteraction: 'true', mapLabel: 'Vehicle' },
    matches: () => false, disabled: false, isConnected: true,
    parentElement: { querySelector: () => host },
  };
  root.ownerDocument = document;
  root.replaceChildren = (...nodes) => calls.push({ replaceChildren: nodes.length });
  target.closest = () => target;
  await listeners.get('click')({ type: 'click', target, preventDefault() {} });
  assert.equal(calls[0], 'configuration');
  assert.deepEqual(calls[2], { journey: null, places: [{ id: 'position', name: 'Vehicle', coordinates: { latitude: 52, longitude: 5 } }] });
  assert.equal(target.hidden, true);
  cleanup.render('<section><button data-ha-map="position"></button></section>');
  assert.ok(calls.some(item => item.movedHost === true));
  assert.deepEqual(calls.at(-1), { journey: null, places: [{ id: 'position', name: 'Updated vehicle',
    coordinates: { latitude: 52.1, longitude: 5.1 } }] });
  cleanup.render('<section></section>');
  assert.equal(calls.filter(item => item === 'destroy').length, 1);
  cleanup();
  checks++;
  console.log('  passed: explicit map load, live-location update, stale-source teardown and stop cleanup; no journey data is shared');
}
checkControls().then(checkMap).then(() => console.log(`${checks} native Home Automation widget checks passed.`)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
