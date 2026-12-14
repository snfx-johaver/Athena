'use strict';

const ACTUATORS = /^(?:light|switch|fan|climate|cover)\./;

function resolveAssistConnection(options) {
  const candidates = options.servers.filter(server => {
    if (server.enabled !== true) return false;
    try { return new URL(server.url).pathname === '/api/mcp/assist'; } catch { return false; }
  });
  if (candidates.length !== 1) throw new Error('Configured native Assist source unavailable');
  const server = candidates[0], url = new URL(server.url);
  const token = server.bearerToken || options.mcpToken;
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || typeof token !== 'string' || !token || /[\s\r\n]/.test(token)) {
    throw new Error('Configured native Assist source unavailable');
  }
  return { url: url.href, authorization: `Bearer ${token}` };
}

function stateMap(states) {
  if (!Array.isArray(states)) throw new Error('Device states unavailable');
  return new Map(states.filter(item => ACTUATORS.test(item?.entity_id || '')).map(item => [item.entity_id,
    JSON.stringify([item.state, item.attributes?.brightness, item.attributes?.temperature,
      item.attributes?.percentage, item.attributes?.current_position,
      item.attributes?.color_temp_kelvin, item.attributes?.hs_color, item.attributes?.rgb_color,
      item.attributes?.xy_color, item.attributes?.rgbw_color, item.attributes?.rgbww_color,
      item.attributes?.effect, item.attributes?.fan_mode, item.attributes?.preset_mode,
      item.attributes?.swing_mode, item.attributes?.oscillating, item.attributes?.direction,
      item.attributes?.target_temp_low, item.attributes?.target_temp_high, item.attributes?.current_tilt_position])]));
}

function deviceDomains(transcript) {
  return [
    ['light', /(?:lights?|lamps?|\w*lamp(?:en)?|\w*verlichting)/i],
    ['fan', /\b(?:fans?|ventilator)\b/i],
    ['climate', /\b(?:thermostaat|thermostat|heating|verwarming)\b/i],
    ['cover', /\b(?:blinds?|shutters?|gordijnen?|rolluiken?)\b/i],
  ].filter(([, pattern]) => pattern.test(transcript)).map(([domain]) => domain);
}

function createChatSources({ connection, fetchImpl = fetch }) {
  async function request(fixed, endpoint, { signal, body } = {}) {
    const response = await fetchImpl(new URL(endpoint, fixed.url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: fixed.authorization, 'Content-Type': 'application/json' },
      redirect: 'error', signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error('Home Assistant request failed');
    const text = await response.text();
    if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error('Home Assistant response too large');
    return JSON.parse(text);
  }
  return {
    async energy(transcript, { signal }) {
      try {
        const fixed = connection();
        const { readHearthEnergy } = await import('../../integrations/openclaw/snfx-board-publisher/hearth-energy.mjs');
        const period = /\b(?:last week|vorige week)\b/i.test(transcript) ? 'last_week'
          : /\b(?:this week|deze week)\b/i.test(transcript) ? 'this_week' : 'today';
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
        return await readHearthEnergy({ fixed, period, signal: deadline,
          check: () => { deadline.throwIfAborted(); } });
      } catch (error) {
        signal.throwIfAborted();
        const unavailable = new Error('energy unavailable', { cause: error });
        unavailable.code = 'energy_unavailable';
        throw unavailable;
      }
    },
    async device(transcript, { signal }) {
      const fixed = connection();
      const domains = deviceDomains(transcript);
      if (!domains.length) throw new Error('Device target unavailable');
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      const beforeStates = await request(fixed, '/api/states', { signal: deadline });
      const before = stateMap(beforeStates);
      const beforeEntities = new Map(beforeStates.map(item => [item.entity_id, item]));
      // The first-party deterministic conversation agent resolves exposed HA
      // names/areas. No LLM chooses service names or receives control tools.
      const result = await request(fixed, '/api/conversation/process', { signal: deadline,
        body: { text: transcript, language: /\b(?:zet|doe|schakel|lampen|verlichting|kantoor)\b/i.test(transcript)
          ? 'nl' : 'en', agent_id: 'home_assistant' } });
      let after, afterEntities;
      try {
        const states = await request(fixed, '/api/states', { signal: deadline });
        after = stateMap(states);
        afterEntities = new Map(states.map(item => [item.entity_id, item]));
      }
      catch {
        return { answer: 'Device effect not verified.', verified: false, deviceChanges: 0, effectUnknown: true };
      }
      const changed = [...after].filter(([id, state]) => before.has(id) && before.get(id) !== state).map(([id]) => id);
      const response = result?.response;
      const successes = response?.data?.success;
      const failed = response?.data?.failed;
      const allowed = new Set();
      const includeTarget = id => {
        if (allowed.has(id)) return;
        if (!ACTUATORS.test(id) || !domains.includes(id.split('.')[0]) || !before.has(id)) {
          throw new Error('Device targets unavailable');
        }
        allowed.add(id);
        const members = beforeEntities.get(id)?.attributes?.entity_id;
        if (members !== undefined) {
          if (!Array.isArray(members) || members.some(member => typeof member !== 'string')) throw new Error('Group targets unavailable');
          for (const member of members) includeTarget(member);
        }
      };
      try {
        for (const target of Array.isArray(successes) ? successes : []) {
          if (typeof target?.id !== 'string') continue;
          if (ACTUATORS.test(target.id)) includeTarget(target.id);
          else if (target.type === 'area') {
            const entities = await request(fixed, '/api/template', { signal: deadline,
              body: { template: `{{ area_entities(${JSON.stringify(target.id)}) | to_json }}` } });
            if (!Array.isArray(entities) || entities.some(id => typeof id !== 'string')) throw new Error('Area targets unavailable');
            for (const id of entities) if (domains.includes(id.split('.')[0])) includeTarget(id);
          }
        }
      } catch {
        return { answer: 'Device targets not verified.', verified: false, deviceChanges: changed.length, effectUnknown: true };
      }
      const desired = /\b(?:on|aan)\b/i.test(transcript) ? 'on' : /\b(?:off|uit)\b/i.test(transcript) ? 'off' : null;
      const verified = response?.response_type === 'action_done' && allowed.size > 0
        && Array.isArray(failed) && failed.length === 0 && changed.every(id => allowed.has(id))
        && [...allowed].every(id => {
          if (!domains.includes(id.split('.')[0]) || !before.has(id) || !after.has(id)) return false;
          const state = JSON.parse(after.get(id))[0];
          const members = beforeEntities.get(id)?.attributes?.entity_id;
          const currentMembers = afterEntities.get(id)?.attributes?.entity_id;
          if (members && (!Array.isArray(currentMembers)
              || JSON.stringify([...members].sort()) !== JSON.stringify([...currentMembers].sort()))) return false;
          return !['unknown', 'unavailable'].includes(state)
            && (!desired || !/^(?:light|fan)\./.test(id) || state === desired);
        });
      return { answer: response?.speech?.plain?.speech || 'Device effect not verified.',
        verified, deviceChanges: changed.length, effectUnknown: !verified };
    },
  };
}

module.exports = { createChatSources, resolveAssistConnection, stateMap };
