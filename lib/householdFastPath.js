'use strict';

const { projectEvent, readCalendarCollection } = require('./frostCalendar');
const { fromWallTime } = require('../public/utils/siteTime');
const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');
const { resolveResponseLanguage } = require('./responseLanguage');

// Foreground household turns (temperature read, light on/off/state, media
// play/pause/state) are answered inside ATHENA through the already configured
// Home Assistant MCP connector. No model, OpenClaw run or subagent is involved.
// Anything unmatched or ambiguous returns null so the caller falls back to chat.

const MCP_TIMEOUT_MS = 2500;
const SERVICE_TIMEOUT_MS = 15000;
const STOP_WORDS = new Set(['zet', 'doe', 'turn', 'the', 'het', 'een', 'aan', 'uit', 'off', 'light', 'lights', 'licht', 'lamp',
  'lampen', 'lichten', 'please', 'alsjeblieft', 'muziek', 'music', 'media', 'pauzeer', 'pause', 'speel', 'play', 'resume',
  'hervat', 'wat', 'what', 'hoe', 'temperatuur', 'temperature', 'van', 'bij', 'for', 'switch', 'put']);
const AREA_ALIASES = new Map([['kantoor', 'office'], ['werkkamer', 'office'], ['woonkamer', 'living room'],
  ['keuken', 'kitchen'], ['slaapkamer', 'bedroom'], ['badkamer', 'bathroom']]);

const norm = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function validateHouseholdSetting(key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 100) {
    return `${key} must be an object with at most 100 entries`;
  }
  const seen = new Set();
  for (const [area, target] of Object.entries(value)) {
    const normalized = norm(area);
    if (area.length > 100 || !normalized || (key === 'householdAreaAliases' && (normalized.length < 2 || normalized.length > 40))
        || ['__proto__', 'prototype', 'constructor'].includes(area) || seen.has(normalized)) {
      return `${key} contains an invalid or duplicate area name`;
    }
    seen.add(normalized);
    if (typeof target !== 'string' || target.length > 255
        || (key === 'householdAreaAliases' ? !norm(target) || target.length > 100
          : !/^(?:sensor|climate)\.[a-z0-9_]+$/.test(target))) {
      return `${key} contains an invalid ${key === 'householdAreaAliases' ? 'area name' : 'temperature entity ID'}`;
    }
  }
  return null;
}

function normalizeAliases(value) {
  const out = {};
  if (value && typeof value === 'object') for (const [key, name] of Object.entries(value)) if (typeof name === 'string') out[norm(key)] = name;
  return out;
}

function areaOf(text, aliases = {}) {
  const normalizedText = norm(text);
  const aliasEntries = Object.entries(aliases)
    .filter(([, target]) => typeof target === 'string' && target)
    .map(([spoken, target]) => [spoken, norm(target)])
    .sort((left, right) => right[0].length - left[0].length);
  for (const [spoken, target] of aliasEntries) {
    if (normalizedText === spoken || normalizedText.startsWith(`${spoken} `) || normalizedText.endsWith(` ${spoken}`)) return target;
  }
  for (const [spoken, target] of AREA_ALIASES) {
    if (normalizedText === spoken || normalizedText.startsWith(`${spoken} `) || normalizedText.endsWith(` ${spoken}`)) return target;
  }
  const match = text.match(/\b(?:in|op|van|at|in the)\s+(?:de |het |the |mijn |my )?([a-z0-9 ]{2,40})$/);
  if (match) {
    const area = match[1].replace(/\b(aan|uit|on|off|please|alsjeblieft)\b/g, '').trim();
    const words = area.split(' ');
  // Instance aliases (settings.householdAreaAliases) map a spoken name to the exact Home Assistant area name.
  // The complete spoken area must match; a configured alias followed by extra words fails closed (null).
    const has = key => Object.prototype.hasOwnProperty.call(aliases, key) && aliases[key];
    if (has(area)) return norm(aliases[area]);
    for (let size = words.length - 1; size >= 1; size--) if (has(words.slice(0, size).join(' '))) return null;
    const first = words[0];
    if (AREA_ALIASES.get(first)) return `${AREA_ALIASES.get(first)} ${words.slice(1).join(' ')}`.trim();
    return area;
  }
  const areaNameMatch = normalizedText.match(/\b(living room|dining room|bedroom|guest room|family room|media room|play room|bathroom|home office|office|kitchen|garage|laundry room|utility room|hallway|garden|slaapkamer|badkamer|woonkamer|keuken|werkkamer|kantoor|toilet)\b/);
  if (areaNameMatch) return AREA_ALIASES.get(areaNameMatch[1]) || areaNameMatch[1];
  return '';
}

