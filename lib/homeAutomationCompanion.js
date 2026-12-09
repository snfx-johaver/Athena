'use strict';

const { object, fail, companionUrl } = require('./homeAutomationConfig');
const icons = require('@mdi/js');
const GROUPS = ['home', 'lights', 'energy', 'vehicles', 'security', 'environment'];
const LIGHT_KINDS = ['light.area', 'light.group', 'light.member'];
const ACTION_KINDS = {
  turn_on: [...LIGHT_KINDS, 'security.camera_privacy', 'vehicle.charging', 'vehicle.climate', 'vehicle.switch'],
  turn_off: [...LIGHT_KINDS, 'security.camera_privacy', 'vehicle.charging', 'vehicle.climate', 'vehicle.switch'],
  set_brightness: LIGHT_KINDS, set_rgb_color: LIGHT_KINDS, set_color_temperature: LIGHT_KINDS,
  activate_scene: ['light.scene'],
  lock: ['security.lock', 'vehicle.lock_state', 'vehicle.lock'], unlock: ['security.lock', 'vehicle.lock_state', 'vehicle.lock'],
  ...Object.fromEntries(['arm_home', 'arm_away', 'arm_night', 'arm_vacation', 'arm_custom_bypass', 'disarm']
    .map(action => [action, ['security.alarm']])),
  press: ['vehicle.command'],
  ...Object.fromEntries(['start_charger', 'stop_charger', 'start_timed_charger', 'stop_climatisation',
    'start_window_heating', 'stop_window_heating', 'stop_preheater', 'refresh_vehicle_data',
    'refresh_cloud_data', 'start_climate_control', 'start_climate_control_glass',
    'start_climate_control_glass_seats', 'start_auxiliary_heating_20', 'start_auxiliary_heating_40']
    .map(action => [action, ['vehicle.command']])),
  set_value: ['vehicle.number'], select_option: ['vehicle.select'],
};
const ACTIONS = Object.keys(ACTION_KINDS);
const CARD_SLOTS = new Set(('battery_soc charge_target range charge_state charge_mode charge_mode_select charge_power charge_rate '
  + 'charge_remaining charge_completion plug_state plug_lock external_power charge_led climate_entity climate_state climate_remaining '
  + 'climate_at_unlock seat_front_left seat_front_right seat_rear_left seat_rear_right opening_doors opening_windows '
  + 'opening_hood opening_trunk parking_lights door_front_left door_front_right door_rear_left door_rear_right '
  + 'window_front_left window_front_right window_rear_left window_rear_right window_heating preheater location '
  + 'location_updated mileage inspection car_type engine_type engine_range last_updated liability recall inspection_expiry '
  + 'registration movement lock charging flash_lights refresh_vehicle_data commands').split(' '));
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const text = (value, max = 250) => typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const ATTRIBUTE_KEYS = new Set([
  'role', 'stale', 'reason', 'memberIds', 'sceneIds', 'targetIds', 'vehicleId', 'vehicleLabel', 'deviceClass',
  'supportedFeatures', 'icon', 'brightness', 'rgb_color', 'color_temp_kelvin', 'supported_color_modes',
  'min_color_temp_kelvin', 'max_color_temp_kelvin', 'gridPositive', 'batteryPositive', 'deriveHome',
  'homeBoundary', 'absent', 'maxAgeMinutes', 'measurementBoundary', 'latitude', 'longitude', 'gps_accuracy',
  'temperature', 'current_temperature', 'humidity', 'coverage', 'pictureIndex', 'cardProfile', 'cardSlot', 'historyEnabled',
]);

