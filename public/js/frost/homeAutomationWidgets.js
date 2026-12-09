/* Portable numeric, light-color and energy-balance logic adapted from Mushroom
 * Addition v0.12.1. Compact vehicle layout adapts vehicle-status-card v1.26.1.
 * See docs/third-party/ for the MIT notices. */
(function (scope) {
  'use strict';

  const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const text = value => typeof value === 'string' ? value.trim().slice(0, 300) : '';
  const sections = {
    lights: [['controls', 'Controls'], ['members', 'Members'], ['scenes', 'Scenes']],
    energy: [['flow', 'Live energy flow'], ['readings', 'Readings']],
    car: [['indicators', 'Indicators'], ['range_info', 'Vehicle range'], ['images', 'Images'],
      ['mini_map', 'Map'], ['buttons', 'Buttons']],
  };
  const aliases = { audi: 'car', vehicles: 'car', vehicle: 'car' };
  const kindOf = kind => aliases[kind] || kind;
  const defaults = {
    lights: { showBrightness: true, useLightColor: true, showMembers: true, showScenes: true,
      membersExpanded: false, membersPerRow: 4, showColorControl: false, showColorTempControl: false,
      collapsibleControls: false, fullCollapseControls: false, lightIds: [], memberItems: [], discoverScenes: true,
      sceneLayout: 'coverflow' },
    energy: { maxAgeMinutes: 15, maxContentWidth: 1200, flowThreshold: 0, animate: true,
      showValues: true, powerUnit: 'auto' },
    car: { preset: 'compact', vehicleId: '', indicatorItems: [], rangeItems: [], images: [], buttons: [],
      showHeader: true, mapHeight: 180, mapZoom: 14, enablePopup: true, showHomeDistance: true,
      imageFit: 'contain', imageHeight: 180, rangeLayout: 'row', buttonColumns: 3,
      showMapAddress: true, trackerId: '', disableMapInteraction: false, stopChargingConfirmation: 'Stop charging?' },
  };
  const field = (key, label, type, panel, extra = {}) => ({ key, label, type, panel, ...extra });
  const fields = {
    lights: [
      ...[['showBrightness', 'Brightness'], ['useLightColor', 'Use light color'],
        ['showColorControl', 'RGB color'], ['showColorTempControl', 'Color temperature'],
        ['collapsibleControls', 'Collapse controls while off'], ['fullCollapseControls', 'Collapse all content while off']]
        .map(([key, label]) => field(key, label, 'checkbox', 'Controls')),
      ...[['showMembers', 'Show members'], ['membersExpanded', 'Expand members initially']]
        .map(([key, label]) => field(key, label, 'checkbox', 'Members')),
      field('membersPerRow', 'Members per row', 'number', 'Members', { min: 1, max: 12, step: 1 }),
      field('showScenes', 'Show scenes', 'checkbox', 'Scenes'),
      field('sceneLayout', 'Scene layout', 'select', 'Scenes', {
        options: ['coverflow', 'buttons'].map(value => ({ value, label: value === 'coverflow' ? 'Coverflow' : 'Buttons' })),
      }),
    ],
    energy: [
      field('maxAgeMinutes', 'Maximum reading age (minutes)', 'number', 'Freshness', { min: 1, max: 10080, step: 1 }),
      field('maxContentWidth', 'Maximum content width (0 = unlimited)', 'number', 'Flow', { min: 0, max: 2400, step: 1 }),
      field('flowThreshold', 'Animation threshold (kW)', 'number', 'Flow', { min: 0, max: 100000, step: .01 }),
      field('animate', 'Animate measured flows', 'checkbox', 'Flow'),
      field('showValues', 'Show power values', 'checkbox', 'Flow'),
      field('powerUnit', 'Power units', 'select', 'Flow', { options: ['auto', 'W', 'kW'].map(value => ({ value, label: value })) }),
    ],
    car: [
      field('preset', 'Preset', 'select', 'Layout', { options: ['compact', 'advanced'].map(value => ({ value, label: value })) }),
      field('showHeader', 'Show vehicle name', 'checkbox', 'Layout'),
      field('mapHeight', 'Map height', 'number', 'Map', { min: 120, max: 800, step: 1 }),
      field('mapZoom', 'Map zoom', 'number', 'Map', { min: 1, max: 20, step: 1 }),
      field('enablePopup', 'Location details', 'checkbox', 'Map'),
      field('showHomeDistance', 'Home-relative location', 'checkbox', 'Map'),
      field('imageHeight', 'Image height', 'number', 'Images', { min: 80, max: 800, step: 1 }),
      field('imageFit', 'Image fit', 'select', 'Images', { options: ['contain', 'cover'].map(value => ({ value, label: value })) }),
      field('rangeLayout', 'Range arrangement', 'select', 'Vehicle range', { options: ['column', 'row'].map(value => ({ value, label: value })) }),
      field('buttonColumns', 'Button columns', 'number', 'Buttons', { min: 1, max: 6, step: 1 }),
      field('showMapAddress', 'Show location name', 'checkbox', 'Map'),
      field('disableMapInteraction', 'Disable map interaction', 'checkbox', 'Map'),
      field('stopChargingConfirmation', 'Stop charging confirmation', 'text', 'Buttons'),
    ],
  };

  // These three helpers preserve the reference's numeric and color semantics.
  function numeric(value) {
    if (finite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value.replace(',', '.'));
      if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
  }
  function mushroomLightRgb(value) {
    if (!Array.isArray(value) || value.length !== 3
        || !value.every(channel => finite(channel) && channel >= 0 && channel <= 255)) return undefined;
    const maximum = Math.max(...value), minimum = Math.min(...value);
    const saturation = maximum ? (maximum - minimum) / maximum : 0;
    if (saturation < .1) return maximum ? value.map(channel => channel * 225 / maximum) : [225, 225, 225];
    if (saturation >= .4) return [...value];
    return value.map(channel => maximum - (maximum - channel) * .4 / saturation);
  }
  function sectionsFor(kind) {
    return (sections[kindOf(kind)] || []).map(([id, label]) => ({ id, label }));
  }
  function fieldsFor(kind, snapshot) {
    kind = kindOf(kind);
    const result = (fields[kind] || []).map(item => ({ ...item }));
    if (!snapshot) return result;
    const capabilities = selectCapabilities(snapshot, kind === 'car' ? 'vehicles' : kind);
    const options = list => list.map(item => ({ value: item.id, label: item.label || item.id }));
    const itemField = (key, label, list, panel, itemFields = []) =>
      field(key, label, 'items', panel, { options: options(list), itemFields });
    const presentation = field('presentation', 'Presentation', 'select', '', {
      options: ['state', 'badge', 'bar'].map(value => ({ value, label: value })),
    });
    if (kind === 'lights') {
      result.push(itemField('memberItems', 'Member labels, order and visibility',
        capabilities.filter(item => role(item).startsWith('light.') && role(item) !== 'light.scene'), 'Members'));
      result.push(field('discoverScenes', 'Discover associated scenes', 'checkbox', 'Scenes'));
      result.push(itemField('sceneItems', 'Explicit scenes (replaces discovery)',
        capabilities.filter(item => role(item) === 'light.scene' || supported(item, 'activate_scene')), 'Scenes'));
      result.push(itemField('lightItems', 'Light selection, labels and order',
        capabilities.filter(item => ['light.area', 'light.group', 'light.member'].includes(role(item))), 'Controls'));
    }
    if (kind === 'car') {
      const vehicles = vehicleModels(snapshot);
      result.push(field('vehicleId', 'Vehicle', 'select', 'Layout', { options: [{ value: '', label: 'All vehicles' },
        ...vehicles.map(item => ({ value: item.id, label: item.label }))] }));
      const indicators = capabilities.filter(item => role(item).startsWith('vehicle.') && !['vehicle.location', 'vehicle.image'].includes(role(item)));
      const indicatorFields = [field('icon', 'Icon', 'select', '', {
        options: ['', 'car', 'lock', 'battery', 'range', 'charging', 'climate', 'openings']
          .map(value => ({ value, label: value || 'Source icon' })),
      }), presentation,
        field('showName', 'Show label', 'checkbox', ''), field('showState', 'Show state', 'checkbox', ''),
        field('showIcon', 'Show icon', 'checkbox', '')];
      result.push(itemField('indicatorItems', 'Indicators: order and visibility', indicators, 'Indicators', indicatorFields));
      result.push(itemField('rangeItems', 'Vehicle range sources', indicators, 'Vehicle range',
        [presentation, field('maxValue', 'Gauge maximum', 'number', '', { min: 1, max: 1000000, step: 1 }),
          field('targetValue', 'Charge target', 'number', '', { min: 0, max: 100, step: 1 })]));
      result.push(field('trackerId', 'Tracker source', 'select', 'Map',
        { options: [{ value: '', label: 'Exposed vehicle tracker' }, ...options(capabilities.filter(item => role(item) === 'vehicle.location'))] }));
      result.push({ ...itemField('images', 'Images: order and visual states', [], 'Images',
        [field('url', 'Athena image path (optional override)', 'text', ''), field('stateCapabilityId', 'Visible when capability matches', 'select', '',
          { options: [{ value: '', label: 'Always' }, ...options(indicators)] }), field('stateValue', 'Matching state', 'text', '')]), allowCustom: true });
      result.push({ ...itemField('buttons', 'Buttons: details and bounded actions', capabilities, 'Buttons',
        [field('capabilityId', 'Capability', 'select', '', { options: [{ value: '', label: 'Selected source' }, ...options(capabilities)] }),
        field('action', 'Exposed action (empty = details)', 'select', '', { options: [{ value: '', label: 'Information view' },
          ...[...new Set(capabilities.flatMap(item => (item.controls || []).map(control => control.action)))]
            .map(value => ({ value, label: value.replace(/_/g, ' ') }))] }),
        field('url', 'Athena status page path (optional)', 'text', '')]), allowCustom: true });
    }
    return result;
  }
  function items(value, name) {
    if (!Array.isArray(value) || value.length > 200) throw new Error(`${name} must be a bounded list.`);
    const seen = new Set();
    return value.map(item => {
      if (!record(item) || !text(item.id) || seen.has(item.id)
          || item.visible !== undefined && typeof item.visible !== 'boolean'
          || item.label !== undefined && typeof item.label !== 'string') throw new Error(`Invalid ${name} item.`);
      seen.add(item.id);
      return { ...item, id: text(item.id), ...(item.label !== undefined ? { label: text(item.label) } : {}) };
    });
  }
  function normalizeConfig(kind, value = {}) {
    kind = kindOf(kind);
    if (!defaults[kind] || !record(value)) throw new Error('Invalid Home Automation widget configuration.');
    const result = { ...defaults[kind], ...value };
    if (kind === 'lights' && !['coverflow', 'buttons'].includes(result.sceneLayout)) throw new Error('Invalid scene layout.');
    if (kind === 'lights' && value.discoverScenes === undefined) result.discoverScenes = value.sceneItems === undefined;
    for (const [key, fallback] of Object.entries(defaults[kind])) {
      if (typeof fallback === 'boolean' && typeof result[key] !== 'boolean') throw new Error(`${key} must be a boolean.`);
    }
    for (const definition of fieldsFor(kind)) {
      const current = result[definition.key];
      if (definition.type === 'number' && definition.key !== 'membersPerRow'
          && (!finite(current) || current < definition.min || current > definition.max)) {
        throw new Error(`${definition.label} is outside its supported range.`);
      }
      if (definition.type === 'select' && !definition.options.some(option => option.value === current)) {
        throw new Error(`Invalid ${definition.label}.`);
      }
    }
    if (kind === 'lights') {
      // The reference floors and clamps this display setting, including 0/NaN => 4.
      result.membersPerRow = Math.max(1, Math.min(12, Math.floor(Number(value.membersPerRow) || 4)));
      if (!Array.isArray(result.lightIds) || result.lightIds.some(id => typeof id !== 'string')) throw new Error('Invalid light selection.');
      result.memberItems = items(result.memberItems, 'memberItems');
      result.lightItems = items(result.lightItems || [], 'lightItems');
      if (result.sceneItems !== undefined) result.sceneItems = items(result.sceneItems, 'sceneItems');
      if (result.discoverScenes !== undefined && typeof result.discoverScenes !== 'boolean') throw new Error('discoverScenes must be a boolean.');
    }
    if (kind === 'energy' && result.maxContentWidth > 0 && result.maxContentWidth < 400) {
      throw new Error('Maximum content width must be 0 or between 400 and 2400.');
    }
    if (kind === 'car') {
      for (const key of ['indicatorItems', 'rangeItems', 'images', 'buttons']) result[key] = items(result[key], key);
      if (typeof result.vehicleId !== 'string') throw new Error('Invalid vehicle selection.');
      if (typeof result.stopChargingConfirmation !== 'string' || !result.stopChargingConfirmation.trim()
          || result.stopChargingConfirmation.length > 200) throw new Error('Invalid stop charging confirmation.');
      if (!Number.isInteger(result.mapZoom)) throw new Error('Map zoom must be an integer.');
      for (const item of [...result.indicatorItems, ...result.rangeItems]) {
        if (item.presentation !== undefined && !['state', 'badge', 'bar'].includes(item.presentation)) throw new Error('Invalid indicator presentation.');
        for (const key of ['showName', 'showState', 'showIcon']) if (item[key] !== undefined && typeof item[key] !== 'boolean') throw new Error(`Invalid ${key}.`);
        if (item.maxValue !== undefined && (!finite(item.maxValue) || item.maxValue <= 0)) throw new Error('Gauge maximum must be positive.');
        if (item.targetValue !== undefined && (!finite(item.targetValue) || item.targetValue < 0 || item.targetValue > 100)) throw new Error('Invalid charge target.');
      }
      for (const image of result.images) if (image.url !== undefined && !localUrl(image.url)) throw new Error('Images require authenticated same-origin URLs.');
    }
    if (result.sections !== undefined) {
      result.sections = items(result.sections, 'sections');
      if (result.sections.some(item => !sectionsFor(kind).some(section => section.id === item.id))) throw new Error('Unknown widget section.');
    }
    return result;
  }
  function localUrl(value) {
    return typeof value === 'string' && /^\/(?![\\/])[^\\\u0000-\u0020]*$/.test(value);
  }
  function selectCapabilities(data, group) {
    const capabilities = Array.isArray(data?.capabilities) ? data.capabilities : [];
    const ids = data?.groups?.[group];
    const selected = Array.isArray(ids) ? capabilities.filter(capability => ids.includes(capability.id)) : capabilities;
    return data?.stale === true ? selected.map(capability => ({ ...capability, attributes: { ...capability.attributes, stale: true } })) : selected;
  }
  function role(capability) {
    if (typeof capability?.kind !== 'string') return '';
    const aliases = { 'energy.solarToEv': 'energy.solar_to_ev', 'energy.batteryToEv': 'energy.battery_to_ev',
      'vehicle.opening': 'vehicle.openings' };
    return aliases[capability.kind] || capability.kind;
  }
  function health(capability, now = Date.now(), age = 15) {
    if (!capability) return 'Source missing';
    if (capability.available === false || capability.state === 'unavailable'
        || capability.state === 'unknown' && !['light.scene', 'vehicle.command'].includes(role(capability))) return 'Unavailable';
    if (capability.attributes?.stale === true) return 'Stale data source';
    const updated = Date.parse(capability.observedAt || '');
    if (!Number.isFinite(updated) || updated > now + 60000) return 'Not specified';
    // Unchanged HA readings need not advance observedAt; vehicle measurement freshness is projected separately.
    return !/^(?:vehicle|light)\./.test(role(capability)) && now - updated > age * 60000 ? 'Stale data source' : undefined;
  }
  function stateText(capability) {
    if (!capability) return 'Unavailable';
    if (capability.available === false || capability.state === null || capability.state === undefined) return 'Unavailable';
    const state = capability.state;
    return `${typeof state === 'boolean' ? state ? 'Yes' : 'No' : typeof state === 'object' ? 'Details available' : state}${capability.unit ? ' ' + capability.unit : ''}`;
  }
  function displayValue(capability) {
    const status = health(capability);
    return status ? status : stateText(capability);
  }
  function ordered(capabilities, settings) {
    const byId = new Map(capabilities.map(item => [item.id, item]));
    const configured = (settings || []).flatMap(item => {
      const capability = byId.get(item.id);
      if (!capability) return [];
      byId.delete(item.id);
      return item.visible === false ? [] : [{ ...capability, ...item, label: item.label || capability.label }];
    });
    return [...configured, ...byId.values()];
  }
  function sectionOrder(kind, config) {
    const standard = sectionsFor(kind), byId = new Map(standard.map(item => [item.id, item]));
    if (config.sections !== undefined) return config.sections.filter(item => item.visible !== false)
      .map(item => ({ ...item, label: item.label || byId.get(item.id)?.label }));
    const result = (config.sections || []).flatMap(item => {
      byId.delete(item.id);
      return item.visible === false ? [] : [{ ...item, label: item.label || standard.find(section => section.id === item.id)?.label }];
    });
    return [...result, ...byId.values()];
  }
  function shell(kind, config, body) {
    if (config.visible === false) return '';
    return `<section class="frost-ha-widget frost-ha-${kind}" data-density="${escape(config.density || 'comfortable')}" data-layout="${escape(config.layout || 'auto')}" data-appearance="${escape(config.appearance || 'default')}">${body}<p class="frost-ha-feedback" role="status" aria-live="polite"></p></section>`;
  }
  const empty = message => `<p class="frost-ha-empty" role="status">${escape(message)}</p>`;
  const heading = label => `<h3>${escape(label)}</h3>`;
  function sectionHtml(section, content) {
    return content ? `<section class="frost-ha-section" data-section="${escape(section.id)}">${heading(section.label)}${content}</section>` : '';
  }
  function supported(capability, action) {
    return capability?.controls?.find(control => control.action === action);
  }
  function controlData(capability, action, revision) {
    return `data-ha-capability="${escape(capability.id)}" data-ha-action="${escape(action)}" data-ha-revision="${escape(revision || '')}"`;
  }
  function actionButton(capability, action, label, revision, disabled = false) {
    return `<button type="button" class="frost-ha-button" ${controlData(capability, action, revision)}${disabled || !supported(capability, action) ? ' disabled' : ''}>${escape(label)}</button>`;
  }
  function lightHue(value) {
    if (!Array.isArray(value) || value.length !== 3
        || !value.every(channel => finite(channel) && channel >= 0 && channel <= 255)) return { hue: 0, saturation: 1 };
    const [red, green, blue] = value.map(channel => channel / 255);
    const maximum = Math.max(red, green, blue), delta = maximum - Math.min(red, green, blue);
    const hue = !delta ? 0 : maximum === red ? (green - blue) / delta
      : maximum === green ? (blue - red) / delta + 2 : (red - green) / delta + 4;
    return { hue: Math.round((hue * 60 + 360) % 360), saturation: maximum ? delta / maximum : 0 };
  }
  function hueRgb(hue, saturation) {
    const sector = hue / 60, chroma = saturation, secondary = chroma * (1 - Math.abs(sector % 2 - 1));
    const rgb = sector < 1 ? [chroma, secondary, 0] : sector < 2 ? [secondary, chroma, 0]
      : sector < 3 ? [0, chroma, secondary] : sector < 4 ? [0, secondary, chroma]
        : sector < 5 ? [secondary, 0, chroma] : [chroma, 0, secondary];
    return rgb.map(channel => Math.round((channel + 1 - chroma) * 255));
  }
  function lightControls(capability, config, revision, parentUnavailable = false, title) {
    const attrs = capability.attributes || {}, off = capability.state === 'off';
    const disabled = parentUnavailable || Boolean(health(capability));
    let html = `<div class="frost-ha-light-control-header">${title === undefined ? '' : heading(title)}<div class="frost-ha-light-switches">${actionButton(capability, 'turn_on', 'On', revision, disabled)}${actionButton(capability, 'turn_off', 'Off', revision, disabled)}</div></div>`;
    const sliders = [];
    if (off && (config.collapsibleControls || config.fullCollapseControls)) return `<div class="frost-ha-light-controls">${html}</div>`;
    if (config.showBrightness && supported(capability, 'set_brightness')) {
      const raw = numeric(attrs.brightness), brightness = raw >= 0 && raw <= 255 ? raw : undefined;
      const percent = off ? 0 : brightness === undefined ? undefined : Math.max(1, Math.round(brightness * 100 / 255));
      sliders.push(['brightness', 'Brightness', `<label class="frost-ha-slider">Brightness <output>${percent === undefined ? 'Unavailable' : percent + '%'}</output><input type="range" min="1" max="100" step="1" value="${percent || 1}" data-ha-percent aria-label="${escape(capability.label)} brightness" ${controlData(capability, 'set_brightness', revision)}${disabled ? ' disabled' : ''}></label>`]);
    }
    if (config.showColorControl && supported(capability, 'set_rgb_color')) {
      const { hue, saturation } = lightHue(attrs.rgb_color);
      sliders.push(['color', 'Color', `<label class="frost-ha-slider">Color <output>${hue}&deg;</output><input class="frost-ha-hue" type="range" min="0" max="360" step="1" value="${hue}" data-ha-hue data-ha-saturation="${saturation}" aria-label="${escape(capability.label)} color" ${controlData(capability, 'set_rgb_color', revision)}${disabled ? ' disabled' : ''}></label>`]);
    }
    if (config.showColorTempControl && supported(capability, 'set_color_temperature')) {
      const bounds = supported(capability, 'set_color_temperature').parameters?.color_temp_kelvin;
      const min = numeric(bounds?.min ?? attrs.min_color_temp_kelvin), max = numeric(bounds?.max ?? attrs.max_color_temp_kelvin);
      if (min !== undefined && max !== undefined && min > 0 && max >= min) {
        const kelvin = numeric(attrs.color_temp_kelvin) ?? Math.round((min + max) / 2);
        sliders.push(['temperature', 'Temperature', `<label class="frost-ha-slider">Temperature <output>${kelvin} K</output><input class="frost-ha-temperature" type="range" min="${min}" max="${max}" step="50" value="${kelvin}" aria-label="${escape(capability.label)} color temperature" ${controlData(capability, 'set_color_temperature', revision)}${disabled ? ' disabled' : ''}></label>`]);
      } else html += empty('Color temperature bounds unavailable.');
    }
    if (sliders.length > 1) html += `<div class="frost-ha-control-tabs" role="group" aria-label="${escape(capability.label)} control">${sliders.map(([id, label], index) => `<button type="button" data-ha-slider-select="${id}" aria-label="${label}" title="${label}" aria-pressed="${index === 0}">${iconHtml(id)}</button>`).join('')}</div>`;
    html += sliders.map(([id, , content], index) => `<div data-ha-slider="${id}"${index ? ' hidden' : ''}>${content}</div>`).join('');
    return `<div class="frost-ha-light-controls" data-ha-controls="${escape(capability.id)}" data-control="${sliders[0]?.[0] || ''}">${html}</div>`;
  }
  function sceneControls(scenes, config, revision, label, id) {
    const buttons = scenes.map(scene => actionButton(scene, 'activate_scene', scene.label, revision, Boolean(health(scene)))).join('');
    if (config.sceneLayout === 'buttons') return `<div class="frost-ha-scenes">${buttons}</div>`;
    return `<div class="frost-ha-scene-carousel"><div class="frost-ha-scenes frost-ha-scene-coverflow" data-ha-scene-track="${escape(id)}" tabindex="0" role="group" aria-label="${escape(label)}">${buttons}</div>${scenes.length > 1 ? '<div class="frost-ha-scene-navigation"><button type="button" data-ha-scene-step="-1" aria-label="Previous scene">&#8249;</button><button type="button" data-ha-scene-step="1" aria-label="Next scene">&#8250;</button></div>' : ''}</div>`;
  }
  function renderLights(data, value = {}) {
    const config = normalizeConfig('lights', value), all = selectCapabilities(data, 'lights');
    const byId = new Map(all.map(item => [item.id, item]));
    let lights = all.filter(item => ['light.area', 'light.group', 'light.member'].includes(role(item)));
    const memberIds = new Set(lights.flatMap(item => item.attributes?.memberIds || item.attributes?.members || []));
    lights = config.lightIds.length ? config.lightIds.flatMap(id => byId.has(id) ? [byId.get(id)] : [])
      : lights.filter(item => role(item) !== 'light.member' || !memberIds.has(item.id));
    if (config.lightItems.length) {
      lights = config.lightItems.flatMap(item => item.visible === false || !byId.has(item.id) ? []
        : [{ ...byId.get(item.id), ...item, label: item.label || byId.get(item.id).label }]);
    }
    if (config.unavailable === 'hide') lights = lights.filter(item => !health(item));
    const body = lights.map(light => {
      const attrs = light.attributes || {}, color = config.useLightColor && light.state === 'on' ? mushroomLightRgb(attrs.rgb_color) : undefined;
      const tint = color ? ` style="--ha-light-color:rgb(${color.map(channel => Math.round(channel)).join(',')})"` : '';
      const exposedMembers = [...new Set(attrs.memberIds || attrs.members || [])];
      const missingMembers = exposedMembers.filter(id => !byId.has(id)).length;
      const members = ordered(exposedMembers.flatMap(id => byId.has(id) ? [byId.get(id)] : []), config.memberItems);
      const useDiscovery = config.discoverScenes === true || config.discoverScenes === undefined && config.sceneItems === undefined;
      const sceneIds = useDiscovery ? attrs.sceneIds || attrs.scenes || [] : (config.sceneItems || []).filter(item => item.visible !== false).map(item => item.id);
      const scenes = sceneIds.flatMap(id => {
        const scene = byId.get(id), presentation = config.sceneItems?.find(item => item.id === id);
        return scene ? [{ ...scene, ...presentation, label: presentation?.label || scene.label }] : [];
      });
      const fullyCollapsed = light.state === 'off' && config.fullCollapseControls;
      const blocks = {
        controls: section => lightControls(light, config, data?.revision, false, section.label),
        members: section => !fullyCollapsed && config.showMembers && (members.length || missingMembers) ? `<details data-ha-disclosure="members"${config.membersExpanded ? ' open' : ''}><summary class="frost-ha-disclosure-title">${escape(section.label)} (${members.length})</summary>${missingMembers ? empty(`${missingMembers} referenced members unavailable. Coverage is partial.`) : ''}<div class="frost-ha-members" style="--ha-member-columns:${config.membersPerRow}">${members.map(member => `<article class="frost-ha-member" data-state="${escape(member.state)}"><strong>${escape(member.label)}</strong><span>${escape(displayValue(member))}</span>${lightControls(member, config, data?.revision, Boolean(health(light)))}</article>`).join('')}</div></details>` : '',
        scenes: section => !fullyCollapsed && config.showScenes && scenes.length ? `<details data-ha-disclosure="scenes"><summary class="frost-ha-disclosure-title">${escape(section.label)} (${scenes.length})</summary>${sceneControls(scenes, config, data?.revision, light.label + ' scenes', light.id)}</details>` : '',
      };
      const content = sectionOrder('lights', config).map(section => {
        const block = blocks[section.id](section);
        return block ? `<section class="frost-ha-section" data-section="${escape(section.id)}">${block}</section>` : '';
      }).join('');
      const status = `${health(light) || light.state || 'Unavailable'}${light.area?.label ? ' / ' + light.area.label : ''}`;
      return `<details class="frost-ha-light" data-ha-light="${escape(light.id)}" data-state="${escape(light.state)}"${tint}><summary class="frost-ha-light-summary"><span class="frost-ha-light-orb" aria-hidden="true"></span><strong>${escape(light.label || 'Lights')}</strong><span class="frost-ha-sr-only"> ${escape(status)}</span></summary><p class="frost-ha-light-status">${escape(status)}</p>${content}</details>`;
    }).join('');
    return shell('lights', config, body || empty('No exposed lights. Select lights in the Home Assistant Companion integration.'));
  }

  function energyReading(capability, now, maxAge, soc = false) {
    if (capability?.attributes?.absent === true) return { value: 0, absent: true };
    const error = health(capability, now, maxAge);
    if (error) return { error };
    const raw = numeric(capability.state), unit = capability.unit;
    const factor = soc ? unit === '%' ? 1 : undefined : unit === 'W' ? .001 : unit === 'kW' ? 1 : unit === 'MW' ? 1000 : undefined;
    if (raw === undefined || factor === undefined || !finite(raw * factor) || soc && (raw < 0 || raw > 100)) {
      return { error: 'Invalid data source or field mapping' };
    }
    return { value: Object.is(raw * factor, -0) ? 0 : raw * factor, updated: Date.parse(capability.observedAt) };
  }
  function energyModel(data, config = {}, now = Date.now()) {
    const options = normalizeConfig('energy', config), all = selectCapabilities(data, 'energy');
    const names = { solar: 'solar', grid: 'grid', battery: 'battery', home: 'home', ev: 'ev',
      solarToEv: 'solar_to_ev', batteryToEv: 'battery_to_ev', soc: 'battery_soc' };
    const sources = {}, result = {};
    for (const [key, role] of Object.entries(names)) {
      const matches = all.filter(item => (item.kind === `energy.${role}`
        || item.kind === `energy.${key}` || item.attributes?.role === key || item.attributes?.role === role));
      sources[key] = matches[0];
      result[key] = matches.length > 1 ? { error: 'Ambiguous energy role' } : energyReading(matches[0], now, options.maxAgeMinutes, key === 'soc');
    }
    for (const key of ['solar', 'home', 'ev', 'solarToEv', 'batteryToEv']) {
      if (result[key].value !== undefined && result[key].value < 0) result[key] = { error: 'Invalid data source or field mapping' };
    }
    for (const [key, positive, reverse] of [['grid', 'import', 'export'], ['battery', 'charge', 'discharge']]) {
      if (result[key].absent && key === 'battery') continue;
      const direction = sources[key]?.attributes?.[key === 'grid' ? 'gridPositive' : 'batteryPositive']
        ?? sources[key]?.attributes?.positive;
      if (![positive, reverse].includes(direction)) result[key] = { error: 'Power direction not confirmed' };
      else if (direction === reverse && result[key].value) result[key].value *= -1;
    }
    for (const key of ['home', 'grid', 'soc', 'solarToEv', 'batteryToEv']) {
      if (result[key].absent) result[key] = { error: 'Invalid Not installed setting' };
    }
    for (const [key, parent] of [['solarToEv', 'solar'], ['batteryToEv', 'battery']]) {
      if (sources[key] && (result[parent].absent || result.ev.absent)) result[key] = { error: 'Flow connects equipment declared Not installed' };
    }
    const home = sources.home, boundary = home?.attributes?.homeBoundary ?? data?.energy?.homeBoundary;
    const deriveHome = home?.attributes?.deriveHome ?? data?.energy?.deriveHome ?? false;
    let calculated = false;
    if (deriveHome) {
      if (boundary !== 'excludes_battery_charging' || home && home.state !== null && home.state !== undefined) {
        result.home = { error: 'Verify calculated household measurement boundary' };
      } else {
        const value = ['solar', 'grid', 'battery'].every(key => result[key].value !== undefined)
          ? result.solar.value + result.grid.value - result.battery.value : undefined;
        result.home = value === undefined ? { error: 'Source missing' } : value < -.01
          ? { error: 'Energy balance mismatch' } : { value: Math.max(0, value) };
        calculated = true;
      }
    }
    const residual = ['solar', 'grid', 'battery', 'home'].every(key => result[key].value !== undefined)
      ? result.solar.value + result.grid.value - result.battery.value - result.home.value : undefined;
    return { ...result, sources, calculated, residual,
      mismatch: residual !== undefined && Math.abs(residual) > Math.max(.1, Math.abs(result.home.value ?? 0) * .05) };
  }
  function powerLabel(reading, config) {
    if (reading.absent) return 'Not installed';
    if (reading.value === undefined) return reading.error || 'Unavailable';
    const watts = config.powerUnit === 'W' || config.powerUnit === 'auto' && Math.abs(reading.value) < 1;
    return `${Number((Math.abs(reading.value) * (watts ? 1000 : 1)).toFixed(watts ? 0 : 2))} ${watts ? 'W' : 'kW'}`;
  }
  function flowSvg(model, config) {
    const positions = { solar: [90, 60], grid: [30, 180], home: [210, 180], battery: [390, 180], ev: [330, 300] };
    const labels = { solar: 'Solar', grid: 'Grid', home: 'Home', battery: 'Battery', ev: 'EV' };
    const symbols = { solar: '\u2600', grid: '\u26a1', home: '\u2302', battery: '\u25a3', ev: '\u25b1' };
    const nodes = Object.keys(positions).filter(key => !model[key].absent && (config.unavailable !== 'hide' || !model[key].error));
    const cables = [['solar', 'home', 'solar'], ['grid', 'home', 'grid'], ['home', 'battery', 'battery'],
      ['home', 'ev', 'ev'], ['solar', 'ev', 'solarToEv'], ['battery', 'ev', 'batteryToEv']];
    const paths = cables.flatMap(([from, to, key]) => {
      if (!nodes.includes(from) || !nodes.includes(to) || !model.sources[key] && ['solarToEv', 'batteryToEv'].includes(key)) return [];
      const reading = model[key], [x1, y1] = positions[from], [x2, y2] = positions[to];
      const active = reading.value !== undefined && Math.abs(reading.value) > config.flowThreshold;
      const reverse = (key === 'grid' || key === 'battery') && reading.value < 0;
      return [`<path class="frost-ha-flow-cable${active ? ' is-active' : ''}${reverse ? ' is-reversed' : ''}${config.animate ? '' : ' is-static'}" data-flow="${key}" d="M${x1} ${y1} L${x2} ${y2}" aria-label="${escape(`${labels[from]} to ${labels[to]}: ${powerLabel(reading, config)}`)}"/>`];
    }).join('');
    return `<svg class="frost-ha-flow" viewBox="-25 0 470 365" role="img" aria-label="Measured energy flows. Cables show boundary direction, not source allocation.">${paths}${nodes.map(key => {
      const [x, y] = positions[key], reading = model[key];
      const direction = key === 'grid' && reading.value !== undefined ? reading.value < 0 ? 'Export' : 'Import'
        : key === 'battery' && reading.value !== undefined ? reading.value < 0 ? 'Discharging' : 'Charging' : '';
      return `<g class="frost-ha-energy-node${reading.error ? ' is-unavailable' : ''}" transform="translate(${x} ${y})"><circle r="34"/><text class="frost-ha-energy-symbol" text-anchor="middle" y="9">${symbols[key]}</text><text text-anchor="middle" y="53">${labels[key]}</text>${config.showValues ? `<text class="frost-ha-energy-value" text-anchor="middle" y="72">${escape(reading.error ? 'Unavailable' : powerLabel(reading, config))}</text>` : ''}<text class="frost-ha-energy-direction" text-anchor="middle" y="89">${direction}</text></g>`;
    }).join('')}</svg>`;
  }
  function renderEnergy(data, value = {}, now = Date.now()) {
    const config = normalizeConfig('energy', value), model = energyModel(data, config, now);
    const labels = { home: model.calculated ? 'Home (calculated)' : 'Home (measured)', grid: 'Grid', solar: 'Solar',
      battery: 'Battery', ev: 'EV', solarToEv: 'Solar to EV (measured)', batteryToEv: 'Battery to EV (measured)' };
    const readings = Object.entries(labels).filter(([key]) => !model[key].absent && (config.unavailable !== 'hide' || !model[key].error)
      && (model.sources[key] || !['solarToEv', 'batteryToEv'].includes(key)))
      .map(([key, label]) => `<div><dt>${label}</dt><dd>${escape(powerLabel(model[key], config))}</dd></div>`).join('');
    const blocks = {
      flow: `${flowSvg(model, config)}${model.mismatch ? empty('Energy balance mismatch: verify mappings and household measurement boundary.') : ''}<p class="frost-ha-note">Cables represent boundary measurements, not inferred source allocation. EV readings do not change household balance.</p>`,
      readings: `<dl class="frost-ha-readings">${readings}${model.sources.soc ? `<div><dt>Battery level</dt><dd>${escape(model.soc.value === undefined ? model.soc.error : model.soc.value + '%')}</dd></div>` : ''}</dl>`,
    };
    return shell('energy', config, `<div class="frost-ha-energy-content" style="max-width:${config.maxContentWidth || 'none'}${config.maxContentWidth ? 'px' : ''}">${sectionOrder('energy', config).map(section => sectionHtml(section, blocks[section.id])).join('')}</div>`);
  }

  function vehicleModels(data) {
    const all = selectCapabilities(data, 'vehicles'), vehicles = new Map();
    for (const capability of all.filter(item => role(item).startsWith('vehicle.'))) {
      const id = capability.attributes?.vehicleId || 'default';
      if (!vehicles.has(id)) vehicles.set(id, { id, label: capability.attributes?.vehicleLabel || 'Vehicle', capabilities: [] });
      if (capability.attributes?.vehicleLabel) vehicles.get(id).label = capability.attributes.vehicleLabel;
      vehicles.get(id).capabilities.push(capability);
    }
    return [...vehicles.values()];
  }
  function vehicleLabelPrefix(vehicle) {
    const named = vehicle.capabilities.filter(item => text(item.label)
      && !['vehicle.location', 'vehicle.image', 'vehicle.button'].includes(role(item)));
    const candidates = new Map();
    for (const item of named) {
      const words = text(item.label).split(/\s+/);
      for (let length = 1; length < words.length; length++) {
        const prefix = words.slice(0, length).join(' ');
        const lower = prefix.toLowerCase();
        const friendlyName = vehicle.label.toLowerCase();
        const matchesVehicle = vehicle.label !== 'Vehicle'
          && (friendlyName === lower || friendlyName.startsWith(lower + ' '));
        const looksLikeIdentifier = /[\d_-]/.test(prefix)
          || prefix.toUpperCase() === prefix && prefix.toLowerCase() !== prefix;
        if (!matchesVehicle && !looksLikeIdentifier) continue;
        if (!candidates.has(lower)) candidates.set(lower, { prefix, roles: new Set(), count: 0 });
        const candidate = candidates.get(lower);
        candidate.roles.add(role(item));
        candidate.count++;
      }
    }
    return [...candidates.values()].filter(item => item.roles.size >= 3 && item.count > named.length / 2)
      .sort((a, b) => b.count - a.count || b.prefix.length - a.prefix.length)[0]?.prefix || '';
  }
  function vehicleCapabilities(vehicle) {
    const prefix = vehicleLabelPrefix(vehicle);
    return vehicle.capabilities.map(item => prefix && text(item.label).toLowerCase().startsWith(prefix.toLowerCase() + ' ')
      ? { ...item, label: text(item.label).slice(prefix.length).trim() } : item);
  }
  function vehicleIcon(capability) {
    if (capability.attributes?.cardProfile === 'vehicle_card_v1') {
      const icons = {
        mileage: 'mileage', movement: 'movement', lock: 'lock', charging: 'charging',
        charge_remaining: 'time', opening_doors: 'openings', opening_windows: 'window',
        opening_trunk: 'openings', opening_hood: 'openings',
        door_front_left: 'openings', door_front_right: 'openings', door_rear_left: 'openings', door_rear_right: 'openings',
        window_front_left: 'window', window_front_right: 'window', window_rear_left: 'window', window_rear_right: 'window',
      };
      if (icons[capability.attributes.cardSlot]) return icons[capability.attributes.cardSlot];
    }
    const explicit = text(capability.icon || capability.attributes?.icon);
    if (explicit) return explicit;
    if (role(capability) === 'vehicle.openings') {
      return /window/i.test(capability.attributes?.deviceClass || capability.label) ? 'window' : 'openings';
    }
    if (role(capability) === 'vehicle.indicator') {
      const label = text(capability.label).toLowerCase();
      if (/charg.*power|power/.test(label)) return 'power';
      if (/charg.*time|remaining.*time/.test(label)) return 'time';
      if (/heat/.test(label)) return 'heating';
      if (/climate|air.condition/.test(label)) return 'climate';
      if (/target.*charg|charg.*target|battery|state of charge/.test(label)) return 'battery';
      if (/range/.test(label)) return 'range';
      if (/fuel|engine/.test(label)) return 'fuel';
      if (/service|inspection/.test(label)) return 'service';
      if (/time|updated|timestamp/.test(label)) return 'time';
    }
    return role(capability);
  }
  function indicatorHtml(capability) {
    const number = numeric(capability.state), max = capability.maxValue || 100;
    const gauge = number !== undefined && number >= 0 && number <= max && !health(capability);
    return `<div class="frost-ha-indicator" data-state="${escape(health(capability) ? 'unavailable' : capability.state)}" data-presentation="${escape(capability.presentation || 'state')}"><dt class="frost-ha-indicator-heading">${capability.showIcon !== false ? iconHtml(vehicleIcon(capability)) : ''}<span${capability.showName === false ? ' class="frost-ha-sr-only"' : ''}>${escape(capability.label || capability.kind.replace('vehicle.', '').replace(/_/g, ' '))}</span></dt><dd${capability.showState === false ? ' class="frost-ha-sr-only"' : ''}>${escape(vehicleValue(capability))}</dd>${gauge && capability.presentation === 'bar' ? `<meter min="0" max="${max}" value="${number}" aria-label="${escape(capability.label)}"></meter>${capability.targetValue !== undefined ? `<span class="frost-ha-charge-target">Target ${capability.targetValue}%</span>` : ''}` : ''}</div>`;
  }
  function vehicleProvenance(capability) {
    const source = capability?.attributes?.provenance;
    if (!source) return '';
    const measured = Number.isFinite(Date.parse(source.measuredAt || ''))
      ? 'Measured ' + source.measuredAt + ' via ' + source.measurementSourceLabel : 'Measurement time unavailable';
    return 'Source: ' + source.label + ' (' + stateText(source) + '); ' + measured
      + (source.reportedState !== undefined ? '; reported state: ' + source.reportedState : '');
  }
  function isVehicleCharging(capability) {
    return capability && !health(capability)
      && (capability.attributes?.displayState === 'charging' || capability.state === 'charging');
  }
  function vehicleValue(capability) {
    if (health(capability) === 'Stale data source' && capability?.attributes?.provenance
        && (role(capability) === 'vehicle.range' || ['range', 'engine_range'].includes(capability.attributes.cardSlot))) {
      return stateText(capability) + ' (stale)';
    }
    if (health(capability)) return displayValue(capability);
    if (capability.attributes?.displayState === 'charging') return 'Charging';
    if (capability.attributes?.displayState === 'plugged_in') return 'Plugged in';
    if (capability.state === 'notReadyForCharging'
        && (role(capability) === 'vehicle.charging' || ['charge_state', 'charging'].includes(capability.attributes?.cardSlot))) {
      return 'Not ready for charging';
    }
    if (capability.attributes?.cardProfile === 'vehicle_card_v1') {
      const slot = capability.attributes.cardSlot;
      const slots = {
        movement: { on: 'Moving', off: 'Not moving' },
        charging: { on: 'Charging', off: 'Not charging' },
        opening_doors: { on: 'Open', off: 'Closed' }, opening_windows: { on: 'Open', off: 'Closed' },
        opening_trunk: { on: 'Open', off: 'Closed' }, opening_hood: { on: 'Open', off: 'Closed' },
        door_front_left: { on: 'Open', off: 'Closed' }, door_front_right: { on: 'Open', off: 'Closed' },
        door_rear_left: { on: 'Open', off: 'Closed' }, door_rear_right: { on: 'Open', off: 'Closed' },
        window_front_left: { on: 'Open', off: 'Closed' }, window_front_right: { on: 'Open', off: 'Closed' },
        window_rear_left: { on: 'Open', off: 'Closed' }, window_rear_right: { on: 'Open', off: 'Closed' },
      };
      if (slots[slot]?.[capability.state]) return slots[slot][capability.state];
    }
    const labels = {
      'vehicle.movement': { on: 'Moving', off: 'Not moving' },
      'vehicle.charging': { on: 'Charging', off: 'Not charging' },
      'vehicle.openings': { on: 'Open', off: 'Closed' },
      'vehicle.lock_state': { locked: 'Locked', unlocked: 'Unlocked' }, 'vehicle.lock': { locked: 'Locked', unlocked: 'Unlocked' },
      'vehicle.climate': { heat_cool: 'Heat/Cool', heat: 'Heat', cool: 'Cool', off: 'Off' },
    };
    const mapped = labels[role(capability)]?.[capability.state];
    if (mapped) return mapped;
    const value = displayValue(capability);
    return typeof capability.state === 'string' && capability.state.includes('_')
      ? value.replace(/_/g, ' ').replace(/^\w/, letter => letter.toUpperCase()) : value;
  }
  function iconHtml(name) {
    const paths = {
      lock: 'M6 11h12v10H6z M8 11V7a4 4 0 0 1 8 0v4',
      battery: 'M3 7h17v10H3z M22 10v4 M7 10v4 M11 10v4',
      range: 'M3 12h18 M7 8l-4 4 4 4 M17 8l4 4-4 4',
      charging: 'M14 2 5 14h7l-2 8 9-12h-7z',
      climate: 'M12 2v20 M2 12h20 M5 5l14 14 M5 19 19 5',
      openings: 'M5 22V2h14v20 M5 22h14 M15 12h1',
      window: 'M4 3h16v18H4z M12 3v18 M4 12h16',
      power: 'M9 3v6 M15 3v6 M6 9h12v3a6 6 0 0 1-12 0z M12 18v4',
      time: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2',
      heating: 'M6 20v-3c-6-5 6-6 0-11 M12 20v-3c-6-5 6-6 0-11 M18 20v-3c-6-5 6-6 0-11',
      fuel: 'M4 21V3h10v18 M4 10h10 M2 21h14 M14 7h3l3 3v8a2 2 0 0 1-4 0v-5 M18 4l3 3v4',
      service: 'M14 3a6 6 0 0 0-7 8l-5 7 4 4 7-7a6 6 0 0 0 8-7l-4 4-5-5z',
      car: 'M4 10l2-6h12l2 6 M3 10h18v8H3z M5 18v3 M19 18v3 M6 13h3 M15 13h3',
      mileage: 'M3 5h18v14H3z M8 5v14 M16 5v14 M11 9h2v6 M5 9h1v6 M18 9h1v6',
      movement: 'M3 8h12l2 4H5z M3 16h18 M7 12v4 M17 12v4 M19 5h3 M19 8h3',
      location: 'M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 0 1 14 0 M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
      brightness: 'M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2 M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
      color: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-4l-1-1a2 2 0 0 1 1-3h4a3 3 0 0 0 3-3 9 9 0 0 0-9-7 M7 9h1 M11 6h1 M16 8h1',
      temperature: 'M10 14V5a2 2 0 0 1 4 0v9a5 5 0 1 1-4 0 M12 9v9',
    };
    const aliases = { 'vehicle.charging_power': 'power', 'vehicle.charging_time': 'time',
      'vehicle.plugged_in': 'power', 'vehicle.lock_state': 'lock',
      'mdi:flash': 'charging', 'mdi:ev-station': 'power', 'mdi:power-plug': 'power',
      'mdi:timer': 'time', 'mdi:clock-outline': 'time', 'mdi:car-door': 'openings',
      'mdi:car-door-lock': 'lock', 'mdi:car-window': 'window', 'mdi:window-closed': 'window',
      'mdi:radiator': 'heating', 'mdi:air-conditioner': 'climate',
      'mdi:gas-station': 'fuel', 'mdi:wrench': 'service', 'mdi:speedometer': 'mileage' };
    const normalized = aliases[name.toLowerCase()] || name.toLowerCase();
    const key = paths[normalized] ? normalized : Object.keys(paths).find(key => normalized.includes(key)) || 'car';
    return `<svg class="frost-ha-indicator-icon" data-icon="${key}" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
  }
  function vehicleImages(vehicle, config) {
    const exposed = vehicle.capabilities.flatMap(item => [
      ...(role(item) === 'vehicle.image' && item.available && item.attributes?.stale !== true
        ? [{ id: item.id, url: '/api/frost/home-automation/vehicle-images/' + encodeURIComponent(item.id)
          + '?revision=' + encodeURIComponent(config.revision), title: vehicle.label, pictureIndex: item.attributes?.pictureIndex }] : []),
      ...(item.attributes?.images || []),
    ]);
    const images = config.images.length ? config.images : exposed.sort((a, b) => (a.pictureIndex ?? 0) - (b.pictureIndex ?? 0));
    const figures = images.filter(image => image.visible !== false && localUrl(image.url)).filter(image => {
      if (!image.stateCapabilityId) return true;
      const capability = vehicle.capabilities.find(item => item.id === image.stateCapabilityId);
      return capability && !health(capability) && String(capability.state) === String(image.stateValue);
    }).map(image => `<figure class="frost-ha-vehicle-image" data-ha-image="${escape(image.id || image.url)}"><img src="${escape(image.url)}" alt="${escape(image.label || image.title || vehicle.label)}" loading="lazy" draggable="false" referrerpolicy="no-referrer" style="height:${config.imageHeight}px;object-fit:${config.imageFit}"></figure>`);
    if (!figures.length) return empty('Choose a vehicle picture in ATHENA Companion settings.');
    return `<div class="frost-ha-image-carousel"><div class="frost-ha-image-track" data-ha-image-track="${escape(vehicle.id)}" tabindex="0" role="group" aria-label="Vehicle pictures">${figures.join('')}</div>${figures.length > 1 ? `<div class="frost-ha-image-controls"><button type="button" data-ha-image-step="-1" aria-label="Previous vehicle picture">&#8249;</button>${figures.map((_, index) => `<button type="button" class="frost-ha-image-dot" data-ha-image-index="${index}" aria-label="Vehicle picture ${index + 1}" aria-pressed="${index === 0}"></button>`).join('')}<button type="button" data-ha-image-step="1" aria-label="Next vehicle picture">&#8250;</button></div>` : ''}</div>`;
  }
  function locationModel(capability) {
    const attrs = capability?.attributes || {}, state = record(capability?.state) ? capability.state : {};
    const latitude = numeric(attrs.latitude ?? state.latitude), longitude = numeric(attrs.longitude ?? state.longitude);
    if (health(capability) || latitude === undefined || longitude === undefined || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    return { latitude, longitude, label: attrs.locationLabel || (typeof capability.state === 'string' ? capability.state : 'Current location'),
      homeDistanceKm: numeric(attrs.homeDistanceKm), mapUrl: localUrl(attrs.mapUrl) ? attrs.mapUrl : null };
  }
  function vehicleMap(vehicle, config) {
    const capability = config.trackerId ? vehicle.capabilities.find(item => item.id === config.trackerId && role(item) === 'vehicle.location')
      : vehicle.capabilities.find(item => role(item) === 'vehicle.location');
    if (!capability) return '';
    const location = locationModel(capability);
    if (!location) return empty(health(capability) || 'Location unavailable');
    const map = location.mapUrl ? `<img class="frost-ha-map-image" src="${escape(location.mapUrl)}" alt="${escape(location.label)}" referrerpolicy="no-referrer">`
      : `<div class="frost-ha-location-grid"><span class="frost-ha-location-pin" aria-hidden="true"></span><span>Loading map...</span></div>`;
    const details = `<dl class="frost-ha-readings">${config.showMapAddress ? `<div><dt>Location</dt><dd>${escape(location.label)}</dd></div>` : ''}<div><dt>Coordinates</dt><dd>${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}</dd></div>${config.showHomeDistance && location.homeDistanceKm !== undefined ? `<div><dt>Distance from home</dt><dd>${Number(location.homeDistanceKm.toFixed(2))} km</dd></div>` : ''}</dl>`;
    return `<div class="frost-ha-map" style="height:${config.mapHeight}px" data-zoom="${config.mapZoom}">${map}</div>${!location.mapUrl ? `<button type="button" class="frost-ha-button frost-ha-map-load" data-ha-map="${escape(capability.id)}" data-latitude="${location.latitude}" data-longitude="${location.longitude}" data-map-zoom="${config.mapZoom}" data-map-interaction="${!config.disableMapInteraction}" data-map-label="${escape(vehicle.label)}"${config.profileHistory ? ` data-map-profile="true" data-map-history="${capability.attributes?.historyEnabled === true}" data-map-instance="${escape(config.mapInstance || 'main')}" data-ha-revision="${escape(config.revision)}"` : ''} hidden>Retry map</button>` : ''}${config.enablePopup ? `<details><summary>Location details</summary>${details}</details>` : `<p${config.profileHistory ? ' data-ha-map-zone' : ''}>${escape(location.label)}</p>`}${config.profileHistory && capability.attributes?.historyEnabled !== true ? empty('Location history is not exposed.') : ''}`;
  }
  function vehicleRange(capabilities, config) {
    if (config.preset !== 'compact' || config.rangeItems.length) {
      return `<dl class="frost-ha-range" data-range-layout="${config.rangeLayout}">${ordered(capabilities, config.rangeItems)
        .map(item => indicatorHtml({ presentation: role(item) === 'vehicle.battery' ? 'bar' : 'state', ...item })).join('')}</dl>`;
    }
    const battery = capabilities.find(item => role(item) === 'vehicle.battery');
    const range = capabilities.find(item => role(item) === 'vehicle.range');
    if (!battery && !range) return '';
    const number = numeric(battery?.state), valid = battery && !health(battery) && battery.unit === '%'
      && number !== undefined && number >= 0 && number <= 100;
    return `<div class="frost-ha-range-pill"${valid ? ` style="--ha-charge:${number}%"` : ''}><span>${iconHtml('battery')}<span>${escape(battery ? displayValue(battery) : 'Battery not exposed')}</span></span>${valid ? `<meter min="0" max="100" value="${number}" class="frost-ha-sr-only" aria-label="${escape(battery.label)}"></meter>` : ''}${range ? `<span>${escape(displayValue(range))}</span>` : ''}</div>`;
  }
  function vehicleDetailTiles(vehicle) {
    const groups = [
      ['charging', 'Charging', 'charging'], ['climate', 'Climate', 'climate'],
      ['locks', 'Locks & openings', 'lock'], ['heating', 'Heating', 'heating'],
      ['location', 'Location & map', 'location'], ['vehicle', 'Vehicle details', 'mileage'],
    ];
    const tiles = groups.flatMap(([section, label, icon]) => {
      const item = vehicle.capabilities.find(capability => vehicleDetailSection(capability) === section);
      return item ? [{ item, section, label, icon }] : [];
    });
    return tiles.map(({ item, section, label, icon }) =>
      `<button type="button" class="frost-ha-vehicle-tile" data-ha-detail="${escape(item.id)}" data-ha-vehicle-detail="${section}" title="${escape(label + ': ' + vehicleValue(item))}">${iconHtml(icon)}<span><strong>${escape(label)}</strong><span>${escape(vehicleValue(item))}</span></span></button>`).join('');
  }
  function vehicleDetailSection(capability) {
    const kind = role(capability);
    if (['vehicle.charging', 'vehicle.charging_time', 'vehicle.charging_power', 'vehicle.plugged_in'].includes(kind)) return 'charging';
    if (kind === 'vehicle.climate') return 'climate';
    if (['vehicle.lock_state', 'vehicle.openings'].includes(kind)) return 'locks';
    if (kind === 'vehicle.location') return 'location';
    if (kind === 'vehicle.indicator') {
      const label = text(capability.label).toLowerCase();
      if (/charg|plug/.test(label)) return 'charging';
      if (/heat/.test(label)) return 'heating';
      if (/climate|air.condition/.test(label)) return 'climate';
    }
    return 'vehicle';
  }
  function vehicleButtons(vehicle, config, revision) {
    const byId = new Map(vehicle.capabilities.map(item => [item.id, item]));
    const configured = config.buttons.length ? config.buttons : vehicle.capabilities.flatMap(capability =>
      (capability.controls || []).map(control => ({ id: capability.id + ':' + control.action, capabilityId: capability.id,
        action: control.action, label: control.label || control.action.replace(/_/g, ' ') })));
    return configured.filter(item => item.visible !== false).map(item => {
      const capability = byId.get(item.capabilityId || item.id);
      if (item.action) return capability ? actionButton(capability, item.action, item.label || 'Vehicle action', revision, Boolean(health(capability)))
        : `<button type="button" disabled title="Capability unavailable">${escape(item.label || 'Unavailable action')}</button>`;
      if (localUrl(item.url)) return `<a class="frost-ha-button" href="${escape(item.url)}">${escape(item.label || 'Open status')}</a>`;
      if (capability) return `<button type="button" class="frost-ha-button" data-ha-detail="${escape(capability.id)}">${escape(item.label || capability.label)}</button>`;
      return `<button type="button" disabled>${escape(item.label || 'Unavailable action')}</button>`;
    }).join('');
  }
  const cardPages = [
    ['charging', 'Charging', 'charging'], ['climate', 'Climate', 'climate'],
    ['locks', 'Locks & openings', 'lock'], ['heating', 'Heating', 'heating'],
    ['location', 'Location & refresh', 'location'], ['details', 'Vehicle details', 'mileage'],
  ];
  function cardSlot(vehicle, slot) {
    const matches = vehicle.capabilities.filter(item => item.attributes?.cardProfile === 'vehicle_card_v1'
      && item.attributes.cardSlot === slot);
    return matches.length === 1 ? matches[0] : null;
  }
  function cardReading(vehicle, slot, label, revision, editable = false) {
    const item = cardSlot(vehicle, slot);
    if (!item) return `<div><dt>${escape(label)}</dt><dd>Not exposed</dd></div>`;
    const disabled = Boolean(health(item));
    let control = '';
    const number = supported(item, 'set_value')?.parameters?.value;
    const select = supported(item, 'select_option')?.parameters?.option;
    if (editable && number?.type === 'number' && [number.min, number.max, number.step].every(finite)
        && number.step > 0 && number.min <= number.max) {
      control = `<input type="number" min="${number.min}" max="${number.max}" step="${number.step}" value="${escape(item.state)}" ${controlData(item, 'set_value', revision)}${disabled ? ' disabled' : ''} aria-label="${escape(label)}">`;
    } else if (editable && select?.type === 'string' && Array.isArray(select.options)
        && select.options.length <= 200 && select.options.every(option => typeof option === 'string')) {
      control = `<select ${controlData(item, 'select_option', revision)}${disabled ? ' disabled' : ''} aria-label="${escape(label)}">${select.options.map(option => `<option value="${escape(option)}"${option === item.state ? ' selected' : ''}>${escape(option.replace(/_/g, ' '))}</option>`).join('')}</select>`;
    } else if (editable && item.kind === 'vehicle.switch') {
      const action = item.state === 'on' ? 'turn_off' : 'turn_on';
      control = actionButton(item, action, item.state === 'on' ? 'Turn off' : 'Turn on', revision,
        disabled || !['on', 'off'].includes(item.state));
    }
    return `<div${item.attributes?.provenance ? ` title="${escape(vehicleProvenance(item))}"` : ''}><dt>${escape(label)}</dt><dd>${escape(vehicleValue(item))}</dd>${control}</div>`;
  }
  function cardCommand(vehicle, action, label, revision, confirmation) {
    if (action === 'refresh_vehicle_data') {
      const button = cardSlot(vehicle, 'refresh_vehicle_data');
      if (button) return actionButton(button, 'press', label, revision, Boolean(health(button)));
    }
    const commands = vehicle.capabilities.filter(item => item.attributes?.cardProfile === 'vehicle_card_v1'
      && item.kind === 'vehicle.command' && item.attributes.cardSlot === 'commands' && supported(item, action));
    if (commands.length !== 1) return `<button type="button" disabled title="Action not exposed">${escape(label)}</button>`;
    const item = commands[0];
    return `<button type="button" class="frost-ha-button" ${controlData(item, action, revision)}${confirmation ? ` data-ha-confirm="${escape(confirmation)}"` : ''}${health(item) ? ' disabled' : ''}>${escape(label)}</button>`;
  }
  function cardIndicator(vehicle, slot, label) {
    const item = cardSlot(vehicle, slot);
    if (!item) return `<div class="frost-ha-card-indicator">${escape(label)}<strong>Not exposed</strong></div>`;
    return `<button type="button" class="frost-ha-card-indicator" data-ha-detail="${escape(item.id)}"${item.attributes?.provenance ? ` title="${escape(vehicleProvenance(item))}"` : ''}>${iconHtml(vehicleIcon(item))}<span>${escape(label)}<strong>${escape(vehicleValue(item))}</strong></span></button>`;
  }
  function cardMoreInfo(item, revision) {
    const controls = ['vehicle.lock_state', 'vehicle.lock'].includes(item.kind)
      ? `<div class="frost-ha-card-commands">${actionButton(item, 'lock', 'Lock', revision, Boolean(health(item)))}${actionButton(item, 'unlock', 'Unlock', revision, Boolean(health(item)))}</div>`
      : '';
    return `<section class="frost-ha-widget frost-ha-card-detail"><h3>${escape(item.label)}</h3><p>${escape(vehicleValue(item))}</p>${item.attributes?.provenance ? `<p class="frost-ha-note">${escape(vehicleProvenance(item))}</p>` : ''}${controls}<p class="frost-ha-feedback" role="status" aria-live="polite"></p></section>`;
  }
  function cardMapDetails(vehicle, revision) {
    const location = cardSlot(vehicle, 'location');
    const content = location ? vehicleMap(vehicle, { trackerId: location.id, mapZoom: 15, mapHeight: 300,
      enablePopup: false, showHomeDistance: false, disableMapInteraction: false, showMapAddress: true,
      profileHistory: true, mapInstance: 'dialog', revision }) : empty('Location not exposed.');
    return `<section class="frost-ha-widget frost-ha-profile-map-dialog">${content}<p class="frost-ha-feedback" role="status" aria-live="polite"></p></section>`;
  }
  function cardImages(vehicle, revision) {
    const figures = [0, 1].map(index => {
      const matches = vehicle.capabilities.filter(item => item.kind === 'vehicle.image'
        && item.attributes?.cardProfile === 'vehicle_card_v1' && item.attributes.pictureIndex === index);
      const item = matches.length === 1 ? matches[0] : null;
      const valid = item && (index === 1 && item.observedAt === null
        ? item.available && item.attributes?.stale !== true : !health(item));
      const image = valid ? `<img src="/api/frost/home-automation/vehicle-images/${encodeURIComponent(item.id)}?revision=${encodeURIComponent(revision)}&amp;observed=${encodeURIComponent(item.observedAt || 'static')}" alt="${escape(item.label)}" loading="lazy" draggable="false" referrerpolicy="no-referrer" style="height:180px;object-fit:contain">` : empty('Image unavailable.');
      return `<figure class="frost-ha-vehicle-image" data-ha-image="${index}">${image}</figure>`;
    });
    return `<div class="frost-ha-image-carousel"><div class="frost-ha-image-track" data-ha-image-track="${escape(vehicle.id)}" data-ha-fade tabindex="0" role="group" aria-label="Vehicle pictures">${figures.join('')}</div><div class="frost-ha-image-controls">${figures.map((_, index) => `<button type="button" class="frost-ha-image-dot" data-ha-image-index="${index}" aria-label="Vehicle picture ${index + 1}" aria-pressed="${index === 0}"></button>`).join('')}</div></div>`;
  }
  function cardRange(vehicle) {
    const battery = cardSlot(vehicle, 'battery_soc'), range = cardSlot(vehicle, 'range'), target = cardSlot(vehicle, 'charge_target');
    const charging = cardSlot(vehicle, 'charge_state') || cardSlot(vehicle, 'charging');
    const charge = numeric(battery?.state), goal = numeric(target?.state);
    const valid = !health(battery) && charge !== undefined && charge >= 0 && charge <= 100;
    const targetValid = !health(target) && goal !== undefined && goal >= 0 && goal <= 100;
    const color = charge >= 80 ? '#2e7d32' : charge >= 60 ? '#66bb6a' : charge >= 40 ? '#ffd54f' : charge >= 20 ? '#f0ad4e' : '#d9534f';
    const batteryIcon = `<span class="frost-ha-card-battery${isVehicleCharging(charging) ? ' is-charging' : ''}">${iconHtml('battery')}</span>`;
    const content = [battery, range].map((item, index) => item ? `<button type="button" data-ha-detail="${escape(item.id)}"${item.attributes?.provenance ? ` title="${escape(vehicleProvenance(item))}"` : ''}>${index === 0 ? batteryIcon : ''}${escape(vehicleValue(item))}</button>` : `<span>${index === 0 ? batteryIcon : ''}Not exposed</span>`).join('');
    return `<div class="frost-ha-card-range" style="--ha-charge:${valid ? charge : 0}%;--ha-charge-color:${color}"><div>${content}</div><div class="frost-ha-card-range-bar">${targetValid ? `<span class="frost-ha-card-target" style="left:${goal}%" title="Charge target ${goal}%" aria-label="Charge target ${goal}%"></span>` : '<span class="frost-ha-card-target-unavailable">Charge target unavailable</span>'}</div></div>`;
  }
  function renderVehicleCard(vehicle, config, revision) {
    const reading = (slot, label, editable = false) => cardReading(vehicle, slot, label, revision, editable);
    const command = (action, label, confirm) => cardCommand(vehicle, action, label, revision, confirm);
    const grid = content => `<div class="frost-ha-card-commands">${content}</div>`;
    const list = entries => `<dl class="frost-ha-readings">${entries.map(entry => reading(...entry)).join('')}</dl>`;
    const charging = grid(command('start_charger', 'Start charging') + command('stop_charger', 'Stop charging', config.stopChargingConfirmation)
      + command('start_timed_charger', 'Start timed charging') + command('refresh_vehicle_data', 'Refresh vehicle'))
      + list([['battery_soc', 'State of charge'], ['charge_target', 'Charge target', true], ['range', 'Range'],
        ['charge_state', 'Charge state'], ['charge_mode', 'Charge mode'], ['charge_mode_select', 'Charge mode selection', true],
        ['charge_power', 'Power'], ['charge_rate', 'Charge rate'], ['charge_remaining', 'Remaining'],
        ['charge_completion', 'Completion'], ['plug_state', 'Plug'], ['plug_lock', 'Plug lock'],
        ['external_power', 'External power'], ['charge_led', 'LED']]);
    const climate = grid(command('start_climate_control', 'Start climate 21°C') + command('stop_climatisation', 'Stop climate')
      + command('start_climate_control_glass_seats', 'Climate 21°C, glass and seats') + command('start_climate_control_glass', 'Climate 21°C and glass'))
      + list([['climate_entity', 'Climatisation'], ['climate_state', 'Climate state'], ['climate_remaining', 'Remaining'], ['climate_at_unlock', 'Climate at unlock', true],
        ['seat_front_left', 'Front left seat', true], ['seat_front_right', 'Front right seat', true],
        ['seat_rear_left', 'Rear left seat', true], ['seat_rear_right', 'Rear right seat', true]]);
    const lock = cardSlot(vehicle, 'lock');
    const lockToggle = lock ? actionButton(lock, lock.state === 'locked' ? 'unlock' : 'lock', lock.label + ': ' + vehicleValue(lock), revision,
      Boolean(health(lock)) || !['locked', 'unlocked'].includes(lock.state)) : '<button type="button" disabled>Toggle lock</button>';
    const locks = grid(lockToggle) + list([['opening_doors', 'Doors'], ['opening_windows', 'Windows'], ['opening_trunk', 'Trunk'],
      ['opening_hood', 'Hood'], ['parking_lights', 'Parking lights'], ['door_front_left', 'Front left door'],
      ['door_front_right', 'Front right door'], ['door_rear_left', 'Rear left door'], ['door_rear_right', 'Rear right door'],
      ['window_front_left', 'Front left window'], ['window_front_right', 'Front right window'],
      ['window_rear_left', 'Rear left window'], ['window_rear_right', 'Rear right window']]);
    const heating = grid(command('start_window_heating', 'Start window heating') + command('stop_window_heating', 'Stop window heating')
      + command('start_auxiliary_heating_20', 'Auxiliary heating 20 minutes') + command('start_auxiliary_heating_40', 'Auxiliary heating 40 minutes')
      + command('stop_preheater', 'Stop preheater'))
      + list([['window_heating', 'Window heating', true], ['preheater', 'Preheater', true]]);
    const flash = cardSlot(vehicle, 'flash_lights');
    const locationCapability = cardSlot(vehicle, 'location');
    const location = (locationCapability ? vehicleMap(vehicle, { ...config, trackerId: locationCapability.id, mapZoom: 15,
      mapHeight: 180, enablePopup: false, showHomeDistance: false, disableMapInteraction: false, profileHistory: true, mapInstance: 'page', revision }) : empty('Location not exposed.'))
      + grid(command('refresh_vehicle_data', 'Refresh vehicle') + command('refresh_cloud_data', 'Refresh cloud')
        + (flash ? actionButton(flash, 'press', 'Flash lights', revision, Boolean(health(flash))) : '<button type="button" disabled>Flash lights</button>'))
      + list([['location_updated', 'Position updated']]);
    const details = list([['mileage', 'Mileage'], ['inspection', 'Inspection time'], ['car_type', 'Car type'],
      ['engine_type', 'Primary engine type'], ['engine_range', 'Primary engine range'], ['last_updated', 'Last update'],
      ['liability', 'Liability insurance'], ['recall', 'Pending recall'], ['inspection_expiry', 'Inspection expiry'],
      ['registration', 'Registration date']]);
    const pages = { charging, climate, locks, heating, location, details };
    const chargingNotice = isVehicleCharging(cardSlot(vehicle, 'charge_state') || cardSlot(vehicle, 'charging'));
    const climateNotice = cardSlot(vehicle, 'climate_state')?.state !== 'off';
    const lockNotice = lock?.state !== 'locked' || ['opening_doors', 'opening_windows'].some(slot => cardSlot(vehicle, slot)?.state === 'on');
    const heatingNotice = ['window_heating', 'preheater'].some(slot => cardSlot(vehicle, slot)?.state === 'on');
    const notices = { charging: chargingNotice, climate: climateNotice, locks: lockNotice, heating: heatingNotice };
    const indicators = [['mileage', 'Mileage'], ['movement', 'Movement'], ['lock', 'Lock'], ['charging', 'Charging'],
      ['charge_remaining', 'Remaining']].map(([slot, label]) => cardIndicator(vehicle, slot, label)).join('');
    const openings = [['opening_doors', 'Doors'], ['opening_windows', 'Windows'], ['opening_trunk', 'Trunk'], ['opening_hood', 'Hood']]
      .map(([slot, label]) => cardIndicator(vehicle, slot, label)).join('');
    const tiles = cardPages.map(([id, label, icon]) => `<button type="button" class="frost-ha-vehicle-tile" data-ha-card-open="${id}">${iconHtml(icon)}<span><strong>${escape(label)}</strong>${notices[id] ? '<span aria-label="Attention">●</span>' : ''}</span></button>`).join('');
    const miniMap = locationCapability ? vehicleMap(vehicle, { ...config, trackerId: locationCapability.id, mapZoom: 15,
      mapHeight: 180, enablePopup: false, showHomeDistance: false, disableMapInteraction: false, profileHistory: true, mapInstance: 'main', revision }) : empty('Location not exposed.');
    return `<article class="frost-ha-vehicle frost-ha-profile" data-ha-card="${escape(vehicle.id)}"><div data-ha-card-main><div class="frost-ha-card-indicators">${indicators}<details data-ha-openings="${escape(vehicle.id)}"><summary class="frost-ha-card-indicator">${iconHtml('openings')}<span>Openings</span></summary><div class="frost-ha-card-indicators">${openings}</div></details></div>${cardRange(vehicle)}${cardImages(vehicle, revision)}${miniMap}<div class="frost-ha-button-grid">${tiles}</div></div>${cardPages.map(([id, label]) => `<section data-ha-card-page="${id}" hidden><nav class="frost-ha-card-nav"><button type="button" data-ha-card-close>Close</button><button type="button" data-ha-card-step="-1" aria-label="Previous">Previous</button><strong>${escape(label)}</strong><button type="button" data-ha-card-step="1" aria-label="Next">Next</button></nav>${pages[id]}</section>`).join('')}</article>`;
  }
  function renderCar(data, value = {}) {
    const config = normalizeConfig('car', value);
    let vehicles = vehicleModels(data);
    if (config.vehicleId) vehicles = vehicles.filter(item => item.id === config.vehicleId);
    const body = vehicles.map(vehicle => {
      if (vehicle.capabilities.some(item => item.attributes?.cardProfile === 'vehicle_card_v1')) {
        return renderVehicleCard({ ...vehicle, capabilities: vehicleCapabilities(vehicle) }, config, data?.revision);
      }
      const visible = vehicleCapabilities(vehicle).filter(item => config.unavailable !== 'hide' || !health(item));
      const range = config.rangeItems.length ? visible.filter(item => config.rangeItems.some(setting => setting.id === item.id))
        : visible.filter(item => ['vehicle.battery', 'vehicle.range', 'vehicle.charging', 'vehicle.charging_power', 'vehicle.charging_time', 'vehicle.plugged_in'].includes(role(item)));
      let indicators = visible.filter(item => role(item) !== 'vehicle.location' && !['vehicle.image', 'vehicle.button'].includes(role(item)));
      let openings = '';
      if (config.preset === 'compact' && !config.indicatorItems.length) {
        const kinds = ['vehicle.mileage', 'vehicle.movement', 'vehicle.lock_state',
          'vehicle.charging', 'vehicle.charging_time'];
        const sources = indicators.filter(item => role(item) === 'vehicle.openings');
        if (sources.length) openings = `<details class="frost-ha-openings" data-ha-openings="${escape(vehicle.id)}"><summary>${iconHtml('openings')}<span>Openings</span></summary><dl class="frost-ha-indicators">${sources.map(indicatorHtml).join('')}</dl></details>`;
        indicators = kinds.flatMap(kind => indicators.filter(item => role(item) === kind));
      }
      const buttons = config.preset === 'compact' && !config.buttons.length
        ? vehicleDetailTiles({ ...vehicle, capabilities: visible }) + vehicleButtons({ ...vehicle, capabilities: visible }, config, data?.revision)
        : vehicleButtons(vehicle, config, data?.revision);
      const blocks = {
        indicators: indicators.length || openings ? `<div class="frost-ha-vehicle-summary"><dl class="frost-ha-indicators">${ordered(indicators, config.indicatorItems).map(indicatorHtml).join('')}</dl>${openings}</div>` : '',
        range_info: range.length ? vehicleRange(range, config) : '',
        images: vehicleImages(vehicle, { ...config, revision: data?.revision }), mini_map: vehicleMap(vehicle, config),
        buttons: buttons ? `<div class="frost-ha-button-grid" style="--ha-button-columns:${config.buttonColumns}">${buttons}</div>` : '',
      };
      return `<article class="frost-ha-vehicle" aria-label="${escape(vehicle.label)}" data-vehicle="${escape(vehicle.id)}" data-preset="${config.preset}">${config.showHeader ? `<header><span class="frost-ha-vehicle-avatar">${iconHtml('car')}</span><h2>${escape(vehicle.label)}</h2></header>` : ''}${sectionOrder('car', config).map(section => sectionHtml(section, blocks[section.id])).join('')}</article>`;
    }).join('');
    return shell('car', config, body || empty('No exposed vehicles. Existing vehicle mappings remain available in the compact Car view.'));
  }

  function bind(root, { onAction, onNavigate, onError, getMapConfiguration, getVehicleHistory, loadMapModule, confirm = message => root.ownerDocument.defaultView.confirm(message) } = {}) {
    let destroyed = false, quotaReached = false;
    const inFlight = new Set();
    const maps = new Map();
    const mapAttempts = new Set();
    const mapErrors = new Map();
    const viewport = root.ownerDocument?.defaultView;
    const mapVisibility = viewport?.IntersectionObserver ? new viewport.IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMaps();
    }) : null;
    function mapVisible(target) {
      const container = target.parentElement;
      if (container?.checkVisibility && !container.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const rect = container?.getBoundingClientRect?.();
      return !rect || rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
        && rect.top < viewport.innerHeight && rect.left < viewport.innerWidth;
    }
    let drag;
    let draggedTrack;
    function paintScenes(track) {
      if (!track?.clientWidth) return;
      const center = track.scrollLeft + track.clientWidth / 2;
      for (const card of track.querySelectorAll('[data-ha-action="activate_scene"]')) {
        const distance = Math.abs(card.offsetLeft + card.offsetWidth / 2 - center) / Math.max(1, card.offsetWidth);
        card.style.setProperty('--ha-scene-depth', Math.min(3, distance) * 80 + 'px');
      }
    }
    const paintAllScenes = () => root.querySelectorAll('[data-ha-scene-track]').forEach(paintScenes);
    const handleToggle = () => { paintAllScenes(); };
    function paintImages(track) {
      if (!track?.clientWidth) return;
      const index = Math.round(track.scrollLeft / track.clientWidth);
      if (track.hasAttribute?.('data-ha-fade')) {
        [...track.querySelectorAll('[data-ha-image]')].forEach((image, position) => {
          const content = image.firstElementChild;
          if (!content) return;
          content.style.transform = `translateX(${track.scrollLeft - position * track.clientWidth}px)`;
          content.style.opacity = String(Math.max(0, 1 - Math.abs(track.scrollLeft / track.clientWidth - position)));
        });
      }
      for (const button of track.closest('.frost-ha-image-carousel').querySelectorAll('[data-ha-image-index]')) {
        button.setAttribute('aria-pressed', String(Number(button.dataset.haImageIndex) === index));
      }
    }
    const sceneScroll = event => {
      if (event.target.matches?.('[data-ha-scene-track]')) paintScenes(event.target);
      if (event.target.matches?.('[data-ha-image-track]')) paintImages(event.target);
    };
    const scenePointerDown = event => {
      draggedTrack = null;
      const track = event.target.closest?.('[data-ha-scene-track], [data-ha-image-track]');
      if (event.pointerType === 'mouse' && event.button === 0 && track && root.contains(track)) {
        drag = { track, id: event.pointerId, x: event.clientX, left: track.scrollLeft, moved: false };
      }
    };
    const scenePointerMove = event => {
      if (!drag || drag.id !== event.pointerId) return;
      const delta = event.clientX - drag.x;
      if (Math.abs(delta) > 5) drag.moved = true;
      if (!drag.moved) return;
      event.preventDefault();
      drag.track.setPointerCapture(event.pointerId);
      drag.track.scrollLeft = drag.left - delta;
      paintScenes(drag.track);
    };
    const scenePointerUp = event => {
      if (!drag || drag.id !== event.pointerId) return;
      if (drag.track.hasPointerCapture(event.pointerId)) drag.track.releasePointerCapture(event.pointerId);
      if (drag.moved && event.type !== 'pointercancel') draggedTrack = drag.track;
      if (drag.track.matches?.('[data-ha-image-track]') && drag.track.clientWidth) {
        drag.track.scrollLeft = Math.round(drag.track.scrollLeft / drag.track.clientWidth) * drag.track.clientWidth;
        paintImages(drag.track);
      }
      drag = null;
    };
    const imageKey = event => {
      const track = event.target.closest?.('[data-ha-image-track]');
      if (!track || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const count = track.querySelectorAll('[data-ha-image]').length;
      const index = Math.round(track.scrollLeft / track.clientWidth);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
        : Math.max(0, Math.min(count - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)));
      track.scrollLeft = next * track.clientWidth;
      paintImages(track);
    };
    function selectSlider(controls, selected) {
      controls.dataset.control = selected;
      for (const panel of controls.querySelectorAll('[data-ha-slider]')) panel.hidden = panel.dataset.haSlider !== selected;
      for (const button of controls.querySelectorAll('[data-ha-slider-select]')) {
        button.setAttribute('aria-pressed', String(button.dataset.haSliderSelect === selected));
      }
    }
    const rangePreview = event => {
      const target = event.target;
      if (!target.matches?.('input[type="range"]') || target.disabled) return;
      const output = target.closest('label')?.querySelector('output');
      if (output) output.textContent = target.value + (target.hasAttribute('data-ha-percent') ? '%'
        : target.hasAttribute('data-ha-hue') ? '\u00b0' : ' K');
    };
    async function showMap(target) {
      if (typeof getMapConfiguration !== 'function') throw new Error('Configure the restricted browser mapping key in Admin > Widgets > Navigator.');
      const configuration = await getMapConfiguration();
      if (destroyed || !target.isConnected || !root.contains(target)) return;
      if (configuration?.provider !== 'google' || !configuration.configured || !configuration.browserKey) {
        throw new Error('Configure the restricted browser mapping key in Admin > Widgets > Navigator.');
      }
      const latitude = Number(target.dataset.latitude), longitude = Number(target.dataset.longitude);
      if (!finite(latitude) || !finite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error('Location unavailable.');
      const module = await (loadMapModule ? loadMapModule() : import('./navigatorMap.js?v=23'));
      if (destroyed || !target.isConnected || !root.contains(target)) return;
      const host = target.parentElement.querySelector('.frost-ha-map');
      if (!host) throw new Error('Map container unavailable.');
      host.replaceChildren();
      let map = null, zoomApplied = false;
      map = await module.createNavigatorMap(host, configuration, { quality: 0, enhanced: false,
        shouldMount: () => !destroyed && target.isConnected && root.contains(target),
        onVisualStatus(status) {
          if (destroyed || status !== 'quota') return;
          quotaReached = true;
          mapErrors.set(mapKey(target), 'Map quota reached');
          const feedback = root.querySelector('.frost-ha-feedback');
          if (feedback) feedback.textContent = 'Map quota reached';
        },
        onSelect: () => { if (target.dataset.mapProfile === 'true' && typeof onNavigate === 'function') {
          void Promise.resolve(onNavigate({ capabilityId: target.dataset.haMap, map: true })).catch(error => {
            if (!destroyed && typeof onError === 'function') onError(error);
          });
        } },
        onView(view) {
          if (!destroyed && map && !zoomApplied && finite(view.zoom)) {
            zoomApplied = true;
            map.zoom(Number(target.dataset.mapZoom) - view.zoom);
          }
        } });
      if (!map) return;
      if (destroyed || !target.isConnected || !root.contains(target)) { map.destroy(); return; }
      const location = { id: target.dataset.haMap, name: target.dataset.mapLabel || 'Vehicle',
        coordinates: { latitude, longitude } };
      const key = mapKey(target);
      maps.set(key, { map, host, target, location, mapConfiguration: configuration, resetZoom: () => { zoomApplied = false; } });
      mapErrors.delete(key);
      map.update(null, [location]);
      if (target.dataset.mapHistory === 'true') await updateHistory(maps.get(key));
      if (target.dataset.mapInteraction === 'false') map.drivingSafe(true, 0);
      target.hidden = true;
      const feedback = root.querySelector('.frost-ha-feedback');
      if (feedback) feedback.textContent = [...mapErrors.values()][0] || '';
    }
    const mapKey = target => target.dataset.haMap + (target.dataset.mapInstance ? ':' + target.dataset.mapInstance : '');
    async function updateHistory(entry) {
      if (typeof getVehicleHistory !== 'function') throw new Error('Vehicle location history is unavailable.');
      const target = entry.target;
      const history = await getVehicleHistory(target.dataset.haMap, target.dataset.haRevision);
      if (destroyed || maps.get(mapKey(target)) !== entry || entry.target !== target) return;
      if (!Array.isArray(history?.samples)) throw new Error('Vehicle location history is unavailable.');
      if (history.samples.length === 0) throw new Error('Vehicle location history is unavailable.');
      entry.history = history.samples;
      const zone = target.parentElement?.querySelector('[data-ha-map-zone]');
      if (zone && typeof history.zone === 'string' && history.zone) zone.textContent = history.zone;
      entry.map.update(null, [entry.location], { history: entry.history });
    }
    async function loadVehicleMap(target) {
      if (quotaReached || !mapVisible(target)) return;
      const key = mapKey(target);
      if (destroyed || inFlight.has(key) || maps.has(key) && !mapErrors.has(key)) return;
      inFlight.add(key);
      mapAttempts.add(key);
      target.disabled = true;
      try {
        const existing = maps.get(key);
        if (existing) {
          await updateHistory(existing);
          mapErrors.delete(key);
          const feedback = root.querySelector('.frost-ha-feedback');
          if (feedback) feedback.textContent = [...mapErrors.values()][0] || '';
        } else await showMap(target);
      }
      catch (error) {
        if (error.message === 'Map quota reached') quotaReached = true;
        const existing = maps.get(key);
        if (existing) { existing.history = undefined; existing.map.update(null, [existing.location]); }
        if (!destroyed) {
          mapErrors.set(key, error.message || 'Map unavailable.');
          const currentFeedback = root.querySelector('.frost-ha-feedback');
          if (currentFeedback) currentFeedback.textContent = mapErrors.get(key);
        }
        const placeholder = target.parentElement?.querySelector('.frost-ha-location-grid span:last-child');
        if (placeholder) placeholder.textContent = error.message === 'Map quota reached' ? error.message : 'Map unavailable';
        if (!destroyed && typeof onError === 'function') onError(error);
      } finally {
        inFlight.delete(key);
        if (!destroyed && target.isConnected) {
          target.disabled = false;
          target.hidden = maps.has(key) && !mapErrors.has(key);
        } else if (!destroyed) {
          const current = [...root.querySelectorAll('[data-ha-map]')].find(item => mapKey(item) === key);
          if (current) void loadVehicleMap(current);
        }
      }
    }
    function loadMaps() {
      if (destroyed || quotaReached) return;
      for (const target of root.querySelectorAll('[data-ha-map]')) {
        mapVisibility?.observe(target.parentElement);
        if (target.parentElement?.closest?.('[data-ha-card-page][hidden]')) continue;
        if (!mapVisible(target)) continue;
        const key = mapKey(target);
        if (!mapAttempts.has(key)) void loadVehicleMap(target);
        else if (!maps.has(key) && !inFlight.has(key)) {
          target.hidden = false;
          const placeholder = target.parentElement?.querySelector('.frost-ha-location-grid span:last-child');
          if (placeholder) placeholder.textContent = 'Map unavailable';
        }
      }
    }
    async function handle(event) {
      if (event.type === 'click' && event.detail !== 0 && draggedTrack?.contains(event.target)) {
        event.preventDefault();
        draggedTrack = null;
        return;
      }
      const target = event.target?.closest?.('[data-ha-action], [data-ha-detail], [data-ha-map], [data-ha-slider-select], [data-ha-image-step], [data-ha-image-index], [data-ha-scene-step], [data-ha-card-open], [data-ha-card-close], [data-ha-card-step]');
      if (!target || !root.contains(target) || target.disabled || destroyed) return;
      if (target.matches('[data-ha-card-open], [data-ha-card-close], [data-ha-card-step]')) {
        if (event.type !== 'click') return;
        const card = target.closest('[data-ha-card]');
        const pages = [...card.querySelectorAll('[data-ha-card-page]')];
        const current = pages.findIndex(page => !page.hidden);
        const next = target.hasAttribute('data-ha-card-close') ? -1
          : target.dataset.haCardOpen ? pages.findIndex(page => page.dataset.haCardPage === target.dataset.haCardOpen)
            : (current + Number(target.dataset.haCardStep) + pages.length) % pages.length;
        card.querySelector('[data-ha-card-main]').hidden = next !== -1;
        pages.forEach((page, index) => { page.hidden = index !== next; });
        if (next === -1) {
          const track = card.querySelector('[data-ha-image-track]');
          if (track) { track.scrollLeft = 0; paintImages(track); }
        }
        loadMaps();
        return;
      }
      if (target.hasAttribute?.('data-ha-scene-step')) {
        if (event.type !== 'click') return;
        const track = target.closest('.frost-ha-scene-carousel').querySelector('[data-ha-scene-track]');
        const card = track.querySelector('[data-ha-action="activate_scene"]');
        track.scrollBy({ left: Number(target.dataset.haSceneStep) * card.offsetWidth, behavior: 'instant' });
        paintScenes(track);
        return;
      }
      if (target.hasAttribute?.('data-ha-image-step') || target.hasAttribute?.('data-ha-image-index')) {
        if (event.type !== 'click') return;
        const track = target.closest('.frost-ha-image-carousel').querySelector('.frost-ha-image-track');
        const index = target.dataset.haImageIndex !== undefined ? Number(target.dataset.haImageIndex)
          : Math.round(track.scrollLeft / track.clientWidth) + Number(target.dataset.haImageStep);
        track.scrollLeft = Math.max(0, Math.min(track.querySelectorAll('[data-ha-image]').length - 1, index)) * track.clientWidth;
        paintImages(track);
        return;
      }
      if (target.hasAttribute?.('data-ha-slider-select')) {
        if (target.matches('select') ? event.type === 'change' : event.type === 'click') {
          selectSlider(target.closest('.frost-ha-light-controls'), target.dataset.haSliderSelect || target.value);
        }
        return;
      }
      if (target.matches('input') || target.matches('select') ? event.type !== 'change' : event.type !== 'click') return;
      if (target.dataset.haDetail) {
        try {
          if (typeof onNavigate !== 'function') throw new Error('Capability information view is unavailable.');
          await onNavigate({ capabilityId: target.dataset.haDetail, section: target.dataset.haVehicleDetail });
        } catch (error) {
          const feedback = root.querySelector('.frost-ha-feedback');
          if (!destroyed && feedback) feedback.textContent = error.message || 'Information view unavailable.';
          if (!destroyed && typeof onError === 'function') onError(error);
        }
        return;
      }
      event.preventDefault();
      const feedback = root.querySelector('.frost-ha-feedback');
      const key = target.dataset.haCapability || target.dataset.haMap;
      if (inFlight.has(key)) return;
      if (target.dataset.haMap) {
        await loadVehicleMap(target);
        return;
      }
      if (target.dataset.haConfirm && !confirm(target.dataset.haConfirm)) return;
      const parameters = {}, action = target.dataset.haAction;
      inFlight.add(key);
      target.disabled = true;
      if (feedback) feedback.textContent = 'Applying confirmed capability...';
      try {
        if (action === 'set_brightness') parameters.brightness = target.hasAttribute?.('data-ha-percent')
          ? Math.round(Number(target.value) * 255 / 100) : Number(target.value);
        if (action === 'set_color_temperature') parameters.color_temp_kelvin = Number(target.value);
        if (action === 'set_value') {
          if (!String(target.value).trim() || !Number.isFinite(Number(target.value))
              || typeof target.checkValidity === 'function' && !target.checkValidity()) throw new Error('Invalid number value.');
          parameters.value = Number(target.value);
        }
        if (action === 'select_option') parameters.option = target.value;
        if (action === 'set_rgb_color') {
          if (target.hasAttribute?.('data-ha-hue')) {
            const hue = Number(target.value), saturation = Number(target.dataset.haSaturation);
            if (!finite(hue) || hue < 0 || hue > 360 || !finite(saturation) || saturation < 0 || saturation > 1) {
              throw new Error('Invalid light color.');
            }
            parameters.rgb_color = hueRgb(hue, saturation);
          } else {
            if (!/^#[a-f\d]{6}$/i.test(target.value)) throw new Error('Invalid light color.');
            parameters.rgb_color = [1, 3, 5].map(index => parseInt(target.value.slice(index, index + 2), 16));
          }
        }
        if (typeof onAction !== 'function') throw new Error('No authorized control adapter is configured.');
        const result = await onAction({ capabilityId: key, action, parameters, expectedRevision: target.dataset.haRevision });
        if (result?.success !== true) throw new Error(result?.error || 'Control adapter did not confirm acceptance.');
        const currentFeedback = root.querySelector('.frost-ha-feedback');
        if (!destroyed && currentFeedback) currentFeedback.textContent = 'Control accepted. Waiting for confirmed device state.';
      } catch (error) {
        const currentFeedback = root.querySelector('.frost-ha-feedback');
        if (!destroyed && currentFeedback) currentFeedback.textContent = error.message || 'Control failed.';
        if (!destroyed && typeof onError === 'function') onError(error);
      } finally {
        inFlight.delete(key);
        if (!destroyed && target.isConnected) target.disabled = false;
        if (!destroyed) for (const control of root.querySelectorAll('[data-ha-pending]')) {
          if (control.dataset.haCapability === key) { control.disabled = false; control.removeAttribute('data-ha-pending'); }
        }
      }
    }
    const imageError = event => {
      if (event.target?.tagName !== 'IMG') return;
      event.target.hidden = true;
      const message = root.ownerDocument.createElement('p');
      message.className = 'frost-ha-empty';
      message.textContent = 'Image unavailable.';
      event.target.after(message);
    };
    root.addEventListener('click', handle);
    root.addEventListener('change', handle);
    root.addEventListener('input', rangePreview);
    root.addEventListener('scroll', sceneScroll, true);
    root.addEventListener('toggle', handleToggle, true);
    root.addEventListener('pointerdown', scenePointerDown);
    root.addEventListener('pointermove', scenePointerMove);
    root.addEventListener('pointerup', scenePointerUp);
    root.addEventListener('pointercancel', scenePointerUp);
    root.addEventListener('keydown', imageKey);
    viewport?.addEventListener('resize', paintAllScenes);
    root.addEventListener('error', imageError, true);
    paintAllScenes();
    root.querySelectorAll('[data-ha-image-track]').forEach(paintImages);
    loadMaps();
    function cleanup() {
      destroyed = true;
      mapVisibility?.disconnect();
      for (const { map } of maps.values()) map.destroy();
      maps.clear();
      root.removeEventListener('click', handle);
      root.removeEventListener('change', handle);
      root.removeEventListener('input', rangePreview);
      root.removeEventListener('scroll', sceneScroll, true);
      root.removeEventListener('toggle', handleToggle, true);
      root.removeEventListener('pointerdown', scenePointerDown);
      root.removeEventListener('pointermove', scenePointerMove);
      root.removeEventListener('pointerup', scenePointerUp);
      root.removeEventListener('pointercancel', scenePointerUp);
      root.removeEventListener('keydown', imageKey);
      viewport?.removeEventListener('resize', paintAllScenes);
      drag = null;
      draggedTrack = null;
      root.removeEventListener('error', imageError, true);
    }
    cleanup.render = html => {
      if (destroyed) return;
      mapVisibility?.disconnect();
      const sliders = new Map([...root.querySelectorAll('[data-ha-controls]')]
        .map(controls => [controls.dataset.haControls, controls.dataset.control]));
      const tracks = new Map([...root.querySelectorAll('[data-ha-scene-track]')]
        .map(track => [track.dataset.haSceneTrack, track.scrollLeft]));
      const imageTracks = new Map([...root.querySelectorAll('[data-ha-image-track]')].map(track =>
        [track.dataset.haImageTrack, track.querySelectorAll('[data-ha-image]')[Math.round(track.scrollLeft / track.clientWidth)]?.dataset.haImage]));
      const openings = new Map([...root.querySelectorAll('[data-ha-openings]')]
        .map(disclosure => [disclosure.dataset.haOpenings, disclosure.open]));
      const activeCards = new Map([...root.querySelectorAll('[data-ha-card]')].map(card => [
        card.dataset.haCard, [...card.querySelectorAll('[data-ha-card-page]')].find(page => !page.hidden)?.dataset.haCardPage || '',
      ]));
      const disclosures = new Map([...root.querySelectorAll('[data-ha-light]')].map(light => [light.dataset.haLight, {
        open: light.open,
        sections: new Map([...light.querySelectorAll('[data-ha-disclosure]')]
          .map(section => [section.dataset.haDisclosure, section.open])),
      }]));
      const staging = root.ownerDocument.createElement('div');
      staging.innerHTML = String(html);
      for (const control of staging.querySelectorAll('[data-ha-action]')) {
        if (!control.disabled && inFlight.has(control.dataset.haCapability)) {
          control.disabled = true;
          control.setAttribute('data-ha-pending', '');
        }
      }
      const currentMapIds = new Set([...staging.querySelectorAll('[data-ha-map]')].map(mapKey));
      for (const card of staging.querySelectorAll('[data-ha-card]')) {
        const selected = activeCards.get(card.dataset.haCard);
        if (selected) {
          card.querySelector('[data-ha-card-main]').hidden = true;
          for (const page of card.querySelectorAll('[data-ha-card-page]')) page.hidden = page.dataset.haCardPage !== selected;
        }
      }
      for (const id of mapErrors.keys()) if (!currentMapIds.has(id)) { mapErrors.delete(id); mapAttempts.delete(id); }
      for (const disclosure of staging.querySelectorAll('[data-ha-openings]')) {
        if (openings.has(disclosure.dataset.haOpenings)) disclosure.open = openings.get(disclosure.dataset.haOpenings);
      }
      for (const light of staging.querySelectorAll('[data-ha-light]')) {
        const previous = disclosures.get(light.dataset.haLight);
        if (!previous) continue;
        light.open = previous.open;
        for (const section of light.querySelectorAll('[data-ha-disclosure]')) {
          if (previous.sections.has(section.dataset.haDisclosure)) section.open = previous.sections.get(section.dataset.haDisclosure);
        }
        for (const controls of staging.querySelectorAll('[data-ha-controls]')) {
          const selected = sliders.get(controls.dataset.haControls);
          if ([...controls.querySelectorAll('[data-ha-slider]')].some(panel => panel.dataset.haSlider === selected)) {
            selectSlider(controls, selected);
          }
        }
      }
      for (const [id, entry] of maps) {
        const target = [...staging.querySelectorAll('[data-ha-map]')].find(item => mapKey(item) === id);
        const placeholder = target?.parentElement?.querySelector('.frost-ha-map');
        const latitude = Number(target?.dataset.latitude), longitude = Number(target?.dataset.longitude);
        if (!target || !placeholder || !finite(latitude) || !finite(longitude)
            || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
          entry.map.destroy();
          maps.delete(id);
          mapAttempts.delete(id);
          continue;
        }
        placeholder.replaceWith(entry.host);
        target.hidden = true;
        if (entry.target.dataset.haRevision !== target.dataset.haRevision || target.dataset.mapHistory !== 'true') entry.history = undefined;
        if (entry.location.coordinates.latitude !== latitude || entry.location.coordinates.longitude !== longitude) entry.resetZoom?.();
        entry.location = { id: target.dataset.haMap, name: target.dataset.mapLabel || 'Vehicle', coordinates: { latitude, longitude } };
        entry.target = target;
      }
      root.replaceChildren(...staging.childNodes);
      if (mapErrors.size) {
        const feedback = root.querySelector('.frost-ha-feedback');
        if (feedback) feedback.textContent = [...mapErrors.values()][0];
      }
      for (const track of root.querySelectorAll('[data-ha-scene-track]')) {
        track.scrollLeft = tracks.get(track.dataset.haSceneTrack) || 0;
        paintScenes(track);
      }
      for (const track of root.querySelectorAll('[data-ha-image-track]')) {
        const images = [...track.querySelectorAll('[data-ha-image]')];
        const index = images.findIndex(image => image.dataset.haImage === imageTracks.get(track.dataset.haImageTrack));
        track.scrollLeft = Math.max(0, index) * track.clientWidth;
        paintImages(track);
      }
      for (const entry of maps.values()) {
        entry.map.update(null, [entry.location], entry.history ? { history: entry.history } : undefined);
        if (entry.target.dataset.mapHistory === 'true') void updateHistory(entry).then(() => {
          if (!destroyed && entry.target.isConnected) {
            mapErrors.delete(mapKey(entry.target));
            entry.target.hidden = true;
          }
        }).catch(error => {
          if (!destroyed && entry.target.isConnected) {
            entry.history = undefined;
            entry.map.update(null, [entry.location]);
            mapErrors.set(mapKey(entry.target), error.message || 'Vehicle location history unavailable.');
            entry.target.hidden = false;
            const feedback = root.querySelector('.frost-ha-feedback');
            if (feedback) feedback.textContent = error.message || 'Vehicle location history unavailable.';
            if (typeof onError === 'function') onError(error);
          }
        });
      }
      loadMaps();
    };
    return cleanup;
  }
  const api = Object.freeze({ renderLights, renderEnergy, renderCar, bind, normalizeConfig, fieldsFor, sectionsFor,
    energyModel, energyReading, vehicleModels, vehicleCapabilities, vehicleDetailSection, cardMoreInfo, cardMapDetails, locationModel, health, numeric, mushroomLightRgb, localUrl });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else scope.FrostHomeAutomationWidgets = api;
})(typeof window !== 'undefined' ? window : globalThis);