// Only simple calendar reads are eligible; edits and calendar reasoning use chat.
function parseCalendar(text) {
  if (!/\b(agenda|kalender|calendar|afspraken|afspraak|appointments?|meetings?|events?|schedule|vergadering(?:en)?)\b/.test(text)) return null;
  if (/\b(maak|voeg|add|create|plan|schedule a|verwijder|delete|cancel|annuleer|verplaats|move|reschedule|wijzig|change|remind|herinner|zet|doe|stuur|send|write|schrijf|turn|switch)\b/.test(text)) return null;
  if (/\b(conflicts?|conflicting|overlaps?|overlapping|available|availability|busy|free|planning|reason|why|should|compare|best time|time slot|bezet|beschikbaar|beschikbaarheid|druk|vrij|plannen|waarom|and|en|explain|analyse|analyze|summari[sz]e|verklaar|vergelijk)\b/.test(text)) return null;
  if (/\b(maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|month|maand|januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december|january|february|march|may|june|july|august|october)\b|\d/.test(text)) return null;
  if (/\b(?:this|current)\s+week\b/.test(text)) {
    if (/\b(?:next|volgende)\b/.test(text)) return null;
    return { kind: 'calendar', action: 'week' };
  }
  if (/\bweek\b/.test(text)) return null;
  if (/\b(volgende|eerstvolgende|next)\b/.test(text)) return { kind: 'calendar', action: 'next' };
  if (/\b(overmorgen|day after tomorrow)\b/.test(text)) return { kind: 'calendar', action: 'day', offset: 2 };
  if (/\b(morgen|tomorrow)\b/.test(text)) return { kind: 'calendar', action: 'day', offset: 1 };
  return { kind: 'calendar', action: 'day', offset: 0 };
}

const CALENDAR_SKIP = /workday|holiday|feestdag|vakantie|verjaardag|birthday|sun|moon|zon/i;
const TIME_ZONE = 'Europe/Amsterdam';

function localDate(ms, offsetDays, timeZone) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
  return shifted.toISOString().slice(0, 10);
}

function weekRange(stamp, timeZone) {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(stamp);
  const offset = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(weekday);
  return { start: localDate(stamp, -offset, timeZone), end: localDate(stamp, 7 - offset, timeZone) };
}

function eventTime(value) {
  const raw = typeof value === 'string' ? value : (value?.dateTime || value?.date || '');
  const allDay = !/T|\d:\d/.test(raw);
  const ms = Date.parse(allDay ? `${raw}T00:00:00Z` : raw);
  return Number.isFinite(ms) ? { ms, allDay, raw } : null;
}

// Instance device aliases (settings.householdDeviceAliases) map a spoken phrase to the exact Home Assistant
// device name. Several matching phrases that name different devices are ambiguous and fail closed.
function deviceOf(text, deviceAliases = {}) {
  const padded = ` ${text} `;
  const targets = new Set(Object.keys(deviceAliases).filter(key => key && deviceAliases[key] && padded.includes(` ${key} `))
    .map(key => norm(deviceAliases[key])).filter(Boolean));
  if (targets.size > 1) return { ambiguous: true };
  return { name: targets.size ? [...targets][0] : '' };
}