function semanticValue(value, depth = 0) {
  if (depth > 8) fail(502, 'companion-data-too-deep');
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (text(value, 2000)) {
    if (/^(?:https?:|data:|file:|javascript:)/i.test(value)) fail(502, 'companion-unsafe-url');
    return value;
  }
  if (Array.isArray(value) && value.length <= 500) return value.map(item => semanticValue(item, depth + 1));
  if (object(value) && Object.keys(value).length <= 100) {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,80}$/.test(key) || /entity_?id|token|password|credential|service|template/i.test(key)) {
        fail(502, 'companion-unsafe-field');
      }
      result[key] = semanticValue(item, depth + 1);
    }
    return result;
  }
  fail(502, 'companion-invalid-value');
}

function projectVehicleReadings(capabilities, selectedIds, now) {
  const selected = new Set(selectedIds), vehicles = new Map();
  for (const item of capabilities) {
    if (!selected.has(item.id) || !item.kind.startsWith('vehicle.')) continue;
    const key = identifier(item.attributes.vehicleId) ? 'vehicle:' + item.attributes.vehicleId : 'source:' + item.id;
    if (!vehicles.has(key)) vehicles.set(key, []);
    vehicles.get(key).push(item);
  }
  const normalize = value => String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
  const ageLimit = 30 * 60000;
  for (const sources of vehicles.values()) {
    const updates = sources.filter(item => item.attributes.cardSlot === 'last_updated'
      && item.available && timestamp(item.state));
    const update = updates.length === 1 ? updates[0] : null;
    const measurement = item => {
      const source = update || item, measuredAt = update ? update.state : item.observedAt;
      const at = Date.parse(measuredAt || '');
      const observed = Date.parse(item.observedAt || ''), sourceObserved = Date.parse(source.observedAt || '');
      const reason = item.attributes.stale === true ? item.attributes.reason || 'Vehicle source is marked stale.'
        : source.attributes.stale === true ? source.attributes.reason || 'Vehicle update source is marked stale.'
        : ![at, observed, sourceObserved].every(Number.isFinite) ? 'Vehicle measurement time is unavailable.'
        : [at, observed, sourceObserved].some(value => value > now + 60000) ? 'Vehicle measurement timestamp is in the future.'
        : now - at > ageLimit ? 'Vehicle measurement is older than 30 minutes.' : '';
      return { measuredAt, measurementSourceId: source.id, measurementSourceLabel: source.label,
        measurementBasis: update ? 'vehicle-update' : 'source-last-updated',
        stale: Boolean(reason), reason };
    };
    const usable = item => item.available && item.attributes.stale !== true
      && Number.isFinite(Date.parse(item.observedAt || '')) && Date.parse(item.observedAt) <= now + 60000
      && !measurement(item).stale;
    const provenance = item => {
      return { capabilityId: item.id, label: item.label, kind: item.kind, state: item.state,
        unit: item.unit, observedAt: item.observedAt, ...measurement(item) };
    };
    const power = sources.find(item => (item.attributes.cardSlot === 'charge_power' || item.kind === 'vehicle.charging_power')
      && usable(item) && ['W', 'kW', 'MW'].includes(item.unit)
      && ['number', 'string'].includes(typeof item.state) && Number.isFinite(Number(item.state)) && Number(item.state) > 0);
    const charging = sources.find(item => (['charge_state', 'charging'].includes(item.attributes.cardSlot)
        || item.kind === 'vehicle.charging') && item.kind !== 'vehicle.switch' && !item.controls.length && usable(item)
      && ['charging', 'on', 'true', 'activelycharging'].includes(normalize(item.state)));
    const plug = sources.find(item => (item.attributes.cardSlot === 'plug_state' || item.kind === 'vehicle.plugged_in')
      && usable(item) && ['charging', 'connectedcharging', 'on', 'true', 'connected', 'pluggedin', 'plugged'].includes(normalize(item.state)));
    const evidence = power || charging || plug;
    const displayState = power || charging || plug && ['charging', 'connectedcharging'].includes(normalize(plug.state))
      ? 'charging' : 'plugged_in';
    for (const item of sources) {
      const range = item.kind === 'vehicle.range' || ['range', 'engine_range'].includes(item.attributes.cardSlot);
      const chargeState = ['charge_state', 'charging'].includes(item.attributes.cardSlot) || item.kind === 'vehicle.charging';
      const chargeReading = chargeState || ['charge_power', 'charge_remaining', 'plug_state'].includes(item.attributes.cardSlot)
        || ['vehicle.charging_power', 'vehicle.charging_time', 'vehicle.plugged_in'].includes(item.kind);
      if (!range && !chargeReading) continue;
      const reading = measurement(item);
      item.attributes.provenance = provenance(item);
      if (reading.stale) {
        item.attributes.stale = true;
        item.attributes.reason ||= reading.reason;
      }
      if (chargeState && normalize(item.state) === 'notreadyforcharging' && evidence && usable(item)) {
        item.attributes.displayState = displayState;
        item.attributes.provenance = { ...provenance(evidence), reportedState: item.state };
      }
    }
  }
}

