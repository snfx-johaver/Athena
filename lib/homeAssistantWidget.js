'use strict';

const icons = require('@mdi/js');
const { normalizeHttpUrl } = require('./widgetCatalog');

const ENTITY_UNITS = {
  'sensor.sabnzbd_speed': ['B/s', 'kB/s', 'MB/s', 'GB/s', 'KiB/s', 'MiB/s', 'GiB/s', 'bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s'],
  'sensor.p1_meter_5c2faf1124ce_active_power': ['mW', 'W', 'kW', 'MW', 'GW'],
};

const BADGES = [
  { entity: 'input_boolean.mode_home', name: 'Areas', icon: 'mdi:home', color: 'blue', path: '/dashboard-areas', fields: ['last_changed'] },
  { entity: 'input_boolean.mode_away', path: '/dashboard-areas', fields: ['last_changed'], not: 'off' },
  { entity: 'light.all_lights', name: 'Lights', icon: 'mdi:lightbulb-group', color: 'amber', path: '/dashboard-lights' },
  { entity: 'climate.all_thermostats', name: 'Climate', icon: 'mdi:home-thermometer', color: 'red', path: '/dashboard-climate' },
  { entity: 'alarm_control_panel.alarm', name: 'Security', fallbackIcon: 'mdi:shield-home', color: 'blue', path: '/dashboard-security' },
  { entity: 'media_player.living_room_lounge_sonos', name: 'Media', icon: 'mdi:speaker', path: '/dashboard-media' },
  { entity: 'sensor.count_person_home', name: 'People', icon: 'mdi:human-male-female-child', color: 'pink', path: '/dashboard-people' },
  { entity: 'sensor.p1_meter_5c2faf1124ce_active_power', name: 'Energy', icon: 'mdi:transmission-tower', color: 'yellow', path: '/energy' },
  { entity: 'weather.buienradar', name: 'Weather', fallbackIcon: 'mdi:weather-partly-cloudy', path: '/dashboard-weather', fields: ['temperature', 'state'] },
  { entity: 'sensor.sabnzbd_speed', name: 'Downloads', icon: 'mdi:cloud-download', path: '/dashboard-downloads' },
  { entity: 'binary_sensor.hcn_nas_security_status', name: 'Admin', icon: 'mdi:application-cog-outline', color: 'deep-purple', path: '/dashboard-unraid/unraid', user: '8f872845b35441298f52e6ae0645e57e' },
  { entity: 'group.all_updates', name: 'New Updates', fallbackIcon: 'mdi:update', path: '/dashboard-unraid/unraid', is: 'on', fields: [] },
  { entity: 'binary_sensor.all_doors', icon: 'mdi:door', path: '/dashboard-security', not: 'off', fields: ['state', 'last_updated'] },
  { entity: 'binary_sensor.all_windows', icon: 'mdi:window-open', path: '/dashboard-security', not: 'off', fields: ['state', 'last_changed'] },
  { entity: 'lock.hn_etronq6_door_lock', name: 'Car', fallbackIcon: 'mdi:car-door-lock', path: '/dashboard-people/cars', not: 'locked' },
  { entity: 'binary_sensor.all_smoke_sensors', name: 'Fire Alert', icon: 'mdi:fire-alert', color: 'red', path: '/dashboard-security', not: 'off' },
  { entity: 'binary_sensor.all_water_sensors', name: 'Water alert', icon: 'mdi:water-alert', color: 'blue', path: '/dashboard-security', not: 'off', fields: ['state', 'last_changed'] },
  { entity: 'sensor.birthday_today', fallbackIcon: 'mdi:cake-variant', path: '/dashboard-people', not: 'No Birthdays Today', hideName: true },
  { entity: 'sensor.birthday_tomorrow', fallbackIcon: 'mdi:cake-variant', path: '/dashboard-people', conditionEntity: 'sensor.birthday_today', not: 'No Birthdays Today', hideName: true },
  { entity: 'binary_sensor.aurora_visibility_visibility_alert', name: 'Aurora', icon: 'mdi:aurora', color: 'primary', path: '/dashboard-weather', is: 'on' },
];

function stateOf(states, id) {
  const entity = states.get(id);
  return entity && typeof entity.state === 'string' ? entity.state : 'unavailable';
}

function known(state) {
  return typeof state === 'string' && !['unknown', 'unavailable', ''].includes(state);
}

function numericState(states, id) {
  const state = stateOf(states, id);
  return known(state) && state.trim() !== '' && Number.isFinite(Number(state)) ? Number(state) : null;
}

function iconPath(name) {
  const key = String(name || '').replace(/^mdi:/, 'mdi-').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  return icons[key] || icons.mdiHelpCircleOutline;
}

