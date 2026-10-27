import { createJsonTransport } from '../snfx-unifi/client.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fail = () => { throw new Error('Portainer authenticated complete inventory unavailable'); };
const MAX_ENDPOINTS = 20, MAX_CONTAINERS = 200, PAGE_SIZE = 10;
const STATES = new Set(['created', 'restarting', 'running', 'removing', 'paused', 'exited', 'dead']);

export function createPortainerClient({ origin, certificateSha256, apiKey,
  request = createJsonTransport({ origin, fingerprint: certificateSha256, allowQuery: true, timeoutMs: 4000 }),
  now = Date.now }) {
  if (typeof apiKey !== 'string' || !apiKey || apiKey.length > 2048 || /[\x00-\x1f\x7f]/.test(apiKey)) fail();
  return {
    async read({ signal, assertCurrent }) {
      const deadline = AbortSignal.timeout(12000);
      const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const guard = () => { bounded.throwIfAborted(); assertCurrent(); };
      const get = async pathname => {
        guard();
        const result = await request('GET', pathname, {
          headers: { 'x-api-key': apiKey }, signal: bounded, beforeSend: guard,
        });
        guard();
        return result;
      };
      const endpoints = [], ids = new Set();
      let total, pages = 0;
      for (let start = 0; start <= MAX_ENDPOINTS; start += PAGE_SIZE) {
        const result = await get(`/api/endpoints?start=${start}&limit=${PAGE_SIZE}`);
        if (!/^(?:0|[1-9][0-9]*)$/.test(String(result.totalCount))) fail();
        const count = Number(result.totalCount);
        if (!Number.isSafeInteger(count) || count > MAX_ENDPOINTS || total !== undefined && total !== count
            || !Array.isArray(result.data) || result.data.length !== Math.min(PAGE_SIZE, count - start)) fail();
        total = count;
        pages++;
        for (const endpoint of result.data) {
          if (!object(endpoint) || !Number.isSafeInteger(endpoint.Id) || endpoint.Id < 1 || ids.has(endpoint.Id)
              || typeof endpoint.Name !== 'string' || !endpoint.Name || endpoint.Name.length > 160
              || ![1, 2, 4].includes(endpoint.Type) || endpoint.Status !== 1) fail();
          ids.add(endpoint.Id);
          endpoints.push({ id: endpoint.Id, name: endpoint.Name });
        }
        if (endpoints.length === count) break;
      }
      if (endpoints.length !== total) fail();
      const items = [], keys = new Set();
      for (const endpoint of endpoints) {
        // Docker lists all matching containers when the returned count is below
        // the explicit cap. The extra sentinel record detects truncation.
        const result = await get(`/api/endpoints/${endpoint.id}/docker/containers/json?all=1&limit=${MAX_CONTAINERS + 1}`);
        if (!Array.isArray(result.data) || result.data.length > MAX_CONTAINERS) fail();
        for (const item of result.data) {
          if (!object(item) || !/^[a-f0-9]{64}$/.test(item.Id) || !STATES.has(item.State)
              || !Array.isArray(item.Names) || !item.Names.length || item.Names.length > 8
              || item.Names.some(name => typeof name !== 'string' || !/^\/[a-zA-Z0-9][a-zA-Z0-9_.\/-]{0,159}$/.test(name))) fail();
          const key = endpoint.id + ':' + item.Id;
          if (keys.has(key)) fail();
          keys.add(key);
          items.push({ key, endpointId: endpoint.id, endpointName: endpoint.name,
            containerId: item.Id, name: item.Names[0].replace(/^\//, ''), state: item.State,
            applicationHealth: 'not-measured' });
          if (items.length > MAX_CONTAINERS) fail();
        }
      }
      guard();
      return { source: 'portainer-native', operation: 'containers', observedAt: new Date(now()).toISOString(),
        scope: 'authorized-docker-endpoints', complete: true, truncated: false, endpointCount: endpoints.length,
        endpointPages: pages, count: items.length, items };
    },
  };
}
