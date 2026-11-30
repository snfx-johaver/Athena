'use strict';

const { boundedBody } = require('./architectureStatus');

const TTL_MS = 60000;
const LIMIT = 512;
const BLOCKED_OPERATIONS = Object.freeze([
  ['load', 'Loading can evict models serving the assistant, OpenClaw or speech workloads.'],
  ['unload', 'Residency does not prove a model is idle; the native model warmer owns residency.'],
  ['gpu-mode', 'Changing GPU allocation recreates Ollama and interrupts every loaded model.'],
].map(([id, reason]) => ({ id, allowed: false, reason: reason
  + ' Coordinated maintenance is required.' })));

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

function canonicalModel(value) {
  const name = modelName(value).toLowerCase().replace(/^registry\.ollama\.ai\//, '').replace(/^library\//, '');
  return name.slice(name.lastIndexOf('/') + 1).includes(':') ? name : name + ':latest';
}

function connectionBase(value) {
  let url;
  try { url = new URL(value); } catch { throw new ExplorerError('ollama_not_configured', 424); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ExplorerError('invalid_ollama_connection', 424);
  }
  url.pathname = url.pathname.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
  return url.href.replace(/\/$/, '');
}

function nativeConnection(response, applicationConnection) {
  if (response?.valid !== true || !response.config) throw new ExplorerError('native_config_unavailable');
  const config = response.config;
  const provider = config.models?.providers?.ollama;
  if (!provider?.baseUrl) throw new ExplorerError('native_ollama_not_configured', 424);
  const baseUrl = connectionBase(provider.baseUrl);
  let apiKey = provider.apiKey || '';
  if (provider.apiKey && (typeof provider.apiKey !== 'string'
      || /(__OPENCLAW_REDACTED__|^\*+$|^\$\{)/.test(provider.apiKey))) {
    if (!applicationConnection || typeof applicationConnection.apiKey !== 'string'
        || /(__OPENCLAW_REDACTED__|^\*+$|^\$\{)/.test(applicationConnection.apiKey)) {
      throw new ExplorerError('native_ollama_credential_unavailable', 424);
    }
    if (connectionBase(applicationConnection.baseUrl) !== baseUrl) {
      throw new ExplorerError('native_ollama_connection_mismatch', 424);
    }
    // Stock config.get never reveals secrets; reuse only the same configured service.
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
      if (typeof ref === 'string' && ref.startsWith('ollama/')) {
        assignments.push({ owner: String(owner).slice(0, 100), model: modelName(ref.slice(7)) });
        if (assignments.length > LIMIT) throw new ExplorerError('native_assignment_limit');
      }
    }
  }
  add('Native defaults', config.agents?.defaults?.model);
  const agents = Array.isArray(config.agents?.list) ? config.agents.list
    : Object.entries(config.agents?.entries || {}).map(([id, agent]) => ({ ...agent, id }));
  if (agents.length > LIMIT) throw new ExplorerError('native_assignment_limit');
  for (const agent of agents) add(agent.id || 'Native agent', agent.model || config.agents?.defaults?.model);
  if (Array.isArray(provider.models)) {
    if (provider.models.length > LIMIT) throw new ExplorerError('native_assignment_limit');
    for (const entry of provider.models) {
      if (typeof entry?.id === 'string') add('Native model catalogue', 'ollama/' + entry.id);
    }
  }
  for (const ref of Object.keys(config.agents?.defaults?.models || {})) add('Native model settings', ref);
  return { baseUrl, apiKey,
    source: 'OpenClaw native models.providers.ollama', assignments };
}

const text = value => typeof value === 'string' ? value.slice(0, 300) : null;
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function modelsPayload(data, resident = false) {
  if (!Array.isArray(data?.models) || data.models.length > LIMIT) throw new ExplorerError('invalid_model_inventory', 502);
  const names = new Set();
  return data.models.map(row => {
    const name = modelName(row?.name || row?.model);
    if (names.has(name)) throw new ExplorerError('duplicate_model_inventory', 502);
    names.add(name);
    return { name, size: number(row.size), digest: text(row.digest),
      family: text(row.details?.family), parameters: text(row.details?.parameter_size),
      quantization: text(row.details?.quantization_level),
      ...(resident ? { sizeVram: number(row.size_vram), expiresAt: text(row.expires_at),
        contextLength: number(row.context_length) } : { modifiedAt: text(row.modified_at) }) };
  });
}

function createOllamaExplorer({ resolveConnection, fetchImpl = globalThis.fetch, clock = Date.now, timeoutMs = 4000 }) {
  let cached = null;
  let pending = null;
  let connection = null;
  let epoch = 0;
  const details = new Map();

  async function request(target, pathname, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(target.baseUrl + pathname, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: controller.signal,
        headers: { ...(target.apiKey ? { Authorization: 'Bearer ' + target.apiKey } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw new ExplorerError('ollama_http_' + response.status, 502);
      const data = await boundedBody(response, true);
      if (data?.error) throw new ExplorerError('ollama_reported_error', 502);
      return data;
    } catch (error) {
      if (error instanceof ExplorerError) throw error;
      throw new ExplorerError(controller.signal.aborted ? 'ollama_timeout' : 'ollama_read_failed', 502);
    } finally { clearTimeout(timer); }
  }

  async function readSource(target, path, resident) {
    try {
      const models = modelsPayload(await request(target, path), resident);
      return { state: 'observed', checkedAt: clock(), models };
    } catch (error) {
      return { state: 'unavailable', checkedAt: null, models: null, reason: error.code || 'invalid_model_inventory' };
    }
  }

  async function getOverview() {
    if (cached && clock() - cached.attemptedAt < TTL_MS) return structuredClone(cached);
    if (pending?.epoch === epoch) return structuredClone(await pending.promise);
    const flight = { epoch, promise: null };
    flight.promise = (async () => {
      details.clear();
      const attemptedAt = clock();
      let result;
      let resolved = null;
      try {
        const target = await resolveConnection();
        target.baseUrl = connectionBase(target.baseUrl);
        const version = await request(target, '/api/version');
        if (typeof version?.version !== 'string' || !/^\d+\.\d+\.\d+/.test(version.version)) {
          throw new ExplorerError('endpoint_not_verified_as_ollama', 502);
        }
        const verifiedAt = clock();
        resolved = target;
        const [inventory, residency] = await Promise.all([
          readSource(target, '/api/tags', false), readSource(target, '/api/ps', true),
        ]);
        result = { state: inventory.state === 'observed' && residency.state === 'observed' ? 'observed' : 'partial',
          attemptedAt, ttlMs: TTL_MS, connection: { source: target.source, origin: new URL(target.baseUrl).origin,
            credentialConfigured: !!target.apiKey, verifiedAt, version: text(version.version) },
          assignments: target.assignments || [], inventory, residency, operations: BLOCKED_OPERATIONS };
      } catch (error) {
        result = { state: 'unavailable', reason: error.code || 'connection_resolution_failed', attemptedAt,
          ttlMs: TTL_MS, connection: null, assignments: null, inventory: null, residency: null,
          operations: BLOCKED_OPERATIONS };
      }
      if (epoch === flight.epoch) { cached = result; connection = resolved; }
      return result;
    })();
    pending = flight;
    try { return structuredClone(await flight.promise); } finally { if (pending === flight) pending = null; }
  }

  async function getDetails(name) {
    modelName(name);
    const overview = await getOverview();
    if (!connection || overview.inventory?.state !== 'observed') throw new ExplorerError('model_inventory_unavailable');
    if (!overview.inventory.models.some(model => model.name === name)) throw new ExplorerError('model_not_installed', 404);
    if (details.has(name)) return structuredClone(details.get(name));
    const target = connection;
    const generation = cached;
    const data = await request(target, '/api/show', { model: name, verbose: false });
    if (!data.details || typeof data.details !== 'object' || Array.isArray(data.details)) {
      throw new ExplorerError('invalid_model_details', 502);
    }
    const result = { name, checkedAt: clock(), family: text(data.details.family),
      parameters: text(data.details.parameter_size), quantization: text(data.details.quantization_level),
      capabilities: Array.isArray(data.capabilities) ? data.capabilities.slice(0, 32).map(text).filter(Boolean) : null,
      contextLimits: Object.entries(data.model_info || {}).filter(([key, value]) =>
        key.endsWith('.context_length') && number(value) !== null).slice(0, 16)
        .map(([key, value]) => ({ key: key.slice(0, 100), value })) };
    if (cached === generation) {
      if (details.size >= 128) details.delete(details.keys().next().value);
      details.set(name, result);
    }
    return structuredClone(result);
  }

  async function managementSnapshot() {
    const target = await resolveConnection();
    target.baseUrl = connectionBase(target.baseUrl);
    const version = await request(target, '/api/version');
    if (typeof version?.version !== 'string' || !/^\d+\.\d+\.\d+/.test(version.version)) {
      throw new ExplorerError('endpoint_not_verified_as_ollama', 502);
    }
    const [inventory, residency] = await Promise.all([
      request(target, '/api/tags'), request(target, '/api/ps'),
    ]);
    return { target, inventory: modelsPayload(inventory), residency: modelsPayload(residency, true),
      assignments: target.assignments || [] };
  }

  function invalidate() {
    epoch++;
    cached = null;
    connection = null;
    details.clear();
  }

  return { getOverview, getDetails, managementSnapshot, invalidate };
}

module.exports = { createOllamaExplorer, nativeConnection, connectionBase, modelsPayload,
  canonicalModel, modelName, BLOCKED_OPERATIONS };
