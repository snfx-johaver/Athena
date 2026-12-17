'use strict';

// Foreground household turns (temperature read, light on/off/state, media
// play/pause/state) are answered inside ATHENA through the already configured
// Home Assistant MCP connector. No model, OpenClaw run or subagent is involved.
// Anything unmatched or ambiguous returns null so the caller falls back to chat.

const MCP_TIMEOUT_MS = 4000;
const STOP_WORDS = new Set(['zet', 'doe', 'turn', 'the', 'het', 'een', 'aan', 'uit', 'off', 'light', 'lights', 'licht', 'lamp',
  'lampen', 'lichten', 'please', 'alsjeblieft', 'muziek', 'music', 'media', 'pauzeer', 'pause', 'speel', 'play', 'resume',
  'hervat', 'wat', 'what', 'hoe', 'temperatuur', 'temperature', 'van', 'bij', 'for', 'switch', 'put']);
const AREA_ALIASES = new Map([['kantoor', 'office'], ['werkkamer', 'office'], ['woonkamer', 'living room'],
  ['keuken', 'kitchen'], ['slaapkamer', 'bedroom'], ['badkamer', 'bathroom']]);

const norm = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function areaOf(text) {
  const match = text.match(/\b(?:in|op|van|at|in the)\s+(?:de |het |the |mijn |my )?([a-z0-9 ]{2,40})$/);
  if (!match) return '';
  const area = match[1].replace(/\b(aan|uit|on|off|please|alsjeblieft)\b/g, '').trim();
  const first = area.split(' ')[0];
  return AREA_ALIASES.get(first) ? `${AREA_ALIASES.get(first)} ${area.split(' ').slice(1).join(' ')}`.trim() : area;
}

function parseIntent(raw) {
  const text = norm(raw);
  if (!text || text.length > 160) return null;
  const change = /\b(zet|stel|verhoog|verlaag|set|raise|lower|increase|decrease|change)\b.*\b(graden|degrees|temperatuur|temperature|thermostaat|thermostat|verwarming|heating)\b/.test(text);
  if (change) return null;
  const area = areaOf(text);
  if (/\b(temperatuur|temperature|hoe warm|how warm|how hot|hoe koud|how cold)\b/.test(text)
      && !/\b(buiten|outside|weer|weather)\b/.test(text)) return { kind: 'climate', action: 'state', area };
  const lightWord = /\b(licht|lichten|lamp|lampen|light|lights)\b/.test(text);
  if (lightWord) {
    const on = /\b(aan|on)\b/.test(text);
    const off = /\b(uit|off)\b/.test(text);
    if (on !== off) return { kind: 'light', action: on ? 'on' : 'off', area };
    if (/\b(is|staat|status|are)\b/.test(text) && !on && !off) return { kind: 'light', action: 'state', area };
    return null;
  }
  if (/\b(pauzeer|pauze|pause)\b/.test(text) && /\b(muziek|music|media|speaker|sonos|afspelen|playback)\b/.test(text)) {
    return { kind: 'media', action: 'pause', area };
  }
  if (/\b(speel|speel af|start|play|resume|hervat)\b/.test(text) && /\b(muziek|music|media|speaker|sonos)\b/.test(text)) {
    return { kind: 'media', action: 'play', area };
  }
  return null;
}

function entitiesIn(value, out = []) {
  if (Array.isArray(value)) value.forEach(item => entitiesIn(item, out));
  else if (value && typeof value === 'object') {
    if (typeof value.entity_id === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(value.entity_id)) out.push(value);
    else Object.values(value).forEach(item => entitiesIn(item, out));
  }
  return out;
}

function parseJson(response) {
  if (!response?.ok) return null;
  try { return JSON.parse(response.text); } catch { return null; }
}

