'use strict';

const icons = require('@mdi/js');
const { normalizeHttpUrl } = require('./widgetCatalog');
const { validateHomeAssistantWidgetConfig, configuredEntityIds } = require('./homeAssistantWidgetConfig');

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

function buildHomeSnapshot(states, { url, connected, checkedAt, reason, mapping = {} }) {
  const config = validateHomeAssistantWidgetConfig(mapping);
  const homeUrl = normalizeHttpUrl(url) || null;
  if (!connected) return {
    status: 'Unavailable', connected: false, checkedAt: null, badges: [], alertSignals: [],
    summary: reason || 'Home Assistant readings are unavailable.', url: homeUrl,
    security: null, windowsOpen: null, measurements: [],
  };
  const badges = config.badges.filter(spec => {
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
        if (spec.units
            && (numericState(states, spec.entity) === null || !spec.units.includes(attributes.unit_of_measurement))) {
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
      href: homeUrl && spec.path ? new URL(spec.path, homeUrl).href : null,
    };
  });
  const parts = [];
  const temperature = numericState(states, config.temperatureEntity);
  const temperatureUnit = states.get(config.temperatureEntity)?.attributes?.unit_of_measurement;
  const energy = numericState(states, config.energyEntity);
  const energyUnit = states.get(config.energyEntity)?.attributes?.unit_of_measurement;
  parts.push(temperature === null || !['°C', '°F', 'K'].includes(temperatureUnit)
    ? config.temperatureEntity ? 'Room temperature is unavailable.' : 'Room temperature is not configured.'
    : `Room temperature is 🌡️${stateOf(states, config.temperatureEntity)}${temperatureUnit}.`);
  const shopping = numericState(states, config.shoppingListEntity);
  if (shopping !== null && shopping > 0) parts.push(`You have ${stateOf(states, config.shoppingListEntity)} items on your 🛒 shopping list.`);
  if (shopping === null) parts.push(config.shoppingListEntity ? 'Shopping list is unavailable.' : 'Shopping list is not configured.');
  for (const [day, prefix] of [['today', 'and trash today is '], ['tomorrow', 'and ♻️ trash tomorrow is ']]) {
    const entityId = config[day === 'today' ? 'trashTodayEntity' : 'trashTomorrowEntity'];
    if (!entityId) continue;
    const trash = stateOf(states, entityId);
    if (known(trash) && trash !== 'geen') parts.push(prefix + trash + '.');
    if (!known(trash)) parts.push(`Trash ${day} is unavailable.`);
  }
  return {
    status: 'Connected', connected: true, checkedAt, badges,
    alertSignals: config.badges.filter(spec => spec.alert).map(spec => {
      const id = spec.entity;
      const entity = states.get(id);
      return {
        id, label: spec.name || entity?.attributes?.friendly_name || id,
        state: ['on', 'off'].includes(entity?.state) ? entity.state : null,
        checkedAt,
        href: homeUrl && spec.path ? new URL(spec.path, homeUrl).href : null,
      };
    }),
    summary: parts.join(' '), url: homeUrl,
    measurements: [...(temperature !== null && ['°C', '°F', 'K'].includes(temperatureUnit) ? [{
      id: 'configured-room-temperature', label: 'Configured room temperature',
      value: temperature, unit: temperatureUnit, observed_at: checkedAt,
      source_updated_at: states.get(config.temperatureEntity)?.last_updated || null,
    }] : []), ...(energy !== null && ['W', 'kW', 'Wh', 'kWh'].includes(energyUnit) ? [{
      id: 'configured-energy', label: 'Configured home energy', value: energy, unit: energyUnit,
      observed_at: checkedAt, source_updated_at: states.get(config.energyEntity)?.last_updated || null,
    }] : [])],
    security: known(stateOf(states, config.securityEntity)) ? displayState(states.get(config.securityEntity)) : null,
    securityObservedAt: states.get(config.securityEntity)?.last_updated || null,
    windowsOpen: null,
  };
}

const inFlight = new Map();

