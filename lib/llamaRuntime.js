'use strict';

const { boundedBody } = require('./architectureStatus');
const { fetchLocalInference } = require('./llamaConnection');

async function readAvailability(baseUrl, { fetchImpl = globalThis.fetch, headers = {},
  signal = AbortSignal.timeout(4000), clock = Date.now, lookupImpl } = {}) {
  async function read(path, parse) {
    try {
      const response = await fetchLocalInference(baseUrl, path, { signal, headers }, { fetchImpl, lookupImpl });
      if (!response.ok) {
        await response.body?.cancel();
        return { state: 'unavailable', checkedAt: clock(), reason: 'http_' + response.status };
      }
      const detail = parse(await boundedBody(response, true));
      return { state: 'observed', checkedAt: clock(), ...detail };
    } catch {
      return { state: 'unavailable', checkedAt: clock(), reason: 'invalid_or_unavailable_response' };
    }
  }
  const [health, slots] = await Promise.all([
    read('/health', data => {
      if (data?.status !== 'ok') throw new Error('invalid_health');
      return { status: 'ok' };
    }),
    read('/slots', data => {
      if (!Array.isArray(data) || !data.length || data.length > 512
          || data.some(row => !Number.isSafeInteger(row?.id) || row.id < 0
            || typeof row.is_processing !== 'boolean')
          || new Set(data.map(row => row.id)).size !== data.length) throw new Error('invalid_slots');
      return { total: data.length, available: data.filter(row => !row.is_processing).length,
        entries: data.map(row => ({ id: row.id, available: !row.is_processing })) };
    }),
  ]);
  return { health, slots };
}

module.exports = { readAvailability };
