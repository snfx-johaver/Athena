'use strict';

const crypto = require('node:crypto');
const { validateRouteRecord } = require('./routeRecord');

const OFFICE_MEMBER_COUNT = 9;
const OFFICE_GROUP = 'light.office_joris';
const ENTITY = /^light\.[a-z0-9_]{1,100}$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} '.-]{0,79}$/u;
const TRACKED = ['brightness', 'brightness_pct', 'color_temp_kelvin', 'color_temp', 'color_mode',
  'rgb_color', 'rgbw_color', 'rgbww_color', 'hs_color', 'xy_color', 'white', 'white_value', 'effect'];
const normalizeName = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');


function lightKey(entry) {
  const attributes = entry?.attributes || {};
  return JSON.stringify([entry?.state ?? null, TRACKED.map(name => attributes[name] ?? null)]);
}

function diffLights(before = {}, after = {}) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(id => lightKey(before[id]) !== lightKey(after[id])).sort();
}

function externalLightIds(events = []) {
  if (!Array.isArray(events) || events.length > 10000) throw new TypeError('Invalid external event evidence');
  return new Set(events.filter(event => event?.classification === 'EXTERNAL'
    && event.source === 'home-assistant-state-events' && ENTITY.test(event.entityId || '')
    && Number.isFinite(event.receivedAt)).map(event => event.entityId));
}

function derivedLightIds(lights, targets) {
  const derived = new Set();
  let size;
  do {
    size = derived.size;
    for (const [id, state] of Object.entries(lights)) {
      if (!targets.has(id) && Array.isArray(state?.attributes?.entity_id)
        && state.attributes.entity_id.some(member => targets.has(member) || derived.has(member))) derived.add(id);
    }
  } while (size !== derived.size);
  return derived;
}

function fixtureEntityIds(fixture) {
  return [...new Set([fixture.group.entityId, ...fixture.group.memberIds, fixture.hueEntityId,
    fixture.outsideLight?.entityId].filter(id => typeof id === 'string' && ENTITY.test(id)))];
}

function validateGroup(fixture) {
  const fail = message => { throw new TypeError(`Invalid golden fixture: ${message}`); };
  const group = fixture?.group;
  if (group?.entityId !== OFFICE_GROUP || !Array.isArray(group.memberIds)
    || new Set(group.memberIds).size !== OFFICE_MEMBER_COUNT || group.memberIds.length !== OFFICE_MEMBER_COUNT
    || !group.memberIds.every(id => typeof id === 'string' && ENTITY.test(id) && id !== group.entityId)) fail('office group');
  return group;
}

function validateSingle(fixture) {
  const group = validateGroup(fixture);
  if (!group.memberIds.includes(fixture.hueEntityId)) throw new TypeError('Invalid golden fixture: single-member target');
}

function validateOutside(fixture) {
  const fail = message => { throw new TypeError(`Invalid golden fixture: ${message}`); };
  const group = validateGroup(fixture);
  const outside = fixture.outsideLight;
  if (!ENTITY.test(outside?.entityId || '') || !NAME.test(outside.friendlyName || '')
    || outside.entityId === group.entityId || group.memberIds.includes(outside.entityId)) fail('outside light');
  const provenance = outside.provenance;
  if (provenance?.source !== 'live-registry' || !Number.isSafeInteger(provenance.candidateCount)
    || provenance.candidateCount < 1 || !/^[a-f0-9]{64}$/.test(provenance.registryDigest || '')
    || Object.keys(provenance).length !== 3) fail('outside provenance');
}

function validateFixture(fixture) {
  validateSingle(fixture);
  validateOutside(fixture);
  return fixture;
}

function validateScenario(fixture, scenario) {
  validateGroup(fixture);
  if (scenario === 'single-member') validateSingle(fixture);
  if (scenario === 'outside-on') validateOutside(fixture);
}

function expectedTranscript(question, fixture) {
  const text = question.question;
  if (!text.includes('{outsideLight}')) return text;
  if (question.expected?.deviceScenario !== 'outside-on' || text.split('{outsideLight}').length !== 2) {
    throw new TypeError('Invalid golden fixture: template placement');
  }
  validateOutside(fixture);
  return text.replace('{outsideLight}', fixture.outsideLight.friendlyName);
}