async function loadHomeAssistantReadings({ servers, listTools, callTool, mcpToken, onError, mapping = {} }) {
  const config = validateHomeAssistantWidgetConfig(mapping);
  const ids = configuredEntityIds(config);
  if (!ids.length) return { states: new Map(), connected: false, reason: 'Home Assistant entity mapping is not configured.' };
  const key = JSON.stringify([servers, mcpToken, config]);
  async function read() {
    const states = new Map();
    const mcpOptions = { timeoutMs: 4000, bearerToken: mcpToken || '' };
    const catalog = await listTools(servers, mcpOptions);
    const templateRoute = catalog.ok && catalog.routes.homeassistant__render_template;
    const stateRoute = catalog.ok && catalog.routes.ha_get_state;
    const legacyRoute = catalog.ok && catalog.routes.homeassistant__get_entity;
    if (!templateRoute && !stateRoute && !legacyRoute) {
      onError('Home Assistant state tool is unavailable on the configured connector.');
      return { states, connected: false, reason: 'Home Assistant state tool is unavailable.' };
    }
    const failed = new Set();
    async function invoke(name, args) {
      const route = catalog.routes[name];
      if (!route) return null;
      const response = await callTool(route, name, args, mcpOptions);
      if (!response.ok) return null;
      try { return JSON.parse(response.text); }
      catch { return null; }
    }
    if (templateRoute) {
      // Fixed read-only projection through HA's first-party MCP tool. Never
      // accept a caller template or enumerate unmapped entities.
      const template = `{% set ns = namespace(readings=[]) %}{% for id in entity_ids %}
{% set entity = states[id] %}{% if entity is not none %}
{% set ns.readings = ns.readings + [{
  "entity_id": id, "state": entity.state,
  "last_updated": entity.last_updated.isoformat(), "last_changed": entity.last_changed.isoformat(),
  "last_reported": (entity.last_reported if entity.last_reported is defined and entity.last_reported is not none else entity.last_updated).isoformat(),
  "attributes": {
    "unit_of_measurement": entity.attributes.get("unit_of_measurement"),
    "friendly_name": entity.attributes.get("friendly_name"),
    "temperature": entity.attributes.get("temperature"),
    "current_temperature": entity.attributes.get("current_temperature"),
    "temperature_unit": entity.attributes.get("temperature_unit"),
    "device_class": entity.attributes.get("device_class"), "icon": entity.attributes.get("icon"),
    "installed_version": entity.attributes.get("installed_version"),
    "latest_version": entity.attributes.get("latest_version"),
    "in_progress": entity.attributes.get("in_progress")
  }
}] %}{% endif %}{% endfor %}{{ ns.readings | to_json }}`;
      for (let offset = 0; offset < ids.length; offset += 10) {
        const selected = ids.slice(offset, offset + 10);
        const response = await invoke('homeassistant__render_template', { template, variables: { entity_ids: selected } });
        let readings = null;
        if (typeof response?.result === 'string') {
          try { readings = JSON.parse(response.result); }
          catch { onError('Home Assistant first-party state projection returned invalid JSON.'); }
        }
        if (!Array.isArray(readings) || readings.length > selected.length) {
          selected.forEach(id => failed.add(id));
          continue;
        }
        for (const id of selected) {
          const matches = readings.filter(entity => entity?.entity_id === id);
          if (matches.length === 1 && typeof matches[0].state === 'string') states.set(id, matches[0]);
          else failed.add(id);
        }
      }
    } else if (stateRoute) {
      const response = await invoke('ha_get_state', {
        entity_id: ids,
        fields: ['entity_id', 'state', 'attributes', 'last_changed', 'last_updated', 'last_reported'],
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
  return pending;
}

async function loadHomeAssistantSnapshot(options) {
  const result = await loadHomeAssistantReadings(options);
  return buildHomeSnapshot(result.states, { ...result, url: options.homeUrl, mapping: options.mapping });
}

async function loadHomeAssistantStates(options, entityIds) {
  const mapping = { badges: [...new Set(entityIds)].map(entity => ({ entity })) };
  const result = await loadHomeAssistantReadings({ ...options, mapping });
  if (!result.connected && entityIds.length) throw new Error(result.reason || 'Mapped Home Assistant entity readings are unavailable.');
  return result.states;
}

module.exports = { buildHomeSnapshot, loadHomeAssistantSnapshot, loadHomeAssistantStates };
