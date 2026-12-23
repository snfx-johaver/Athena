'use strict';

function createFrostEffectsHttpStore({ baseUrl, bearer, fetchImpl = globalThis.fetch }) {
  if (!/^https?:\/\//.test(baseUrl || '') || typeof bearer !== 'string' || !bearer) {
    throw Object.assign(new Error('Frost effects HTTP bridge is not configured'), {
      code: 'effects-bridge-unconfigured',
    });
  }
  async function request(operation, input) {
    const response = await fetchImpl(baseUrl.replace(/\/$/, '') + '/api/communication/native/frost-effects', {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + bearer,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ operation, ...input }),
      signal: AbortSignal.timeout(10000),
    });
    let body;
    try { body = await response.json(); } catch { throw new Error('effects-bridge-invalid-receipt'); }
    if (!response.ok || body?.source !== 'frost-effects') {
      const code = typeof body?.code === 'string' ? body.code : 'effects-write-unavailable';
      throw Object.assign(new Error(body?.message || code), { code, status: response.status });
    }
    return body;
  }
  return {
    async begin(input) { return (await request('begin', input)).effect; },
    async attempting(idempotencyKey) { return (await request('attempting', { idempotencyKey })).effect; },
    async settle(idempotencyKey, state, options = {}) {
      return (await request('settle', { idempotencyKey, state, externalRef: options.externalRef,
        lastError: options.lastError })).effect;
    },
    async get(idempotencyKey) { return (await request('get', { idempotencyKey })).effect; },
  };
}

module.exports = { createFrostEffectsHttpStore };