function projectSnapshot(input, now = Date.now()) {
  if (!object(input) || input.version !== 1 || !text(input.companionVersion, 80) || !timestamp(input.generatedAt)
      || Date.parse(input.generatedAt) > now + 60000 || !identifier(input.revision)
      || !Array.isArray(input.capabilities) || input.capabilities.length > 2000 || !object(input.groups)) {
    fail(502, 'companion-invalid-snapshot');
  }
  const capabilities = input.capabilities.map(capability => {
    if (!object(capability) || !identifier(capability.id) || !text(capability.kind, 100)
        || !/^(?:home|light|energy|vehicle|security|environment|weather|climate|media|person|sensor)\.[a-zA-Z_]+$/.test(capability.kind)
        || !text(capability.label) || typeof capability.available !== 'boolean'
        || capability.observedAt !== null && !timestamp(capability.observedAt)
        || capability.unit !== null && !text(capability.unit, 30)
        || !object(capability.attributes) || !Array.isArray(capability.controls)
        || capability.controls.length > ACTIONS.length) fail(502, 'companion-invalid-capability');
    const controls = capability.controls.map(control => {
      if (!object(control) || !ACTIONS.includes(control.action) || !object(control.parameters)) {
        fail(502, 'companion-invalid-control');
      }
      const icon = capability.kind.startsWith('security.') && {
        arm_home: icons.mdiShieldHome, arm_away: icons.mdiShieldLock, arm_night: icons.mdiShieldMoon,
        arm_vacation: icons.mdiShieldAirplane, disarm: icons.mdiShieldOff,
        lock: icons.mdiLock, unlock: icons.mdiLockOpenVariant,
      }[control.action];
      return { action: control.action, parameters: semanticValue(control.parameters), ...(icon ? { iconPath: icon } : {}) };
    });
    const attributes = {};
    for (const [key, value] of Object.entries(capability.attributes)) {
      if (ATTRIBUTE_KEYS.has(key)) attributes[key] = semanticValue(value);
    }
    if (capability.kind.startsWith('security.') && /^mdi:[a-z0-9-]+$/.test(attributes.icon || '')) {
      const key = attributes.icon.replace(/^mdi:/, 'mdi-').replace(/-([a-z0-9])/g, (_, letter) => letter.toUpperCase());
      if (typeof icons[key] === 'string') attributes.iconPath = icons[key];
    }
    if (attributes.cardProfile !== undefined && attributes.cardProfile !== 'vehicle_card_v1'
        || attributes.cardSlot !== undefined && (!CARD_SLOTS.has(attributes.cardSlot)
          || attributes.cardProfile !== 'vehicle_card_v1')
        || attributes.cardProfile !== undefined && !capability.kind.startsWith('vehicle.')) {
      fail(502, 'companion-invalid-card-profile');
    }
    if (attributes.historyEnabled !== undefined && (capability.kind !== 'vehicle.location'
        || typeof attributes.historyEnabled !== 'boolean')) fail(502, 'companion-invalid-history-profile');
    if (attributes.cardSlot === 'climate_entity' && (capability.kind !== 'vehicle.climate' || controls.length)) {
      fail(502, 'companion-invalid-card-profile');
    }
    if (['latitude', 'longitude', 'gps_accuracy'].some(key => Object.hasOwn(attributes, key))
        && capability.kind !== 'vehicle.location') fail(502, 'companion-unexpected-location');
    if (object(capability.state) || Array.isArray(capability.state)) fail(502, 'companion-invalid-state');
    const result = {
      id: capability.id, kind: capability.kind, label: capability.label, available: capability.available,
      observedAt: capability.observedAt, state: semanticValue(capability.state), unit: capability.unit,
      attributes, controls,
    };
    if (capability.area != null) {
      if (!identifier(capability.area.id) || !text(capability.area.label)) fail(502, 'companion-invalid-area');
      result.area = { id: capability.area.id, label: capability.area.label };
    }
    return result;
  });
  const ids = new Set(capabilities.map(item => item.id));
  if (ids.size !== capabilities.length) fail(502, 'companion-duplicate-capability');
  const groups = {};
  for (const group of GROUPS) {
    const values = input.groups[group];
    if (!Array.isArray(values) || values.length > 2000 || values.some(id => !ids.has(id))
        || new Set(values).size !== values.length) fail(502, 'companion-invalid-group');
    groups[group] = [...values];
  }
  projectVehicleReadings(capabilities, groups.vehicles, now);
  return { version: 1, companionVersion: input.companionVersion, generatedAt: input.generatedAt,
    revision: input.revision, capabilities, groups, coverage: semanticValue(input.coverage || {}),
    stale: now - Date.parse(input.generatedAt) > 120000 };
}

