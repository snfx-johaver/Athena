'use strict';

const MAX_BYTES = 4 * 1024 * 1024;

function websocketRegistry({ url, token, WebSocketImpl, signal, timeoutMs }) {
  const target = new URL('/api/websocket', url);
  target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(target.href, { maxPayload: MAX_BYTES });
    const results = {};
    const commands = { entityRegistry: 'config/entity_registry/list', areaRegistry: 'config/area_registry/list',
      deviceRegistry: 'config/device_registry/list' };
    const ids = new Map();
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
        if (!message.success || !Array.isArray(message.result)) return fail(new Error('Home Assistant registry command failed'));
        results[ids.get(message.id)] = message.result;
        if (Object.keys(results).length === Object.keys(commands).length) done(null, results);
      }
    });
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