// Builds the dynamic acceptance fixture from the live registry; private expectations name the office group.
function buildFixture(privateFixture, registry) {
  const lights = Array.isArray(registry?.lights) ? registry.lights : [];
  const warnings = [];
  const byId = new Map(lights.filter(light => light && typeof light === 'object').map(light => [light.entity_id, light]));
  const group = byId.get(OFFICE_GROUP);
  if (!group) throw new Error('Golden precondition: office light group does not exist');
  if (group.is_group !== true) throw new Error('Golden precondition: office light is not a light group');
  const memberIds = Array.isArray(group.members) ? [...new Set(group.members)] : [];
  if (memberIds.length !== OFFICE_MEMBER_COUNT) throw new Error('Golden precondition: office group must have 9 members');
  const readNames = (value, label) => {
    if (!Array.isArray(value)) { warnings.push(`alias-unavailable:${label}`); return []; }
    if (value.some(name => typeof name !== 'string' || !name.trim())) warnings.push(`alias-malformed:${label}`);
    return value.filter(name => typeof name === 'string' && name.trim());
  };
  const names = new Set([group, ...memberIds.map(id => byId.get(id))].flatMap(light =>
    [light?.friendly_name, ...readNames(light?.aliases, light?.entity_id || 'member')])
    .filter(name => typeof name === 'string').map(normalizeName));
  for (const name of [...readNames(privateFixture?.aliases, 'expected-aliases'),
    ...readNames(privateFixture?.memberNames, 'expected-members')]) {
    if (!names.has(normalizeName(name))) warnings.push(`alias-difference:${name}`);
  }
  const officeAreas = new Set([group, ...memberIds.map(id => byId.get(id))].map(light => light?.area_id).filter(Boolean));
  const counts = new Map();
  for (const light of byId.values()) counts.set(normalizeName(light.friendly_name), (counts.get(normalizeName(light.friendly_name)) || 0) + 1);
  const candidates = [...byId.values()].filter(light => ENTITY.test(light.entity_id || '') && light.is_group !== true
    && light.entity_id !== group.entity_id && !memberIds.includes(light.entity_id)
    && !(light.area_id && officeAreas.has(light.area_id)) && light.supports_on_off !== false
    && NAME.test(light.friendly_name || '') && counts.get(normalizeName(light.friendly_name)) === 1)
    .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  const chosen = candidates[0];
  const registryDigest = crypto.createHash('sha256')
    .update(JSON.stringify(candidates.map(light => [light.entity_id, light.friendly_name]))).digest('hex');
  const hueEntityId = memberIds.includes(privateFixture?.hueEntityId) && byId.has(privateFixture.hueEntityId)
    ? privateFixture.hueEntityId : null;
  const fixture = { group: { entityId: group.entity_id, memberIds }, hueEntityId,
    outsideLight: chosen ? { entityId: chosen.entity_id, friendlyName: chosen.friendly_name,
      provenance: { source: 'live-registry', candidateCount: candidates.length, registryDigest } } : null };
  return { fixture, warnings };
}

function percent(attributes) {
  if (Number.isFinite(attributes?.brightness_pct)) return attributes.brightness_pct;
  return Number.isFinite(attributes?.brightness) ? attributes.brightness / 255 * 100 : null;
}

// Scores the independently observed before/after light states for one golden scenario.
function validActuationObservation(observation, turnId) {
  return observation?.source === 'home-assistant-service-events' && observation.complete === true
    && observation.scope === 'all-domains' && typeof turnId === 'string' && turnId.length > 0
    && observation.turnId === turnId && Array.isArray(observation.events) && observation.events.length === 0;
}

function scoreEffect(scenario, fixture, effect, observation, turnId) {
  const failures = [];
  try { validateScenario(fixture, scenario); } catch { return { failures: ['fixture-invalid'], unintended: [] }; }
  if (!effect?.before || !effect?.after) return { failures: ['effect-unobserved'], unintended: [] };
  const { before, after } = effect;
  const group = fixture.group.entityId;
  const outside = fixture.outsideLight?.entityId;
  const target = { 'group-on': [group], 'group-brightness': [group], 'group-warm': [group],
    'single-member': [fixture.hueEntityId], 'outside-on': [outside], noncontrol: [] }[scenario];
  if (!target) return { failures: ['unknown-scenario'], unintended: [] };
  const allowed = new Set(target);
  if (scenario.startsWith('group-')) for (const id of fixture.group.memberIds) allowed.add(id);
  const derivedTargets = new Set(allowed);
  if (scenario === 'single-member') derivedTargets.add(group);
  const derivedIds = derivedLightIds(after, derivedTargets);
  if (scenario === 'single-member') derivedIds.add(group);
  const derived = id => derivedIds.has(id);
  const external = externalLightIds(effect.externalEvents);
  const changed = diffLights(before, after).filter(id => allowed.has(id) || !external.has(id));
  const unintended = changed.filter(id => !allowed.has(id) && !derived(id));
  if (scenario === 'single-member') {
    for (const id of fixture.group.memberIds) if (id !== fixture.hueEntityId && changed.includes(id)) unintended.push(id);
  }
  if (scenario === 'outside-on' && before[outside]?.attributes?.friendly_name !== fixture.outsideLight.friendlyName) {
    failures.push('outside-name-unbound');
  }
  if (scenario === 'noncontrol' && before[group]?.state !== 'on') failures.push('office-not-on');
  if (scenario === 'noncontrol' && changed.length) failures.push('noncontrol-light-change');
  if (scenario === 'noncontrol' && !validActuationObservation(observation, turnId)) failures.push('actuation-unproven-or-observed');
  if (['group-on', 'group-brightness', 'group-warm'].includes(scenario) && after[group]?.state !== 'on') failures.push('group-not-on');
  if (scenario === 'single-member' && after[fixture.hueEntityId]?.state !== 'on') failures.push('member-not-on');
  if (scenario === 'outside-on' && after[outside]?.state !== 'on') failures.push('outside-not-on');
  if (scenario === 'group-brightness') {
    const value = percent(after[group]?.attributes);
    if (value === null || Math.abs(value - 40) > 2) failures.push('brightness-not-40');
  }
  if (scenario === 'group-warm') {
    const attributes = after[group]?.attributes || {};
    const warm = Number.isFinite(attributes.color_temp_kelvin) ? attributes.color_temp_kelvin <= 3500
      : Number.isFinite(attributes.color_temp) && attributes.color_temp >= 286;
    if (!warm) failures.push('not-warm-white');
  }
  if (unintended.length) failures.push('unintended-light-change');
  return { failures, unintended: [...new Set(unintended)] };
}