function createHouseholdFastPath({ resolveMcp, listTools, callTool, now = Date.now, ttlMs = 60000 } = {}) {
  const cache = new Map();
  async function mcp() {
    const config = resolveMcp?.();
    if (!config?.servers?.length) return null;
    const options = { timeoutMs: MCP_TIMEOUT_MS, bearerToken: config.mcpToken || '' };
    const catalog = await listTools(config.servers, options);
    if (!catalog?.ok || !catalog.routes?.ha_search || !catalog.routes?.ha_get_state) return null;
    const call = async (name, args) => {
      const route = catalog.routes[name];
      return route ? parseJson(await callTool(route, name, args, options)) : null;
    };
    return { call, hasService: Boolean(catalog.routes.ha_call_service) };
  }
  async function find(client, intent) {
    const domain = { climate: 'climate', light: 'light', media: 'media_player' }[intent.kind];
    const phrase = intent.area || intent.text || domain;
    const key = `${domain}|${phrase}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.entities;
    const words = phrase.split(' ').filter(word => word.length >= 3 && !STOP_WORDS.has(word) && !/^\d+$/.test(word));
    const queries = [...new Set([intent.area, ...words].filter(Boolean))].slice(0, 6);
    if (!queries.length) queries.push(domain);
    const found = [];
    for (const query of queries) {
      entitiesIn(await client.call('ha_search', { query, domain_filter: domain, limit: 30 }))
        .filter(entity => entity.entity_id.startsWith(`${domain}.`)).forEach(entity => found.push(entity));
    }
    const unique = [...new Map(found.map(entity => [entity.entity_id, entity])).values()];
    cache.set(key, { at: now(), entities: unique });
    return unique;
  }
  function pick(entities, intent) {
    if (entities.length === 1) return entities[0];
    const hint = norm(intent.area || intent.text);
    const exact = entities.filter(entity => norm(entity.friendly_name || entity.name || '') === hint
      || norm(entity.entity_id.split('.')[1].replace(/_/g, ' ')) === hint);
    if (exact.length === 1) return exact[0];
    // The request names the device plus extra words: take the unique entity whose whole name is spoken.
    const spoken = new Set(hint.split(' '));
    const covered = entities.map(entity => ({ entity, size: norm(label(entity)).split(' ').length }))
      .filter(item => norm(label(item.entity)).split(' ').every(word => spoken.has(word)));
    const best = Math.max(0, ...covered.map(item => item.size));
    const top = covered.filter(item => item.size === best);
    return top.length === 1 ? top[0].entity : null;
  }
  const label = entity => entity.friendly_name || entity.name || entity.entity_id;

  // Returns { text, ms, kind } or null for "fall back to chat".
  return async function tryHousehold(objective, { language = '', signal } = {}) {
    const intent = parseIntent(objective);
    if (!intent) return null;
    intent.text = norm(objective);
    const started = now();
    const dutch = language ? /^nl/i.test(language) : /\b(het|de|zet|aan|uit|wat|hoe|licht|lamp|kantoor|temperatuur|muziek|speel|pauzeer)\b/i.test(objective);
    try {
      if (signal?.aborted) return null;
      const client = await mcp();
      if (!client) return null;
      const entity = pick(await find(client, intent), intent);
      if (!entity) return null;
      const name = label(entity);
      let text = '';
      if (intent.kind === 'climate' || intent.action === 'state') {
        const state = entitiesIn(await client.call('ha_get_state', { entity_id: entity.entity_id }))
          .find(item => item.entity_id === entity.entity_id) || {};
        const attrs = state.attributes || state;
        const current = attrs.current_temperature ?? (intent.kind === 'climate' ? undefined : state.state);
        if (intent.kind === 'climate') {
          if (current === undefined || current === null) return null;
          const unit = attrs.temperature_unit || '°C';
          text = dutch ? `De temperatuur bij ${name} is ${current} ${unit}.` : `The temperature at ${name} is ${current} ${unit}.`;
        } else {
          const raw = String(state.state ?? '');
          if (!raw) return null;
          text = dutch ? `${name} staat ${raw}.` : `${name} is ${raw}.`;
        }
      } else {
        if (!client.hasService) return null;
        const service = intent.kind === 'light' ? (intent.action === 'on' ? 'turn_on' : 'turn_off')
          : (intent.action === 'play' ? 'media_play' : 'media_pause');
        const domain = entity.entity_id.split('.')[0];
        const result = await client.call('ha_call_service', { domain, service, entity_id: entity.entity_id });
        if (!result || result.success === false || result.error) return null;
        const phrases = { turn_on: ['aangezet', 'on'], turn_off: ['uitgezet', 'off'], media_play: ['hervat', 'playing'],
          media_pause: ['gepauzeerd', 'paused'] }[service];
        text = dutch ? `Ik heb ${name} ${phrases[0]}.` : `${name} is now ${phrases[1]}.`;
      }
      return { text, ms: now() - started, kind: intent.kind, action: intent.action, entityId: entity.entity_id };
    } catch {
      return null;
    }
  };
}

module.exports = { createHouseholdFastPath, parseIntent };