function validateAction(input, snapshot, now = Date.now()) {
  if (!object(input) || Object.keys(input).some(key => !['capabilityId', 'action', 'parameters', 'expectedRevision'].includes(key))
      || !identifier(input.capabilityId) || !ACTIONS.includes(input.action) || !object(input.parameters)
      || input.expectedRevision !== snapshot.revision) fail(409, 'home-automation-action-invalid-or-reconfigured');
  const capability = snapshot.capabilities.find(item => item.id === input.capabilityId);
  const group = capability?.kind.startsWith('light.') ? 'lights'
    : capability?.kind.startsWith('security.') ? 'security' : 'vehicles';
  if (!capability || !ACTION_KINDS[input.action].includes(capability.kind)
      || !snapshot.groups[group]?.includes(capability.id)
      || !capability.available || snapshot.stale || !timestamp(capability.observedAt)
      || capability.attributes.stale === true || Date.parse(capability.observedAt) > now + 60000
      || capability.kind.startsWith('vehicle.') && capability.kind !== 'vehicle.command'
        && (capability.state === 'unknown' || capability.state === 'unavailable' || capability.state == null)) {
    fail(403, 'home-automation-capability-unavailable');
  }
  const control = capability.controls.find(item => item.action === input.action);
  if (!control) fail(403, 'home-automation-action-not-exposed');
  if ((['set_value', 'select_option'].includes(input.action) || ACTION_KINDS[input.action].length === 1
      && ACTION_KINDS[input.action][0] === 'vehicle.command' && input.action !== 'press')
      && (capability.attributes.cardProfile !== 'vehicle_card_v1'
        || capability.attributes.cardSlot !== ({ set_value: 'charge_target', select_option: 'charge_mode_select' }[input.action] || 'commands'))) {
    fail(403, 'home-automation-action-not-exposed');
  }
  const params = input.parameters;
  const expected = { set_brightness: 'brightness', set_rgb_color: 'rgb_color', set_color_temperature: 'color_temp_kelvin',
    set_value: 'value', select_option: 'option' }[input.action];
  if (Object.keys(params).length !== (expected ? 1 : 0) || expected && !Object.hasOwn(params, expected)) {
    fail(400, 'home-automation-invalid-parameters');
  }
  const bounded = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
  if (expected === 'brightness' && !bounded(params.brightness, 0, 255)
      || expected === 'rgb_color' && (!Array.isArray(params.rgb_color) || params.rgb_color.length !== 3
        || !params.rgb_color.every(value => bounded(value, 0, 255)))) fail(400, 'home-automation-invalid-parameters');
  if (expected === 'color_temp_kelvin') {
    const range = control.parameters.color_temp_kelvin;
    if (!object(range) || !Number.isInteger(range.min) || !Number.isInteger(range.max)
        || range.min < 1000 || range.max > 40000 || range.min > range.max
        || !bounded(params.color_temp_kelvin, range.min, range.max)) fail(400, 'home-automation-invalid-color-temperature');
  }
  if (expected === 'value') {
    const range = control.parameters.value;
    const value = params.value;
    if (!object(range) || range.type !== 'number' || !Number.isFinite(range.min) || !Number.isFinite(range.max)
        || !Number.isFinite(range.step) || range.step <= 0 || range.min > range.max
        || !Number.isFinite(value) || value < range.min || value > range.max
        || Math.abs((value - range.min) / range.step - Math.round((value - range.min) / range.step)) > 1e-8) {
      fail(400, 'home-automation-invalid-number');
    }
  }
  if (expected === 'option') {
    const descriptor = control.parameters.option;
    if (!object(descriptor) || descriptor.type !== 'string' || !Array.isArray(descriptor.options)
        || !descriptor.options.length || descriptor.options.length > 200
        || !descriptor.options.every(option => text(option, 250)) || typeof params.option !== 'string'
        || !descriptor.options.includes(params.option)) fail(400, 'home-automation-invalid-option');
  }
  return { capabilityId: input.capabilityId, action: input.action, parameters: { ...params }, expectedRevision: snapshot.revision };
}

