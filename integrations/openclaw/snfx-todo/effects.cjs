'use strict';

const TODO_EFFECT_TOOL = 'microsoft.todo.native';

function createTodoEffectsClient({ baseUrl, bearer, fetchImpl = globalThis.fetch }) {
  if (!/^https?:\/\//.test(baseUrl || '') || typeof bearer !== 'string'
      || !/^[A-Za-z0-9_-]{43}$/.test(bearer)) {
    throw Object.assign(new Error('effects-bridge-unconfigured'), { code: 'effects-bridge-unconfigured' });
  }
  async function request(operation, input) {
    const response = await fetchImpl(baseUrl.replace(/\/$/, '') + '/api/communication/native/frost-effects', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, ...input }),
      signal: AbortSignal.timeout(10000),
    });
    let body;
    try { body = await response.json(); }
    catch { throw Object.assign(new Error('effects-bridge-invalid-receipt'), { code: 'effects-bridge-invalid-receipt' }); }
    if (!response.ok || body?.source !== 'frost-effects' || !body.effect) {
      const code = typeof body?.code === 'string' ? body.code : 'effects-write-unavailable';
      throw Object.assign(new Error(code), { code, status: response.status });
    }
    return body.effect;
  }
  return {
    begin(input) { return request('begin', input); },
    attempting(idempotencyKey) { return request('attempting', { idempotencyKey }); },
    reconcile(idempotencyKey) { return request('reconcile', { idempotencyKey }); },
  };
}

module.exports = { createTodoEffectsClient, TODO_EFFECT_TOOL };
