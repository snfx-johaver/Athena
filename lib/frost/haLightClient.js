'use strict';

const MAX_BYTES = 4 * 1024 * 1024;
const CONTROL_DOMAINS = new Set(['light', 'switch', 'scene']);
const ENTRY_CHUNK = 100;
const SINGLE_WINDOW = 20;
const MAX_SINGLE_FALLBACK = 1000;

function websocketRegistry({ url, token, WebSocketImpl, signal, timeoutMs }) {
  const target = new URL('/api/websocket', url);
  target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(target.href, { maxPayload: MAX_BYTES });
    const results = {};
    const commands = { entityRegistry: 'config/entity_registry/list', areaRegistry: 'config/area_registry/list',
      deviceRegistry: 'config/device_registry/list' };
    const ids = new Map();
    const extended = {};
    let nextId = 1 + Object.keys(commands).length;
    let pending = 0;
    let wantedIds = [];
    let singles = null;
    let singlesTooMany = false;
    const timer = setTimeout(() => fail(new Error('Home Assistant registry timed out')), timeoutMs);
    const abort = () => fail(new Error('Home Assistant registry cancelled'));
    let settled = false;
    function done(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      try { socket.close(); } catch { /* already closed */ }
      if (error) reject(error); else resolve(value);
    }
    function fail(error) { done(error); }
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('Home Assistant registry connection closed')));
    socket.on('message', (data) => {
      let message;
      try { message = JSON.parse(String(data)); } catch { return fail(new Error('Home Assistant registry malformed')); }
      if (message.type === 'auth_required') {
        socket.send(JSON.stringify({ type: 'auth', access_token: token }));
      } else if (message.type === 'auth_ok') {
        let next = 1;
        for (const [key, type] of Object.entries(commands)) {
          ids.set(next, key);
          socket.send(JSON.stringify({ id: next++, type }));
        }
      } else if (message.type === 'auth_invalid') {
        fail(new Error('Home Assistant registry authentication failed'));
      } else if (message.type === 'result' && ids.has(message.id)) {
        const key = ids.get(message.id);
        if (typeof key === 'object' && key.single) {
          // Per-entity config/entity_registry/get returns the extended entry.
          const entry = message.result;
          if (!message.success || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return fail(new Error('Home Assistant registry command failed'));
          }
          extended[key.single] = entry;
          pending -= 1;
          sendSingles();
          if (pending === 0) finish();
          return;
        }
        if (key === 'extended') {
          if (!message.success && message.error?.code === 'unknown_command') {
            // Older Home Assistant without the bulk command; only this explicit
            // code triggers the per-entity fallback.
            pending -= 1;
            if (!singles) { singles = wantedIds.slice(); }
            sendSingles();
            if (pending === 0) finish();
            return;
          }
          // get_entries returns {entity_id: extended entry | null}; only the
          // extended form carries aliases.
          const result = message.result;
          if (!message.success || !result || typeof result !== 'object' || Array.isArray(result)) {
            return fail(new Error('Home Assistant registry command failed'));
          }
          Object.assign(extended, result);
          pending -= 1;
          if (pending === 0) finish();
          return;
        }
        if (!message.success || !Array.isArray(message.result)) return fail(new Error('Home Assistant registry command failed'));
        results[key] = message.result;
        if (Object.keys(results).length === Object.keys(commands).length) requestExtended();
      }
    });
    function sendSingles() {
      if (singlesTooMany) return fail(new Error('Home Assistant entity aliases unavailable'));
      while (singles.length && pending < SINGLE_WINDOW) {
        const entityId = singles.shift();
        const id = nextId++;
        ids.set(id, { single: entityId });
        pending += 1;
        socket.send(JSON.stringify({ id, type: 'config/entity_registry/get', entity_id: entityId }));
      }
    }
    function requestExtended() {
      const wanted = results.entityRegistry.map(item => item?.entity_id)
        .filter(id => typeof id === 'string' && CONTROL_DOMAINS.has(id.split('.')[0]));
      if (!wanted.length) return finish();
      wantedIds = wanted;
      if (wanted.length > MAX_SINGLE_FALLBACK) singlesTooMany = true;
      for (let index = 0; index < wanted.length; index += ENTRY_CHUNK) {
        const id = nextId++;
        ids.set(id, 'extended');
        pending += 1;
        socket.send(JSON.stringify({ id, type: 'config/entity_registry/get_entries',
          entity_ids: wanted.slice(index, index + ENTRY_CHUNK) }));
      }
    }
    function finish() {
      const entityRegistry = [];
      for (const item of results.entityRegistry) {
        const id = item?.entity_id;
        if (typeof id !== 'string' || !CONTROL_DOMAINS.has(id.split('.')[0])) { entityRegistry.push(item); continue; }
        const entry = extended[id];
        // Computed-name placeholders (null) are not aliases; the computed name
        // is already the entity's friendly name.
        if (!entry || !Array.isArray(entry.aliases)) {
          return fail(new Error('Home Assistant entity aliases unavailable'));
        }
        entityRegistry.push({ ...item, aliases: entry.aliases.filter(alias => typeof alias === 'string') });
      }
      done(null, { ...results, entityRegistry });
    }
  });
}

function createHaLightClient({ connection, fetchImpl = fetch, WebSocketImpl = require('ws'), timeoutMs = 8000 }) {
  async function request(endpoint, { signal, body, method } = {}) {
    const fixed = connection();
    const response = await fetchImpl(new URL(endpoint, fixed.url), {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { authorization: fixed.authorization, 'Content-Type': 'application/json' },
      redirect: 'error', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error('Home Assistant request failed');
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('Home Assistant response too large');
    return text ? JSON.parse(text) : null;
  }
  return {
    async states({ signal } = {}) {
      const states = await request('/api/states', { signal });
      if (!Array.isArray(states)) throw new Error('Home Assistant states unavailable');
      return states;
    },
    async loadRegistry({ signal } = {}) {
      const states = await this.states({ signal });
      const fixed = connection();
      const token = String(fixed.authorization).replace(/^Bearer\s+/i, '');
      // No fallback: without the admin registry, aliases cannot be read, so
      // uniqueness cannot be established and the router must not actuate.
      const registry = await websocketRegistry({ url: fixed.url, token, WebSocketImpl, signal, timeoutMs });
      return { states, ...registry, aliasesAvailable: true };
    },
    async sceneEffects(sceneState, { signal } = {}) {
      const listed = sceneState?.attributes?.entity_id;
      if (Array.isArray(listed) && listed.length) return listed;
      // Scenes from HA's scene editor expose their stored configuration
      // read-only; integration scenes without it stay unverifiable.
      const id = sceneState?.attributes?.id;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
      const config = await request(`/api/config/scene/config/${id}`, { signal });
      return config && typeof config.entities === 'object' && config.entities
        ? Object.keys(config.entities) : null;
    },
    async callService(domain, service, data, { signal } = {}) {
      if (!/^[a-z0-9_]+$/.test(domain) || !/^[a-z0-9_]+$/.test(service)) throw new Error('Invalid service');
      await request(`/api/services/${domain}/${service}`, { signal, body: data });
    },
  };
}

module.exports = { createHaLightClient, websocketRegistry };
