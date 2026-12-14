'use strict';

// Dynamic light routing for foreground Chat. Every target is resolved at turn
// time from Home Assistant's live registry (entity names, entity_ids, aliases,
// areas, light groups). Nothing instance-specific lives here; the `ha` adapter
// supplies registry data, fresh states and the service call.

const REGISTRY_TTL_MS = 5 * 60 * 1000;
const MAX_TARGETS = 50;
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const CONTROL_DOMAINS = new Set(['light', 'switch', 'scene']);
const ALLOWED_SERVICES = Object.freeze({
  light: new Set(['turn_on', 'turn_off', 'toggle']),
  switch: new Set(['turn_on', 'turn_off', 'toggle']),
  scene: new Set(['turn_on']),
});
const COLOUR_MODES = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);
const BRIGHTNESS_MODES = new Set(['brightness', 'color_temp', ...COLOUR_MODES]);
const WATCHED_DOMAINS = new Set(['light', 'switch', 'fan', 'climate', 'cover', 'lock', 'alarm_control_panel',
  'media_player', 'vacuum', 'siren', 'humidifier', 'water_heater', 'valve', 'input_boolean', 'remote']);
const WATCHED_ATTRIBUTES = ['brightness', 'color_temp_kelvin', 'rgb_color', 'hs_color', 'xy_color', 'rgbw_color',
  'rgbww_color', 'effect', 'temperature', 'percentage', 'current_position', 'volume_level'];
const TEMPERATURES = Object.freeze({
  'warm white': 2700, 'soft white': 2700, warm: 2700, 'neutral white': 4000, neutral: 4000, white: 4000,
  'cool white': 5000, 'cold white': 5000, cool: 5000, cold: 5000, daylight: 6500,
});
const COLOURS = Object.freeze({
  red: [255, 0, 0], orange: [255, 140, 0], yellow: [255, 220, 0], green: [0, 200, 0], blue: [0, 0, 255],
  purple: [128, 0, 128], violet: [138, 43, 226], pink: [255, 105, 180], magenta: [255, 0, 255],
  cyan: [0, 255, 255], teal: [0, 128, 128], turquoise: [64, 224, 208], lime: [50, 205, 50],
});
const TEMPERATURE_PATTERN = new RegExp(`\\b(${Object.keys(TEMPERATURES).sort((a, b) => b.length - a.length).join('|')})\\b`);
const COLOUR_PATTERN = new RegExp(`\\b(${Object.keys(COLOURS).join('|')})\\b`);
const HARD_EXCLUDED = /\b(?:unlock|locks?|alarms?|scripts?|cameras?)\b/;
const SOFT_EXCLUDED = /\b(?:thermostats?|heating|fans?|blinds?|shutters?|curtains?|doors?|timers?|reminders?|volume|music|speakers?|degrees?|celsius|fahrenheit|vacuum|tv|television)\b/;
const LIGHT_NOUN = /\b(?:lights?|lamps?)\b/;
const STOP = new Set(['the', 'a', 'an', 'my', 'all', 'of', 'in', 'at', 'to', 'please', 'up', 'down', 'brightness',
  'color', 'colour', 'temperature', 'for', 'set', 'make', 'put', 'change']);
const NOUNS = new Set(['light', 'lights', 'lamp', 'lamps']);

