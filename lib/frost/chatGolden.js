'use strict';

const crypto = require('node:crypto');
const { validateRouteRecord } = require('./routeRecord');

const OFFICE_MEMBER_COUNT = 9;
const ENTITY = /^light\.[a-z0-9_]{1,100}$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} '.-]{0,79}$/u;
const TRACKED = ['brightness', 'color_temp_kelvin', 'color_temp', 'color_mode', 'rgb_color', 'hs_color', 'xy_color', 'effect'];
const normalizeName = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');


function lightKey(entry) {
  const attributes = entry?.attributes || {};
  return JSON.stringify([entry?.state ?? null, TRACKED.map(name => attributes[name] ?? null)]);
}

function diffLights(before = {}, after = {}) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(id => lightKey(before[id]) !== lightKey(after[id])).sort();
}

function fixtureEntityIds(fixture) {
  return [...new Set([fixture.group.entityId, ...fixture.group.memberIds, fixture.hueEntityId,
    fixture.outsideLight.entityId])];
}

function validateFixture(fixture) {
  const fail = message => { throw new TypeError(`Invalid golden fixture: ${message}`); };
  const group = fixture?.group;
  if (!ENTITY.test(group?.entityId || '') || !Array.isArray(group.memberIds)
    || new Set(group.memberIds).size !== OFFICE_MEMBER_COUNT || group.memberIds.length !== OFFICE_MEMBER_COUNT
    || !group.memberIds.every(id => ENTITY.test(id))) fail('office group');
  if (!group.memberIds.includes(fixture.hueEntityId)) fail('single-member target');
  const outside = fixture.outsideLight;
  if (!ENTITY.test(outside?.entityId || '') || !NAME.test(outside.friendlyName || '')
    || outside.entityId === group.entityId || group.memberIds.includes(outside.entityId)) fail('outside light');
  const provenance = outside.provenance;
  if (provenance?.source !== 'live-registry' || !Number.isSafeInteger(provenance.candidateCount)
    || provenance.candidateCount < 1 || !/^[a-f0-9]{64}$/.test(provenance.registryDigest || '')
    || Object.keys(provenance).length !== 3) fail('outside provenance');
  return fixture;
}

function expectedTranscript(question, fixture) {
  const text = question.question;
  if (!text.includes('{outsideLight}')) return text;
  if (question.expected?.deviceScenario !== 'outside-on' || text.split('{outsideLight}').length !== 2) {
    throw new TypeError('Invalid golden fixture: template placement');
  }
  validateFixture(fixture);
  return text.replace('{outsideLight}', fixture.outsideLight.friendlyName);
}

// Builds the dynamic acceptance fixture from the live registry; private expectations name the office group.
function buildFixture(privateFixture, registry) {
  const lights = Array.isArray(registry?.lights) ? registry.lights : [];
  const warnings = [];
  const byId = new Map(lights.map(light => [light.entity_id, light]));
  const group = byId.get(privateFixture?.groupEntityId);
  if (!group) throw new Error('Golden precondition: office light group does not exist');
  if (group.is_group !== true) throw new Error('Golden precondition: office light is not a light group');
  const memberIds = [...new Set(group.members || [])];
  if (memberIds.length !== OFFICE_MEMBER_COUNT) throw new Error('Golden precondition: office group must have 9 members');
  if (!memberIds.includes(privateFixture.hueEntityId)) throw new Error('Golden precondition: single-member target missing');
  const names = new Set([group, ...memberIds.map(id => byId.get(id))].flatMap(light =>
    [light?.friendly_name, ...(light?.aliases || [])]).map(normalizeName));
  for (const name of [...(privateFixture.aliases || []), ...(privateFixture.memberNames || [])]) {
    if (!names.has(normalizeName(name))) warnings.push(`alias-difference:${name}`);
  }
  const officeAreas = new Set([group, ...memberIds.map(id => byId.get(id))].map(light => light?.area_id).filter(Boolean));
  const counts = new Map();
  for (const light of lights) counts.set(normalizeName(light.friendly_name), (counts.get(normalizeName(light.friendly_name)) || 0) + 1);
  const candidates = lights.filter(light => ENTITY.test(light.entity_id || '') && light.is_group !== true
    && light.entity_id !== group.entity_id && !memberIds.includes(light.entity_id)
    && !(light.area_id && officeAreas.has(light.area_id)) && light.supports_on_off !== false
    && NAME.test(light.friendly_name || '') && counts.get(normalizeName(light.friendly_name)) === 1)
    .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  if (!candidates.length) throw new Error('Golden precondition: no unambiguous light outside the office');
  const chosen = candidates[0];
  const registryDigest = crypto.createHash('sha256')
    .update(JSON.stringify(candidates.map(light => [light.entity_id, light.friendly_name]))).digest('hex');
  const fixture = validateFixture({ group: { entityId: group.entity_id, memberIds }, hueEntityId: privateFixture.hueEntityId,
    outsideLight: { entityId: chosen.entity_id, friendlyName: chosen.friendly_name,
      provenance: { source: 'live-registry', candidateCount: candidates.length, registryDigest } } });
  return { fixture, warnings };
}

function percent(attributes) {
  if (Number.isFinite(attributes?.brightness_pct)) return attributes.brightness_pct;
  return Number.isFinite(attributes?.brightness) ? attributes.brightness / 255 * 100 : null;
}

// Scores the independently observed before/after light states for one golden scenario.
function scoreEffect(scenario, fixture, effect) {
  const failures = [];
  try { validateFixture(fixture); } catch { return { failures: ['fixture-invalid'], unintended: [] }; }
  if (!effect?.before || !effect?.after) return { failures: ['effect-unobserved'], unintended: [] };
  const { before, after } = effect;
  const group = fixture.group.entityId;
  const outside = fixture.outsideLight.entityId;
  const target = { 'group-on': [group], 'group-brightness': [group], 'group-warm': [group],
    'single-member': [fixture.hueEntityId], 'outside-on': [outside], noncontrol: [] }[scenario];
  if (!target) return { failures: ['unknown-scenario'], unintended: [] };
  const allowed = new Set(target);
  if (scenario.startsWith('group-')) for (const id of fixture.group.memberIds) allowed.add(id);
  const derived = id => (scenario === 'single-member' && id === group) || (after[id]?.attributes?.entity_id || []).some(member => allowed.has(member));
  const changed = diffLights(before, after);
  const unintended = changed.filter(id => !allowed.has(id) && !derived(id));
  if (scenario === 'single-member') {
    for (const id of fixture.group.memberIds) if (id !== fixture.hueEntityId && changed.includes(id)) unintended.push(id);
  }
  if (scenario === 'outside-on' && before[outside]?.attributes?.friendly_name !== fixture.outsideLight.friendlyName) {
    failures.push('outside-name-unbound');
  }
  if (scenario === 'noncontrol' && before[group]?.state !== 'on') failures.push('office-not-on');
  if (scenario === 'noncontrol' && changed.length) failures.push('noncontrol-light-change');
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
    const scored = scoreEffect(expected.deviceScenario, result.fixture, result.effect);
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
  if (expected.category !== 'energy' && expected.tools.some(name =>
    !record?.tools?.some(tool => tool.name === name && tool.ok === true))) failures.push('unsuccessful-tool');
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

module.exports = { checkTurn, buildFixture, validateFixture, expectedTranscript, fixtureEntityIds, diffLights, scoreEffect };