function createCompanionClient({ fetchImpl = global.fetch }) {
  async function request(config, operation, { method = 'GET', body, pairing = false, image = false } = {}) {
    const origin = companionUrl(config.url);
    let response;
    try {
      response = await fetchImpl(origin + '/api/athena_companion/v1/' + operation, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Accept: image ? 'image/png, image/jpeg, image/webp, image/gif' : 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(!pairing ? { Authorization: 'Bearer ' + config.token } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { fail(503, 'companion-unreachable'); }
    if (!response.ok) {
      fail([401, 403, 409, 429, ...(image ? [400, 404, 413, 415] : [])].includes(response.status) ? response.status : 503,
        { 401: 'companion-pairing-revoked', 403: 'companion-capability-denied', 409: 'companion-exposure-changed',
          429: 'companion-rate-limited' }[response.status] || (image ? 'companion-image-unavailable' : 'companion-request-failed'));
    }
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (image ? !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)
      : type !== 'application/json') fail(502, 'companion-invalid-content-type');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > (image ? 5 : 2) * 1024 * 1024) fail(502, 'companion-response-too-large');
      chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    if (image) {
      const signature = {
        'image/png': () => buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
          && buffer.toString('ascii', 12, 16) === 'IHDR',
        'image/jpeg': () => buffer.length >= 4 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255,
        'image/gif': () => buffer.length >= 13 && /^GIF8[79]a$/.test(buffer.toString('ascii', 0, 6)),
        'image/webp': () => buffer.length >= 20 && buffer.toString('ascii', 0, 4) === 'RIFF'
          && buffer.toString('ascii', 8, 12) === 'WEBP' && buffer.readUInt32LE(4) + 8 === buffer.length,
      };
      if (!signature[type]()) fail(502, 'companion-invalid-image');
      return { buffer, type };
    }
    try { return JSON.parse(buffer.toString('utf8')); } catch { fail(502, 'companion-invalid-json'); }
  }
  return { request };
}

module.exports = { GROUPS, ACTIONS, identifier, projectSnapshot, validateAction, createCompanionClient };