function normalize(value) {
  // Strip Latin diacritics only; recomposing keeps non-Latin scripts intact.
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function tokensOf(value) {
  const text = normalize(value);
  return text ? text.split(' ') : [];
}

const DUTCH_COLOURS = Object.freeze({
  rood: 'red', oranje: 'orange', geel: 'yellow', groen: 'green', blauw: 'blue', paars: 'purple', violet: 'violet',
  roze: 'pink', magenta: 'magenta', cyaan: 'cyan', turkoois: 'turquoise', limoen: 'lime', wit: 'white',
  koud: 'cool', koel: 'cool',
});
const DUTCH_COLOUR_WORDS = Object.keys(DUTCH_COLOURS).join('|');
const DUTCH_HARD_EXCLUDED = /\b(?:ontgrendel|ontsluit|sloten|slot|alarm|scripts?|camera|cameras)\b/;
const DUTCH_SOFT_EXCLUDED = /\b(?:thermostaat|verwarming|ventilator|gordijn|gordijnen|rolluik|rolluiken|deur|tv|televisie|volume|muziek|timer|herinnering|graden|speakers?)\b/;
const DUTCH_LIGHT_NOUN = /\w*(?:lamp|lampen|licht|lichten|verlichting)\b/;
const DUTCH_VERBS = Object.freeze({ zet: 'turn', doe: 'turn', schakel: 'switch', maak: 'make', activeer: 'activate', dim: 'dim' });

// Dutch light commands map onto the same parser so they resolve through the
// same live registry and safety checks. Returns '' when a Dutch exclusion
// applies and null when the text is not a Dutch command.
function translateDutch(normalized) {
  const match = /^(?:(?:hey|ok|okay)\s+)?(?:(?:frost|athena)\s+)?(?:(?:graag|alsjeblieft)\s+)?(zet|doe|schakel|maak|activeer|dim)\b\s*(.*)$/
    .exec(normalized);
  if (!match) return null;
  if (DUTCH_HARD_EXCLUDED.test(normalized)) return '';
  if (DUTCH_SOFT_EXCLUDED.test(normalized) && !DUTCH_LIGHT_NOUN.test(normalized)) return '';
  const verb = match[1];
  let body = match[2]
    .replace(/\b(?:de|het|een)\b/g, ' ').replace(/\balle\b/g, 'all')
    .replace(/\bhelderheid\b/g, 'brightness').replace(/\bprocent\b/g, 'percent')
    .replace(/\bkleurtemperatuur\b/g, 'color temperature')
    .replace(/\bwarm wit\b/g, 'warm white').replace(/\b(?:koud|koel) wit\b/g, 'cool white')
    .replace(/\bneutraal wit\b/g, 'neutral white').replace(/\bdaglicht\b/g, 'daylight')
    .replace(/\b(?:op|naar) (\d{1,3} percent)\b/g, '$1')
    .replace(new RegExp(`\\b(?:naar|op|in) (${DUTCH_COLOUR_WORDS})\\b`, 'g'), (_, word) => `to ${DUTCH_COLOURS[word]}`);
  if (verb === 'maak') {
    body = body.replace(new RegExp(`\\b(${DUTCH_COLOUR_WORDS})\\s*$`), (_, word) => `to ${DUTCH_COLOURS[word]}`);
  }
  body = body.replace(/\baan\s*$/, 'on').replace(/\buit\s*$/, 'off');
  if (verb === 'schakel') body = body.replace(/\bin\s*$/, 'on');
  body = body.replace(/\b(\w+)verlichting\b/g, '$1 lights').replace(/\bverlichting\b/g, 'lights')
    .replace(/\blampen\b/g, 'lamps').replace(/\blichten\b/g, 'lights').replace(/\blicht\b/g, 'light');
  return `${DUTCH_VERBS[verb]} ${body.replace(/\s+/g, ' ').trim()}`;
}

function parseLightCommand(text) {
  const raw = normalize(String(text ?? '').slice(0, 300).replace(/%/g, ' percent '));
  const normalized = translateDutch(raw) ?? raw;
  const match = /^(?:(?:hey|ok|okay)\s+)?(?:(?:frost|athena)\s+)?(?:please\s+)?(turn|switch|set|make|put|change|toggle|dim|activate|apply)\b\s*(.*)$/
    .exec(normalized);
  if (!match || HARD_EXCLUDED.test(normalized)) return null;
  if (SOFT_EXCLUDED.test(normalized) && !LIGHT_NOUN.test(normalized)) return null;
  const verb = match[1];
  let body = match[2];
  const take = (pattern) => {
    const found = pattern.exec(body);
    if (!found) return null;
    const before = body.slice(0, found.index);
    body = `${before} ${body.slice(found.index + found[0].length)}`;
    return { found, explicitTo: /(?:^|\s)to\s*$/.test(before) };
  };
  let action = null;
  let value = null;
  if (/\bscenes?\b/.test(body)) {
    take(/\bscenes?\b/);
    action = 'scene';
  } else {
    const percent = take(/\b(\d{1,3}) percent\b/) || take(/\bbrightness (?:to |at |of )?(\d{1,3})\b/)
      || (['dim', 'set'].includes(verb) ? take(/\bto (\d{1,3})$/) : null);
    if (percent) {
      value = Number(percent.found[1]);
      action = value >= 0 && value <= 100 ? 'brightness' : 'invalid';
    }
  }
  if (!action) {
    const kelvin = take(/\b(\d{4}) ?k(?:elvin)?\b/);
    if (kelvin) {
      value = Number(kelvin.found[1]);
      action = value >= 1500 && value <= 10000 ? 'color_temp' : 'invalid';
    }
  }
  if (!action) {
    body = body.replace(/\bcolou?r temperature\b/, ' ');
    const leadingOnOff = /^\s*(on|off)\b/;
    const trailingOnOff = /\b(on|off)\s*$/;
    const onOff = leadingOnOff.exec(body) || trailingOnOff.exec(body);
    const temperature = TEMPERATURE_PATTERN.exec(body);
    const colour = COLOUR_PATTERN.exec(body);
    const asParameter = (found) => found && (!onOff || /(?:^|\s)to\s*$/.test(body.slice(0, found.index)));
    if (asParameter(temperature)) {
      take(TEMPERATURE_PATTERN);
      action = 'color_temp';
      value = TEMPERATURES[temperature[1]];
    } else if (asParameter(colour)) {
      take(COLOUR_PATTERN);
      action = 'color';
      value = colour[1];
    } else if (onOff) {
      take(leadingOnOff.test(body) ? leadingOnOff : trailingOnOff);
      action = onOff[1];
    } else if (verb === 'toggle') {
      action = 'toggle';
    } else if (verb === 'dim') {
      action = 'needs_value';
    }
  }
  if (!action) return null;
  const words = body.split(/\s+/).filter(Boolean).filter(word => !STOP.has(word));
  const nouns = words.filter(word => NOUNS.has(word));
  const number = /\ball\b/.test(body) || nouns.some(word => word.endsWith('s')) ? 'plural'
    : nouns.length ? 'singular' : 'none';
  return {
    verb, action, value, number,
    phrases: [words.filter(word => !NOUNS.has(word)), words],
  };
}

function buildRegistry(raw, now = Date.now()) {
  if (raw?.aliasesAvailable !== true) throw new Error('Home Assistant aliases unavailable');
  const states = Array.isArray(raw?.states) ? raw.states : null;
  if (!states) throw new Error('Home Assistant registry unavailable');
  // HA's entity and area registry lists always carry an `aliases` array; a
  // missing or malformed one means the inventory is incomplete, so uniqueness
  // cannot be proven.
  const rawEntities = Array.isArray(raw.entityRegistry) ? raw.entityRegistry : [];
  const rawAreas = Array.isArray(raw.areaRegistry) ? raw.areaRegistry : [];
  const badEntity = rawEntities.some(item => typeof item?.entity_id === 'string'
    && CONTROL_DOMAINS.has(item.entity_id.split('.')[0]) && !Array.isArray(item.aliases));
  if (badEntity || rawAreas.some(area => !Array.isArray(area?.aliases))) {
    throw new Error('Home Assistant aliases incomplete');
  }
  const entityRegistry = new Map((Array.isArray(raw.entityRegistry) ? raw.entityRegistry : []).map(item => [item.entity_id, item]));
  const devices = new Map((Array.isArray(raw.deviceRegistry) ? raw.deviceRegistry : []).map(item => [item.id, item]));
  const entities = [];
  for (const state of states) {
    const id = state?.entity_id;
    if (typeof id !== 'string' || !ENTITY_ID.test(id) || !CONTROL_DOMAINS.has(id.split('.')[0])) continue;
    const registered = entityRegistry.get(id) || {};
    const name = state.attributes?.friendly_name || registered.name || registered.original_name || id;
    const names = [name, ...(Array.isArray(registered.aliases) ? registered.aliases : []),
      id.split('.')[1], id].map(normalize).filter(Boolean);
    const members = id.startsWith('light.') && Array.isArray(state.attributes?.entity_id)
      ? state.attributes.entity_id.filter(member => typeof member === 'string') : null;
    entities.push({
      id, domain: id.split('.')[0], name: String(name), members,
      names: [...new Set(names)].map(item => item.split(' ')),
      areaId: registered.area_id || devices.get(registered.device_id)?.area_id || null,
      deviceId: typeof registered.device_id === 'string' ? registered.device_id : null,
      platform: typeof registered.platform === 'string' ? registered.platform : null,
    });
  }
  const areas = (Array.isArray(raw.areaRegistry) ? raw.areaRegistry : [])
    .filter(area => typeof area?.area_id === 'string' && area.name)
    .map(area => ({
      id: area.area_id, name: String(area.name),
      names: [...new Set([area.name, ...(Array.isArray(area.aliases) ? area.aliases : [])].map(normalize).filter(Boolean))]
        .map(item => item.split(' ')),
    }));
  return { entities, areas, aliasesAvailable: true, loadedAt: now };
}

function scoreNames(phrase, names, exact, subset) {
  let best = 0;
  let isExact = false;
  for (const name of names) {
    if (phrase.length === name.length && phrase.every((token, index) => token === name[index])) {
      return { score: exact, exact: true };
    }
    if (phrase.every(token => name.includes(token))) {
      const score = subset + (40 * phrase.length) / name.length;
      if (score > best) { best = score; isExact = false; }
    }
  }
  return { score: best, exact: isExact };
}

function resolveTarget(registry, command) {
  const phrases = command.phrases.filter(phrase => phrase.length);
  if (!command.phrases[0].length) return { kind: 'unspecified' };
  const scene = command.action === 'scene';
  const switchable = ['on', 'off', 'toggle'].includes(command.action);
  const candidates = [];
  for (const entity of registry.entities) {
    if (scene ? entity.domain !== 'scene' : (entity.domain === 'scene' || (entity.domain === 'switch' && !switchable))) continue;
    candidates.push({ kind: 'entity', ref: entity, names: entity.names, exact: 100, subset: 50 });
  }
  if (!scene) {
    for (const area of registry.areas) {
      if (registry.entities.some(entity => entity.areaId === area.id && entity.domain === 'light')) {
        candidates.push({ kind: 'area', ref: area, names: area.names, exact: 95, subset: 45 });
      }
    }
  }
  const scored = [];
  for (const candidate of candidates) {
    let best = { score: 0, exact: false };
    for (const phrase of phrases) {
      const current = scoreNames(phrase, candidate.names, candidate.exact, candidate.subset);
      if (current.score > best.score) best = current;
    }
    if (best.score > 0) scored.push({ ...best, candidate });
  }
  if (!scored.length) return { kind: 'none' };
  scored.sort((left, right) => right.score - left.score);
  const top = scored[0];
  if (top.candidate.kind === 'area') {
    // A light group in the area that the phrase names is the intended target
    // rather than every light in the area.
    const area = top.candidate.ref;
    const inArea = new Set(registry.entities.filter(entity => entity.areaId === area.id).map(entity => entity.id));
    const groups = scored.filter(item => item.candidate.kind === 'entity' && item.candidate.ref.members?.length
      && (inArea.has(item.candidate.ref.id) || item.candidate.ref.members.some(member => inArea.has(member))));
    if (groups.length) {
      const best = groups.filter(item => item.score === groups[0].score);
      // A group stands in for the area only when it covers every individual
      // light there, or the request names a single light. Plural/"all"
      // requests keep area targeting; anything else is ambiguous.
      const individual = registry.entities.filter(entity => entity.areaId === area.id
        && entity.domain === 'light' && !entity.members?.length).map(entity => entity.id);
      const covers = best.length === 1 && individual.every(id => best[0].candidate.ref.members.includes(id));
      if (covers || command.number === 'singular') {
        return best.length > 1 ? { kind: 'ambiguous', matches: best.map(item => item.candidate) }
          : { kind: 'found', match: best[0].candidate };
      }
      if (command.number !== 'plural') {
        return { kind: 'ambiguous', matches: [top.candidate, ...best.map(item => item.candidate)] };
      }
    }
  }
  const rivals = scored.filter(item => item.score === top.score);
  if (rivals.length > 1) return { kind: 'ambiguous', matches: rivals.map(item => item.candidate) };
  return { kind: 'found', match: top.candidate };
}

function stateKey(state) {
  return JSON.stringify([state.state, ...WATCHED_ATTRIBUTES.map(name => state.attributes?.[name])]);
}

function watchedSnapshot(states) {
  return new Map(states.filter(state => typeof state?.entity_id === 'string'
    && WATCHED_DOMAINS.has(state.entity_id.split('.')[0])).map(state => [state.entity_id, stateKey(state)]));
}

function assertLightMembers(members) {
  if (members.some(member => typeof member !== 'string' || !ENTITY_ID.test(member) || !member.startsWith('light.'))) {
    throw new Error('Light group membership unavailable');
  }
}

function leaves(id, byId, depth = 0, seen = new Set()) {
  const members = byId.get(id)?.attributes?.entity_id;
  if (seen.has(id) || depth > 5) throw new Error('Light group membership unavailable');
  seen.add(id);
  if (id.startsWith('light.') && Array.isArray(members) && members.length) {
    assertLightMembers(members);
    return members.flatMap(member => leaves(member, byId, depth + 1, new Set(seen)));
  }
  return [id];
}

// Hue scenes and the room/zone grouped light share one HA device (the Hue
// group). A scene only recalls lights of its own group, so the grouped light's
// registered member entities bound the HA-visible effects. Linkage is by
// registry device id, never by name; any gap returns null (fail closed).
function hueSceneEffects(sceneId, entities, byId) {
  const scene = entities.find(entity => entity.id === sceneId);
  if (!scene || scene.platform !== 'hue' || !scene.deviceId) return null;
  const groups = entities.filter(entity => entity.domain === 'light' && entity.platform === 'hue'
    && entity.deviceId === scene.deviceId && byId.get(entity.id)?.attributes?.is_hue_group === true);
  if (groups.length !== 1) return null;
  const attributes = byId.get(groups[0].id)?.attributes;
  if (['unavailable', 'unknown'].includes(byId.get(groups[0].id)?.state)) return null;
  const members = attributes?.entity_id;
  if (!Array.isArray(members) || !members.length || !Array.isArray(attributes.lights)
      || members.length < attributes.lights.length) return null;
  const registered = new Map(entities.map(entity => [entity.id, entity]));
  if (members.some(id => typeof id !== 'string' || !ENTITY_ID.test(id) || id.split('.')[0] !== 'light'
      || registered.get(id)?.platform !== 'hue' || !byId.has(id))) return null;
  return members;
}

function expandAll(id, byId, out = new Set(), depth = 0) {
  if (out.has(id) || depth > 5) return out;
  out.add(id);
  const members = byId.get(id)?.attributes?.entity_id;
  if (id.startsWith('light.') && Array.isArray(members)) {
    assertLightMembers(members);
    for (const member of members) expandAll(member, byId, out, depth + 1);
  }
  return out;
}

function capabilityModes(id, byId) {
  const own = byId.get(id)?.attributes?.supported_color_modes;
  if (Array.isArray(own)) return new Set(own);
  if (!id.startsWith('light.')) return new Set();
  const union = new Set();
  for (const leaf of leaves(id, byId)) {
    for (const mode of byId.get(leaf)?.attributes?.supported_color_modes || []) union.add(mode);
  }
  return union;
}

function supports(action, id, byId) {
  if (['on', 'off', 'toggle', 'scene'].includes(action)) return true;
  if (!id.startsWith('light.')) return false;
  const modes = capabilityModes(id, byId);
  if (action === 'brightness') return [...modes].some(mode => BRIGHTNESS_MODES.has(mode));
  if (action === 'color_temp') return modes.has('color_temp');
  return [...modes].some(mode => COLOUR_MODES.has(mode));
}

function summarize(state) {
  const attributes = state?.attributes || {};
  return { state: state?.state ?? null, brightness: attributes.brightness ?? null,
    colorTempKelvin: attributes.color_temp_kelvin ?? null, rgbColor: attributes.rgb_color ?? null,
    colorMode: attributes.color_mode ?? null };
}

function nameList(names) {
  const unique = [...new Set(names)];
  if (unique.length <= 3) return unique.join(', ').replace(/, ([^,]*)$/, unique.length > 1 ? ' and $1' : ', $1');
  return `${unique.slice(0, 3).join(', ')} and ${unique.length - 3} more`;
}

function assertSafeCall(domain, service, data) {
  const ids = Array.isArray(data?.entity_id) ? data.entity_id : [];
  if (!ALLOWED_SERVICES[domain]?.has(service) || !ids.length || ids.length > MAX_TARGETS
      || ids.some(id => typeof id !== 'string' || !ENTITY_ID.test(id) || id.split('.')[0] !== domain)) {
    throw new Error('Unsafe light service call refused');
  }
}

function expectedState(action, id, byId, before) {
  const preState = before.get(id)?.state;
  return action === 'toggle' ? (preState === 'on' ? 'off' : 'on')
    : (action === 'off' ? 'off' : 'on');
}

function checkLeaf(command, id, state, expected) {
  if (!state) return { ok: false, reason: 'missing' };
  if (['unavailable', 'unknown'].includes(state.state)) return { ok: false, reason: state.state };
  if (command.action === 'on' || command.action === 'off' || command.action === 'toggle') {
    return { ok: state.state === expected, reason: state.state === expected ? '' : `still ${state.state}` };
  }
  if (command.action === 'brightness' && command.value === 0) {
    return { ok: state.state === 'off', reason: `still ${state.state}` };
  }
  if (state.state !== 'on') return { ok: false, reason: `still ${state.state}` };
  const attributes = state.attributes || {};
  const modes = new Set(attributes.supported_color_modes || []);
  if (command.action === 'brightness') {
    if (![...modes].some(mode => BRIGHTNESS_MODES.has(mode))) return { skip: true };
    const target = Math.max(1, Math.round((command.value * 255) / 100));
    return { ok: Number.isFinite(attributes.brightness) && Math.abs(attributes.brightness - target) <= 6, reason: 'brightness differs' };
  }
  if (command.action === 'color_temp') {
    if (!modes.has('color_temp')) return { skip: true };
    let target = command.value;
    if (Number.isFinite(attributes.min_color_temp_kelvin)) target = Math.max(target, attributes.min_color_temp_kelvin);
    if (Number.isFinite(attributes.max_color_temp_kelvin)) target = Math.min(target, attributes.max_color_temp_kelvin);
    return { ok: attributes.color_mode === 'color_temp' && Number.isFinite(attributes.color_temp_kelvin)
      && Math.abs(attributes.color_temp_kelvin - target) <= 250, reason: 'colour temperature differs' };
  }
  if (![...modes].some(mode => COLOUR_MODES.has(mode))) return { skip: true };
  const wanted = COLOURS[command.value];
  const actual = attributes.rgb_color;
  const distance = Array.isArray(actual) && actual.length >= 3
    ? Math.hypot(actual[0] - wanted[0], actual[1] - wanted[1], actual[2] - wanted[2]) : Infinity;
  return { ok: distance <= 90, reason: 'colour differs' };
}

function createLightRouter({ ha, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  ttlMs = REGISTRY_TTL_MS, verifyAttempts = 4, verifyDelayMs = 500, onWarning = () => {} }) {
  let cache = null;
  let loading = null;

  async function registry(signal, force = false) {
    if (!force && cache && now() - cache.loadedAt < ttlMs) return cache;
    if (!loading) {
      loading = (async () => {
        const fresh = buildRegistry(await ha.loadRegistry({ signal }), now());
        cache = fresh;
        return fresh;
      })().finally(() => { loading = null; });
    }
    return loading;
  }

  const reply = (status, answer, extra = {}) => ({ handled: true, status, answer, verified: false,
    deviceChanges: 0, effectUnknown: false, noChange: true, ...extra });

  async function handle(text, { signal } = {}) {
    const command = parseLightCommand(text);
    if (!command) return { handled: false };
    const subject = command.action === 'scene' ? 'scene' : 'light';
    if (command.action === 'invalid') return reply('invalid', 'That value is out of range. Brightness is 0 to 100 percent and colour temperature 1500 to 10000 kelvin.');
    if (command.action === 'needs_value') return reply('needs_clarification', 'How bright should it be, in percent?');
    let current;
    let resolution;
    let states;
    for (const refresh of [false, true]) {
      try { current = await registry(signal, refresh); } catch (error) {
        signal?.throwIfAborted();
        return reply('registry_unavailable', 'I cannot read the Home Assistant light registry, so I changed nothing.', { error: error.message });
      }
      resolution = resolveTarget(current, command);
      if (resolution.kind === 'none' && !refresh) continue;
      if (resolution.kind === 'found') {
        try { states = await ha.states({ signal }); } catch (error) {
          signal?.throwIfAborted();
          return reply('states_unavailable', 'I cannot read the current light states, so I changed nothing.', { error: error.message });
        }
        const live = new Set(states.map(state => state?.entity_id));
        const stale = resolution.match.kind === 'entity' && !live.has(resolution.match.ref.id);
        if (stale && !refresh) continue;
        if (stale) return reply('not_found', `I can't find that ${subject}.`);
      }
      break;
    }
    if (resolution.kind === 'unspecified') return reply('needs_clarification', `Which ${subject} do you mean?`);
    if (resolution.kind === 'none') return reply('not_found', `I can't find that ${subject}.`);
    if (resolution.kind === 'ambiguous') {
      const names = resolution.matches.slice(0, 3).map(match => match.ref.name);
      return reply('needs_clarification', `Which ${subject} do you mean: ${names.join(' or ')}?`);
    }
    return execute(command, resolution.match, states, signal);
  }

  async function execute(command, match, states, signal) {
    const byId = new Map(states.filter(state => typeof state?.entity_id === 'string').map(state => [state.entity_id, state]));
    const display = id => byId.get(id)?.attributes?.friendly_name || id;
    const notes = [];
    let targets;
    try {
      if (match.kind === 'area') {
        const inArea = cache.entities.filter(entity => entity.areaId === match.ref.id && entity.domain === 'light'
          && byId.has(entity.id)).map(entity => entity.id);
        const covered = new Set(inArea.flatMap(id => [...expandAll(id, byId)].filter(member => member !== id)));
        targets = inArea.filter(id => !covered.has(id));
      } else {
        targets = [match.ref.id];
      }
      const usable = [];
      for (const id of targets) {
        const targetState = byId.get(id)?.state;
        if (targetState === 'unavailable' || (targetState === 'unknown' && !id.startsWith('scene.'))) {
          if (match.kind === 'entity') return reply('unavailable', `${display(id)} is unavailable, so I changed nothing.`);
          notes.push(`${display(id)} is unavailable`);
        } else if (!supports(command.action, id, byId)) {
          if (match.kind === 'entity') {
            return reply('unsupported', `${display(id)} does not support that, so I changed nothing.`);
          }
          notes.push(`${display(id)} does not support that`);
        } else usable.push(id);
      }
      targets = usable;
    } catch (error) {
      return reply('failed', 'I cannot verify that light group, so I changed nothing.', { error: error.message });
    }
    if (!targets.length) return reply('unsupported', 'None of those lights can do that, so I changed nothing.');

    const allowed = new Set();
    let calls;
    try {
      for (const id of targets) for (const member of expandAll(id, byId)) allowed.add(member);
      if (command.action === 'scene') {
        const sceneState = byId.get(targets[0]);
        let effects;
        try { effects = ha.sceneEffects ? await ha.sceneEffects(sceneState, { signal }) : sceneState?.attributes?.entity_id; }
        catch { effects = null; }
        if (!Array.isArray(effects) || !effects.length) effects = hueSceneEffects(targets[0], cache.entities, byId);
        if (!Array.isArray(effects) || !effects.length
            || effects.some(id => typeof id !== 'string' || !ENTITY_ID.test(id) || !['light', 'switch'].includes(id.split('.')[0])
              || !byId.has(id))) {
          return reply('scene_unverified', `I can't confirm everything ${display(targets[0])} changes, or it touches more than lights and switches, so I did not run it.`);
        }
        for (const id of effects) for (const member of expandAll(id, byId)) allowed.add(member);
      }
      const byDomain = new Map();
      for (const id of targets) {
        const domain = id.split('.')[0];
        byDomain.set(domain, [...(byDomain.get(domain) || []), id]);
      }
      calls = [...byDomain].flatMap(([domain, allIds]) => {
        const batches = [];
        for (let index = 0; index < allIds.length; index += MAX_TARGETS) batches.push(allIds.slice(index, index + MAX_TARGETS));
        return batches.map(ids => {
          const data = { entity_id: ids };
          let service = 'turn_on';
          if (command.action === 'off' || (command.action === 'brightness' && command.value === 0)) service = 'turn_off';
          else if (command.action === 'toggle') service = 'toggle';
          else if (command.action === 'brightness') data.brightness_pct = command.value;
          else if (command.action === 'color_temp') data.color_temp_kelvin = command.value;
          else if (command.action === 'color') data.rgb_color = [...COLOURS[command.value]];
          assertSafeCall(domain, service, data);
          return { domain, service, data };
        });
      });
    } catch (error) {
      return reply('failed', 'I could not build a safe command, so I changed nothing.', { error: error.message });
    }

    signal?.throwIfAborted();
    const before = new Map(states.map(state => [state.entity_id, state]));
    const watchedBefore = watchedSnapshot(states);
    const priorStates = Object.fromEntries([...allowed].filter(id => byId.has(id)).map(id => [id, summarize(byId.get(id))]));
    let dispatchError = null;
    for (const call of calls) {
      try { await ha.callService(call.domain, call.service, call.data, { signal }); }
      catch (error) { dispatchError = error; break; }
    }
    let after;
    let changed = [];
    let verification = { checks: [], skipped: [] };
    for (let attempt = 0; attempt < Math.max(1, verifyAttempts); attempt++) {
      if (attempt) await sleep(verifyDelayMs);
      try { after = await ha.states({ signal: undefined }); } catch { after = null; break; }
      const afterById = new Map(after.map(state => [state.entity_id, state]));
      verification = { checks: [], skipped: [] };
      for (const id of targets) {
        if (command.action === 'scene') {
          const moved = before.get(id)?.state !== afterById.get(id)?.state;
          verification.checks.push({ id, ok: moved, reason: moved ? '' : 'activation not confirmed' });
          continue;
        }
        const expected = expectedState(command.action, id, byId, before);
        let leafIds;
        try { leafIds = leaves(id, byId); } catch { leafIds = [id]; }
        for (const leaf of new Set(leafIds)) {
          const result = checkLeaf(command, leaf, afterById.get(leaf), expected);
          if (result.skip) verification.skipped.push(leaf);
          else verification.checks.push({ id: leaf, ...result });
        }
      }
      if (!dispatchError && verification.checks.length && verification.checks.every(check => check.ok)) break;
    }
    if (!after) {
      return { handled: true, status: 'unverified', verified: false, effectUnknown: true, noChange: false, deviceChanges: 0,
        calls, targets, priorStates, answer: 'I sent the command but cannot read the states back to confirm it.' };
    }
    const watchedAfter = watchedSnapshot(after);
    changed = [...watchedAfter].filter(([id, key]) => watchedBefore.has(id) && watchedBefore.get(id) !== key).map(([id]) => id);
    const unexpected = changed.filter(id => !allowed.has(id));
    const failed = verification.checks.filter(check => !check.ok);
    const verified = !dispatchError && !unexpected.length && !failed.length && verification.checks.length > 0;
    const names = targets.map(display);
    const target = nameList(names);
    let answer;
    let status;
    if (verified) {
      status = 'verified';
      const done = { on: 'on', off: 'off', toggle: 'toggled', scene: 'activated',
        brightness: command.value === 0 ? 'off' : `at ${command.value} percent`,
        color_temp: 'set to the requested colour temperature', color: `set to ${command.value}` }[command.action];
      answer = `Done. ${target} ${names.length > 1 ? 'are' : 'is'} ${done}.`;
      if (notes.length) answer += ` Skipped: ${notes.join('; ')}.`;
    } else if (dispatchError) {
      status = 'failed';
      answer = `I could not complete that: Home Assistant did not accept the command for ${target}. Check the light state before repeating it.`;
    } else if (unexpected.length) {
      status = 'unexpected_effect';
      answer = `${target} changed, but ${nameList(unexpected.map(display))} also changed unexpectedly. Check the devices before repeating it.`;
    } else {
      status = 'partial';
      const detail = failed.slice(0, 3).map(check => `${display(check.id)} (${check.reason})`).join(', ');
      answer = `I sent it, but could not confirm ${detail || 'the result'}.`;
    }
    return { handled: true, status, answer, verified, deviceChanges: changed.length, effectUnknown: !verified,
      noChange: false, targets, calls, priorStates, warnings: notes, unexpectedChanges: unexpected,
      verification: { checks: verification.checks, skipped: verification.skipped } };
  }

  return { handle, parse: parseLightCommand, invalidate: () => { cache = null; } };
}

module.exports = { createLightRouter, parseLightCommand, buildRegistry, resolveTarget, normalize, REGISTRY_TTL_MS };
