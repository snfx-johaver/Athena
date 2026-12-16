'use strict';

const { boundedBody } = require('./architectureStatus');
const { connectionBase, admitEndpoint, fetchLocalInference } = require('./llamaConnection');
const { readAvailability } = require('./llamaRuntime');
const TTL_MS = 60000;
const LIMIT = 512;
const BLOCKED_OPERATIONS = Object.freeze(['pull', 'copy', 'delete', 'load', 'unload', 'gpu-mode']
  .map(id => ({ id, allowed: false,
    reason: 'Not supported by the OpenAI-compatible API. Use operator-managed llama-server configuration.' })));

class ExplorerError extends Error {
  constructor(code, status = 503) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function modelName(value) {
  if (typeof value !== 'string' || value.length > 200
      || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value)
      || value.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new ExplorerError('invalid_model_name', 400);
  }
  return value;
}

function nativeConnection(response, applicationConnection) {
  if (response?.valid !== true || !response.config) throw new ExplorerError('native_config_unavailable');
  const config = response.config;
  const provider = config.models?.providers?.llama;
  if (!provider?.baseUrl || provider.api !== 'openai-completions') {
    throw new ExplorerError('native_llama_not_configured', 424);
  }
  const baseUrl = connectionBase(provider.baseUrl);
  let apiKey = provider.apiKey || '';
  if (provider.apiKey && (typeof provider.apiKey !== 'string'
      || /(__OPENCLAW_REDACTED__|^\*+$|^\$\{)/.test(provider.apiKey))) {
    if (!applicationConnection || typeof applicationConnection.apiKey !== 'string'
        || !applicationConnection.apiKey
        || /(__OPENCLAW_REDACTED__|^\*+$|^\$\{)/.test(applicationConnection.apiKey)
        || connectionBase(applicationConnection.baseUrl) !== baseUrl) {
      throw new ExplorerError('native_llama_credential_unavailable', 424);
    }
    apiKey = applicationConnection.apiKey;
  }
  const assignments = [];
  function add(owner, selection) {
    if (Array.isArray(selection?.fallbacks) && selection.fallbacks.length > 16) {
      throw new ExplorerError('native_assignment_limit');
    }
    const refs = typeof selection === 'string' ? [selection]
      : [selection?.primary, ...(Array.isArray(selection?.fallbacks) ? selection.fallbacks : [])];
    for (const ref of refs) {
      if (typeof ref === 'string' && ref.startsWith('llama/')) {
        assignments.push({ owner: String(owner).slice(0, 100), model: modelName(ref.slice(6)) });
        if (assignments.length > LIMIT) throw new ExplorerError('native_assignment_limit');
      }
    }
  }
  add('Native defaults', config.agents?.defaults?.model);
  const agents = Array.isArray(config.agents?.list) ? config.agents.list
    : Object.entries(config.agents?.entries || {}).map(([id, agent]) => ({ ...agent, id }));
  if (agents.length > LIMIT) throw new ExplorerError('native_assignment_limit');
  for (const agent of agents) add(agent.id || 'Native agent', agent.model || config.agents?.defaults?.model);
  return { baseUrl, apiKey, source: 'OpenClaw native models.providers.llama', assignments };
}

function modelsPayload(data) {
  if (!Array.isArray(data?.data) || data.data.length > LIMIT) throw new ExplorerError('invalid_model_inventory', 502);
  const names = new Set();
  return data.data.map(row => {
    const name = modelName(row?.id);
    if (names.has(name)) throw new ExplorerError('duplicate_model_inventory', 502);
    names.add(name);
    return { name, size: null, digest: null, family: null, parameters: null, quantization: null };
  });
}

function createLlamaExplorer({ resolveConnection, fetchImpl = globalThis.fetch, clock = Date.now,
  timeoutMs = 4000, configuredEndpoint, lookupImpl }) {
  let cached = null;
  let pending = null;
  let epoch = 0;
  async function getOverview() {
    if (cached && clock() - cached.attemptedAt < TTL_MS) return structuredClone(cached);
    if (pending) return structuredClone(await pending);
    const generation = epoch;
    const flight = (async () => {
      const attemptedAt = clock();
      let result;
      try {
        const target = await resolveConnection();
        const baseUrl = await admitEndpoint(target.baseUrl, { configuredEndpoint, lookupImpl });
        const headers = target.apiKey ? { Authorization: 'Bearer ' + target.apiKey } : {};
        const signal = AbortSignal.timeout(timeoutMs);
        const availability = await readAvailability(baseUrl, { fetchImpl, headers, signal, clock, lookupImpl });
        const response = await fetchLocalInference(baseUrl, '/models', {
          method: 'GET', redirect: 'error', signal, headers,
        }, { fetchImpl, lookupImpl });
        if (!response.ok) {
          await response.body?.cancel();
          throw new ExplorerError('llama_http_' + response.status, 502);
        }
        const models = modelsPayload(await boundedBody(response, true));
        result = { state: 'observed', attemptedAt, ttlMs: TTL_MS,
          connection: { source: target.source, origin: new URL(baseUrl).origin,
            credentialConfigured: !!target.apiKey, verifiedAt: clock(), protocol: 'OpenAI-compatible',
            version: null },
          assignments: target.assignments || [],
          inventory: { state: 'observed', checkedAt: clock(), models },
          ...availability,
          residency: { state: 'unavailable', checkedAt: null, models: null,
            reason: 'not_exposed_by_openai_compatible_api' }, operations: BLOCKED_OPERATIONS };
      } catch (error) {
        result = { state: 'unavailable', reason: error instanceof ExplorerError ? error.code : 'llama_read_failed',
          attemptedAt, ttlMs: TTL_MS, connection: null, assignments: null, inventory: null,
          residency: null, operations: BLOCKED_OPERATIONS };
      }
      if (epoch === generation) cached = result;
      return result;
    })();
    pending = flight;
    try { return structuredClone(await flight); } finally { if (pending === flight) pending = null; }
  }
  async function getDetails(name) {
    modelName(name);
    const overview = await getOverview();
    if (overview.inventory?.state !== 'observed') throw new ExplorerError('model_inventory_unavailable');
    if (!overview.inventory.models.some(model => model.name === name)) throw new ExplorerError('model_not_served', 404);
    return { name, checkedAt: overview.inventory.checkedAt, family: null, parameters: null,
      quantization: null, capabilities: null, contextLimits: [], reason: 'metadata_not_exposed' };
  }
  function invalidate() { epoch++; cached = null; pending = null; }
  return { getOverview, getDetails, invalidate };
}

module.exports = { createLlamaExplorer, nativeConnection, connectionBase, modelsPayload,
  modelName, BLOCKED_OPERATIONS };