function displayState(entity) {
  if (!entity || !known(entity.state)) return 'Unavailable';
  const state = entity.state;
  if (entity.entity_id.startsWith('light.')) return ['on', 'off'].includes(state) ? state : 'Unavailable';
  const attributes = entity.attributes || {};
  const deviceClass = attributes.device_class;
  if (entity.entity_id.startsWith('binary_sensor.') && ['on', 'off'].includes(state)) {
    const active = state === 'on';
    if (['door', 'window', 'opening'].includes(deviceClass)) return active ? 'Open' : 'Closed';
    if (['smoke', 'moisture', 'safety', 'problem'].includes(deviceClass)) return active ? 'Detected' : 'Clear';
  }
  return attributes.unit_of_measurement ? `${state} ${attributes.unit_of_measurement}` : state.replace(/_/g, ' ');
}

function defaultIcon(entity) {
  if (!entity) return 'mdi:help-circle-outline';
  if (entity.entity_id.startsWith('input_boolean.')) return entity.state === 'off' ? 'mdi:toggle-switch-off' : 'mdi:toggle-switch';
  if (entity.entity_id.startsWith('lock.')) return entity.state === 'locked' ? 'mdi:lock' : 'mdi:lock-open';
  if (entity.entity_id.startsWith('weather.')) return {
    'clear-night': 'mdi:weather-night', cloudy: 'mdi:weather-cloudy', exceptional: 'mdi:alert-circle-outline',
    fog: 'mdi:weather-fog', hail: 'mdi:weather-hail', lightning: 'mdi:weather-lightning',
    'lightning-rainy': 'mdi:weather-lightning-rainy', partlycloudy: 'mdi:weather-partly-cloudy',
    pouring: 'mdi:weather-pouring', rainy: 'mdi:weather-rainy', snowy: 'mdi:weather-snowy',
    'snowy-rainy': 'mdi:weather-snowy-rainy', sunny: 'mdi:weather-sunny',
    windy: 'mdi:weather-windy', 'windy-variant': 'mdi:weather-windy-variant',
  }[entity.state];
  return null;
}

function buildHomeSnapshot(states, { url, connected, checkedAt, reason }) {
  const homeUrl = normalizeHttpUrl(url) || null;
  if (!connected) return {
    status: 'Unavailable', connected: false, checkedAt: null, badges: [], alertSignals: [],
    summary: reason || 'Home Assistant readings are unavailable.', url: homeUrl,
    security: null, windowsOpen: null,
  };
  const badges = BADGES.filter(spec => {
    if (spec.user) return false;
    const state = stateOf(states, spec.conditionEntity || spec.entity);
    return (!Object.hasOwn(spec, 'not') || state !== spec.not) && (!Object.hasOwn(spec, 'is') || state === spec.is);
  }).map(spec => {
    const entity = states.get(spec.entity);
    const attributes = entity && entity.attributes || {};
    const fields = spec.fields || ['state'];
    const values = fields.map(field => {
        if (field === 'last_changed' || field === 'last_updated') {
          const time = entity && entity[field];
          return entity && known(entity.state) && Number.isFinite(Date.parse(time)) ? { time } : { text: 'Unavailable' };
        }
        if (field === 'temperature') {
          const temperature = attributes.temperature;
          return { text: entity && known(entity.state) && typeof temperature === 'number' && Number.isFinite(temperature)
            && ['°C', '°F', 'K'].includes(attributes.temperature_unit)
            ? `${temperature}${attributes.temperature_unit}` : 'Unavailable' };
        }
        if (ENTITY_UNITS[spec.entity]
            && (numericState(states, spec.entity) === null || !ENTITY_UNITS[spec.entity].includes(attributes.unit_of_measurement))) {
          return { text: 'Unavailable' };
        }
        return { text: displayState(entity) };
      });
    const icon = spec.icon || attributes.icon || defaultIcon(entity) || spec.fallbackIcon;
    return {
      id: spec.entity,
      name: spec.hideName ? '' : spec.name || attributes.friendly_name || spec.entity,
      accessibleName: spec.name || attributes.friendly_name || spec.entity,
      icon: iconPath(icon),
      color: spec.color || 'primary',
      values,
      unavailable: !entity || !known(entity.state) || values.some(value => value.text === 'Unavailable'),
      reason: null,
      href: homeUrl ? new URL(spec.path, homeUrl).href : null,
    };
  });
  const parts = [];
  const temperature = numericState(states, 'sensor.living_room_temperature');
  const temperatureUnit = states.get('sensor.living_room_temperature')?.attributes?.unit_of_measurement;
  parts.push(temperature === null || !['°C', '°F', 'K'].includes(temperatureUnit)
    ? 'The living room temperature is unavailable.'
    : `The living room is 🌡️${stateOf(states, 'sensor.living_room_temperature')}${temperatureUnit}.`);
  const shopping = numericState(states, 'todo.joristodo_haverkort_boodschappen');
  if (shopping !== null && shopping > 0) parts.push(`You have ${stateOf(states, 'todo.joristodo_haverkort_boodschappen')} items on your 🛒 shopping list.`);
  if (shopping === null) parts.push('Shopping list is unavailable.');
  for (const [day, prefix] of [['today', 'and trash today is '], ['tomorrow', 'and ♻️ trash tomorrow is ']]) {
    const trash = stateOf(states, `sensor.afvalinfo_home_trash_type_${day}`);
    if (known(trash) && trash !== 'geen') parts.push(prefix + trash + '.');
    if (!known(trash)) parts.push(`Trash ${day} is unavailable.`);
  }
  return {
    status: 'Connected', connected: true, checkedAt, badges,
    alertSignals: ['binary_sensor.all_smoke_sensors', 'binary_sensor.all_water_sensors',
      'binary_sensor.all_doors', 'binary_sensor.all_windows'].map(id => {
      const spec = BADGES.find(entry => entry.entity === id);
      const entity = states.get(id);
      return {
        id, label: spec.name || entity?.attributes?.friendly_name || id,
        state: ['on', 'off'].includes(entity?.state) ? entity.state : null,
        checkedAt,
        href: homeUrl ? new URL(spec.path, homeUrl).href : null,
      };
    }),
    summary: parts.join(' '), url: homeUrl,
    security: known(stateOf(states, 'alarm_control_panel.alarm')) ? displayState(states.get('alarm_control_panel.alarm')) : null,
    windowsOpen: null,
  };
}

