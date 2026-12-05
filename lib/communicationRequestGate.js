'use strict';

const gates = new WeakMap();
function createCommunicationRequestGate({ now = Date.now } = {}) {
  const accounts = new Map();
  function throttled(state) {
    const retryAfter = Math.max(1, Math.ceil((state.until - now()) / 1000));
    return Object.assign(new Error(`Microsoft is limiting requests. Wait ${retryAfter} seconds, then refresh before retrying.`), {
      code: 'microsoft-provider-throttled', status: 429, retryAfter, todoWriteNotSent: true,
    });
  }
  async function run(accountId, request) {
    let state = accounts.get(accountId);
    if (!state) {
      state = { pending: Promise.resolve(), until: 0, failures: 0 };
      accounts.set(accountId, state);
    }
    const work = state.pending.catch(() => {}).then(async () => {
      if (now() < state.until) throw throttled(state);
      const response = await request();
      if (response.status === 429) {
        const header = response.headers.get('retry-after');
        const delay = header && /^\d+$/.test(header) ? Number(header) * 1000
          : header ? Date.parse(header) - now() : NaN;
        state.failures = Math.min(state.failures + 1, 6);
        state.until = now() + (Number.isFinite(delay) && delay > 0 ? delay : 30000 * 2 ** (state.failures - 1));
        await response.body?.cancel();
        throw throttled(state);
      }
      if (response.ok) { state.failures = 0; state.until = 0; }
      return response;
    });
    state.pending = work;
    try { return await work; }
    finally {
      if (state.pending === work && !state.failures) accounts.delete(accountId);
    }
  }
  return { run };
}
function communicationRequestGate(accounts) {
  if (!gates.has(accounts)) gates.set(accounts, createCommunicationRequestGate());
  return gates.get(accounts);
}
module.exports = { communicationRequestGate, createCommunicationRequestGate };