function parseIntent(raw, aliases = {}, deviceAliases = {}) {
  if (typeof raw !== 'string' || raw.length > 200 || /\b(?:don['’]?t|do not|never|not|stop|niet|geen)\b/i.test(raw)
      || /\b(?:and|or|then|also|but|while|unless|if|before|after|en dan|of daarna)\b/i.test(raw)
      || /[;]|[?!]\s*\S/.test(raw)) return null;
  const original = normalizeTranscript(raw);
  const text = normalizeTranscript(original, { removeFillers: true });
  if (/[,;]|[.!?]\s+\S|\b(?:light|lights|music|media|temperature|calendar|schedule)\b.*\b(?:tell me|what|how|check|send|open|close|remind|create|add|delete|explain|turn|switch|play|pause)\b/i.test(text)) return null;
  const intent = parseBase(text, aliases, deviceAliases);
  const originalIntent = parseBase(original, aliases, deviceAliases);
  // Filler removal must not change the action, area, or explicitly named device.
  if (JSON.stringify(intent) !== JSON.stringify(originalIntent)) return null;
  if (['state', 'count-on'].includes(intent?.action) && intent.area === 'offkce') intent.area = 'office';
  const device = intent && intent.kind !== 'calendar' ? deviceOf(norm(original), deviceAliases).name : '';
  if (device !== (intent && intent.kind !== 'calendar' ? deviceOf(norm(text), deviceAliases).name : '')) return null;
  return device ? { ...intent, device } : intent;
}

function parseBase(raw, aliases, deviceAliases) {
  const text = norm(raw);
  if (!text || text.length > 160) return null;
  const change = /\b(zet|stel|verhoog|verlaag|set|raise|lower|increase|decrease|change)\b.*\b(graden|degrees|temperatuur|temperature|thermostaat|thermostat|verwarming|heating)\b/.test(text);
  if (change) return null;
  const calendar = parseCalendar(text);
  if (calendar) return calendar;
  const found = deviceOf(text, deviceAliases);
  if (found.ambiguous) return null;
  const device = found.name;
  const area = areaOf(text, aliases);
  if (area === null) return null;
  // A device alias combined with an explicit spoken area is a conflict: never guess, fall back to chat.
  if (device && area) return null;
  if (/\b(temperatuur|temperature|hoe warm|how warm|how hot|hoe koud|how cold)\b/.test(text)
      && !/\b(buiten|outside|weer|weather)\b/.test(text)) return { kind: 'climate', action: 'state', area };
  const lightWord = /\b(licht|lichten|lamp|lampen|light|lights)\b/.test(text);
  if (lightWord) {
    if (/\b(?:how many|number of|count|hoeveel)\b/.test(text)) {
      return /\b(?:on|aan)\b/.test(text) && !/\b(?:off|uit)\b/.test(text)
        ? { kind: 'light', action: 'count-on', area } : null;
    }
    if (/\b(is|are|zijn|staat|staan|status)\b/.test(text)) {
      return { kind: 'light', action: 'state', area };
    }
    const on = /\b(aan|on)\b/.test(text);
    const off = /\b(uit|off)\b/.test(text);
    if (on !== off) return { kind: 'light', action: on ? 'on' : 'off', area };
    if (/\b(is|staat|status|are)\b/.test(text) && !on && !off) return { kind: 'light', action: 'state', area };
    return null;
  }
  if (/\b(schakelaar|schakelaars|switch|switches)\b/.test(text)
      && /\b(is|are|staan|state|status)\b/.test(text)) {
    return { kind: 'switch', action: 'state', area };
  }
  if (/\b(rolgordijn|rolgordijnen|blind|blinds|shade|shades|cover|covers|bedekking)\b/.test(text)
      && /\b(open|closed|is|are|staat|staan|position|positie)\b/.test(text)) {
    return { kind: 'cover', action: 'state', area };
  }
  if (/\b(slot|lock|locks|deurslot|deur|door)\b/.test(text)
      && /\b(locked|unlocked|closed|open|is|are|staat|staan)\b/.test(text)) {
    return { kind: 'lock', action: 'state', area };
  }
  if (/\b(sensor|sensors|vochtigheid|humidity|luchtkwaliteit|air quality|co2|power|energie)\b/.test(text)
      && /\b(is|are|what|wat|hoe|state|status|niveau|level)\b/.test(text)) {
    return { kind: 'sensor', action: 'state', area };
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
    else Object.entries(value).forEach(([key, item]) => {
      if (/^[a-z_]+\.[a-z0-9_]+$/.test(key) && item && typeof item === 'object' && !Array.isArray(item)) {
        out.push({ ...item, entity_id: key });
      } else entitiesIn(item, out);
    });
  }
  return out;
}

function parseJson(response) {
  if (!response?.ok) return null;
  try { return JSON.parse(response.text); } catch { return null; }
}

function createHouseholdFastPath({ resolveMcp, listTools, callTool, areaAliases, deviceAliases, temperatureEntities,
  readCalendars, now = Date.now, ttlMs = 60000 } = {}) {
  const cache = new Map();
  async function mcp() {
    const config = resolveMcp?.();
    if (!config?.servers?.length) return null;
    const options = { timeoutMs: MCP_TIMEOUT_MS, bearerToken: config.mcpToken || '' };
    const catalog = await listTools(config.servers, options);
    if (!catalog?.ok || !catalog.routes?.ha_search || !catalog.routes?.ha_get_state) return null;
    const call = async (name, args) => {
      const route = catalog.routes[name];
      // HA waits for the state change on service calls, which can take ~10 s on media players.
      const callOptions = name === 'ha_call_service' ? { ...options, timeoutMs: SERVICE_TIMEOUT_MS } : options;
      return route ? parseJson(await callTool(route, name, args, callOptions)) : null;
    };
    return { call, hasService: Boolean(catalog.routes.ha_call_service), hasCalendar: Boolean(catalog.routes.ha_config_get_calendar_events) };
  }
  async function find(client, intent) {
    const domain = {
      climate: 'climate', light: 'light', media: 'media_player',
      switch: 'switch', cover: 'cover', lock: 'lock', sensor: 'sensor',
    }[intent.kind];
    const phrase = intent.device || intent.area || intent.text || domain;
    const key = `${domain}|${phrase}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.entities;
    const words = phrase.split(' ').filter(word => word.length >= 3 && !STOP_WORDS.has(word) && !/^\d+$/.test(word));
    const queries = [...new Set([intent.device || intent.area,
      ...(intent.kind === 'climate' && intent.area === 'office' ? ['kantoor'] : []), ...words].filter(Boolean))].slice(0, 6);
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
    const areaHint = norm(intent.area || '');
    if (areaHint) {
      const areaWords = areaHint.split(' ').filter(Boolean);
      const areaMatches = entities.filter(entity => {
        const haystack = norm(`${label(entity)} ${entity.entity_id.replace(/[_.]/g, ' ')}`);
        return areaWords.every(word => haystack.includes(word));
      });
      if (areaMatches.length === 1) return areaMatches[0];
    }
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
  // Several media players share the spoken name (for example sonos and sonos_2): prefer the one that is
  // playing, then paused, else the primary player (the shortest entity id, without a numeric suffix).
  async function pickMedia(client, entities, intent) {
    const hint = norm(intent.area || intent.text);
    const spoken = new Set(hint.split(' '));
    const named = entities.filter(entity => [label(entity), entity.entity_id.split('.')[1].replace(/_/g, ' ')]
      .some(text => norm(text).split(' ').filter(word => !/^\d+$/.test(word)).every(word => spoken.has(word))));
    if (!named.length) return null;
    const bestWords = Math.max(...named.map(entity => norm(entity.entity_id.split('.')[1].replace(/_/g, ' ')).split(' ').filter(word => !/^\d+$/.test(word)).length));
    const group = named.filter(entity => norm(entity.entity_id.split('.')[1].replace(/_/g, ' ')).split(' ')
      .filter(word => !/^\d+$/.test(word)).length === bestWords);
    if (group.length === 1) return group[0];
    const states = await Promise.all(group.map(async entity => {
      const result = entitiesIn(await client.call('ha_get_state', { entity_id: entity.entity_id }))
        .find(item => item.entity_id === entity.entity_id) || {};
      return { entity, state: String(result.state ?? '') };
    }));
    for (const wanted of ['playing', 'paused']) {
      const hit = states.filter(item => item.state === wanted);
      if (hit.length) return hit.sort((a, b) => a.entity.entity_id.length - b.entity.entity_id.length)[0].entity;
    }
    return [...group].sort((a, b) => a.entity_id.length - b.entity_id.length)[0];
  }
  async function calendarAnswer(client, intent, dutch) {
    if (!readCalendars && !client.hasCalendar) return null;
    const stamp = now();
    const isNext = intent.action === 'next';
    const isWeek = intent.action === 'week';
    const range = isNext ? { start: localDate(stamp, 0, TIME_ZONE), end: localDate(stamp, 14, TIME_ZONE) }
      : isWeek ? weekRange(stamp, TIME_ZONE)
      : { start: localDate(stamp, intent.offset, TIME_ZONE), end: localDate(stamp, intent.offset + 1, TIME_ZONE) };
    let results;
    if (readCalendars) results = await readCalendars(range, client.signal);
    else {
      const calendars = entitiesIn(await client.call('ha_search', { query: 'calendar', domain_filter: 'calendar', limit: 30 }))
        .filter(entity => entity.entity_id.startsWith('calendar.') && !CALENDAR_SKIP.test(`${entity.entity_id} ${entity.friendly_name || ''}`));
      if (!calendars.length) return null;
      results = await Promise.all(calendars.map(entity => client.call('ha_config_get_calendar_events',
        { entity_id: entity.entity_id, ...range, max_results: 20 })));
    }
    if (results.some(result => !result || result.success === false || !Array.isArray(result.events))) return null;
    const events = results.flatMap(result => result.events)
      .map(event => Object.hasOwn(event, 'subject') ? projectEvent(event) : event)
      .filter(event => event.status !== 'cancelled')
      .map(event => ({ title: String(event.summary || event.title || '').trim() || (dutch ? 'Afspraak' : 'Event'), start: eventTime(event.start) }))
      .filter(event => event.start && (!isNext || (event.start.allDay
        ? event.start.raw >= localDate(stamp, 0, TIME_ZONE) : event.start.ms >= stamp - 60000)))
      .sort((a, b) => a.start.ms - b.start.ms);
    const locale = dutch ? 'nl-NL' : 'en-GB';
    const clock = event => event.start.allDay ? (dutch ? 'hele dag' : 'all day')
      : new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(event.start.ms);
    const dayWord = [dutch ? 'vandaag' : 'today', dutch ? 'morgen' : 'tomorrow', dutch ? 'overmorgen' : 'the day after tomorrow'][intent.offset] || '';
    if (isNext) {
      if (!events.length) return dutch ? 'Je hebt de komende twee weken geen afspraken.' : 'You have no events in the next two weeks.';
      const first = events[0];
      const day = event => event.start.allDay ? event.start.raw : localDate(event.start.ms, 0, TIME_ZONE);
      const when = day(first) === localDate(stamp, 0, TIME_ZONE) ? (dutch ? 'vandaag' : 'today')
        : new Intl.DateTimeFormat(locale, { timeZone: TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long' }).format(first.start.allDay ? first.start.ms + 12 * 3600000 : first.start.ms);
      return dutch ? `Je volgende afspraak is ${when}, ${clock(first)}: ${first.title}.` : `Your next event is ${when}, ${clock(first)}: ${first.title}.`;
    }
    if (!events.length) return isWeek
      ? (dutch ? 'Je hebt deze week geen afspraken.' : 'You have no events this week.')
      : (dutch ? `Je hebt ${dayWord} geen afspraken.` : `You have no events ${dayWord}.`);
    const list = events.slice(0, 6).map(event => {
      const date = isWeek ? `${new Intl.DateTimeFormat(locale, {
        timeZone: TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short',
      }).format(event.start.allDay ? event.start.ms + 12 * 3600000 : event.start.ms)}, ` : '';
      return `${date}${clock(event)} ${event.title}`;
    }).join('; ');
    const more = events.length > 6 ? (dutch ? ` en ${events.length - 6} meer` : ` and ${events.length - 6} more`) : '';
    if (isWeek) return dutch ? `Deze week: ${events.length} ${events.length === 1 ? 'afspraak' : 'afspraken'}. ${list}${more}.`
      : `This week: ${events.length} ${events.length === 1 ? 'event' : 'events'}. ${list}${more}.`;
    return dutch ? `${dayWord[0].toUpperCase()}${dayWord.slice(1)}: ${events.length} ${events.length === 1 ? 'afspraak' : 'afspraken'}. ${list}${more}.`
      : `${dayWord[0].toUpperCase()}${dayWord.slice(1)}: ${events.length} ${events.length === 1 ? 'event' : 'events'}. ${list}${more}.`;
  }
  const label = entity => entity.friendly_name || entity.name || entity.entity_id;

  // Returns { text, ms, kind } or null for "fall back to chat".
  return async function tryHousehold(objective, { language = '', signal, readOnly = false } = {}) {
    const intent = parseIntent(objective, normalizeAliases(areaAliases?.()), normalizeAliases(deviceAliases?.()));
    if (!intent || intent.action === 'count-on' || readOnly && intent.action !== 'state') return null;
    intent.text = norm(normalizeTranscript(objective));
    const started = now();
    const dutch = language ? /^nl/i.test(language) : /\b(het|de|zet|aan|uit|wat|hoe|licht|lamp|kantoor|temperatuur|muziek|speel|pauzeer|agenda|morgen|vandaag|afspraken|afspraak|volgende)\b/i.test(objective);
    try {
      if (signal?.aborted) return null;
      const client = intent.kind === 'calendar' && readCalendars ? { signal } : await mcp();
      if (!client) return null;
      if (intent.kind === 'calendar') {
        const answer = await calendarAnswer(client, intent, dutch);
        return answer ? { text: answer, ms: now() - started, kind: 'calendar', action: intent.action, entityId: '' } : null;
      }
      const configured = intent.kind === 'climate' && intent.area ? temperatureEntities?.() : undefined;
      if (intent.kind === 'climate' && intent.area && configured !== undefined
          && (!configured || typeof configured !== 'object' || Array.isArray(configured))) return null;
      const mappings = intent.kind === 'climate' && intent.area && configured && typeof configured === 'object' && !Array.isArray(configured)
        ? Object.entries(configured).filter(([area]) => norm(area) === intent.area) : [];
      if (mappings.length) {
        const id = mappings[0][1];
        if (mappings.length !== 1 || typeof id !== 'string' || !/^(?:sensor|climate)\.[a-z0-9_]+$/.test(id)) return null;
        const state = entitiesIn(await client.call('ha_get_state', { entity_id: id }))
          .find(item => item.entity_id === id);
        if (!state) return null;
        const attrs = state.attributes || {};
        const raw = id.startsWith('sensor.') && attrs.device_class === 'temperature' ? state.state
          : id.startsWith('climate.') ? attrs.current_temperature : null;
        const current = typeof raw === 'number' ? raw
          : id.startsWith('sensor.') && typeof raw === 'string' && /^-?\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
        const unit = attrs.temperature_unit || attrs.unit_of_measurement;
        if (!Number.isFinite(current) || !['°C', '°F', 'C', 'F', 'celsius', 'fahrenheit'].includes(unit)) return null;
        const name = attrs.friendly_name || id;
        const text = dutch ? `De temperatuur bij ${name} is ${current} ${unit}.` : `The temperature at ${name} is ${current} ${unit}.`;
        return { text, ms: now() - started, kind: intent.kind, action: intent.action, entityId: id };
      }
      const candidates = await find(client, intent);
      // A device alias must resolve to exactly one entity whose own name is the configured target.
      const exactDevice = intent.device ? candidates.filter(item => norm(label(item)) === intent.device
        || norm(item.entity_id.split('.')[1].replace(/_/g, ' ')) === intent.device) : null;
      if (exactDevice && exactDevice.length !== 1) return null;
      const areaCandidates = intent.kind === 'climate' && intent.area === 'office'
        ? candidates.filter(item => /\b(?:office|kantoor|werkkamer)\b/.test(norm(`${label(item)} ${item.entity_id.replace(/[_.]/g, ' ')}`)))
        : candidates;
      const entity = exactDevice ? exactDevice[0]
        : (pick(areaCandidates, intent) || (intent.kind === 'media' ? await pickMedia(client, candidates, intent) : null));
      if (!entity) return null;
      const name = label(entity);
      let text = '';
      if (intent.kind === 'climate' || intent.action === 'state') {
        const state = entitiesIn(await client.call('ha_get_state', { entity_id: entity.entity_id }))
          .find(item => item.entity_id === entity.entity_id) || {};
        const attrs = state.attributes || state;
        const current = attrs.current_temperature ?? (intent.kind === 'climate' ? undefined : state.state);
        if (intent.kind === 'climate') {
          const unit = attrs.temperature_unit || attrs.unit_of_measurement;
          if (typeof current !== 'number' || !Number.isFinite(current)
              || !['°C', '°F', 'C', 'F', 'celsius', 'fahrenheit'].includes(unit)) return null;
          text = dutch ? `De temperatuur bij ${name} is ${current} ${unit}.` : `The temperature at ${name} is ${current} ${unit}.`;
        } else {
          const raw = String(state.state ?? '');
          if (!raw) return null;
          const stateText = dutch
            ? intent.kind === 'switch' && raw === 'on' ? 'aan'
              : intent.kind === 'switch' && raw === 'off' ? 'uit'
              : intent.kind === 'light' && raw === 'on' ? 'aan'
              : intent.kind === 'light' && raw === 'off' ? 'uit'
              : intent.kind === 'cover' && raw === 'open' ? 'open'
              : intent.kind === 'cover' && raw === 'closed' ? 'gesloten'
              : intent.kind === 'lock' && raw === 'locked' ? 'vergrendeld'
              : intent.kind === 'lock' && raw === 'unlocked' ? 'ontgrendeld'
              : raw
            : raw;
          text = dutch ? `${name} staat ${stateText}.` : `${name} is ${stateText}.`;
        }
      } else {
        if (!client.hasService) return null;
        const service = intent.kind === 'light' ? (intent.action === 'on' ? 'turn_on' : 'turn_off')
          : (intent.action === 'play' ? 'media_play' : 'media_pause');
        const domain = entity.entity_id.split('.')[0];
        if (service === 'media_pause') {
          const current = entitiesIn(await client.call('ha_get_state', { entity_id: entity.entity_id }))
            .find(item => item.entity_id === entity.entity_id) || {};
          const raw = String(current.state ?? '');
          if (raw && raw !== 'playing' && raw !== 'buffering') {
            const idle = dutch ? `${name} speelt niets af (${raw}).` : `${name} is not playing (${raw}).`;
            return { text: idle, ms: now() - started, kind: intent.kind, action: intent.action, entityId: entity.entity_id };
          }
        }
        const result = await client.call('ha_call_service', { domain, service, entity_id: entity.entity_id });
        if (!result || result.success === false || result.error) return null;
        const phrases = { turn_on: ['aangezet', 'on'], turn_off: ['uitgezet', 'off'], media_play: ['hervat', 'playing'],
          media_pause: ['gepauzeerd', 'paused'] }[service];
        text = dutch ? `Ik heb ${name} ${phrases[0]}.` : `${name} is now ${phrases[1]}.`;
      }
      return { text, ms: now() - started, kind: intent.kind, action: intent.action, entityId: entity.entity_id };
    } catch (error) {
      if (intent.kind === 'calendar' && readCalendars) throw error;
      return null;
    }
  };
}

function createNativeCalendarLookup({ connect, enabled, now = Date.now } = {}) {
  return createHouseholdFastPath({ now, readCalendars: async (range, signal) => {
    signal?.throwIfAborted();
    if (!enabled()) throw new Error('Calendar reads disabled');
    let gateway;
    const close = () => gateway?.stop();
    signal?.addEventListener('abort', close, { once: true });
    try {
      gateway = await connect();
      signal?.throwIfAborted();
      if (!gateway.methods?.includes('tools.invoke')) throw new Error('Native calendar tool invocation unavailable');
      const input = { agentId: 'frost', provider: 'outlook' };
      const collection = await readCalendarCollection(gateway, { ...input, operation: 'calendars' }, signal);
      if (!collection.calendars.length) throw new Error('No granted calendars');
      const start = fromWallTime(range.start, '00:00', TIME_ZONE).toISOString();
      const end = fromWallTime(range.end, '00:00', TIME_ZONE).toISOString();
      const results = [];
      for (let index = 0; index < collection.calendars.length; index += 2) {
        results.push(...await Promise.all(collection.calendars.slice(index, index + 2).map(calendar =>
          readCalendarCollection(gateway, { ...input, operation: 'events', calendarId: calendar.id, start, end }, signal))));
      }
      signal?.throwIfAborted();
      return results;
    } finally {
      signal?.removeEventListener('abort', close);
      gateway?.stop();
    }
  } });
}

function createCalendarFastPath({ lookup, sourceKey, now = Date.now, ttlMs = 60000,
  waitMs = 0, refreshMs = 20000, logger = console } = {}) {
  let source;
  let activeDate;
  let generation = 0;
  const entries = new Map();
  const pending = new Map();
  function invalidate() {
    generation++;
    entries.clear();
    for (const refresh of pending.values()) refresh.controller.abort();
    pending.clear();
  }
  return async function calendarFastPath(objective, { signal, language, waitForRefresh = false, onWaiting } = {}) {
    const intent = parseIntent(objective);
    if (intent?.kind !== 'calendar') return null;
    signal?.throwIfAborted();
    const resolvedLanguage = ['en', 'nl'].includes(language) ? language : resolveResponseLanguage(objective);
    if (!resolvedLanguage) return null;
    const dutch = resolvedLanguage === 'nl';
    const unavailable = { text: dutch ? 'Ik kan je agenda momenteel niet controleren.'
      : 'I cannot check your calendar right now.', cacheStatus: 'unavailable' };
    const refreshing = { text: dutch ? 'Ik ben je agenda nog aan het controleren. Probeer het zo opnieuw.'
      : 'I am still checking your calendar. Please try again shortly.', cacheStatus: 'miss' };
    let currentSource;
    try {
      currentSource = sourceKey();
    } catch {
      logger.warn('calendar', 'Calendar cache configuration unavailable');
      return unavailable;
    }
    if (source !== currentSource) {
      source = currentSource;
      invalidate();
    }
    const date = localDate(now(), 0, TIME_ZONE);
    if (date !== activeDate) {
      activeDate = date;
      invalidate();
    }
    const key = JSON.stringify([date, intent.action, intent.offset, dutch]);
    const cached = entries.get(key);
    if (cached && now() - cached.at < ttlMs) return { ...cached.value, cacheStatus: 'hit' };
    if (!pending.has(key)) {
      const epoch = generation;
      const controller = new AbortController();
      let timer;
      const deadline = new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
        timer = setTimeout(() => controller.abort(new Error('Calendar cache refresh deadline exceeded')), refreshMs);
      });
      const work = Promise.race([Promise.resolve().then(() => lookup(objective, {
        signal: controller.signal, language: resolvedLanguage,
      })), deadline])
        .then(value => {
          if (epoch !== generation || sourceKey() !== currentSource || localDate(now(), 0, TIME_ZONE) !== date) return;
          if (!value?.text) {
            logger.warn('calendar', 'Calendar cache refresh unavailable');
            return;
          }
          entries.set(key, { at: now(), value });
        })
        .catch(() => logger.warn('calendar', 'Calendar cache refresh failed'))
        .finally(() => {
          clearTimeout(timer);
          if (pending.get(key)?.work === work) pending.delete(key);
        });
      pending.set(key, { work, controller });
    }
    if (!waitMs && !waitForRefresh) return refreshing;
    const refresh = pending.get(key);
    const epoch = generation;
    let timer;
    let abort;
    try {
      if (waitForRefresh) await onWaiting?.();
      const cancelled = new Promise((_, reject) => {
        abort = () => reject(signal.reason || new Error('Calendar read cancelled'));
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
      });
      await Promise.race([refresh.work, new Promise(resolve => {
        timer = setTimeout(resolve, waitMs);
      }), cancelled]);
      signal?.throwIfAborted();
      if (waitForRefresh && pending.get(key) === refresh) {
        await Promise.race([refresh.work, cancelled]);
        signal?.throwIfAborted();
      }
      if (epoch !== generation) return unavailable;
      const fresh = entries.get(key);
      return fresh && now() - fresh.at < ttlMs ? { ...fresh.value, cacheStatus: 'miss' }
        : pending.has(key) ? refreshing : { ...unavailable, cacheStatus: 'miss' };
    } finally {
      clearTimeout(timer);
      if (abort) signal?.removeEventListener('abort', abort);
    }
  };
}

module.exports = { createCalendarFastPath, createNativeCalendarLookup, createHouseholdFastPath, parseIntent, validateHouseholdSetting };