const inFlight = new Map();

async function loadHomeAssistantSnapshot({ servers, listTools, callTool, homeUrl, mcpToken, onError }) {
  const key = JSON.stringify(servers);
  async function read() {
    const states = new Map();
    const mcpOptions = { timeoutMs: 4000, bearerToken: mcpToken || '' };
    const catalog = await listTools(servers, mcpOptions);
    const stateRoute = catalog.ok && catalog.routes.ha_get_state;
    const legacyRoute = catalog.ok && catalog.routes.homeassistant__get_entity;
    if (!stateRoute && !legacyRoute) {
      return { states, connected: false, reason: 'Home Assistant state tool is unavailable.' };
    }
    const ids = BADGES.filter(spec => !spec.user).map(spec => spec.entity).concat([
      'sensor.living_room_temperature', 'todo.joristodo_haverkort_boodschappen',
      'sensor.afvalinfo_home_trash_type_today', 'sensor.afvalinfo_home_trash_type_tomorrow',
    ]);
    const failed = new Set();
    async function invoke(name, args) {
      const route = catalog.routes[name];
      if (!route) return null;
      const response = await callTool(route, name, args, mcpOptions);
      if (!response.ok) return null;
      try { return JSON.parse(response.text); }
      catch { return null; }
    }
    if (stateRoute) {
      const response = await invoke('ha_get_state', {
        entity_id: ids,
        fields: ['entity_id', 'state', 'attributes', 'last_changed', 'last_updated'],
      });
      const readings = response && response.data && response.data.states;
      for (const id of ids) {
        const entity = readings && readings[id];
        if (entity && entity.entity_id === id && typeof entity.state === 'string') states.set(id, entity);
        else failed.add(id);
      }
    } else {
      let cursor = 0;
      await Promise.all(Array.from({ length: 6 }, async () => {
        while (cursor < ids.length) {
          const id = ids[cursor++];
          const entity = await invoke('homeassistant__get_entity', { entity_id: id, detailed: true });
          if (entity && entity.entity_id === id && typeof entity.state === 'string') states.set(id, entity);
          else failed.add(id);
        }
      }));
    }
    if (failed.size) onError('Home Assistant widget readings unavailable: ' + [...failed].join(', '));
    return {
      states, connected: states.size > 0, checkedAt: new Date().toISOString(),
      reason: states.size ? null : 'Home Assistant entity readings are unavailable.',
    };
  }
  let pending = inFlight.get(key);
  if (!pending) {
    pending = read();
    inFlight.set(key, pending);
    const clear = () => { if (inFlight.get(key) === pending) inFlight.delete(key); };
    pending.then(clear, clear);
  }
  const result = await pending;
  return buildHomeSnapshot(result.states, { ...result, url: homeUrl });
}

module.exports = { BADGES, buildHomeSnapshot, loadHomeAssistantSnapshot };