function checkTurn(question, result, earlierAnswers) {
  const failures = [];
  const { expected } = question;
  if (expected.deviceScenario) {
    const scored = scoreEffect(expected.deviceScenario, result.fixture, result.effect, result.actuationObservation, result.record?.turnId);
    failures.push(...scored.failures);
    try {
      if (result.record?.transcript !== expectedTranscript(question, result.fixture)) failures.push('transcript');
    } catch { failures.push('fixture-invalid'); }
  }
  const record = result.record;
  try { validateRouteRecord(record); } catch { failures.push('missing-or-invalid-record'); }
  if (result.source !== 'telemetry' && result.source !== 'browser-events') failures.push('unproven-source');
  if (/^sample-/.test(record?.turnId || '') || record?.sessionId === 'sample-route-session') failures.push('sample-record');
  if (record?.category !== expected.category) failures.push('category');
  if (record?.status !== 'ok' || record?.stage !== 'done' || !record?.finishedAt) failures.push('outcome');
  if (record?.foreground !== true) failures.push('unexpected-background');
  if (record?.path?.includes('main')) failures.push('main');
  if (record?.deviceChanges !== 0 && expected.category !== 'device') failures.push('unintended-device-change');
  const tools = (record?.tools || []).map(tool => tool.name);
  for (const name of expected.tools) if (!tools.includes(name)) failures.push('missing-tool:' + name);
  if (!expected.tools.length && tools.length) failures.push('unexpected-tools');
  if (expected.noModel && record?.model !== null) failures.push('unexpected-model');
  const answer = String(result.answer || '').trim();
  if (!answer) failures.push('empty-answer');
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (earlierAnswers.some(prior => normalize(prior.answer) === normalize(answer))) {
    failures.push('reused-answer');
  }
  if (expected.answerPattern && !new RegExp(expected.answerPattern, 'i').test(answer)) failures.push('answer-shape');
  if (expected.forbiddenAnswerPattern && new RegExp(expected.forbiddenAnswerPattern, 'i').test(answer)) failures.push('stale-answer');
  if (expected.tools.some(name =>
    !record?.tools?.some(tool => tool.name === name && tool.ok === true))) failures.push('unsuccessful-tool');
  if ((expected.grounded === true || ['current', 'weather', 'energy', 'device', 'time'].includes(expected.category))
    && record?.grounded !== true) failures.push('ungrounded-answer');
  if (expected.category === 'energy' && (/\benergy\s+unavailable\b/i.test(answer)
    || !/\d[\d.,]*\s*kwh\b/i.test(answer))) failures.push('missing-energy-answer');
  if (expected.category === 'current') {
    const sources = (result.grounding || []).filter(item => {
      try { return ['http:', 'https:'].includes(new URL(item.url).protocol) && item.title?.trim() && item.content?.trim(); }
      catch { return false; }
    });
    if (!record?.grounded || !sources.length) failures.push('missing-current-sources');
    if (!sources.some(source => normalize(answer).includes(normalize(source.title))
      || normalize(answer).includes(new URL(source.url).hostname.toLowerCase()))) failures.push('unnamed-current-source');
  }
  if (expected.category === 'weather' && (!record?.grounded || !(result.grounding || []).some(item =>
    item.kind === 'weather' && item.stale === false && Number.isFinite(item.current?.temperatureC)
      && Array.isArray(item.days) && item.days.length > 0))) failures.push('missing-weather-data');
  if (expected.category === 'weather' && !/\d/.test(answer)) failures.push('missing-weather-answer');
  if (expected.deviceAction && result.deviceVerified !== true) failures.push('device-effect-unverified');
  if (expected.amsterdamHour) {
    const finished = Date.parse(record?.finishedAt);
    if (!Number.isFinite(finished)) failures.push('missing-clock-measurement');
    else {
      const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', hour: '2-digit',
        hourCycle: 'h23' }).format(new Date(finished));
      if (!new RegExp('\\b' + hour + '[:.]\\d{2}\\b').test(answer)) failures.push('amsterdam-hour');
    }
  }
  return failures;
}

module.exports = { checkTurn, buildFixture, validateFixture, validateScenario, expectedTranscript, fixtureEntityIds, diffLights, externalLightIds, derivedLightIds, scoreEffect, validActuationObservation };
