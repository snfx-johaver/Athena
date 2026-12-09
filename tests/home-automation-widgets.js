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
  assert.match(html, /<summary class="frost-ha-light-summary">[\s\S]*?class="frost-ha-sr-only"> on<\/span><\/summary><p class="frost-ha-light-status">on<\/p>/);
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
  data.capabilities.push(
    capability('picture', 'vehicle.image', null, { label: 'Vehicle picture', attributes: attrs }),
    capability('position', 'vehicle.location', 'home', { label: 'Location', attributes: attrs }),
    capability('power', 'vehicle.indicator', 0, { label: 'CAR-42 Charging power', unit: 'kW', attributes: attrs }),
    capability('other', 'vehicle.indicator', 'off', { label: 'Auxiliary heater', attributes: attrs }),
  );
  const cleaned = widgets.vehicleCapabilities(widgets.vehicleModels(data)[0]);
  assert.equal(cleaned.find(item => item.id === 'power').label, 'Charging power');
  assert.equal(cleaned.find(item => item.id === 'other').label, 'Auxiliary heater');
  assert.equal(cleaned.find(item => item.id === 'position').label, 'Location');
  assert.equal(data.capabilities.find(item => item.id === 'power').label, 'CAR-42 Charging power');
  assert.doesNotMatch(widgets.renderCar(data, { preset: 'advanced' }), /CAR-42/);
});
check('compact openings expand together and generic readings share logical detail groups and icons', () => {
  const attrs = { vehicleId: 'car', vehicleLabel: 'Family car' };
  const data = snapshot([
    capability('doors', 'vehicle.openings', 'off', { label: 'Doors', attributes: attrs }),
    capability('windows', 'vehicle.openings', 'off', { label: 'Windows', attributes: { ...attrs, deviceClass: 'window' } }),
    capability('time', 'vehicle.charging_time', 0, { label: 'Charge time', attributes: attrs }),
    capability('power', 'vehicle.indicator', 0, { label: 'Charging power', attributes: attrs }),
    capability('heater', 'vehicle.indicator', 'on', { label: 'Heating', attributes: { ...attrs, icon: 'mdi:radiator' } }),
    capability('service', 'vehicle.indicator', 95, { label: 'Service inspection', attributes: attrs }),
  ]);
  const html = widgets.renderCar(data);
  assert.match(html, /<details class="frost-ha-openings" data-ha-openings="car"><summary>/);
  assert.match(html, /data-icon="window"/);
  assert.match(html, /data-icon="time"/);
  assert.match(html, /data-icon="heating"/);
  assert.equal((html.match(/data-ha-vehicle-detail="charging"/g) || []).length, 1);
  assert.equal((html.match(/class="frost-ha-vehicle-tile"/g) || []).length, 4);
  assert.equal(widgets.vehicleDetailSection(data.capabilities[3]), 'charging');
  assert.equal(widgets.vehicleDetailSection(data.capabilities[4]), 'heating');
  const advanced = widgets.renderCar(data, { preset: 'advanced' });
  assert.match(advanced, /data-icon="power"/);
  assert.match(advanced, /data-icon="service"/);
  assert.doesNotMatch(advanced, /frost-ha-openings/);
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
  assert.doesNotMatch(html, /data-ha-action=/, 'Information tiles never become inferred vehicle commands');
  assert.match(html, /<h2>Family car<\/h2>/);
  assert.doesNotMatch(widgets.renderCar(data, { showHeader: false }), /<h2>/);
  const stale = widgets.renderCar({ ...data, stale: true });
  assert.doesNotMatch(stale, /--ha-charge:60%|vehicle-images\/picture/);
  assert.doesNotMatch(widgets.renderCar(data, { vehicleId: 'different' }), /vehicle-images\/picture/);
  data.capabilities.push(capability('side', 'vehicle.image', null, { attributes: { ...attrs, pictureIndex: 0 } }));
  data.capabilities.find(item => item.id === 'picture').attributes.pictureIndex = 1;
  const multiple = widgets.renderCar(data);
  assert(multiple.indexOf('data-ha-image="side"') < multiple.indexOf('data-ha-image="picture"'));
  data.capabilities.push(capability('command', 'vehicle.command', 'unknown',
    { attributes: attrs, controls: [{ action: 'press', parameters: {} }] }));
  const commands = widgets.renderCar(data);
  assert.match(commands, /data-ha-capability="command" data-ha-action="press"/,
    'Compact presentation retains explicit plugin controls alongside information tiles');
  assert.doesNotMatch(commands, /data-ha-capability="command"[^>]* disabled/,
    'A never-pressed but available native button is still actionable');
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
  const pictures = widgets.renderCar(data, { images: [
    { id: 'front', url: '/images/front.png' }, { id: 'side', url: '/images/side.png' },
  ] });
  assert.match(pictures, /data-ha-image-track="default"/);
  assert.match(pictures, /data-ha-image-index="1" aria-label="Vehicle picture 2"/);
  assert.match(pictures, /draggable="false"/);
  assert.doesNotMatch(widgets.renderCar(data), /Map privacy|Map is not loaded|>Load map</);
});
check('retired nocarmap flag does not disable Car maps', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/js/frost/homeAutomationWidgets.js'), 'utf8');
  for (const search of ['?mapdebug=nocarmap', '?mapdebug=baseline', '?mapdebug=nocarmap&mapdebug=novisuals']) {
    const module = { exports: {} };
    new Function('module', 'URLSearchParams', 'globalThis', source)(module, URLSearchParams, { location: { search } });
    const debugWidgets = module.exports;
    const html = debugWidgets.renderCar(snapshot([capability('position', 'vehicle.location', 'Parked',
      { attributes: { latitude: 52, longitude: 5 } })]));
    assert.ok(html.includes('data-ha-map="position"'));
    assert.match(html, /class="frost-ha-map"/);
  }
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

check('opt-in car profile uses two current images and six inline pages without extra command tiles', () => {
  const attributes = { vehicleId: 'v', vehicleLabel: 'Vehicle', cardProfile: 'vehicle_card_v1' };
  const item = (id, kind, slot, state, controls = []) => capability(id, kind, state, {
    attributes: { ...attributes, cardSlot: slot }, controls,
  });
  const data = snapshot([
    item('lock', 'vehicle.lock', 'lock', 'locked', [{ action: 'lock', parameters: {} }, { action: 'unlock', parameters: {} }]),
    item('soc', 'vehicle.reading', 'battery_soc', 55),
    item('target', 'vehicle.number', 'charge_target', 80, [{ action: 'set_value', parameters: { value: { type: 'number', min: 50, max: 100, step: 5 } } }]),
    item('mode', 'vehicle.select', 'charge_mode_select', 'manual', [{ action: 'select_option', parameters: { option: { type: 'string', options: ['manual', 'timed'] } } }]),
    item('charge', 'vehicle.reading', 'charge_state', 'charging'),
    item('climate-entity', 'vehicle.climate', 'climate_entity', 'heat'),
    item('climate-state', 'vehicle.reading', 'climate_state', 'on'),
    item('commands', 'vehicle.command', 'commands', null, [{ action: 'stop_charger', parameters: {} }]),
    ...[0, 1].map(index => capability('picture' + index, 'vehicle.image', null,
      { attributes: { ...attributes, pictureIndex: index } })),
  ]);
  const html = widgets.renderCar(data, { stopChargingConfirmation: 'Stop this charge?' });
  assert.equal((html.match(/data-ha-card-open=/g) || []).length, 6);
  assert.equal((html.match(/data-ha-card-page=/g) || []).length, 6);
  assert.equal((html.match(/data-ha-image="/g) || []).length, 2);
  assert.match(html, /vehicle-images\/picture0\?revision=exposure-1&amp;observed=/);
  const firstUrl = html.match(/src="([^"]*vehicle-images\/picture0[^"]*)"/)[1];
  data.capabilities.find(value => value.id === 'picture0').observedAt = new Date(now - 1000).toISOString();
  const updated = widgets.renderCar(data, { stopChargingConfirmation: 'Stop this charge?' });
  const secondUrl = updated.match(/src="([^"]*vehicle-images\/picture0[^"]*)"/)[1];
  assert.notEqual(firstUrl, secondUrl, 'A new observation changes the image fetch identity without changing revision or capability ID');
  assert.match(updated, /data-ha-image="1"/, 'The static slide keeps its stable identity');
  assert.match(html, /data-ha-confirm="Stop this charge\?"/);
  assert.doesNotMatch(html, /data-ha-confirm="Stop this charge\?" disabled/);
  assert.match(html, /data-ha-action="set_value"/);
  assert.match(html, /data-ha-action="select_option"/);
  assert.match(html, /title="Charge target 80%"/);
  assert.match(html, /<dt>Climatisation<\/dt><dd>Heat<\/dd>/);
  assert.match(html, /<dt>Climate state<\/dt><dd>on<\/dd>/);
  assert.match(html, /<summary class="frost-ha-card-indicator"><svg[^>]*data-icon="openings"/);
  assert.doesNotMatch(html, /data-ha-capability="climate-entity"/);
  assert.match(widgets.cardMoreInfo(data.capabilities[0], data.revision), /data-ha-action="unlock"/);
  assert.doesNotMatch(html.slice(0, html.indexOf('data-ha-card-page=')), /data-ha-action="stop_charger"/);
  data.capabilities.find(value => value.id === 'picture0').observedAt = null;
  data.capabilities.find(value => value.id === 'picture1').observedAt = null;
  assert.match(widgets.renderCar(data), /Image unavailable/);
  assert.match(widgets.renderCar(data), /vehicle-images\/picture1\?revision=exposure-1&amp;observed=static/);
  const unavailable = widgets.cardMoreInfo({ ...data.capabilities[0], state: 'unknown' }, data.revision);
  assert.match(unavailable, /data-ha-action="unlock"[^>]* disabled/);
  data.capabilities.find(value => value.id === 'mode').state = 'charge_at_home';
  data.capabilities.find(value => value.id === 'mode').controls[0].parameters.option.options.push('charge_at_home');
  const humanized = widgets.renderCar(data);
  assert.match(humanized, /<dd>Charge at home<\/dd>/);
  assert.match(humanized, /<option value="charge_at_home" selected>charge at home<\/option>/);
});

check('profile slots give Companion readings semantic icons and states, and charging animates only from charge state', () => {
  const attributes = { vehicleId: 'v', vehicleLabel: 'Vehicle', cardProfile: 'vehicle_card_v1' };
  const item = (id, kind, state, extra = {}) => capability(id, kind, state, {
    label: 'Unrelated label', attributes: { ...attributes, cardSlot: id }, ...extra,
  });
  const data = snapshot([
    item('mileage', 'vehicle.reading', '123', { unit: 'km' }),
    item('movement', 'vehicle.reading', 'on'), item('lock', 'vehicle.lock', 'locked'),
    item('charging', 'vehicle.switch', 'off'), item('charge_remaining', 'vehicle.reading', '30', { unit: 'min' }),
    item('opening_doors', 'vehicle.reading', 'on'), item('opening_windows', 'vehicle.reading', 'off'),
    item('opening_trunk', 'vehicle.reading', 'on'), item('opening_hood', 'vehicle.reading', 'off'),
    item('battery_soc', 'vehicle.reading', '55'), item('charge_state', 'vehicle.reading', 'charging'),
  ]);
  let html = widgets.renderCar(data);
  for (const [id, icon, value] of [
    ['mileage', 'mileage', '123 km'], ['movement', 'movement', 'Moving'], ['lock', 'lock', 'Locked'],
    ['charging', 'charging', 'Not charging'], ['charge_remaining', 'time', '30 min'],
    ['opening_doors', 'openings', 'Open'], ['opening_windows', 'window', 'Closed'],
    ['opening_trunk', 'openings', 'Open'], ['opening_hood', 'openings', 'Closed'],
  ]) {
    const indicator = html.match(new RegExp(`<button type="button" class="frost-ha-card-indicator" data-ha-detail="${id}">([\\s\\S]*?)</button>`));
    assert.ok(indicator, `${id} indicator exists`);
    assert.match(indicator[1], new RegExp(`data-icon="${icon}"`));
    assert.match(indicator[1], new RegExp(`<strong>${value}</strong>`));
  }
  assert.match(html, /frost-ha-card-battery is-charging"><svg[^>]*data-icon="battery"/);
  const charge = data.capabilities.find(value => value.id === 'charge_state');
  for (const state of ['off', 'unknown', 'unavailable', 'Charging']) {
    charge.state = state;
    html = widgets.renderCar(data);
    assert.match(html, /frost-ha-card-battery"><svg[^>]*data-icon="battery"/);
    assert.doesNotMatch(html, /frost-ha-card-battery is-charging/);
  }
  charge.state = 'charging';
  charge.available = false;
  assert.doesNotMatch(widgets.renderCar(data), /frost-ha-card-battery is-charging/);
});

function measuredCar() {
  const attributes = { vehicleId: 'measured-car', cardProfile: 'vehicle_card_v1' };
  const item = (id, slot, state, unit = null) => capability(id, 'vehicle.reading', state, {
    label: id, unit, attributes: { ...attributes, cardSlot: slot },
  });
  return {
    version: 1, companionVersion: 'fixture', generatedAt: new Date(now).toISOString(), revision: 'measurement',
    groups: { home: [], lights: [], energy: [], vehicles: ['state', 'charging', 'power', 'plug', 'range', 'engine', 'update', 'soc'], security: [], environment: [] },
    capabilities: [
      item('state', 'charge_state', 'notReadyForCharging'), item('charging', 'charging', 'notReadyForCharging'),
      item('power', 'charge_power', '3.2', 'kW'), item('plug', 'plug_state', 'off'),
      item('range', 'range', 256, 'km'), item('engine', 'engine_range', 999, 'km'),
      item('update', 'last_updated', new Date(now).toISOString()), item('soc', 'battery_soc', 91, '%'),
    ],
  };
}
check('positive measured vehicle power overrides a contradictory enum without replacing raw state or action identity', () => {
  const { projectSnapshot } = require('../lib/homeAutomationCompanion');
  const data = measuredCar();
  data.capabilities.find(item => item.id === 'power').label = 'Charge power <measured>';
  const projected = projectSnapshot(data, now);
  const charging = projected.capabilities.find(item => item.id === 'charging');
  assert.equal(charging.state, 'notReadyForCharging');
  assert.equal(charging.attributes.displayState, 'charging');
  assert.deepEqual(charging.controls, []);
  const html = widgets.renderCar(projected);
  assert.match(html, /data-ha-detail="charging"[^>]*>[\s\S]*?<strong>Charging<\/strong>/);
  assert.match(html, /frost-ha-card-battery is-charging/);
  assert.match(html, /Source: Charge power &lt;measured&gt; \(3.2 kW\)/);
  const detail = widgets.cardMoreInfo(charging, projected.revision);
  assert.match(detail, /Measured .* via update/);
  assert.match(detail, /reported state: notReadyForCharging/);
  assert.doesNotMatch(detail, /data-ha-action=/);
  for (const [value, unit] of [[3200, 'W'], [0.0032, 'MW']]) {
    const candidate = structuredClone(data);
    Object.assign(candidate.capabilities.find(item => item.id === 'power'), { state: value, unit });
    assert.equal(projectSnapshot(candidate, now).capabilities.find(item => item.id === 'charging').attributes.displayState, 'charging');
  }
  for (const change of [
    power => { power.state = 0; }, power => { power.state = -1; }, power => { power.unit = 'kWh'; },
    power => { power.available = false; }, power => { power.attributes.stale = true; },
    power => { power.attributes.vehicleId = 'other-car'; },
    power => { power.kind = 'energy.grid'; power.attributes = { gridPositive: 'import' }; },
  ]) {
    const candidate = measuredCar();
    change(candidate.capabilities.find(item => item.id === 'power'));
    assert.equal(projectSnapshot(candidate, now).capabilities.find(item => item.id === 'charging').attributes.displayState, undefined);
  }
});
check('explicit charging can override the enum but connection and charger enablement do not invent active charging', () => {
  const { projectSnapshot } = require('../lib/homeAutomationCompanion');
  const data = measuredCar();
  data.capabilities.find(item => item.id === 'power').state = 0;
  const indicator = () => projectSnapshot(data, now).capabilities.find(item => item.id === 'charging');
  const state = data.capabilities.find(item => item.id === 'state');
  state.state = 'charging';
  assert.equal(indicator().attributes.displayState, 'charging');
  state.state = 'notReadyForCharging';
  const plug = data.capabilities.find(item => item.id === 'plug');
  plug.state = 'connected';
  assert.equal(indicator().attributes.displayState, 'plugged_in');
  assert.match(widgets.renderCar(projectSnapshot(data, now)), /<strong>Plugged in<\/strong>/);
  assert.doesNotMatch(widgets.renderCar(projectSnapshot(data, now)), /frost-ha-card-battery is-charging/);
  plug.state = 'charging';
  assert.equal(indicator().attributes.displayState, 'charging');
  plug.state = 'off';
  state.kind = 'vehicle.switch';
  state.state = 'on';
  assert.equal(indicator().attributes.displayState, undefined);
  state.kind = 'vehicle.reading';
  state.state = 'notReadyForCharging';
  state.attributes.displayState = 'charging';
  state.attributes.provenance = { label: 'untrusted-input' };
  assert.equal(indicator().attributes.displayState, undefined);
  assert.notEqual(indicator().attributes.provenance.label, 'untrusted-input');
});
check('selected range keeps its own value and provenance with a strict 30-minute vehicle measurement deadline', () => {
  const { projectSnapshot } = require('../lib/homeAutomationCompanion');
  const data = measuredCar();
  const range = data.capabilities.find(item => item.id === 'range');
  const update = data.capabilities.find(item => item.id === 'update');
  range.observedAt = new Date(now - 48 * 3600000).toISOString();
  const projectedRange = () => projectSnapshot(data, now).capabilities.find(item => item.id === 'range');
  assert.notEqual(projectedRange().attributes.stale, true, 'An unchanged range remains fresh after a confirmed vehicle update');
  assert.equal(projectedRange().attributes.provenance.observedAt, range.observedAt);
  assert.equal(projectedRange().attributes.provenance.measuredAt, update.state);
  assert.equal(projectedRange().attributes.provenance.capabilityId, 'range', 'Never substitute primary-engine range or estimate from SoC');
  update.state = new Date(now - 30 * 60000).toISOString();
  assert.notEqual(projectedRange().attributes.stale, true);
  update.state = new Date(now - 30 * 60000 - 1).toISOString();
  assert.equal(projectedRange().attributes.stale, true, 'A fresh HA envelope does not refresh the vehicle measurement');
  assert.match(projectedRange().attributes.reason, /older than 30 minutes/);
  assert.match(widgets.renderCar(projectSnapshot(data, now)), /256 km \(stale\)/);
  assert.match(widgets.cardMoreInfo(projectedRange(), data.revision), /Source: range \(256 km\); Measured/);
  assert.doesNotMatch(widgets.renderCar(projectSnapshot(data, now)), /frost-ha-card-battery is-charging/,
    'Old positive power cannot override the enum');
  update.state = new Date(now + 61000).toISOString();
  assert.equal(projectedRange().attributes.stale, true);
  assert.match(projectedRange().attributes.reason, /in the future/);
  data.capabilities = data.capabilities.filter(item => item.id !== 'update');
  data.groups.vehicles = data.groups.vehicles.filter(id => id !== 'update');
  range.observedAt = new Date(now - 30 * 60000 - 1).toISOString();
  assert.equal(projectedRange().attributes.stale, true, 'Without a vehicle update timestamp, use the actual source last_updated');
  range.observedAt = null;
  assert.equal(projectedRange().attributes.stale, true, 'Missing measurement time is not fresh');
  assert.match(projectedRange().attributes.reason, /time is unavailable/);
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
async function checkProfileControls() {
  const listeners = new Map(), actions = [];
  let feedback = { textContent: '' }, allow = false, rejectPending;
  const root = {
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
    querySelector: () => feedback, querySelectorAll: () => [], contains: () => true,
  };
  const cleanup = widgets.bind(root, {
    confirm: () => allow,
    onAction: input => { actions.push(input); return new Promise((_resolve, reject) => { rejectPending = reject; }); },
  });
  const button = {
    dataset: { haCapability: 'cmd', haAction: 'stop_charger', haRevision: 'rev', haConfirm: 'Stop?' },
    disabled: false, isConnected: true, matches: () => false, hasAttribute: () => false,
  };
  button.closest = () => button;
  await listeners.get('click')({ type: 'click', target: button, preventDefault() {} });
  assert.equal(actions.length, 0, 'Cancelling confirmation must not dispatch');
  allow = true;
  const pending = listeners.get('click')({ type: 'click', target: button, preventDefault() {} });
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].parameters, {});
  feedback = { textContent: '' };
  rejectPending(new Error('Native rejection'));
  await pending;
  assert.equal(feedback.textContent, 'Native rejection', 'A late rejection remains visible after a refresh');
  cleanup();
  checks++;
  console.log('  passed: confirmation and late native rejection remain visible');
}
async function checkMap() {
  const listeners = new Map(), feedback = { textContent: '' }, calls = [];
  let visible = false, laidOut = false, intersection;
  const host = { replaceChildren() { calls.push('clear'); } };
  let targets = [];
  const root = {
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
    querySelector: () => feedback, querySelectorAll: selector => selector === '[data-ha-map]' ? targets : [], contains: () => true,
  };
  const map = {
    update: (journey, places) => calls.push({ journey, places }),
    zoom: delta => calls.push({ zoom: delta }), destroy: () => calls.push('destroy'),
  };
  let stagedTargets = [];
  const document = { defaultView: {
    innerWidth: 1000, innerHeight: 800, addEventListener() {}, removeEventListener() {},
    IntersectionObserver: class {
      constructor(callback) { intersection = callback; }
      observe() {}
      disconnect() {}
    },
  }, createElement: () => {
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
  const target = {
    dataset: { haMap: 'position', latitude: '52', longitude: '5', mapZoom: '14', mapInteraction: 'true', mapLabel: 'Vehicle' },
    matches: () => false, disabled: false, isConnected: true,
    parentElement: { querySelector: () => host, checkVisibility: () => laidOut,
      getBoundingClientRect: () => ({ width: 600, height: 400, left: 0, right: 600,
        top: visible ? 10 : 1200, bottom: visible ? 410 : 1600 }) },
  };
  root.ownerDocument = document;
  root.replaceChildren = (...nodes) => { targets = []; calls.push({ replaceChildren: nodes.length }); };
  target.closest = () => target;
  targets = [target];
  const cleanup = widgets.bind(root, {
    getMapConfiguration: async () => {
      calls.push('configuration');
      return { provider: 'google', configured: true, browserKey: 'test-only-key', vectorMapId: 'fixture-vector' };
    },
    loadMapModule: async () => ({ createNavigatorMap: async (_host, config, options) => {
      assert.equal(config.vectorMapId, 'fixture-vector');
      assert.equal(options.enhanced, false, 'the Audi map must not request vector even with a configured map ID');
      assert.equal(options.shouldMount(), true);
      return map;
    } }),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0, 'a hidden/off-screen Car must not read configuration or construct a map');
  visible = true;
  intersection([{ isIntersecting: true }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0, 'intersection alone cannot authorize a CSS-hidden Car');
  laidOut = true;
  intersection([{ isIntersecting: true }]);
  await new Promise(resolve => setImmediate(resolve));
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
  calls.length = 0;
  targets = [target];
  target.hidden = true;
  const errors = [];
  const failed = widgets.bind(root, {
    getMapConfiguration: async () => { calls.push('configuration'); return { provider: 'google', configured: false }; },
    loadMapModule: async () => { throw new Error('Must not load without an authorized provider'); },
    onError: error => errors.push(error.message),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.match(feedback.textContent, /restricted browser mapping key/);
  assert.equal(target.hidden, false, 'Failed auto-load exposes a retry');
  assert.equal(errors.length, 1);
  feedback.textContent = '';
  failed.render('<section><button data-ha-map="position"></button></section>');
  assert.match(feedback.textContent, /restricted browser mapping key/, 'Refresh retains actionable map failure');
  targets = [target];
  await listeners.get('click')({ type: 'click', target, preventDefault() {} });
  assert.equal(calls.filter(item => item === 'configuration').length, 2, 'Explicit retry requests current authorization again');
  failed();
  checks++;
  console.log('  passed: visibility-gated authorized map load, real viewport preservation, failure/retry and live-location update');
}
async function checkProfileHistory() {
  const listeners = new Map(), updates = [], errors = [], feedback = { textContent: '' };
  const host = { replaceChildren() {} };
  const target = { dataset: { haMap: 'position', haRevision: 'rev', mapInstance: 'main', mapProfile: 'true',
    mapHistory: 'true', latitude: '52', longitude: '5', mapZoom: '15', mapInteraction: 'true' },
  matches: () => false, disabled: false, hidden: true, isConnected: true,
  parentElement: { querySelector: selector => selector === '.frost-ha-map' ? host : null } };
  target.closest = () => target;
  const root = { ownerDocument: {}, contains: () => true,
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
    querySelector: () => feedback, querySelectorAll: selector => selector === '[data-ha-map]' ? [target] : [] };
  let history = [{ latitude: 52, longitude: 5 }, { latitude: 52.1, longitude: 5.1 }];
  const cleanup = widgets.bind(root, {
    getMapConfiguration: async () => ({ provider: 'google', configured: true, browserKey: 'fixture' }),
    getVehicleHistory: async (id, revision) => { assert.equal(id, 'position'); assert.equal(revision, 'rev'); return { samples: history }; },
    loadMapModule: async () => ({ createNavigatorMap: async () => ({
      update: (...args) => updates.push(args), destroy() {},
    }) }),
    onError: error => errors.push(error.message),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1)[0], null, 'History must not be a Navigator journey');
  assert.deepEqual(updates.at(-1)[2].history, history);
  cleanup();
  history = [{ latitude: 52, longitude: 5 }];
  const parked = widgets.bind(root, {
    getMapConfiguration: async () => ({ provider: 'google', configured: true, browserKey: 'fixture' }),
    getVehicleHistory: async () => ({ samples: history }),
    loadMapModule: async () => ({ createNavigatorMap: async () => ({ update: (...args) => updates.push(args), destroy() {} }) }),
    onError: error => errors.push(error.message),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(updates.at(-1)[2].history, history, 'A recorded parked baseline is retained without inventing a second point');
  assert.equal(target.hidden, true);
  assert.equal(feedback.textContent, '');
  parked();
  history = [];
  const failed = widgets.bind(root, {
    getMapConfiguration: async () => ({ provider: 'google', configured: true, browserKey: 'fixture' }),
    getVehicleHistory: async () => ({ samples: history }),
    loadMapModule: async () => ({ createNavigatorMap: async () => ({ update: (...args) => updates.push(args), destroy() {} }) }),
    onError: error => errors.push(error.message),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(feedback.textContent, /Vehicle location history is unavailable/);
  assert.equal(target.hidden, false, 'Missing history exposes a retry');
  assert.equal(updates.at(-1)[2], undefined, 'Missing history never fabricates a path');
  failed();
  const rejected = widgets.bind(root, {
    getMapConfiguration: async () => ({ provider: 'google', configured: true, browserKey: 'fixture' }),
    getVehicleHistory: async () => { throw new Error('Recorder history unavailable'); },
    loadMapModule: async () => ({ createNavigatorMap: async () => ({ update: (...args) => updates.push(args), destroy() {} }) }),
    onError: error => errors.push(error.message),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(feedback.textContent, /Recorder history unavailable/);
  assert.equal(target.hidden, false);
  rejected();
  checks++;
  console.log('  passed: opted-in history preserves parked baselines and reports missing data');
}
async function checkCarBrowsing() {
  const listeners = new Map();
  const dots = [0, 1].map(index => ({ dataset: { haImageIndex: String(index) }, pressed: false,
    setAttribute(_name, value) { this.pressed = value === 'true'; } }));
  let imageIds = ['front', 'side'];
  const makeTrack = () => {
    const images = imageIds.map(id => ({ dataset: { haImage: id }, style: {}, firstElementChild: { style: {} } }));
    return {
    dataset: { haImageTrack: 'car' }, clientWidth: 300, scrollLeft: 0,
    querySelectorAll: selector => selector === '[data-ha-image]' ? images : [],
    hasAttribute: name => name === 'data-ha-fade',
    closest: () => ({ querySelectorAll: () => dots }),
    matches: selector => selector === '[data-ha-image-track]',
    setPointerCapture() {}, hasPointerCapture: () => false,
    };
  };
  let track = makeTrack(), disclosure = { dataset: { haOpenings: 'car' }, open: true }, staging;
  const root = {
    contains: () => true,
    addEventListener: (name, handler) => listeners.set(name, handler), removeEventListener: name => listeners.delete(name),
    querySelectorAll: selector => selector === '[data-ha-image-track]' ? [track]
      : selector === '[data-ha-openings]' ? [disclosure] : [],
    ownerDocument: { createElement: () => {
      const nextTrack = makeTrack(), nextDisclosure = { dataset: { haOpenings: 'car' }, open: false };
      staging = { childNodes: [], querySelectorAll: selector => selector === '[data-ha-image-track]' ? [nextTrack]
        : selector === '[data-ha-openings]' ? [nextDisclosure] : [], nextTrack, nextDisclosure };
      return staging;
    } },
    replaceChildren() { track = staging.nextTrack; disclosure = staging.nextDisclosure; },
  };
  const cleanup = widgets.bind(root);
  const target = { closest: () => track };
  const event = { target, pointerType: 'mouse', button: 0, pointerId: 1, clientX: 250, preventDefault() {} };
  listeners.get('pointerdown')(event);
  listeners.get('pointermove')({ ...event, clientX: -40 });
  listeners.get('pointerup')({ ...event, type: 'pointerup' });
  assert.equal(track.scrollLeft, 300, 'Mouse swipe snaps to the second image');
  assert.equal(dots[1].pressed, true);
  assert.equal(track.querySelectorAll('[data-ha-image]')[0].firstElementChild.style.transform, 'translateX(300px)');
  assert.equal(track.querySelectorAll('[data-ha-image]')[0].style.transform, undefined,
    'Fade must not transform scroll-snap targets');
  listeners.get('keydown')({ target, key: 'Home', preventDefault() {} });
  assert.equal(track.scrollLeft, 0);
  listeners.get('keydown')({ target, key: 'ArrowRight', preventDefault() {} });
  assert.equal(track.scrollLeft, 300);
  cleanup.render('updated');
  assert.equal(track.scrollLeft, 300);
  assert.equal(disclosure.open, true);
  imageIds = ['side', 'front'];
  cleanup.render('reordered');
  assert.equal(track.scrollLeft, 0, 'Keep the chosen image identity, not its old numeric index');
  cleanup();
  assert.equal(listeners.size, 0);
  checks++;
  console.log('  passed: car image drag, keyboard navigation, dots and image/openings state survive refresh');
}
checkControls().then(checkProfileControls).then(checkMap).then(checkProfileHistory).then(checkCarBrowsing).then(() => console.log(`${checks} native Home Automation widget checks passed.`)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
